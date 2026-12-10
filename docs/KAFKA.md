# Kafka in the Video Streaming Platform

This document explains **why Kafka is used, what a Kafka broker does, how NestJS connects to it, how binary video fragments travel through Kafka, and how the Kafka consumer connects the stream to WebSocket viewers**.

Project stack:

- NestJS modular monolith
- PostgreSQL for metadata
- Original and processed media under `./store`
- FFmpeg generates fragmented MP4 files
- Kafka transports binary init/media fragments
- NestJS WebSocket Gateway delivers fragments
- Browser Media Source Extensions (MSE) appends fragments
- No HLS `.m3u8` playback

---

## 1. What is Kafka?

Apache Kafka is a distributed event-streaming platform. Applications publish records to Kafka topics, and other applications consume those records.

Kafka is made of several concepts:

- **Broker:** a Kafka server that accepts producer records, stores topic partitions, and serves records to consumers.
- **Topic:** a named stream of records, such as `video.stream.fragments`.
- **Partition:** an ordered, append-only log within a topic. A topic can have one or more partitions.
- **Producer:** an application that writes records to a topic.
- **Consumer:** an application that reads records from a topic.
- **Consumer group:** a group of consumers that share the work of reading topic partitions.
- **Offset:** a position of a record within a partition.
- **Message key:** a value Kafka uses to choose a partition (with the default partitioner) and preserve per-key ordering when the key consistently maps to the same partition.

Kafka is not the same thing as WebSocket. Kafka is a brokered backend transport. WebSocket is a persistent connection between your backend and a browser.

---

## 2. Why does this video platform use Kafka?

Your platform has several stages:

1. A user uploads a source video.
2. FFmpeg generates `init.mp4` and `.m4s` fragments.
3. NestJS reads each complete fragment as a Node.js `Buffer`.
4. Kafka carries the binary fragment message.
5. A NestJS consumer receives the record.
6. The WebSocket gateway sends it to the viewer's session room.
7. The browser appends it through MSE.

Kafka provides a boundary between the code that produces fragments and the code that delivers them to viewers.

### Main reasons to use Kafka

**A. Separate producing and delivering**

The playback service does not need to call the WebSocket gateway directly. It publishes a fragment event to Kafka. The consumer handles delivery.

**B. Buffering**

If the consumer is briefly slower than the producer, Kafka can retain records until they are consumed, subject to retention and broker capacity.

**C. Decoupling**

The fragment producer and consumer communicate through a stable topic/message contract. Their internal NestJS classes do not need direct references to one another.

**D. Consumer processing and observability**

Kafka exposes offsets and consumer lag, helping you see whether the delivery consumer is keeping up.

**E. A path toward multiple backend processes**

The producer and consumer can later run in separate NestJS processes. This can be useful when media processing, playback production, and WebSocket delivery need different scaling.

### What Kafka does not do

Kafka does not:

- Generate or transcode video. FFmpeg does that.
- Store the original video library. Your `./store` directory (or later object storage) does that.
- Play video in the browser.
- Create a WebSocket connection to the browser.
- Automatically know which browser should receive a fragment.
- Guarantee that a browser has appended or played a fragment.
- Replace PostgreSQL metadata.
- Automatically broadcast every record to every consumer in a consumer group.

The application must include the video ID, playback session ID, sequence, and fragment type in each message so the consumer knows where and how to route it.

---

## 3. What is the Kafka broker, and why must NestJS connect to it?

The **Kafka broker** is the Kafka server process. It is the central service that producers and consumers connect to.

In your architecture:

- The NestJS **producer** connects to the broker to publish fragment records.
- The NestJS **consumer** connects to the broker to subscribe to the fragment topic and receive records.
- The broker stores topic partitions and manages record delivery according to Kafka's protocol.

```mermaid
flowchart LR
    P[NestJS Playback Producer] -->|Kafka protocol: produce| B[(Kafka Broker)]
    B -->|Kafka protocol: fetch records| C[NestJS Stream Consumer]
    C --> W[WebSocket Gateway]
    W -->|Socket.IO binary event| V[Browser Viewer]
```

Why connect?

Without a broker connection, the producer cannot publish messages and the consumer cannot read them. The broker is the transport point that connects the two sides without requiring them to call each other directly.

### Broker address

For local development, the broker may be reachable from the host at:

```env
KAFKA_BROKERS=localhost:9092
```

If NestJS itself runs inside Docker Compose, `localhost` means the NestJS container, not the Kafka container. In that case, use the Kafka service DNS name and internal listener, for example:

```env
KAFKA_BROKERS=kafka:9092
```

The correct address depends on where the NestJS process runs and how Kafka listeners are configured.

Kafka clients first connect to a bootstrap broker. The broker returns cluster metadata, including the advertised broker addresses. Those advertised addresses must also be reachable from the NestJS runtime. A common Docker networking error is that the initial connection works but the broker advertises `localhost` or an unreachable hostname for subsequent connections.

### Kafka is a server, not just an npm package

Installing `kafkajs` in NestJS does not install or start a Kafka broker. You need a running Kafka server, locally through Docker or on an accessible server/cluster.

---

## 4. Kafka's place in the complete architecture

```mermaid
flowchart TD
    U[Browser uploads video] --> API[NestJS Upload API]
    API --> S[Original file in ./store/category/]
    API --> DB[(PostgreSQL)]
    S --> F[FFmpeg processing]
    F --> O[./store/process/videoId/ init + media fragments]
    F --> DB
    O --> PS[NestJS Playback Producer]
    PS -->|binary records| K[(Kafka Broker)]
    K -->|consume records| CS[NestJS Kafka Consumer]
    CS --> G[WebSocket Gateway]
    G -->|binary events to session room| B[Browser]
    B --> MSE[MediaSource / SourceBuffer]
```

The media files remain on disk. Kafka carries copies of their bytes for delivery. This means the platform can replay fragments from storage even after Kafka's retention period expires.

---

## 5. Topic design

Start with a small topic set. Do not create a topic for every video or every viewer.

| Topic | Purpose | Required initially? |
|---|---|---|
| `video.stream.fragments` | Binary init/media fragment records for playback | Yes |
| `video.processing.requested` | Request a background processing job | Optional |
| `video.processing.completed` | Announce successful/failed processing | Optional |
| `video.playback.events` | Analytics such as playback started/stopped | Optional |

For the first implementation, focus on `video.stream.fragments`.

### Why one shared fragments topic?

A topic per video or per playback session creates unnecessary topic management overhead. A shared topic can carry records for many videos and viewers. The message key and headers identify the intended session.

### Partitions

A topic is divided into partitions. Kafka guarantees record order within a partition, not across all partitions.

For a playback stream, use the playback session ID as the message key:

```text
key = playbackSessionId
```

With a stable key and the default partitioner, all records for that session are routed to the same partition. That preserves their Kafka order within that session.

If you use a custom partitioner, make sure it preserves the same property.

For a local prototype, one partition is easiest to reason about. More partitions can increase parallelism later, but only after you design consumer ownership and session routing.

---

## 6. Binary message contract

The Kafka record must carry the actual bytes of the fragment.

### Record key

```text
playbackSessionId
```

### Record value

```text
Raw bytes of init.mp4 or one .m4s file
```

### Headers

| Header | Example | Description |
|---|---|---|
| `messageType` | `INIT` / `MEDIA` | Identifies initialization or media fragment |
| `videoId` | UUID | Video being played |
| `playbackSessionId` | UUID | Viewer playback session |
| `sequence` | `0`, `1`, `2` | Order for this session |
| `mimeType` | `video/mp4` | Container MIME |
| `codec` | Actual codec string | Codec information used by MSE |
| `contentLength` | `123456` | Payload byte length |

Sequence convention:

```text
0 = init.mp4
1 = first media fragment
2 = second media fragment
3 = third media fragment
...
```

The producer must publish the init segment before the media fragments for that playback session.

### Why use headers and a key?

- The **key** helps Kafka partition related records together.
- The **headers** carry routing and media metadata without adding a custom envelope around the binary file.
- The **value** remains the raw fragment bytes, not Base64.

Do not use `buffer.toString('base64')`. Base64 increases payload size and wastes CPU/memory.

---

## 7. How NestJS connects to Kafka

This project can use KafkaJS directly. KafkaJS is a Node.js Kafka client.

Install:

```bash
npm install kafkajs
```

Environment configuration:

```env
KAFKA_CLIENT_ID=video-streaming-platform
KAFKA_BROKERS=localhost:9092
KAFKA_STREAM_TOPIC=video.stream.fragments
KAFKA_CONSUMER_GROUP=video-websocket-delivery
```

For multiple brokers, use a comma-separated list:

```env
KAFKA_BROKERS=broker-1:9092,broker-2:9092,broker-3:9092
```

Do not commit production credentials. Use TLS/SASL configuration when required by the cluster.

### Create a Kafka client

`src/kafka/kafka-client.ts`

```typescript
import { Kafka } from 'kafkajs';

const brokers = (process.env.KAFKA_BROKERS ?? 'localhost:9092')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);

export const kafka = new Kafka({
  clientId: process.env.KAFKA_CLIENT_ID ?? 'video-streaming-platform',
  brokers,
});
```

For a larger application, inject a Kafka client through a NestJS provider rather than importing a global singleton throughout the codebase. Validate environment variables during application startup.

---

## 8. Kafka producer: publish fragment bytes

The producer reads the generated files from `./store/process/<videoId>/` and sends their bytes to Kafka.

A producer service should:

1. Connect during application/module initialization.
2. Read a completed fragment file as a `Buffer`.
3. Publish it with session ID as key.
4. Add message type, video ID, session ID, sequence, and codec headers.
5. Disconnect cleanly during application shutdown.

### Producer example

`src/kafka/kafka-producer.service.ts`

```typescript
import {
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Producer } from 'kafkajs';
import { kafka } from './kafka-client';

@Injectable()
export class KafkaProducerService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly producer: Producer = kafka.producer();

  async onModuleInit() {
    await this.producer.connect();
  }

  async publishFragment(input: {
    videoId: string;
    playbackSessionId: string;
    sequence: number;
    type: 'INIT' | 'MEDIA';
    buffer: Buffer;
    mimeType: string;
    codec: string;
  }) {
    const topic =
      process.env.KAFKA_STREAM_TOPIC ?? 'video.stream.fragments';

    await this.producer.send({
      topic,
      messages: [
        {
          key: input.playbackSessionId,
          value: input.buffer,
          headers: {
            messageType: input.type,
            videoId: input.videoId,
            playbackSessionId: input.playbackSessionId,
            sequence: String(input.sequence),
            mimeType: input.mimeType,
            codec: input.codec,
            contentLength: String(input.buffer.length),
          },
        },
      ],
    });
  }

  async onModuleDestroy() {
    await this.producer.disconnect();
  }
}
```

KafkaJS accepts strings, buffers, and supported header values. The record `value` above is the raw `Buffer`.

### Read and publish a file

```typescript
import { readFile } from 'node:fs/promises';
import * as path from 'node:path';

const initBuffer = await readFile(
  path.join(processedDirectory, 'init.mp4'),
);

await kafkaProducer.publishFragment({
  videoId,
  playbackSessionId,
  sequence: 0,
  type: 'INIT',
  buffer: initBuffer,
  mimeType: 'video/mp4',
  codec,
});
```

Then publish each media file in sorted sequence order. In production, use the actual codec string discovered from the generated output, not a guessed value.

### Producer ordering

For each playback session:

1. Publish init segment (`sequence=0`).
2. Publish media fragment 1 (`sequence=1`).
3. Publish media fragment 2 (`sequence=2`).
4. Continue sequentially.

Await each send in the simple version. If you later publish concurrently, preserve the required per-session order and test the partitioning behavior.

---

## 9. Kafka consumer: receive fragment records

The consumer subscribes to `video.stream.fragments`.

It should:

1. Connect to Kafka.
2. Subscribe to the topic.
3. Read the binary `message.value`.
4. Read the session and sequence headers.
5. Route the fragment to the WebSocket gateway.
6. Handle errors and shutdown cleanly.

### Consumer example

This example shows the main idea. It assumes the WebSocket gateway is injected into the consumer service through a module arrangement that avoids circular dependencies.

`src/kafka/kafka-consumer.service.ts`

```typescript
import {
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Consumer } from 'kafkajs';
import { kafka } from './kafka-client';
import { StreamingGateway } from '../streaming/streaming.gateway';

@Injectable()
export class KafkaConsumerService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly consumer: Consumer = kafka.consumer({
    groupId:
      process.env.KAFKA_CONSUMER_GROUP ??
      'video-websocket-delivery',
  });

  constructor(
    private readonly streamingGateway: StreamingGateway,
  ) {}

  async onModuleInit() {
    await this.consumer.connect();

    await this.consumer.subscribe({
      topic:
        process.env.KAFKA_STREAM_TOPIC ??
        'video.stream.fragments',
      fromBeginning: false,
    });

    await this.consumer.run({
      eachMessage: async ({ message }) => {
        if (!message.value) return;

        const headers = message.headers ?? {};

        const readHeader = (name: string): string | undefined => {
          const value = headers[name];
          if (!value) return undefined;
          return Buffer.isBuffer(value)
            ? value.toString('utf8')
            : String(value);
        };

        const sessionId = readHeader('playbackSessionId');
        const sequence = Number(readHeader('sequence'));
        const type = readHeader('messageType');
        const mimeType = readHeader('mimeType');
        const codec = readHeader('codec');

        if (!sessionId || !Number.isInteger(sequence) || !type) {
          // Log and handle invalid records according to your retry/DLQ policy.
          return;
        }

        this.streamingGateway.sendFragment(sessionId, {
          sequence,
          type,
          mimeType,
          codec,
          data: message.value,
        });
      },
    });
  }

  async onModuleDestroy() {
    await this.consumer.disconnect();
  }
}
```

**Important:** `eachMessage` is called as Kafka records arrive. Do not block it indefinitely waiting for a browser to acknowledge media append. Implement a bounded delivery queue and explicit backpressure outside the consumer callback if needed.

The exact module dependency arrangement is up to the application. A clean option is to define a small delivery interface/token that the Kafka consumer calls, with the streaming module providing the implementation. Avoid circular imports between `KafkaModule` and `StreamingModule`.

---

## 10. WebSocket: deliver Kafka messages to viewers

Kafka does not connect directly to a browser. The browser connects to NestJS over WebSocket. The Kafka consumer runs on the backend and forwards each consumed record through the WebSocket gateway.

### Data path

```text
FFmpeg output file
   |
   v
NestJS playback service reads Buffer
   |
   v
Kafka producer
   |
   v
Kafka broker / topic / partition
   |
   v
NestJS Kafka consumer
   |
   v
WebSocket gateway
   |
   v
Socket.IO room for playbackSessionId
   |
   v
Browser receives binary fragment
```

### Why use a WebSocket room?

Each viewer has a unique playback session. The gateway joins the viewer's socket to a room named for that session.

Example room:

```text
playback:<playbackSessionId>
```

When Kafka delivers a fragment, the gateway emits only to that room. This prevents one viewer's fragment stream from being sent to every connected viewer.

### Gateway example

`src/streaming/streaming.gateway.ts`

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
import { Server, Socket } from 'socket.io';

@WebSocketGateway({
  namespace: '/stream',
  cors: {
    origin: process.env.WEB_CLIENT_ORIGIN ?? 'http://localhost:5173',
    credentials: true,
  },
})
export class StreamingGateway
  implements OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  server: Server;

  handleConnection(client: Socket) {
    // Authenticate the socket here before allowing playback access.
  }

  handleDisconnect(client: Socket) {
    // Release session membership and any session-specific resources.
  }

  @SubscribeMessage('playback:join')
  async joinPlayback(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { sessionId: string },
  ) {
    // IMPORTANT: validate that this authenticated user owns or may view
    // this session. Never trust an arbitrary client-supplied session ID.
    const room = `playback:${body.sessionId}`;

    await client.join(room);

    client.emit('playback:joined', {
      sessionId: body.sessionId,
    });
  }

  sendFragment(
    sessionId: string,
    fragment: {
      sequence: number;
      type: string;
      mimeType?: string;
      codec?: string;
      data: Buffer;
    },
  ) {
    const room = `playback:${sessionId}`;

    this.server.to(room).emit('stream:fragment', {
      sequence: fragment.sequence,
      type: fragment.type,
      mimeType: fragment.mimeType,
      codec: fragment.codec,
      data: fragment.data,
    });
  }
}
```

Socket.IO supports binary attachments such as Node.js `Buffer`. The browser receives the binary attachment as binary data; do not Base64-encode it.

This gateway is a conceptual starting point. Add authentication, authorization, session validation, payload limits, acknowledgements, and disconnect cleanup before production.

---

## 11. Playback session flow: join before publishing

One of the most important ordering rules is:

**The viewer must join its WebSocket room before the backend publishes the first fragment for that session.**

If the producer sends the init segment before the socket has joined the room, the browser may miss the initialization segment and be unable to append the media fragments.

Recommended flow:

```mermaid
sequenceDiagram
    participant Browser
    participant API as NestJS HTTP API
    participant DB as PostgreSQL
    participant WS as WebSocket Gateway
    participant P as Playback Producer
    participant K as Kafka Broker
    participant C as Kafka Consumer

    Browser->>API: POST /videos/:id/playback-sessions
    API->>DB: Verify video READY, create session
    API-->>Browser: sessionId + WebSocket namespace
    Browser->>WS: Connect /stream
    Browser->>WS: playback:join(sessionId)
    WS-->>Browser: playback:joined
    Browser->>API: Start delivery after join acknowledgement
    API->>P: Begin reading stored fragments
    P->>K: INIT sequence 0
    P->>K: MEDIA sequence 1..N
    K->>C: Deliver records
    C->>WS: sendFragment(sessionId, Buffer)
    WS-->>Browser: stream:fragment (binary)
```

A practical implementation can use a separate authenticated HTTP start endpoint after the WebSocket join acknowledgement, or a server-side acknowledgement flow. Do not start sending media just because the HTTP session record exists.

---

## 12. Browser-side MSE sequence

The browser receives events from WebSocket and appends them to a `SourceBuffer`.

Required order:

1. Receive `INIT`, sequence `0`.
2. Create `MediaSource` and `SourceBuffer` using the correct MIME/codec.
3. Append initialization bytes.
4. Wait for `updateend`.
5. Receive/append `MEDIA` sequence `1`.
6. Wait for `updateend`.
7. Continue with sequence `2`, `3`, and so on.

The client must queue fragments. `appendBuffer()` throws if the source buffer is already updating.

Conceptual code:

```javascript
const pending = [];
let appending = false;

function enqueueFragment(sourceBuffer, bytes) {
  pending.push(bytes);
  appendNext(sourceBuffer);
}

function appendNext(sourceBuffer) {
  if (appending || sourceBuffer.updating || pending.length === 0) {
    return;
  }

  appending = true;
  sourceBuffer.appendBuffer(pending.shift());
}

sourceBuffer.addEventListener('updateend', () => {
  appending = false;
  appendNext(sourceBuffer);
});
```

This is only the queue core. A full player must create the `MediaSource`, handle initialization, track sequence numbers, errors, end-of-stream, reconnects, and bounded queue limits. Use the actual MIME/codec value generated by FFmpeg and verify `MediaSource.isTypeSupported()`.

---

## 13. Consumer groups: a critical Kafka behavior

Kafka consumer groups are often misunderstood.

If two consumers use the **same group ID**, Kafka distributes partitions between them. It does not send every record to both consumers.

Example:

```text
Topic: video.stream.fragments
Partitions: 0, 1

Consumer A (group: video-websocket-delivery) -> partition 0
Consumer B (group: video-websocket-delivery) -> partition 1
```

This is useful when the consumers are workers that share a workload.

If two independent applications each need to receive every record, they generally need different consumer group IDs:

```text
NestJS WebSocket delivery group -> reads all assigned topic partitions
Analytics group                 -> independently reads all topic partitions
```

### What this means for WebSocket scaling

Suppose you run multiple NestJS instances. A browser socket may be connected to instance A, but Kafka may deliver its session's record to instance B.

Instance B cannot emit to a socket connected only to instance A unless you add a cross-instance delivery mechanism.

Possible solutions include:

- A shared Socket.IO adapter (for example, a Redis adapter) so room emissions can reach sockets across instances, with the required infrastructure and configuration.
- A routing layer that ensures a session's Kafka records reach the NestJS instance that owns its socket.
- A dedicated WebSocket delivery service with distributed session ownership.

Do not assume Kafka consumer groups automatically broadcast records to all NestJS instances. Design this explicitly before horizontal scaling.

For a first local implementation, use one NestJS instance and one consumer group.

---

## 14. Ordering, duplicates, retries, and offsets

### Ordering

- Kafka preserves order within a partition.
- Use `playbackSessionId` as the message key so one session's records map consistently to one partition.
- Include an explicit sequence number and verify it at the browser.
- Send init before media.

### Duplicates

Kafka delivery and application retries can result in a record being observed more than once, depending on processing and offset behavior. The browser should detect duplicate or unexpected sequence numbers and the server should define retry behavior.

### Offset commits

The consumer's offset indicates which Kafka records have been processed. It does **not** mean the browser has successfully appended or played the media.

If you commit after emitting to Socket.IO, you know the gateway accepted the emit, not that the browser appended it. If browser delivery confirmation is required, implement a separate acknowledgement protocol and decide how it affects replay/retry.

### Replay

Kafka retention may allow a consumer to replay recent records, but it should not be your permanent media archive. For reliable replay and seeking, use the stored fragment files and fragment index in PostgreSQL as the source of truth.

---

## 15. Large messages and performance

Video fragments can be much larger than ordinary application events.

You must check and configure compatible limits for:

- Kafka broker/topic maximum record size.
- Producer request size.
- Consumer fetch size.
- KafkaJS buffering and NestJS process memory.
- Socket.IO maximum HTTP/WebSocket payload size.
- Reverse proxy and load balancer limits.
- Browser memory and MSE queue size.

Do not blindly set all limits to extremely high values. Large records increase memory pressure and latency, and Kafka replicates them according to the topic's replication configuration.

For a learning prototype, generate relatively short fragments and measure their actual byte sizes. For production, benchmark realistic bitrates, segment durations, concurrent viewers, replication, and broker disk/network capacity.

Kafka is not a CDN or a media origin. It can transport fragments for this architecture, but high-volume video delivery through Kafka can become expensive. Keep durable media on disk/object storage and evaluate whether Kafka should carry full fragment bytes or only fragment references at larger scale. Your current learning requirement is binary fragment transport, so the initial design uses raw bytes.

---

## 16. Module organization in NestJS

Suggested structure:

```text
src/
├── app.module.ts
├── database/
│   ├── database.module.ts
│   └── prisma.service.ts
├── videos/
│   ├── videos.module.ts
│   ├── videos.controller.ts
│   └── videos.service.ts
├── processing/
│   ├── processing.module.ts
│   ├── ffmpeg.service.ts
│   └── video-processing.service.ts
├── kafka/
│   ├── kafka.module.ts
│   ├── kafka-client.ts
│   ├── kafka-producer.service.ts
│   ├── kafka-consumer.service.ts
│   └── kafka.types.ts
└── streaming/
    ├── streaming.module.ts
    ├── streaming.gateway.ts
    ├── playback.controller.ts
    └── playback.service.ts
```

Recommended responsibilities:

- `VideosModule`: upload and video metadata endpoints.
- `ProcessingModule`: FFprobe, FFmpeg, fragment generation, and processing status.
- `KafkaModule`: broker connection, producer, and consumer.
- `StreamingModule`: playback session creation, fragment file reading, and WebSocket gateway.
- `DatabaseModule`: PostgreSQL/Prisma.

Avoid a circular dependency between `KafkaModule` and `StreamingModule`. One option is to define an interface such as `FragmentDelivery` in a small shared contract module; the Kafka consumer depends on that interface/token, and the streaming module provides the implementation. Another simple option for a first monolith is to keep the consumer and gateway orchestration in one module.

---

## 17. Local Kafka setup and connection checks

You need a running Kafka broker before the NestJS Kafka producer/consumer can connect.

A local Kafka deployment can use Docker Compose with a single-node KRaft broker. Configure:

- A broker listener reachable from the NestJS process.
- An advertised listener reachable from the NestJS process.
- Persistent storage if you want broker records to survive container recreation.
- A topic with a deliberate partition count.
- A message-size limit appropriate for your fragment sizes.

The exact Compose configuration depends on whether NestJS runs on the host or inside Docker. Do not copy a listener address without matching it to your network topology.

Example environment values:

**NestJS running on host:**

```env
KAFKA_BROKERS=localhost:9092
```

**NestJS running as a Compose service:**

```env
KAFKA_BROKERS=kafka:9092
```

Check connectivity by starting the NestJS app and confirming that both producer and consumer complete their connection/subscription steps. Add a health check that reports Kafka connection status separately from HTTP process health.

---

## 18. Testing plan

### Broker connection

- Start the broker.
- Confirm NestJS can connect.
- Confirm the configured broker address is reachable from the NestJS runtime.
- Confirm advertised listener addresses are reachable too.

### Producer

- Publish a short test Buffer.
- Confirm the record appears in the expected topic.
- Confirm key and headers are present.
- Confirm the value is binary, not Base64 text.

### Consumer

- Subscribe using the intended group ID.
- Confirm it receives the test record.
- Confirm it parses session ID, type, sequence, MIME, and codec.
- Confirm offsets and consumer lag behave as expected.

### WebSocket

- Connect a browser to `/stream`.
- Authenticate and join a playback session room.
- Publish an init record and a media record.
- Confirm only the correct room receives them.
- Confirm the browser receives binary data and preserves sequence order.

### Full playback

- Generate fragments from one test video.
- Create a playback session.
- Join the WebSocket room before publishing.
- Publish init first and media fragments sequentially.
- Append through MSE and verify playback.
- Test reconnect, slow client, duplicate sequence, and end-of-stream.

---

## 19. Common mistakes

1. **Installing KafkaJS but not running Kafka.** The npm package is only the client; a broker must be running.
2. **Using `localhost` from inside Docker.** In a container, localhost refers to that container.
3. **Misconfigured advertised listeners.** The client may connect initially but fail when it follows broker metadata.
4. **Assuming Kafka broadcasts to every consumer in one group.** A group shares partitions.
5. **Using video ID as the key when session ordering/routing is required.** Use the playback session ID for per-viewer ordered delivery in this design.
6. **Publishing media before init.** MSE needs initialization first.
7. **Base64-encoding media.** Send a raw Buffer.
8. **Assuming a Kafka acknowledgement means the browser played the fragment.** It only confirms broker/producer or consumer/gateway stages, depending on where you measure.
9. **Ignoring message size limits.** Large media records can fail or exhaust memory.
10. **Running many consumers with one group and expecting every instance to see every record.** Kafka distributes partitions among group members.
11. **Using Kafka as permanent video storage.** Keep the media files in durable storage.
12. **Starting playback before the WebSocket room is joined.** The browser may miss the init segment.

---

## 20. Recommended implementation order

Build and verify Kafka separately before connecting it to video:

1. Start a local Kafka broker.
2. Configure `KAFKA_BROKERS` correctly for the NestJS runtime.
3. Create a NestJS Kafka client/provider.
4. Connect one producer and one consumer.
5. Publish and consume a small text test record.
6. Publish and consume a small binary Buffer.
7. Create the `video.stream.fragments` topic.
8. Read `init.mp4` from `./store/process/<videoId>/` and publish it as sequence 0.
9. Read the first `.m4s` fragment and publish it as sequence 1.
10. Confirm the consumer receives both records in order.
11. Add the WebSocket gateway and session rooms.
12. Join the browser room before publishing.
13. Forward Kafka Buffer records to the WebSocket room.
14. Add MSE append queue and test playback.
15. Add limits, backpressure, authentication, retry, monitoring, and multi-instance routing.

---

## 21. Final mental model

```text
FFmpeg
  creates init.mp4 and chunk_*.m4s
        |
        v
./store/process/<videoId>/
  keeps durable generated files
        |
        v
NestJS Playback Producer
  reads each file as a Buffer
        |
        v
Kafka Broker
  stores/routes binary records by topic and partition
        |
        v
NestJS Kafka Consumer
  reads the record and extracts session metadata
        |
        v
NestJS WebSocket Gateway
  emits the Buffer to playback:<sessionId>
        |
        v
Browser
  receives init, then ordered media fragments
        |
        v
MSE SourceBuffer
  appends fragments for HTML video playback
```

**The key idea:** Kafka connects the backend producer and backend consumer. WebSocket connects the backend delivery gateway and the browser. Kafka does not replace WebSocket; each has a different job.