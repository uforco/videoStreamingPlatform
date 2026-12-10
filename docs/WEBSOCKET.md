# WebSocket in the Video Streaming Platform

## 1. Purpose: why WebSocket is used

This platform needs to deliver a continuous sequence of video data to a browser while playback is active. A normal HTTP request/response is useful for requesting metadata or starting a playback session, but it is not the best interface for continuously pushing many ordered media fragments from the server to an already-connected viewer.

WebSocket provides a persistent, bidirectional connection:

- The browser opens one connection to the NestJS streaming gateway.
- The browser can send commands such as `playback:join`, `playback:leave`, `playback:pause`, or `playback:resume`.
- NestJS can push fragment data to the browser whenever the backend receives it from Kafka.
- The connection remains open, so the browser does not need to poll an HTTP endpoint for every fragment.
- WebSocket supports binary data, so video fragments can be sent as binary attachments instead of Base64 strings.

WebSocket is the delivery channel between the NestJS application and the browser. It does not replace FFmpeg, Kafka, PostgreSQL, or file storage.

## 2. What connects to what?

The browser does not connect to Kafka. A Kafka broker is an infrastructure service, not a browser-facing streaming server.

| Component | Connects to | Responsibility |
|---|---|---|
| FFmpeg processing worker | Local/object storage; optionally Kafka producer | Creates initialization and media fragment files |
| NestJS playback service | PostgreSQL and storage | Authorizes playback and finds fragment files |
| NestJS Kafka producer | Kafka broker | Publishes completed fragment bytes |
| Kafka broker | Kafka producers and consumers | Stores/transports records according to topic and partition configuration |
| NestJS Kafka consumer | Kafka broker | Reads fragment records |
| NestJS WebSocket gateway | Browser WebSocket/Socket.IO clients | Sends fragments to the correct playback session |
| Browser | NestJS WebSocket gateway | Receives binary fragments and appends them through MSE |

The key bridge is:

```text
Kafka broker
    |
    | Kafka protocol
    v
NestJS Kafka consumer
    |
    | in-process method call
    v
NestJS WebSocket gateway
    |
    | WebSocket / Socket.IO binary event
    v
Browser
```

Kafka and WebSocket are different protocols with different jobs. The Kafka consumer receives a Kafka record; it then calls a method on the WebSocket gateway. The gateway emits the bytes to the socket room for that viewer.

## 3. Full playback data flow

Assume the generated media directory is:

```text
store/
└── process/
    └── <videoId>/
        ├── init.mp4
        ├── chunk_00001.m4s
        ├── chunk_00002.m4s
        └── chunk_00003.m4s
```

A typical playback sequence is:

1. Browser calls an HTTP endpoint such as `POST /playback/:videoId/sessions`.
2. NestJS authenticates the user, checks permission to watch the video, creates a unique playback session, and returns a `playbackSessionId` plus the WebSocket connection details.
3. Browser connects to the `/stream` Socket.IO namespace and sends `playback:join` with the session ID and an access token (or uses an authenticated handshake).
4. NestJS verifies that the authenticated user owns or is allowed to use that playback session, then joins the socket to `playback:<sessionId>`.
5. Gateway acknowledges `playback:joined`.
6. Browser sends or triggers `playback:start`. Only after the join acknowledgement should the backend start publishing the initialization segment.
7. NestJS playback service reads `init.mp4`, then each `.m4s` fragment in sequence.
8. Kafka producer publishes each complete file as a binary `Buffer`, with metadata in Kafka headers.
9. Kafka consumer reads each record and extracts its session ID, video ID, type, sequence, MIME type, and binary value.
10. Consumer calls `StreamingGateway.sendFragment(...)`.
11. Gateway emits a `stream:fragment` event to `playback:<sessionId>`.
12. Browser receives the binary payload. It appends `init.mp4` first, then appends media fragments in sequence through a `SourceBuffer`.
13. The HTML video element plays the media appended to its `MediaSource`.

## 4. Why not connect the browser directly to Kafka?

Do not expose Kafka brokers to public browsers.

Reasons:

- Kafka is designed for service-to-service event streaming, not browser playback sessions.
- Broker credentials and network access should remain private.
- Kafka clients need topic/partition/offset semantics that the browser does not need.
- A browser needs session authorization, playback controls, and a media append pipeline.
- Kafka consumer groups distribute partitions among consumers; they are not a per-viewer broadcast mechanism.
- A backend gateway can validate access, isolate sessions, rate-limit clients, and handle disconnects.

The backend therefore consumes from Kafka and forwards only the appropriate records to the appropriate WebSocket room.

## 5. Install dependencies

For NestJS with Socket.IO and KafkaJS:

```bash
npm install @nestjs/websockets @nestjs/platform-socket.io socket.io kafkajs
```

For a browser application:

```bash
npm install socket.io-client
```

These packages are clients/framework integrations. They do not start the Kafka broker. Start Kafka separately, for example with your local Docker Compose environment.

## 6. Suggested NestJS folder structure

```text
src/
├── app.module.ts
├── kafka/
│   ├── kafka.module.ts
│   ├── kafka-client.ts
│   ├── kafka-producer.service.ts
│   └── kafka-consumer.service.ts
└── streaming/
    ├── streaming.module.ts
    ├── streaming.gateway.ts
    ├── playback.controller.ts
    ├── playback.service.ts
    └── playback-session.service.ts
```

Keep playback orchestration separate from the low-level Kafka client and WebSocket gateway. Avoid circular module imports. One practical option is to have a `StreamingModule` provide the gateway and a `KafkaModule` provide the producer/consumer, with the consumer receiving a narrow delivery interface or being wired in a higher-level module.

## 7. Create the WebSocket gateway

The following is a teaching example. In production, replace the simplified authorization placeholder with a real JWT/session lookup and validate the session against PostgreSQL.

`src/streaming/streaming.gateway.ts`:

```typescript
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Injectable, Logger } from '@nestjs/common';
import { Server, Socket } from 'socket.io';

type JoinPlaybackDto = {
  playbackSessionId: string;
};

type FragmentPayload = {
  playbackSessionId: string;
  videoId: string;
  type: 'INIT' | 'MEDIA';
  sequence: number;
  mimeType: string;
  codec: string;
  data: Buffer;
};

@WebSocketGateway({
  namespace: '/stream',
  cors: {
    origin: process.env.WEB_APP_ORIGIN?.split(',') ?? [],
    credentials: true,
  },
  transports: ['websocket'],
})
@Injectable()
export class StreamingGateway
  implements OnGatewayConnection, OnGatewayDisconnect
{
  private readonly logger = new Logger(StreamingGateway.name);

  @WebSocketServer()
  server!: Server;

  handleConnection(client: Socket) {
    this.logger.log(`Socket connected: ${client.id}`);
  }

  handleDisconnect(client: Socket) {
    this.logger.log(`Socket disconnected: ${client.id}`);
  }

  private roomName(sessionId: string) {
    return `playback:${sessionId}`;
  }

  @SubscribeMessage('playback:join')
  async joinPlayback(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: JoinPlaybackDto,
  ) {
    const sessionId = body?.playbackSessionId;

    if (!sessionId || typeof sessionId !== 'string') {
      return { event: 'playback:error', data: { message: 'Invalid session ID' } };
    }

    // IMPORTANT: authenticate the socket and authorize this exact session.
    // Example: await this.sessionService.assertCanJoin(client.data.user.id, sessionId);

    await client.join(this.roomName(sessionId));

    // Socket.IO sends this acknowledgement to the requesting client.
    return {
      event: 'playback:joined',
      data: { playbackSessionId: sessionId },
    };
  }

  @SubscribeMessage('playback:leave')
  async leavePlayback(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: JoinPlaybackDto,
  ) {
    if (body?.playbackSessionId) {
      await client.leave(this.roomName(body.playbackSessionId));
    }

    return { event: 'playback:left', data: { ok: true } };
  }

  sendFragment(fragment: FragmentPayload) {
    const room = this.roomName(fragment.playbackSessionId);

    // Socket.IO can transmit Buffer as a binary attachment.
    // Do not convert fragment.data to Base64.
    this.server.to(room).emit('stream:fragment', {
      videoId: fragment.videoId,
      type: fragment.type,
      sequence: fragment.sequence,
      mimeType: fragment.mimeType,
      codec: fragment.codec,
      data: fragment.data,
    });
  }

  sendPlaybackError(playbackSessionId: string, message: string) {
    this.server
      .to(this.roomName(playbackSessionId))
      .emit('stream:error', { message });
  }

  sendPlaybackEnded(playbackSessionId: string) {
    this.server
      .to(this.roomName(playbackSessionId))
      .emit('stream:ended');
  }
}
```

### Gateway notes

- The browser receives an event only if it is in the matching playback room.
- Never trust a session ID just because the client supplied it. Authenticate the socket and verify the user can access the session.
- In a real implementation, use a DTO validation pipe and strict schema validation.
- Do not let any user join another user's playback room.
- The sample `cors.origin` should be configured with the exact frontend origin(s), not `*` with credentials.
- Socket.IO is a WebSocket-based library with its own protocol. If you choose native WebSocket instead, use NestJS `WsAdapter` and a matching browser `WebSocket` client. Do not mix a Socket.IO client with a raw WebSocket server.

## 8. Kafka consumer forwards records to the gateway

The Kafka consumer connects to the broker. It does not connect to the browser. Once a record arrives, it calls the gateway in the same NestJS process.

`src/kafka/kafka-consumer.service.ts`:

```typescript
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Kafka, EachMessagePayload, Consumer } from 'kafkajs';
import { StreamingGateway } from '../streaming/streaming.gateway';

function headerString(
  value: Buffer | string | undefined,
): string | undefined {
  if (value === undefined) return undefined;
  return Buffer.isBuffer(value) ? value.toString('utf8') : value;
}

@Injectable()
export class KafkaConsumerService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(KafkaConsumerService.name);
  private consumer!: Consumer;

  constructor(
    private readonly gateway: StreamingGateway,
    private readonly kafka: Kafka,
  ) {}

  async onModuleInit() {
    this.consumer = this.kafka.consumer({
      groupId: 'video-websocket-delivery',
    });

    await this.consumer.connect();

    await this.consumer.subscribe({
      topic: 'video.stream.fragments',
      fromBeginning: false,
    });

    await this.consumer.run({
      autoCommit: true,
      eachMessage: async ({
        topic,
        partition,
        message,
      }: EachMessagePayload) => {
        if (!message.value) {
          this.logger.warn('Ignoring Kafka record with empty value');
          return;
        }

        const headers = message.headers ?? {};
        const playbackSessionId = headerString(
          headers.playbackSessionId,
        );
        const videoId = headerString(headers.videoId);
        const type = headerString(headers.messageType);
        const sequenceText = headerString(headers.sequence);
        const mimeType = headerString(headers.mimeType);
        const codec = headerString(headers.codec);

        const sequence = Number(sequenceText);

        if (
          !playbackSessionId ||
          !videoId ||
          (type !== 'INIT' && type !== 'MEDIA') ||
          !Number.isInteger(sequence) ||
          !mimeType ||
          !codec
        ) {
          this.logger.error(
            `Invalid fragment record at ${topic}[${partition}] offset ${message.offset}`,
          );
          return;
        }

        this.gateway.sendFragment({
          playbackSessionId,
          videoId,
          type,
          sequence,
          mimeType,
          codec,
          data: message.value,
        });
      },
    });
  }

  async onModuleDestroy() {
    if (this.consumer) {
      await this.consumer.disconnect();
    }
  }
}
```

### Important module-wiring note

NestJS dependency injection must provide the same `StreamingGateway` instance to the consumer. Export the gateway/provider from the streaming module and arrange module imports without creating a circular dependency. Alternatively, inject a small `FragmentDelivery` interface/token into the consumer and implement it with the gateway in the application composition module.

The example injects a `Kafka` instance. Provide it through a NestJS provider:

`src/kafka/kafka-client.ts`:

```typescript
import { Kafka } from 'kafkajs';

export const KAFKA_CLIENT = 'KAFKA_CLIENT';

export const kafkaClientProvider = {
  provide: KAFKA_CLIENT,
  useFactory: () => {
    const brokers = (process.env.KAFKA_BROKERS ?? 'localhost:9092')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

    return new Kafka({
      clientId: process.env.KAFKA_CLIENT_ID ?? 'video-streaming-platform',
      brokers,
    });
  },
};
```

Then inject it with `@Inject(KAFKA_CLIENT) private readonly kafka: Kafka`. Do not assume `localhost:9092` works inside a Docker container: from another container on the same Compose network, use the broker's Compose service hostname and internal listener, such as `kafka:9092`. The broker's advertised listener must be reachable from the NestJS runtime.

## 9. Publish fragments to Kafka in order

The playback service should read complete files from storage and publish each as a Kafka record. The Kafka record value is the raw binary file content.

Example producer method:

```typescript
import { Injectable, OnModuleDestroy, OnModuleInit, Inject } from '@nestjs/common';
import { Kafka, Producer } from 'kafkajs';
import { KAFKA_CLIENT } from '../kafka/kafka-client';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

@Injectable()
export class PlaybackPublisherService
  implements OnModuleInit, OnModuleDestroy
{
  private producer!: Producer;

  constructor(@Inject(KAFKA_CLIENT) private readonly kafka: Kafka) {}

  async onModuleInit() {
    this.producer = this.kafka.producer();
    await this.producer.connect();
  }

  async publishFragment(params: {
    videoId: string;
    playbackSessionId: string;
    filePath: string;
    type: 'INIT' | 'MEDIA';
    sequence: number;
    codec: string;
  }) {
    const data = await readFile(params.filePath);

    await this.producer.send({
      topic: 'video.stream.fragments',
      messages: [
        {
          // Same key routes one playback session to the same partition.
          key: params.playbackSessionId,
          value: data,
          headers: {
            messageType: params.type,
            videoId: params.videoId,
            playbackSessionId: params.playbackSessionId,
            sequence: String(params.sequence),
            mimeType: 'video/mp4',
            codec: params.codec,
            contentLength: String(data.length),
          },
        },
      ],
    });
  }

  async publishVideoSession(
    videoId: string,
    playbackSessionId: string,
    processDirectory: string,
    codec: string,
  ) {
    const initPath = join(processDirectory, 'init.mp4');

    await this.publishFragment({
      videoId,
      playbackSessionId,
      filePath: initPath,
      type: 'INIT',
      sequence: 0,
      codec,
    });

    // In production, obtain fragment names from persisted metadata or a
    // carefully validated sorted file list. Do not rely on arbitrary order.
    const fragmentNames = [
      'chunk_00001.m4s',
      'chunk_00002.m4s',
      'chunk_00003.m4s',
    ];

    for (let index = 0; index < fragmentNames.length; index++) {
      await this.publishFragment({
        videoId,
        playbackSessionId,
        filePath: join(processDirectory, fragmentNames[index]),
        type: 'MEDIA',
        sequence: index + 1,
        codec,
      });
    }
  }

  async onModuleDestroy() {
    if (this.producer) {
      await this.producer.disconnect();
    }
  }
}
```

This sample uses a fixed fragment list only to make the sequence clear. In the real service, load the ordered fragment metadata from PostgreSQL or enumerate files using a strict filename pattern and sort numerically. Verify that each path stays inside the configured storage root.

### Why use the playback session ID as the Kafka key?

Kafka preserves record order within a partition. A stable key causes records for the same playback session to be routed to the same partition under the normal partitioner. This helps preserve the order of `INIT`, media fragment 1, media fragment 2, and so on.

It does not guarantee browser playback by itself. The application should still include sequence numbers and detect gaps or out-of-order delivery.

## 10. Browser: connect, join, receive binary fragments

`socket.io-client` example:

```typescript
import { io, Socket } from 'socket.io-client';

type FragmentMessage = {
  videoId: string;
  type: 'INIT' | 'MEDIA';
  sequence: number;
  mimeType: string;
  codec: string;
  data: ArrayBuffer | Uint8Array | Blob;
};

const socket: Socket = io('http://localhost:3000/stream', {
  transports: ['websocket'],
  auth: {
    token: accessToken,
  },
});

socket.on('connect', () => {
  socket.emit(
    'playback:join',
    { playbackSessionId },
    (ack: { event?: string; data?: { playbackSessionId: string } }) => {
      if (ack?.event !== 'playback:joined') {
        console.error('Could not join playback room', ack);
        return;
      }

      // Start fragment publishing only after this acknowledgement.
      socket.emit('playback:start', { playbackSessionId });
    },
  );
});

socket.on('stream:fragment', (fragment: FragmentMessage) => {
  console.log(
    'Received fragment',
    fragment.type,
    fragment.sequence,
  );

  // Pass fragment.data to the MSE append queue described below.
});

socket.on('stream:error', (error) => {
  console.error('Streaming error:', error);
});

socket.on('stream:ended', () => {
  console.log('Playback stream ended');
});
```

Socket.IO acknowledgement signatures depend on how the server handler is written and the NestJS Socket.IO adapter version. Test the exact acknowledgement shape in your application. You can also use a dedicated `playback:joined` event rather than relying on a callback.

Never put long-lived access tokens in query strings because URLs may be logged. Prefer the Socket.IO `auth` handshake field and validate it server-side.

## 11. Browser playback: Media Source Extensions (MSE)

WebSocket transports the bytes; it does not decode or play the media. The browser's Media Source Extensions API lets JavaScript append fragmented MP4 data to a `SourceBuffer`, which is connected to an HTML video element.

A simplified append queue:

```typescript
class MsePlayer {
  private mediaSource = new MediaSource();
  private sourceBuffer?: SourceBuffer;
  private queue: Uint8Array[] = [];
  private initialized = false;

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly mimeCodec: string,
  ) {
    this.video.src = URL.createObjectURL(this.mediaSource);

    this.mediaSource.addEventListener('sourceopen', () => {
      if (!MediaSource.isTypeSupported(this.mimeCodec)) {
        throw new Error(`Unsupported browser codec: ${this.mimeCodec}`);
      }

      this.sourceBuffer = this.mediaSource.addSourceBuffer(this.mimeCodec);
      this.sourceBuffer.addEventListener('updateend', () => this.flush());
      this.flush();
    });
  }

  appendInit(data: ArrayBuffer | Uint8Array) {
    if (this.initialized) return;
    this.initialized = true;
    this.enqueue(data);
  }

  appendMedia(data: ArrayBuffer | Uint8Array) {
    if (!this.initialized) {
      throw new Error('Initialization segment must arrive first');
    }
    this.enqueue(data);
  }

  private enqueue(data: ArrayBuffer | Uint8Array) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    this.queue.push(bytes);
    this.flush();
  }

  private flush() {
    const sb = this.sourceBuffer;

    if (!sb || sb.updating || this.queue.length === 0) return;

    const next = this.queue.shift()!;
    // Pass a standalone ArrayBuffer slice to avoid unrelated bytes in a view.
    const buffer = next.buffer.slice(
      next.byteOffset,
      next.byteOffset + next.byteLength,
    );
    sb.appendBuffer(buffer);
  }
}
```

Create the player using the codec string reported by FFprobe or stored in the video metadata. A common H.264/AAC example may look like:

```typescript
const mimeCodec = 'video/mp4; codecs="avc1.640028, mp4a.40.2"';
const player = new MsePlayer(videoElement, mimeCodec);
```

Do not hardcode this example for every file. Codec profile/level and audio presence vary. Check `MediaSource.isTypeSupported()` and derive the actual codec string from processing metadata.

Then route each received message:

```typescript
socket.on('stream:fragment', (fragment: FragmentMessage) => {
  if (fragment.type === 'INIT') {
    player.appendInit(fragment.data as ArrayBuffer);
  } else {
    player.appendMedia(fragment.data as ArrayBuffer);
  }
});
```

This is a learning skeleton, not a production-complete player. A robust player also needs:
- sequence-number validation and a reorder/gap policy;
- queue length limits and backpressure;
- append error handling and recovery;
- cleanup of old buffered ranges to control memory;
- handling of end-of-stream and reconnect/resume;
- correct conversion of Socket.IO binary payload types to `Uint8Array`;
- codec and track compatibility checks.

## 12. Playback start handshake

A common race condition is publishing the initialization segment before the browser has joined the socket room. The first segment is then emitted to an empty room and the player cannot decode later media fragments.

Use this order:

```text
Browser                         NestJS
   |                               |
   |--- connect ------------------>|
   |--- playback:join ------------>|
   |<-- playback:joined ------------|
   |--- playback:start ----------->|
   |                               | authorize session
   |                               | read init.mp4
   |                               | publish INIT to Kafka
   |                               | consumer receives INIT
   |<-- stream:fragment (INIT) -----|
   |                               | publish MEDIA 1
   |<-- stream:fragment (MEDIA 1) --|
   |                               | publish MEDIA 2
   |<-- stream:fragment (MEDIA 2) --|
```

The `playback:start` event must be implemented as an authenticated server handler. It should verify the socket is in the authorized session room and prevent duplicate or abusive start requests.

## 13. Why Kafka is still useful if WebSocket can send bytes

WebSocket is good at delivering data to connected clients. It is not a distributed backend event log or a durable service-to-service queue.

Kafka can provide:
- separation between media production and client delivery;
- buffering when a consumer is temporarily slower than a producer;
- partitioned throughput and horizontal consumer scaling;
- replay from retained offsets for backend recovery or diagnostics;
- multiple independent consumer groups for different backend services;
- decoupling between FFmpeg/processing workflows and playback delivery.

WebSocket can provide:
- a persistent browser-facing connection;
- bidirectional playback control messages;
- targeted delivery to a viewer/session room;
- binary transfer without Base64 expansion.

They complement each other rather than replace each other.

For a small single-server learning project, direct NestJS-to-WebSocket delivery may be simpler. Add Kafka when you need asynchronous decoupling, buffering, independent consumers, or scale across services.

## 14. Kafka consumer groups and multiple NestJS instances

A Kafka consumer group distributes partitions among its members. Two consumers in the same group do not each receive every record. This matters for WebSocket routing.

Example problem:

- Browser is connected to NestJS instance A.
- Kafka consumer for a partition is running on instance B.
- Instance B receives a fragment.
- The socket room exists only on instance A.
- A local `server.to(room).emit(...)` on B cannot reach the socket on A without a shared adapter or another routing mechanism.

Solutions:

1. **Shared Socket.IO adapter:** configure a Redis adapter so events emitted by any NestJS gateway instance can reach sockets on other instances.
2. **Dedicated WebSocket gateway:** route all fragment delivery through a gateway tier with a defined inter-service delivery mechanism.
3. **Session-aware routing:** route a session's consumer/delivery work to the instance that owns the socket, while carefully handling rebalance and reconnect.

Do not assume Kafka's consumer group automatically broadcasts to all NestJS instances. If every service instance must independently receive all events, use distinct consumer groups, but be aware that this duplicates consumption and still does not automatically solve socket routing.

## 15. Reliability, ordering, and backpressure

### Ordering

- Use `playbackSessionId` as the Kafka message key.
- Include a monotonically increasing `sequence`.
- Send `INIT` before media fragments.
- Browser should reject duplicates and detect gaps.
- Avoid concurrent publishing for the same playback session unless ordering is explicitly controlled.

### Backpressure

A viewer's network may be slower than the rate at which fragments are produced. Do not allow an unbounded in-memory queue.

Consider:
- maximum queued bytes per playback session;
- pause/resume or rate control in the playback producer;
- a bounded browser MSE queue;
- disconnecting clients that exceed resource limits;
- retaining media in storage so a client can request a missing fragment again.

### Kafka offsets are not browser acknowledgements

A consumer can process a Kafka record and commit its offset after it emits the fragment to Socket.IO. That only indicates backend consumer progress. It does not prove that the browser received, appended, decoded, or played the fragment.

If the application requires end-to-end confirmation, add an explicit browser acknowledgement containing the session ID and sequence number. Treat it as a separate protocol and authenticate/validate it.

### Message sizes

Configure and test compatible limits across:
- Kafka broker/topic and producer request limits;
- Kafka consumer fetch limits;
- Socket.IO / Engine.IO payload limits;
- reverse proxy limits;
- application memory and per-session queue limits.

Large media fragments can create memory pressure because a fragment may exist in the producer buffer, Kafka broker, consumer buffer, Socket.IO packet, and browser queue at overlapping times. Start with appropriately sized segments and measure memory/latency before increasing segment size.

## 16. Security checklist

- Authenticate the WebSocket handshake.
- Authorize every playback session against the authenticated user.
- Validate all event payloads.
- Do not accept arbitrary filesystem paths from clients.
- Do not expose Kafka brokers publicly.
- Use TLS for public WebSocket connections (`wss://`) and secure Kafka transport where required.
- Restrict CORS/origin to known frontend origins.
- Rate-limit connection attempts and playback control events.
- Limit concurrent sessions and bytes queued per user/session.
- Avoid logging tokens or raw video payloads.
- Clean up session rooms and resources when sessions end.

## 17. Local development checklist

1. Start PostgreSQL and Kafka.
2. Confirm the NestJS process can reach the Kafka broker. Host process usually uses the host listener such as `localhost:9092`; a container uses the Compose service name and internal listener such as `kafka:9092`.
3. Create the `video.stream.fragments` topic with an appropriate partition count and retention/size policy.
4. Start NestJS and confirm the Kafka producer and consumer connect.
5. Ensure FFmpeg has generated `init.mp4` and at least one complete media fragment.
6. Create a playback session through the HTTP API.
7. Connect the browser to `/stream`.
8. Join the session room and wait for the acknowledgement.
9. Start playback publishing.
10. Confirm the browser receives `INIT` first and sequential media records after it.
11. Confirm `MediaSource.isTypeSupported()` returns true for the actual codec string.
12. Inspect browser console and server logs for sequence gaps, append errors, or queue growth.

## 18. Troubleshooting

| Symptom | Likely cause | What to check |
|---|---|---|
| Browser connects but receives no fragments | Not in the correct room, or publisher never started | Session ID, join acknowledgement, `playback:start` handler |
| First media fragment fails to append | Init segment was missed or sent too late | Join-before-publish handshake; `INIT` sequence 0 |
| Video does not play despite receiving bytes | Incorrect MIME/codec string or invalid fragment packaging | FFprobe metadata, MSE support, FFmpeg output |
| Fragments arrive out of order | Concurrent publishing or inconsistent partition key | Kafka key, sequence numbers, one ordered publisher per session |
| Works on one instance but fails across instances | Socket.IO rooms are local to each process | Redis adapter or dedicated gateway routing |
| Memory keeps increasing | Unbounded producer, consumer, socket, or MSE queue | Queue limits, backpressure, slow-client policy |
| Kafka consumer is connected but no records arrive | Wrong topic, group offsets, or broker listener | Topic name, subscription, advertised listeners, producer logs |
| Browser misses initial bytes after reconnect | Playback starts before room rejoin completes | Rejoin acknowledgement, then resume from a known fragment sequence |

## 19. Recommended first implementation

Build in this order:

1. Make the WebSocket gateway connect and authenticate.
2. Implement `playback:join` and verify the browser joins a room.
3. Send a small test binary buffer from NestJS directly to the room.
4. Build the browser MSE player and test with known-good fragmented MP4 files.
5. Add Kafka producer publishing the complete `init.mp4` and `.m4s` files.
6. Add the Kafka consumer and forward each record to the gateway.
7. Add PostgreSQL playback sessions, authorization, and fragment metadata.
8. Add backpressure, reconnect/resume, multi-instance routing, metrics, and production security.

This order isolates problems: first prove WebSocket binary delivery, then prove browser MSE playback, and only then insert Kafka into the data path.