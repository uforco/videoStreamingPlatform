# Video Streaming Backend

A monolithic video backend built with **NestJS, PostgreSQL, Kafka,
FFmpeg, and WebSocket**.

This document describes the system architecture, directory layout,
database schema, upload and processing lifecycle, Kafka message design,
WebSocket playback flow, API contract, local setup, and implementation
order.

> **Architecture decision:** PostgreSQL stores video metadata and
> processing state. The original video files and generated fragmented
> MP4 files are stored on disk under `./store`. FFmpeg creates the
> playback fragments. Kafka transports the actual binary
> initialization/media fragments. NestJS WebSocket gateways deliver
> those fragments to connected viewers.
>
> This design does not use HLS or `.m3u8` playback. FFmpeg may use its
> DASH muxer as a convenient way to create fragmented MP4 files; the
> browser does not need to request the `.mpd` manifest in this design.

------------------------------------------------------------------------

## 1. Project goals

The backend should:

1.  Upload and register videos under a category.
2.  Keep the original uploaded file in category-based storage.
3.  Use FFmpeg to produce fragmented MP4 output for browser playback.
4.  Save generated fragment metadata in PostgreSQL.
5.  Publish initialization and media fragments to Kafka as **binary
    data**, not Base64.
6.  Use WebSocket to send the binary fragments to the correct playback
    session.
7.  Let the browser append the fragments to a Media Source Extensions
    (MSE) `SourceBuffer`.
8.  Support multiple categories, videos, viewers, and playback sessions.
9.  Keep the first implementation as one NestJS application (a modular
    monolith), not a collection of NestJS microservices.

### Technology responsibilities

  -----------------------------------------------------------------------
  Technology                          Responsibility
  ----------------------------------- -----------------------------------
  NestJS                              HTTP APIs, application services,
                                      validation, orchestration,
                                      WebSocket gateway, Kafka
                                      integration

  PostgreSQL                          Categories, video metadata,
                                      processing status, fragment
                                      metadata, playback-session records

  Prisma (recommended ORM)            Type-safe database access and
                                      migrations

  FFmpeg                              Inspect, transcode, and generate
                                      fragmented MP4 files

  `ffmpeg-static`                     Supplies a platform-specific FFmpeg
                                      binary through npm; no system-wide
                                      FFmpeg install is required

  `ffprobe-static`                    Supplies FFprobe for reading media
                                      metadata

  Kafka                               Carries binary init/media fragments
                                      and processing/playback events

  WebSocket / Socket.IO               Delivers fragments and playback
                                      control messages to browsers

  Browser MSE                         Appends fragmented MP4 data and
                                      plays it through an HTML video
                                      element
  -----------------------------------------------------------------------

------------------------------------------------------------------------

## 2. High-level architecture

``` mermaid
flowchart TB
    Browser[Browser / Video Player]
    API[NestJS HTTP API]
    Upload[Upload Service]
    DB[(PostgreSQL)]
    Original[(./store/category/video.mp4)]
    Processor[Video Processing Service]
    FFmpeg[FFmpeg binary from npm package]
    Processed[(./store/process/videoId/)]
    Kafka[(Kafka)]
    Consumer[Kafka Stream Consumer]
    WS[NestJS WebSocket Gateway]
    MSE[Browser MediaSource / SourceBuffer]

    Browser -->|POST upload| API
    API --> Upload
    Upload --> Original
    Upload --> DB
    Upload -->|processing request| Processor
    Processor --> FFmpeg
    Original --> FFmpeg
    FFmpeg --> Processed
    Processor --> DB
    Processor -->|binary init + media fragments| Kafka
    Browser -->|start playback| API
    API --> DB
    Browser <-->|WebSocket join / control| WS
    Kafka --> Consumer
    Consumer --> WS
    WS -->|binary fragments| Browser
    Browser --> MSE
```

### Important separation of responsibilities

-   **HTTP is for control and metadata:** upload, list videos, retrieve
    video details, start playback, stop playback, and fetch processing
    status.
-   **Disk is for durable media storage:** original videos and generated
    fragments remain available for replay, retry, and seeking.
-   **Kafka is for fragment transport:** Kafka messages carry the actual
    bytes of `init.mp4` and each `.m4s` media fragment.
-   **WebSocket is for viewer delivery:** the gateway forwards fragments
    to the room/session that requested them.
-   **PostgreSQL is not a media file store:** it stores file locations
    and metadata, not the video bytes.

Kafka is not a replacement for the media directory. Keeping the
fragments on disk means the system can replay a video without depending
on old Kafka records.

------------------------------------------------------------------------

## 3. Repository and media directory structure

Keep the NestJS application code separate from media storage.

``` text
project-root/
├── backend-application/
│   ├── src/
│   │   ├── main.ts
│   │   ├── app.module.ts
│   │   ├── common/
│   │   │   ├── filters/
│   │   │   ├── guards/
│   │   │   ├── interceptors/
│   │   │   └── validators/
│   │   ├── database/
│   │   │   ├── prisma.module.ts
│   │   │   └── prisma.service.ts
│   │   ├── videos/
│   │   │   ├── videos.module.ts
│   │   │   ├── videos.controller.ts
│   │   │   ├── videos.service.ts
│   │   │   ├── dto/
│   │   │   └── entities/
│   │   ├── processing/
│   │   │   ├── processing.module.ts
│   │   │   ├── video-processing.service.ts
│   │   │   ├── ffmpeg.service.ts
│   │   │   └── ffprobe.service.ts
│   │   ├── kafka/
│   │   │   ├── kafka.module.ts
│   │   │   ├── kafka-producer.service.ts
│   │   │   ├── kafka-consumer.service.ts
│   │   │   └── kafka.types.ts
│   │   ├── streaming/
│   │   │   ├── streaming.module.ts
│   │   │   ├── streaming.gateway.ts
│   │   │   ├── playback.service.ts
│   │   │   └── playback-session.service.ts
│   │   └── health/
│   ├── prisma/
│   │   └── schema.prisma
│   ├── test/
│   ├── .env
│   ├── package.json
│   └── tsconfig.json
│
├── store/
│   ├── category1/
│   │   ├── video1.mp4
│   │   ├── video2.mp4
│   │   └── video3.mp4
│   ├── category2/
│   │   ├── video1.mp4
│   │   ├── video2.mp4
│   │   └── video3.mp4
│   ├── category3/
│   │   ├── video1.mp4
│   │   ├── video2.mp4
│   │   └── video3.mp4
│   ├── category4/
│   │   ├── video1.mp4
│   │   ├── video2.mp4
│   │   └── video3.mp4
│   └── process/
│       ├── <video-id-1>/
│       │   ├── init.mp4
│       │   ├── chunk_00001.m4s
│       │   ├── chunk_00002.m4s
│       │   └── chunk_00003.m4s
│       └── <video-id-2>/
│           ├── init.mp4
│           ├── chunk_00001.m4s
│           └── chunk_00002.m4s
│
└── README.md
```

The spelling used by the application should be `store`, `process`, and
`category`. Linux paths are case-sensitive.

### Storage rules

-   `store/<category-slug>/` contains original uploaded files.
-   `store/process/<video-id>/` contains generated playback files for
    one video.
-   Use a UUID video ID for the processed directory, not the original
    filename.
-   Generate a unique safe filename for each upload. Do not trust a
    user-supplied filename as a filesystem path.
-   Do not expose absolute filesystem paths in API responses.
-   Do not configure `store/` as a public static directory. Serve media
    through the controlled streaming flow.
-   Configure the store root with an environment variable so local
    development and production can use different disks.

Example:

``` env
VIDEO_STORAGE_ROOT=../store
```

The path above is interpreted relative to the backend application's
working directory. Alternatively, set an absolute path in deployment.

------------------------------------------------------------------------

## 4. Application modules

This is a **modular monolith**: modules have clear responsibilities but
run in one NestJS application process.

  -----------------------------------------------------------------------
  Module                              Main responsibility
  ----------------------------------- -----------------------------------
  `VideosModule`                      Upload, list, category filtering,
                                      video details

  `ProcessingModule`                  Probe source media, run FFmpeg,
                                      create fragments, update processing
                                      state

  `KafkaModule`                       Kafka producer and consumer
                                      lifecycle

  `StreamingModule`                   Playback sessions, WebSocket
                                      gateway, fragment delivery

  `DatabaseModule`                    Prisma client and PostgreSQL
                                      connection

  `HealthModule`                      Health checks for app, database,
                                      and Kafka
  -----------------------------------------------------------------------

Suggested dependency direction:

``` mermaid
flowchart TD
    Videos[VideosModule] --> Database[DatabaseModule]
    Videos --> Processing[ProcessingModule]
    Processing --> Database
    Processing --> Kafka[KafkaModule]
    Streaming[StreamingModule] --> Database
    Streaming --> Kafka
    Kafka --> Database
```

Avoid circular module dependencies. For example, `VideosModule` can call
an exported processing service; the processing module should not need to
import the videos module just to update a database row.

------------------------------------------------------------------------

## 5. Database design

The database stores information about categories, videos, generated
fragments, and playback sessions. The actual media bytes remain in
`store/`.

### Entity relationship diagram

``` mermaid
erDiagram
    Category ||--o{ Video : contains
    Video ||--o{ VideoChunk : generates
    Video ||--o{ PlaybackSession : plays

    Category {
        string id PK
        string name
        string slug UK
        datetime createdAt
        datetime updatedAt
    }

    Video {
        string id PK
        string categoryId FK
        string title
        string originalName
        string storedFileName
        string storagePath
        string mimeType
        bigint sizeBytes
        string status
        int durationMs
        string codec
        string errorMessage
        datetime createdAt
        datetime updatedAt
    }

    VideoChunk {
        string id PK
        string videoId FK
        int sequence
        string type
        string fileName
        string relativePath
        string mimeType
        bigint sizeBytes
        datetime createdAt
    }

    PlaybackSession {
        string id PK
        string videoId FK
        string status
        datetime startedAt
        datetime endedAt
        datetime createdAt
    }
```

### Table explanations

#### `Category`

Represents a video category such as `category1`, `category2`, or
`cartoons`.

-   `id`: primary key.
-   `name`: display name.
-   `slug`: safe, unique folder name used under `store/`.
-   timestamps: audit information.

A category should be created in the database before an upload is
accepted. The application should use the category's stored slug when
constructing the folder path.

#### `Video`

One row represents one uploaded source video.

-   `storagePath` points to the original file relative to the configured
    store root.
-   `sizeBytes` is the source file size.
-   `status` tracks processing.
-   `durationMs` and `codec` are populated from FFprobe.
-   `errorMessage` records a safe processing failure reason.

Recommended statuses:

``` text
UPLOADED
QUEUED
PROCESSING
READY
FAILED
```

#### `VideoChunk`

One row represents one generated file.

-   Sequence `0` is the initialization segment (`init.mp4`).
-   Sequences `1..N` are media fragments (`chunk_00001.m4s`, etc.).
-   `type` is `INIT` or `MEDIA`.
-   `relativePath` points to the generated file relative to the store
    root.
-   `sizeBytes` is the size of that fragment.

The unique constraint `(videoId, sequence)` prevents duplicate sequence
numbers for one video.

#### `PlaybackSession`

One row represents a viewer playback session.

-   A video can have many playback sessions.
-   The session ID is used to route Kafka fragments to the right
    WebSocket room.
-   A session can be `ACTIVE`, `ENDED`, or `FAILED`.

For a first local prototype, playback sessions can be held in memory.
Persisting them is useful for observability, but a database row does not
itself guarantee that a WebSocket connection is still alive.

### Example Prisma schema

This is a starting schema, not a complete authorization or multi-tenant
model. Adjust field names to match your project.

``` prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

enum VideoStatus {
  UPLOADED
  QUEUED
  PROCESSING
  READY
  FAILED
}

enum ChunkType {
  INIT
  MEDIA
}

enum PlaybackStatus {
  ACTIVE
  ENDED
  FAILED
}

model Category {
  id        String   @id @default(uuid())
  name      String
  slug      String   @unique
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
  videos    Video[]

  @@map("categories")
}

model Video {
  id             String      @id @default(uuid())
  categoryId     String
  title          String
  originalName   String
  storedFileName String
  storagePath    String
  mimeType       String
  sizeBytes      BigInt
  status         VideoStatus @default(UPLOADED)
  durationMs     Int?
  codec          String?
  errorMessage   String?
  createdAt      DateTime    @default(now())
  updatedAt      DateTime    @updatedAt

  category       Category         @relation(fields: [categoryId], references: [id])
  chunks         VideoChunk[]
  sessions       PlaybackSession[]

  @@index([categoryId, createdAt])
  @@index([status])
  @@map("videos")
}

model VideoChunk {
  id           String    @id @default(uuid())
  videoId      String
  sequence     Int
  type         ChunkType
  fileName     String
  relativePath String
  mimeType     String
  sizeBytes    BigInt
  createdAt    DateTime  @default(now())

  video        Video     @relation(fields: [videoId], references: [id], onDelete: Cascade)

  @@unique([videoId, sequence])
  @@index([videoId, type])
  @@map("video_chunks")
}

model PlaybackSession {
  id        String         @id @default(uuid())
  videoId   String
  status    PlaybackStatus @default(ACTIVE)
  startedAt DateTime       @default(now())
  endedAt   DateTime?
  createdAt DateTime       @default(now())

  video     Video          @relation(fields: [videoId], references: [id], onDelete: Cascade)

  @@index([videoId, status])
  @@map("playback_sessions")
}
```

Create the migration:

``` bash
npx prisma migrate dev --name init_video_platform
npx prisma generate
```

Use `BigInt` for file sizes in PostgreSQL. Convert BigInt values to
strings in JSON responses because standard `JSON.stringify` cannot
serialize JavaScript `bigint` values directly.

------------------------------------------------------------------------

## 6. Upload and processing lifecycle

### Upload flow

``` mermaid
sequenceDiagram
    participant Client
    participant API as NestJS Videos API
    participant Disk as store/category/
    participant DB as PostgreSQL
    participant Worker as Processing Service
    participant FFmpeg

    Client->>API: POST /api/videos (multipart file)
    API->>API: Validate file, category and limits
    API->>Disk: Save original with generated filename
    API->>DB: Create Video (UPLOADED)
    API->>DB: Set status QUEUED
    API-->>Client: 202 Accepted + videoId
    Worker->>DB: Set status PROCESSING
    Worker->>FFmpeg: Probe and transcode source
    FFmpeg->>Disk: Write init.mp4 and .m4s fragments
    Worker->>DB: Insert VideoChunk rows
    Worker->>DB: Set status READY
```

Recommended behavior:

1.  Validate the category ID or slug against PostgreSQL.
2.  Validate the upload size and allowed media type.
3.  Store the source file with a generated UUID filename.
4.  Create the `Video` row.
5.  Mark it `QUEUED`.
6.  Return HTTP `202 Accepted` with the video ID.
7.  Process it asynchronously.
8.  Save chunk metadata and mark it `READY` only after all required
    files are valid.

For the first learning version, processing can be awaited inside the
upload request. That is simpler, but long videos can exceed HTTP
proxy/request timeouts. The asynchronous `202` workflow is the
recommended design.

### Failure handling

-   If the upload fails before the database row is created, remove the
    incomplete temporary file.
-   If the database insert fails after the original file was moved,
    remove the orphan file or run a cleanup task.
-   If FFmpeg fails, retain the original upload, mark the video
    `FAILED`, and save a safe error message.
-   Write generated fragments to a temporary processing directory first.
    Once generation and validation succeed, promote the directory or
    mark the output complete.
-   Do not mark a video `READY` until the init segment and at least one
    valid media fragment exist and the database metadata is saved.

------------------------------------------------------------------------

## 7. FFmpeg without a system-wide installation

You can package an FFmpeg binary with the Node.js application using npm.
This avoids requiring an administrator to install FFmpeg with `apt`, but
it is still a native executable---not a pure JavaScript implementation.

One possible package setup:

``` bash
cd backend-application

npm install ffmpeg-static ffprobe-static
```

`ffmpeg-static` provides the FFmpeg binary path. `ffprobe-static`
provides the FFprobe binary path. Check package support for your
deployment operating system and CPU architecture, and verify that the
binary includes the codecs and muxers your application needs.

Example service using Node's `spawn`:

``` typescript
import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { spawn } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';
import ffprobe from 'ffprobe-static';

@Injectable()
export class MediaBinaryService {
  get ffmpegBinary(): string {
    if (!ffmpegPath) {
      throw new InternalServerErrorException('FFmpeg binary is unavailable');
    }
    return ffmpegPath;
  }

  get ffprobeBinary(): string {
    return ffprobe.path;
  }

  runFfmpeg(args: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.ffmpegBinary, args, {
        stdio: ['ignore', 'ignore', 'pipe'],
      });

      let stderr = '';

      child.stderr.on('data', (data: Buffer) => {
        // Keep logs bounded in a production implementation.
        stderr += data.toString();
        if (stderr.length > 20_000) {
          stderr = stderr.slice(-20_000);
        }
      });

      child.on('error', reject);

      child.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`FFmpeg exited with code ${code}: ${stderr}`));
        }
      });
    });
  }
}
```

Do not concatenate user input into a shell command. Pass arguments as an
array to `spawn`, as shown above.

### Inspect the source video

Run FFprobe from NestJS before transcoding. Record duration, video
codec, dimensions, frame rate, and audio presence. Validate that the
uploaded file actually contains a supported video stream; a `.mp4`
filename or client-provided MIME type is not proof.

Example FFprobe arguments:

``` typescript
const args = [
  '-v', 'error',
  '-show_format',
  '-show_streams',
  '-of', 'json',
  sourcePath,
];
```

Use `spawn(ffprobePath, args)` and parse stdout as JSON.

### Generate fragmented MP4 files

A starter command for a broadly compatible H.264/AAC output:

``` bash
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

In this design, the DASH muxer is used to create an initialization
segment and media fragments. The `.mpd` file is not a playback API and
the browser does not fetch it. The backend reads the generated
`init.mp4` and `.m4s` files from disk.

**Important encoding notes:**

-   A two-second segment duration is a target, not a guarantee of exact
    fragment duration.
-   Fragment boundaries depend on keyframes. For predictable
    segmentation, configure a suitable GOP/keyframe interval based on
    the actual frame rate and encoding strategy.
-   Do not assume every source video is 24 fps. Probe the source or
    normalize output to a chosen frame rate.
-   Audio and video need compatible timestamps and fragment sequencing.
    Test with real source files containing audio and files without
    audio.
-   The browser's MSE MIME/codec string must match the actual encoded
    output. Do not hardcode a codec string without checking the
    generated media.

------------------------------------------------------------------------

## 8. Kafka design: transport the actual video fragments

Kafka carries the bytes of each generated fragment. Do not Base64-encode
the fragment: Base64 increases payload size and adds unnecessary
CPU/memory work.

### Suggested topics

  -----------------------------------------------------------------------
  Topic                               Purpose
  ----------------------------------- -----------------------------------
  `video.processing.requested`        Optional processing-job event

  `video.processing.completed`        Processing completion event

  `video.stream.fragments`            Binary init/media fragments for
                                      playback

  `video.playback.events`             Optional start, stop, and playback
                                      telemetry events
  -----------------------------------------------------------------------

For a first version, the only essential streaming topic is
`video.stream.fragments`. Processing can initially be invoked directly
by the NestJS service. Add a processing-request topic when you introduce
a background worker or queue.

### Fragment message contract

Kafka message key:

``` text
<playbackSessionId>
```

Kafka message value:

``` text
Raw binary bytes of init.mp4 or one .m4s fragment
```

Kafka headers:

  Header                Example               Meaning
  --------------------- --------------------- -----------------------------
  `messageType`         `INIT` or `MEDIA`     Fragment type
  `videoId`             UUID                  Source video
  `playbackSessionId`   UUID                  Viewer playback session
  `sequence`            `0`, `1`, `2`         Ordering within the session
  `mimeType`            `video/mp4`           Media container MIME
  `codec`               Actual codec string   Encoded media codec
  `contentLength`       `123456`              Payload length in bytes

Example using KafkaJS-style producer code:

``` typescript
await producer.send({
  topic: 'video.stream.fragments',
  messages: [
    {
      key: playbackSessionId,
      value: fragmentBuffer,
      headers: {
        messageType: Buffer.from('MEDIA'),
        videoId: Buffer.from(videoId),
        playbackSessionId: Buffer.from(playbackSessionId),
        sequence: Buffer.from(String(sequence)),
        mimeType: Buffer.from('video/mp4'),
      },
    },
  ],
});
```

The initialization segment is sent first with `messageType=INIT` and
`sequence=0`. Media fragments follow with increasing sequence values.

### Kafka configuration and limitations

Video fragments can be much larger than ordinary event messages.
Configure and test all relevant limits together:

-   Broker/topic maximum message size.
-   Producer request/message limits.
-   Consumer fetch limits.
-   NestJS process memory and KafkaJS buffering.
-   WebSocket payload limits and reverse-proxy limits.

Set conservative fragment sizes and measure actual payloads. Do not
blindly raise all limits to huge values: large messages can increase
memory pressure, latency, and broker replication costs.

Kafka consumer groups distribute partitions among consumers; they do
**not** broadcast every record to every application instance. A single
NestJS instance is sufficient for a local prototype. For multiple NestJS
instances, design partitioning and WebSocket session ownership
deliberately so the instance holding a viewer's socket can receive that
viewer's fragments.

------------------------------------------------------------------------

## 9. WebSocket delivery design

Use a playback session ID to isolate each viewer's stream.

### Connection sequence

1.  Browser calls the playback API to create a session.
2.  API verifies the video is `READY` and creates a session ID.
3.  Browser connects to WebSocket and joins the room for that session.
4.  Backend reads the init segment and media fragments in order.
5.  Backend publishes each fragment to Kafka with the session ID as the
    key.
6.  Kafka consumer receives each fragment.
7.  WebSocket gateway emits the binary fragment to that session's room.
8.  Browser appends the fragment to MSE.

### Example event contract

Client to server:

  Event               Payload           Purpose
  ------------------- ----------------- -----------------------
  `playback:join`     `{ sessionId }`   Join the session room
  `playback:pause`    `{ sessionId }`   Pause delivery
  `playback:resume`   `{ sessionId }`   Resume delivery
  `playback:stop`     `{ sessionId }`   End the session

Server to client:

  Event               Payload                            Purpose
  ------------------- ---------------------------------- ------------------
  `stream:init`       Binary init segment + metadata     Initialize MSE
  `stream:fragment`   Binary media fragment + sequence   Append media
  `stream:ended`      `{ sessionId }`                    End of stream
  `stream:error`      `{ code, message }`                Playback failure

Socket.IO supports binary payloads such as Node.js `Buffer` values. Send
a structured event with the buffer as a binary field or attachment; do
not convert it to Base64.

### Critical room-join ordering

Do not publish the first fragment before the browser has joined its
session room. Otherwise, the init segment may be emitted before the
client is listening.

A reliable first-version sequence is:

-   Create the session over HTTP.
-   Connect the socket and join the session room.
-   Client acknowledges successful room join.
-   Backend starts fragment delivery.

### Backpressure

The browser may receive fragments faster than it can append or decode
them. The server should not send an unlimited stream into a slow client.

For a robust implementation, add:

-   A bounded queue per playback session.
-   Client acknowledgements after append completion, or a window/credit
    protocol.
-   A maximum number of in-flight fragments.
-   Pause/resume handling.
-   Session cleanup on disconnect or timeout.

------------------------------------------------------------------------

## 10. Browser playback: Media Source Extensions (MSE)

The browser does not play `.m4s` fragments directly as independent video
files. It uses the Media Source Extensions API:

1.  Create a `MediaSource`.
2.  Assign its object URL to a `<video>` element.
3.  Wait for `sourceopen`.
4.  Create a `SourceBuffer` using the correct MIME and codec string.
5.  Append `init.mp4`.
6.  Append media fragments in sequence, waiting until the previous
    append has completed.
7.  Call `endOfStream()` after the server signals completion and the
    append queue is empty.

Conceptual browser example:

``` javascript
const mediaSource = new MediaSource();
videoElement.src = URL.createObjectURL(mediaSource);

mediaSource.addEventListener('sourceopen', () => {
  const mimeCodec = 'video/mp4; codecs="avc1.64001f, mp4a.40.2"';

  if (!MediaSource.isTypeSupported(mimeCodec)) {
    throw new Error('This browser does not support the requested codec');
  }

  const sourceBuffer = mediaSource.addSourceBuffer(mimeCodec);

  // Append the init segment first.
  // Then append each media fragment in sequence.
  // Queue appends and wait for sourceBuffer's updateend event.
});
```

The codec string above is only an illustration. Derive the real codec
string from the media you generate and check browser support.

### SourceBuffer rules

-   Never call `appendBuffer()` while `sourceBuffer.updating` is true.
-   Queue fragments and append the next one after `updateend`.
-   Append the initialization segment before media fragments.
-   Preserve sequence order.
-   Handle `error`, `abort`, socket disconnect, and end-of-stream cases.
-   Bound the client queue so a slow viewer does not consume unlimited
    memory.

### Seeking

Seeking is not automatically supported just because fragments are sent
over WebSocket. To support seeking, the backend needs to select the
appropriate fragment range and send a valid initialization segment
followed by the required fragments. Store timing/index metadata for
fragments if accurate time-based seeking is required.

------------------------------------------------------------------------

## 11. HTTP API design

Suggested REST endpoints:

  ------------------------------------------------------------------------------------------
  Method                  Endpoint                                   Purpose
  ----------------------- ------------------------------------------ -----------------------
  `POST`                  `/api/categories`                          Create a category

  `GET`                   `/api/categories`                          List categories

  `POST`                  `/api/videos`                              Upload a video into a
                                                                     category

  `GET`                   `/api/videos`                              List videos, optionally
                                                                     filter by category

  `GET`                   `/api/videos/:videoId`                     Get video metadata and
                                                                     status

  `GET`                   `/api/videos/:videoId/chunks`              Get fragment metadata,
                                                                     not media bytes

  `POST`                  `/api/videos/:videoId/playback-sessions`   Create a playback
                                                                     session

  `DELETE`                `/api/playback-sessions/:sessionId`        Stop/end a playback
                                                                     session
  ------------------------------------------------------------------------------------------

### Upload request

`POST /api/videos`

Content type: `multipart/form-data`

Fields:

-   `file`: source video file.
-   `title`: display title.
-   `categoryId`: existing category ID.

Example successful asynchronous response:

``` json
{
  "videoId": "video-uuid",
  "status": "QUEUED",
  "message": "Video uploaded. Processing has been queued."
}
```

Return `202 Accepted` when processing is asynchronous.

### Video detail response

``` json
{
  "id": "video-uuid",
  "title": "Example video",
  "category": {
    "id": "category-uuid",
    "name": "Category 1",
    "slug": "category1"
  },
  "status": "READY",
  "durationMs": 125000,
  "mimeType": "video/mp4",
  "createdAt": "2026-01-01T10:00:00.000Z"
}
```

### Create playback session response

``` json
{
  "sessionId": "playback-session-uuid",
  "videoId": "video-uuid",
  "status": "ACTIVE",
  "webSocketEvent": "playback:join"
}
```

Do not return the physical path to the source file or processed
directory.

------------------------------------------------------------------------

## 12. Environment configuration

Example `.env` for local development:

``` env
NODE_ENV=development
PORT=3000

DATABASE_URL="postgresql://postgres:password@localhost:5432/video_platform?schema=public"

VIDEO_STORAGE_ROOT="../store"
MAX_VIDEO_SIZE_MB=500

KAFKA_BROKERS="localhost:9092"
KAFKA_CLIENT_ID="video-backend"
KAFKA_STREAM_TOPIC="video.stream.fragments"
```

Use a local PostgreSQL and Kafka installation or Docker Compose. Do not
commit `.env` or production credentials.

### Suggested Docker Compose for infrastructure

This example is a local development starting point. Confirm the Kafka
image's current configuration requirements and use persistent volumes
for data you need to keep.

``` yaml
services:
  postgres:
    image: postgres:16
    container_name: video-postgres
    environment:
      POSTGRES_USER: postgres
      POSTGRES_PASSWORD: password
      POSTGRES_DB: video_platform
    ports:
      - "5432:5432"
    volumes:
      - postgres_data:/var/lib/postgresql/data

  kafka:
    image: apache/kafka:latest
    container_name: video-kafka
    ports:
      - "9092:9092"

volumes:
  postgres_data:
```

For a reliable local Kafka setup, configure a single-node KRaft broker
with explicit advertised listeners and persistent storage according to
the chosen Kafka image's documentation. The minimal service above may
need additional environment configuration before clients on the host can
connect.

------------------------------------------------------------------------

## 13. Install and run the NestJS application

``` bash
cd backend-application

npm install
npm install @nestjs/platform-socket.io @nestjs/websockets
npm install kafkajs
npm install @prisma/client
npm install ffmpeg-static ffprobe-static
npm install -D prisma

npx prisma generate
npx prisma migrate dev

npm run start:dev
```

Install and configure PostgreSQL and Kafka before starting the backend.
The npm FFmpeg packages provide platform-specific binaries; verify they
are available after installation:

``` bash
node -e "console.log(require('ffmpeg-static'))"
node -e "console.log(require('ffprobe-static').path)"
```

If your project uses TypeScript ESM or a different module configuration,
use the import style compatible with that configuration.

------------------------------------------------------------------------

## 14. Processing strategy: generate all fragments first

For the first working version, use this straightforward flow:

1.  Upload the source video.
2.  Save it under `store/<category>/`.
3.  Run FFprobe.
4.  Run FFmpeg to generate `init.mp4` and all media fragments.
5.  Save each fragment's metadata in PostgreSQL.
6.  Mark the video `READY`.
7.  When a viewer starts playback, read the generated files in sequence.
8.  Publish each file's bytes to Kafka.
9.  Deliver the Kafka messages through WebSocket.

This approach is easier to debug and supports replay because the
fragments already exist on disk.

### Later improvement: process and publish incrementally

A later version can publish each complete fragment as soon as FFmpeg
generates it. This reduces the delay before playback begins, but
requires careful coordination of FFmpeg output, fragment completion,
Kafka publishing, and processing state.

Do not treat arbitrary chunks of FFmpeg stdout as valid media fragments.
A process stdout `data` event is just an arbitrary byte block and may
split an MP4 box or contain parts of multiple boxes. Publish only
complete, valid media fragments.

------------------------------------------------------------------------

## 15. Security and reliability checklist

-   Validate category IDs against the database.
-   Use category slugs generated and stored by the application.
-   Generate filenames; never trust path components from user input.
-   Resolve paths and verify they remain inside the configured storage
    root.
-   Enforce upload size limits and allowed formats.
-   Use FFprobe to inspect actual media streams.
-   Restrict FFmpeg execution time, memory, and concurrent jobs.
-   Never pass user input through a shell command.
-   Require authentication/authorization for uploads and playback.
-   Check that the user is allowed to view the requested video.
-   Do not expose storage paths or filesystem listings.
-   Keep Kafka messages binary; do not Base64-encode media.
-   Add bounded queues and backpressure for WebSocket viewers.
-   Clean up inactive playback sessions.
-   Retain source videos when processing fails so they can be retried.
-   Add cleanup policies for failed temporary outputs and deleted
    videos.
-   Monitor disk usage, processing failures, Kafka lag, and active
    sessions.
-   Use TLS and secure credentials outside local development.

------------------------------------------------------------------------

## 16. Testing plan

### Upload and storage

-   Upload a valid MP4 to each category.
-   Confirm the original file appears under the correct category
    directory.
-   Confirm the database row references the correct relative path.
-   Try an unsupported file, an oversized file, and an unknown category.
-   Try filenames containing path traversal characters.

### FFmpeg processing

-   Process a video with audio and a video without audio.
-   Process different frame rates and resolutions.
-   Confirm `init.mp4` and at least one `.m4s` fragment exist.
-   Confirm FFprobe metadata is stored.
-   Simulate an FFmpeg failure and confirm status becomes `FAILED`.

### Kafka

-   Confirm init and media messages contain binary payloads.
-   Confirm the session ID and sequence headers are present.
-   Confirm fragments arrive in order.
-   Test a fragment larger than the default broker message limit in a
    controlled environment.

### WebSocket and browser

-   Join the room before publishing the first fragment.
-   Confirm the init segment arrives before media fragments.
-   Confirm a single viewer can play the video.
-   Test two viewers with separate session IDs.
-   Test disconnect, stop, pause/resume, and slow-client behavior.
-   Verify the browser supports the actual codec/MSE MIME type.

------------------------------------------------------------------------

## 17. Recommended implementation milestones

Build and test one layer at a time:

1.  **Foundation:** NestJS app, PostgreSQL, Prisma, Category and Video
    tables.
2.  **Storage:** category creation and upload API; save original files
    under `store/<category>/`.
3.  **Media inspection:** FFprobe integration and metadata validation.
4.  **Processing:** FFmpeg npm binary integration; generate init and
    media fragments under `store/process/<videoId>/`.
5.  **Processing records:** save fragment metadata and update video
    status.
6.  **Kafka producer:** publish one init segment and then media
    fragments as binary messages.
7.  **Kafka consumer:** consume fragment messages and inspect
    session/sequence headers.
8.  **WebSocket:** create playback sessions, join rooms, and deliver
    binary fragments.
9.  **Browser player:** MSE initialization, ordered append queue, and
    playback.
10. **Reliability:** backpressure, retry, cleanup, authorization,
    monitoring, and seeking.

Do not implement upload, FFmpeg, Kafka, WebSocket, and browser playback
all at once. Verify each milestone independently before moving to the
next.

------------------------------------------------------------------------

## 18. Key architecture decisions and trade-offs

  ----------------------------------------------------------------------------
  Decision                First implementation         Later production
                                                       improvement
  ----------------------- ---------------------------- -----------------------
  Application shape       One NestJS modular monolith  Separate workers only
                                                       if scale requires them

  Original media          Local `store/` directory     Shared object storage
                                                       or mounted durable
                                                       volume

  Processed media         Local files under            Object storage/CDN or
                          `store/process/<videoId>/`   shared media storage

  FFmpeg                  npm-provided binary +        Pinned container image
                          `spawn`                      with known codecs

  Processing              Background job in same app   Dedicated worker
                                                       process / durable job
                                                       queue

  Kafka payload           Binary fragment in message   Evaluate object-storage
                          value                        references for very
                                                       large media

  Viewer delivery         WebSocket session room       Distributed session
                                                       routing and dedicated
                                                       streaming tier

  Playback                MSE + fragmented MP4         Adaptive bitrate and
                                                       multi-rendition support
                                                       if needed

  Seeking                 Read stored fragments by     Time-to-fragment index
                          sequence                     and keyframe-aware
                                                       seeking
  ----------------------------------------------------------------------------

### Important production note about Kafka

Kafka is optimized for event streaming, not as a permanent video origin
or CDN. Sending every media byte through Kafka can create substantial
broker storage, replication, network, and memory costs. This is a valid
learning architecture and can work for controlled workloads, but
benchmark it with realistic video sizes and viewer counts. Keep the
durable media fragments on disk or object storage, and consider sending
fragment references through Kafka if the binary-through-Kafka design
becomes too expensive.

------------------------------------------------------------------------

## 19. Final system summary

``` text
UPLOAD
Browser
  -> NestJS Upload API
  -> store/<category>/<generated-file>.mp4
  -> PostgreSQL Video row

PROCESS
Video Processing Service
  -> FFprobe validates and inspects source
  -> FFmpeg creates fragmented MP4
  -> store/process/<videoId>/init.mp4
  -> store/process/<videoId>/chunk_00001.m4s
  -> store/process/<videoId>/chunk_00002.m4s
  -> PostgreSQL VideoChunk rows
  -> Video status READY

PLAYBACK
Browser
  -> HTTP create playback session
  -> WebSocket joins session room
  -> NestJS reads generated fragment files
  -> Kafka transports binary init/media fragments
  -> Kafka consumer
  -> WebSocket Gateway
  -> Browser MSE SourceBuffer
  -> HTML video playback
```

**Core rule:** PostgreSQL stores metadata, `store/` holds durable media
files, FFmpeg generates the fragments, Kafka transports their binary
bytes, and WebSocket delivers them to the correct viewer.

For the complete implementation and code, read [`docs/WEBSOCKET.md`](docs/WEBSOCKET.md), [`docs/KAFKA.md`](docs/KAFKA.md), [`docs/FFMPEG.md`](docs/FFMPEG.md).
