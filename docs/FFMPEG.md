# FFmpeg in the Video Streaming Platform

This document explains **why the platform uses FFmpeg, what FFmpeg does, how it works, how NestJS calls it, and how the generated files are used by Kafka and WebSocket playback**.

It is written for this project:

- NestJS modular monolith
- PostgreSQL (video and fragment metadata)
- Local media storage under `./store`
- FFmpeg / FFprobe binaries supplied by npm packages
- Kafka transports binary initialization and media fragments
- WebSocket delivers fragments to each playback session
- Browser playback uses Media Source Extensions (MSE)
- No HLS playlist (`.m3u8`) is used

---

## 1. What is FFmpeg?

FFmpeg is a media-processing toolkit. It can inspect, decode, encode, transform, and package audio/video.

A video file is not just a sequence of pictures. It may contain:

- A video stream (for example, H.264 or H.265)
- An audio stream (for example, AAC or MP3)
- Timestamps and synchronization information
- Metadata such as duration, resolution, frame rate, and language
- A container format (for example, MP4 or Matroska)

FFmpeg understands these streams and containers. It can read a source video and create a new output suitable for your playback design.

### Container versus codec

These terms are different:

- **Container**: how streams and metadata are packaged in a file. Examples: MP4, MKV, WebM.
- **Codec**: how the audio or video itself is compressed. Examples: H.264, H.265, AV1, AAC, Opus.
- **Fragment**: one part of a fragmented media presentation. In this project, an initialization segment plus ordered media fragments form the playback stream.

An `.mp4` extension does not tell you exactly which codecs are inside the file.

---

## 2. Why does this project need FFmpeg?

The platform receives original videos from users. Those videos may have different codecs, resolutions, frame rates, audio formats, and metadata.

The browser player needs media in a known, supported format and a structure that can be appended incrementally.

FFmpeg is used to:

1. **Inspect and validate media** — with FFprobe, determine whether the file contains a usable video stream and discover its properties.
2. **Normalize media** — optionally convert video to a chosen codec, pixel format, frame rate, resolution, and audio format.
3. **Package fragmented MP4** — create an initialization segment and media fragments.
4. **Prepare playback files** — write the generated files to `./store/process/<videoId>/`.
5. **Support consistent playback** — generate output whose codec and container can be checked by the browser's MSE API.

Without a media-processing step, the backend would have to handle many source formats and browser compatibility cases. Some original files might not play in a target browser, and a normal MP4 file is not automatically a sequence of independently deliverable MSE fragments.

### What FFmpeg does not do in this architecture

FFmpeg does not:

- Store video metadata in PostgreSQL.
- Replace Kafka.
- Replace WebSocket.
- Manage user authentication or authorization.
- Decide which viewer is allowed to watch a video.
- Guarantee that every browser supports every codec.
- Automatically provide adaptive bitrate streaming.
- Make arbitrary pieces of a file valid media fragments.

FFmpeg creates media output. NestJS orchestrates the workflow; PostgreSQL tracks it; Kafka transports fragment bytes; WebSocket delivers them.

---

## 3. Why use an npm FFmpeg package?

You asked to use FFmpeg without manually installing it on the Linux machine.

For this Node.js application, you can install packages that provide platform-specific native binaries:

```bash
npm install ffmpeg-static ffprobe-static
```

- `ffmpeg-static` provides an FFmpeg executable path.
- `ffprobe-static` provides an FFprobe executable path.

This avoids requiring a separate system-wide `apt install ffmpeg` step on a supported platform.

**Important:** FFmpeg is still a native executable. It is not implemented in JavaScript. The npm package downloads or supplies a binary for a supported operating system and CPU architecture. Verify the package supports your development and deployment environments, and verify the binary includes the codecs and muxers you need.

Check the paths:

```bash
node -e "console.log(require('ffmpeg-static'))"
node -e "console.log(require('ffprobe-static').path)"
```

If the project uses ESM/TypeScript imports, use import syntax compatible with the project's module configuration.

---

## 4. Where FFmpeg fits in the architecture

```mermaid
flowchart TD
    U[User uploads source video] --> API[NestJS Upload API]
    API --> O[Original file: store/category/file.mp4]
    API --> DB[(PostgreSQL: Video status)]
    API --> P[Video Processing Service]
    P --> PROBE[FFprobe inspects source]
    PROBE --> F[FFmpeg transcodes and packages]
    O --> F
    F --> OUT[store/process/videoId/]
    OUT --> META[(PostgreSQL: VideoChunk metadata)]
    F --> READY[Video status READY]
    READY --> PLAY[Playback service reads fragments]
    PLAY --> K[Kafka: binary fragment messages]
    K --> C[Kafka consumer]
    C --> WS[NestJS WebSocket Gateway]
    WS --> B[Browser MSE SourceBuffer]
    B --> V[HTML video playback]
```

### Responsibilities by component

| Component | Responsibility |
|---|---|
| Upload API | Accepts the file, validates request fields, stores the original |
| PostgreSQL | Stores video record, processing status, codec/duration and fragment metadata |
| FFprobe | Reads source media information |
| FFmpeg | Produces normalized fragmented MP4 files |
| `./store` | Keeps original and generated media files |
| Kafka producer | Publishes the bytes of each completed fragment |
| Kafka consumer | Receives fragment messages |
| WebSocket gateway | Routes fragments to the correct viewer session |
| Browser MSE | Appends init/media segments and plays the stream |

---

## 5. Media directory design

Keep source files and generated files separate:

```text
store/
├── category1/
│   ├── video1.mp4
│   ├── video2.mp4
│   └── video3.mp4
├── category2/
│   ├── video1.mp4
│   └── video2.mp4
└── process/
    ├── <video-id-1>/
    │   ├── init.mp4
    │   ├── chunk_00001.m4s
    │   ├── chunk_00002.m4s
    │   └── chunk_00003.m4s
    └── <video-id-2>/
        ├── init.mp4
        ├── chunk_00001.m4s
        └── chunk_00002.m4s
```

### Why use the video ID for the processed folder?

The video ID is unique and stable. It avoids collisions between two users uploading files with the same name, and it gives the application a safe way to locate generated files.

Store relative paths in PostgreSQL, for example:

```text
process/550e8400-e29b-41d4-a716-446655440000/init.mp4
process/550e8400-e29b-41d4-a716-446655440000/chunk_00001.m4s
```

Do not store or return arbitrary client-supplied paths. Resolve every path against the configured storage root and verify that it remains inside that root.

---

## 6. FFmpeg concepts used by this project

### 6.1 Probe

Before processing, inspect the input. The source may be malformed, may contain no video stream, or may use a codec your pipeline cannot process.

FFprobe can report:

- Format/container
- Duration
- Video codec
- Audio codec
- Width and height
- Frame rate
- Pixel format
- Stream indexes
- Whether an audio stream exists

Example:

```bash
ffprobe -v error \
  -show_format \
  -show_streams \
  -of json \
  input.mp4
```

In NestJS, call the FFprobe binary with `spawn()` and parse stdout as JSON. Do not assume the extension or browser-supplied MIME type proves the content is a valid video.

### 6.2 Decode and encode

FFmpeg reads the source streams, decodes them as necessary, then encodes the output.

A typical compatibility target for many web playback cases is:

- Video: H.264/AVC
- Audio: AAC
- Pixel format: `yuv420p`
- Container/packaging: fragmented MP4

This is a practical baseline, not a promise that every browser/device supports every profile and level. Check the actual generated codec string with FFprobe and use `MediaSource.isTypeSupported()` in the browser.

### 6.3 Fragmented MP4

A fragmented MP4 stream generally has:

- **Initialization segment**: describes track and codec configuration. This project writes it as `init.mp4`.
- **Media fragments**: contain timed media samples. This project writes them as `chunk_00001.m4s`, `chunk_00002.m4s`, and so on.

The browser needs the initialization segment before the media fragments. It then appends media fragments in sequence to an MSE `SourceBuffer`.

A `.m4s` file is not necessarily a standalone playable MP4. It is a media fragment that belongs to the corresponding initialization segment and presentation.

### 6.4 Why the DASH muxer is used here

FFmpeg's DASH muxer can generate an initialization segment and separate media fragment files. This project uses that muxer as a **fragment generator**.

The muxer may also create a `.mpd` manifest. In this WebSocket/MSE design, the browser does not fetch that manifest. NestJS uses the generated `init.mp4` and `.m4s` files directly.

This is not HLS:
- No `.m3u8` playlist is generated or requested.
- No HLS.js player is required.
- The backend controls fragment delivery through Kafka and WebSocket.

---

## 7. Understand the FFmpeg command

Example command for a source that has a video stream and may have an audio stream:

```bash
ffmpeg -y -i input.mp4 \
  -map 0:v:0 -map '0:a:0?' \
  -c:v libx264 -preset veryfast -pix_fmt yuv420p \
  -c:a aac \
  -sc_threshold 0 \
  -f dash \
  -seg_duration 2 \
  -use_template 1 \
  -use_timeline 0 \
  -init_seg_name init.mp4 \
  -media_seg_name 'chunk_$Number%05d$.m4s' \
  output.mpd
```

| Argument | Meaning |
|---|---|
| `-y` | Overwrite output files without prompting |
| `-i input.mp4` | Input media file |
| `-map 0:v:0` | Select the first video stream |
| `-map '0:a:0?'` | Select the first audio stream if one exists; `?` makes it optional |
| `-c:v libx264` | Encode video using H.264 |
| `-preset veryfast` | Favor faster encoding over compression efficiency |
| `-pix_fmt yuv420p` | Use a widely supported pixel format |
| `-c:a aac` | Encode audio as AAC |
| `-sc_threshold 0` | Disable scene-cut keyframe insertion for more predictable GOP behavior |
| `-f dash` | Use the DASH muxer to write fragmented output |
| `-seg_duration 2` | Request approximately two-second segments |
| `-use_template 1` | Use a template for media segment names |
| `-use_timeline 0` | Use numbered segment naming rather than a timeline in the manifest |
| `-init_seg_name init.mp4` | Name the initialization segment |
| `-media_seg_name ...` | Name generated media fragments |
| `output.mpd` | DASH muxer output/manifest path |

**Segment duration is approximate.** Fragment boundaries depend on keyframes and encoding settings. Do not assume each fragment is exactly two seconds.

The `-g 48` option is often shown in simple examples, but it assumes a particular frame-rate/GOP relationship. Do not blindly use it for all input videos. Probe the source or normalize to a chosen frame rate and calculate an appropriate keyframe interval. For production, explicitly design the GOP and keyframe strategy and test the output.

Also verify that the installed FFmpeg binary includes the `libx264` encoder and DASH muxer. A package binary may have different build options from another FFmpeg distribution.

---

## 8. NestJS integration

Use `child_process.spawn()` to run the packaged FFmpeg executable. `spawn()` with an argument array avoids shell interpolation and is safer than constructing a command string.

Install:

```bash
npm install ffmpeg-static ffprobe-static
```

### Example service

`src/processing/ffmpeg.service.ts`

```typescript
import {
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import { spawn } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

@Injectable()
export class FFmpegService {
  async generateFragments(
    inputPath: string,
    outputDirectory: string,
  ): Promise<{ initFile: string; mediaFiles: string[] }> {
    if (!ffmpegPath) {
      throw new InternalServerErrorException(
        'FFmpeg binary is not available for this platform',
      );
    }

    await fs.mkdir(outputDirectory, { recursive: true });

    const manifestPath = path.join(outputDirectory, 'stream.mpd');

    const args = [
      '-y',
      '-i', inputPath,
      '-map', '0:v:0',
      '-map', '0:a:0?',
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-sc_threshold', '0',
      '-f', 'dash',
      '-seg_duration', '2',
      '-use_template', '1',
      '-use_timeline', '0',
      '-init_seg_name', 'init.mp4',
      '-media_seg_name', 'chunk_$Number%05d$.m4s',
      manifestPath,
    ];

    await new Promise<void>((resolve, reject) => {
      const child = spawn(ffmpegPath, args, {
        stdio: ['ignore', 'ignore', 'pipe'],
      });

      let stderr = '';

      child.stderr.on('data', (data: Buffer) => {
        stderr += data.toString();

        // Keep the error buffer bounded.
        if (stderr.length > 20_000) {
          stderr = stderr.slice(-20_000);
        }
      });

      child.once('error', reject);

      child.once('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(
            new Error(`FFmpeg exited with code ${code}: ${stderr}`),
          );
        }
      });
    });

    const files = await fs.readdir(outputDirectory);

    const hasInit = files.includes('init.mp4');

    const mediaFiles = files
      .filter((file) => /^chunk_\d+\.m4s$/.test(file))
      .sort();

    if (!hasInit || mediaFiles.length === 0) {
      throw new Error('FFmpeg did not generate the expected fragments');
    }

    return {
      initFile: 'init.mp4',
      mediaFiles,
    };
  }
}
```

### Notes about this example

- It is a learning implementation, not a complete production job runner.
- Add a timeout and cancellation strategy so a stuck FFmpeg process cannot run forever.
- Limit concurrent processing jobs to protect CPU, memory, and disk.
- Validate source media with FFprobe before starting FFmpeg.
- Write into a temporary output directory and only mark the result ready after validating all output files.
- Use unique output directories per video and clean stale temporary files.
- Capture bounded logs; do not retain unlimited stderr in memory.
- Make sure the generated codec information is stored for the player.

### Register the provider

`src/processing/processing.module.ts`

```typescript
import { Module } from '@nestjs/common';
import { FFmpegService } from './ffmpeg.service';

@Module({
  providers: [FFmpegService],
  exports: [FFmpegService],
})
export class ProcessingModule {}
```

Import `ProcessingModule` into the module that orchestrates video processing.

---

## 9. End-to-end processing lifecycle

```mermaid
sequenceDiagram
    participant Client
    participant API as NestJS
    participant DB as PostgreSQL
    participant Probe as FFprobe
    participant FF as FFmpeg
    participant Disk as store/process/videoId

    Client->>API: Upload video
    API->>Disk: Save original under store/category/
    API->>DB: Insert Video (UPLOADED)
    API-->>Client: 202 Accepted + videoId
    API->>DB: Set QUEUED
    API->>DB: Set PROCESSING
    API->>Probe: Inspect source
    Probe-->>API: Codec, duration, dimensions, streams
    API->>FF: Generate fragmented MP4
    FF->>Disk: Write init.mp4 and chunk files
    API->>DB: Insert VideoChunk metadata
    API->>DB: Set READY
```

Recommended video state transitions:

```text
UPLOADED -> QUEUED -> PROCESSING -> READY
                                  -> FAILED
```

Do not set `READY` merely because the FFmpeg process exited successfully. Confirm the init segment and expected media fragments exist, are non-empty, and have matching database records.

---

## 10. How generated files become Kafka messages

After processing, NestJS reads the files in the correct order:

1. `init.mp4` with sequence `0` and type `INIT`.
2. `chunk_00001.m4s` with sequence `1` and type `MEDIA`.
3. `chunk_00002.m4s` with sequence `2` and type `MEDIA`.
4. Continue until the last fragment.

Example:

```typescript
import { readFile } from 'node:fs/promises';
import * as path from 'node:path';

const initBuffer = await readFile(
  path.join(outputDirectory, 'init.mp4'),
);

// Pass initBuffer directly as the Kafka message value.
// Do not call toString('base64').
```

Kafka message contract:

- `key`: playback session ID.
- `value`: raw binary `Buffer`.
- headers: video ID, playback session ID, sequence, fragment type, MIME type, codec.

Kafka transports the fragment bytes; it does not create or encode them.

### Important design choice

If fragments are generated first and then published, the viewer waits until processing completes. This is the simplest first implementation and allows replay.

Publishing fragments while FFmpeg is still processing is a later optimization. Do not publish arbitrary FFmpeg stdout `data` events as media chunks: those events are arbitrary byte blocks and may split MP4 boxes. Publish only complete fragments after the muxer has finalized them, or use a carefully designed segment-output pipeline.

---

## 11. How the browser uses the fragments

The browser uses Media Source Extensions:

1. Create a `MediaSource`.
2. Attach its object URL to the video element.
3. Wait for `sourceopen`.
4. Create a `SourceBuffer` with the actual MIME/codec string.
5. Append `init.mp4`.
6. Append media fragments in sequence.
7. Wait for `updateend` before appending the next fragment.

Conceptual example:

```javascript
const mediaSource = new MediaSource();
video.src = URL.createObjectURL(mediaSource);

mediaSource.addEventListener('sourceopen', () => {
  const mime = 'video/mp4; codecs="avc1.64001f, mp4a.40.2"';

  if (!MediaSource.isTypeSupported(mime)) {
    throw new Error('Unsupported media codec');
  }

  const sourceBuffer = mediaSource.addSourceBuffer(mime);

  // Append init segment first.
  // Queue media fragments and append in sequence.
  // Wait for updateend between appendBuffer calls.
});
```

The MIME string above is an example only. Obtain the actual codecs from the generated output. The client must queue fragments because `appendBuffer()` cannot be called while the `SourceBuffer` is updating.

---

## 12. FFmpeg versus Kafka versus WebSocket

These components solve different problems:

| Component | Question it answers | Project role |
|---|---|---|
| FFmpeg | How do we transform and package the source media? | Creates init and media fragments |
| PostgreSQL | What videos exist and what is their state? | Stores metadata and fragment index |
| Kafka | How do services/processes exchange fragment events and bytes? | Transports binary fragments |
| WebSocket | How does a connected viewer receive live messages? | Delivers fragments to a playback session |
| MSE | How does the browser append fragmented media for playback? | Builds the browser-side media stream |

A useful mental model:

```text
FFmpeg creates fragments
        |
        v
Disk stores fragments
        |
        v
NestJS reads fragment bytes
        |
        v
Kafka transports binary messages
        |
        v
NestJS WebSocket gateway routes them
        |
        v
Browser MSE appends them
        |
        v
Video plays
```

---

## 13. Common mistakes

1. **Thinking npm means FFmpeg is pure JavaScript.** It is a native binary distributed through npm.
2. **Trusting `.mp4` extension as validation.** Inspect the actual streams with FFprobe.
3. **Assuming `.m4s` is a complete standalone MP4.** It normally requires the matching initialization segment.
4. **Sending media before init.** MSE needs initialization first.
5. **Appending while `SourceBuffer.updating` is true.** Queue appends and wait for `updateend`.
6. **Hardcoding a codec string.** Read the actual generated codec information and test browser support.
7. **Assuming segments are exactly two seconds.** Keyframes and muxer behavior determine actual boundaries.
8. **Using a fixed GOP without considering frame rate.** Derive it from a deliberate encoding policy.
9. **Publishing arbitrary FFmpeg stdout chunks.** Process output chunks are not guaranteed to align with media fragment boundaries.
10. **Marking a video ready too early.** Validate files and persist metadata first.
11. **Running unlimited FFmpeg processes.** Encoding is CPU-intensive; limit concurrency.
12. **Using Kafka as permanent media storage.** Keep durable fragments on disk/object storage; Kafka is the transport layer in this architecture.

---

## 14. Troubleshooting

### FFmpeg binary path is null

- Check that the package installed successfully.
- Check the operating system and CPU architecture.
- Check package compatibility with the Node.js runtime.
- Reinstall dependencies for the deployment target.

### `Unknown encoder 'libx264'`

The FFmpeg binary does not include the `libx264` encoder. Use a compatible binary/build or choose an encoder actually available in that build. Verify encoders with:

```bash
/path/to/ffmpeg -encoders
```

### `Requested output format 'dash' is not known`

The binary does not include the DASH muxer. Use a build with that muxer or select another supported packaging workflow.

### No audio in output

- Inspect the source with FFprobe.
- Confirm it has an audio stream.
- Confirm optional audio mapping is correct.
- Confirm the chosen audio encoder is available.

### Browser rejects `addSourceBuffer`

- Check `MediaSource.isTypeSupported()` using the actual MIME/codec string.
- Check that the init segment and media fragments belong to the same generated presentation.
- Check that the browser receives the binary bytes intact and in order.
- Check that the initialization segment is appended first.

### Playback stalls

- Check fragment sequence numbers and timestamps.
- Check WebSocket delivery order.
- Check whether the client is appending while the SourceBuffer is busy.
- Add queue limits and backpressure.
- Check Kafka consumer lag and WebSocket disconnects.

---

## 15. Production considerations

- Pin the FFmpeg npm package version and verify the binary in CI and deployment.
- Test the binary's codec/muxer capabilities in the target environment.
- Apply upload limits, authentication, authorization, and storage quotas.
- Validate input files and restrict FFmpeg runtime.
- Limit concurrent transcodes.
- Monitor CPU, memory, disk, processing time, Kafka lag, and active viewers.
- Keep original media so failed processing can be retried.
- Store generated fragments durably for replay and seeking.
- Add cleanup rules for temporary and abandoned output.
- Use a bounded per-session delivery queue and client acknowledgements.
- Plan how Kafka partitions and WebSocket rooms work when running multiple NestJS instances.
- Remember that Kafka is not a CDN. Benchmark broker bandwidth, replication, message size, and retention with realistic media workloads.

---

## 16. Suggested learning order

Follow these steps and test each one before moving on:

1. Install `ffmpeg-static` and `ffprobe-static`.
2. Print the binary paths from Node.js.
3. Run FFprobe against one sample video.
4. Read and understand the source's codec, resolution, frame rate, and audio streams.
5. Generate one fragmented MP4 output directory.
6. Inspect the init and media fragment files.
7. Save the fragment metadata in PostgreSQL.
8. Read the init and media files as Node.js `Buffer` objects.
9. Publish one binary fragment to Kafka and consume it.
10. Deliver the fragments through a WebSocket session.
11. Append them in order using browser MSE.
12. Add failure handling, backpressure, retries, and monitoring.

---

## 17. Summary

**FFmpeg's purpose in this platform is to turn uploaded source videos into browser-oriented fragmented media.**

- Original source: `store/<category>/<file>`
- Generated playback output: `store/process/<videoId>/`
- Initialization segment: `init.mp4`
- Media fragments: `chunk_00001.m4s`, `chunk_00002.m4s`, ...
- Metadata and processing state: PostgreSQL
- Fragment transport: Kafka binary messages
- Viewer delivery: NestJS WebSocket
- Browser playback: MSE `SourceBuffer`

FFmpeg prepares the media. It does not replace the rest of the streaming architecture.
