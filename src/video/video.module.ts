import { Module } from '@nestjs/common';
import { VideoService } from './video.service.js';
import { VideoController } from './video.controller.js';
import { UploadVideoChunkService } from './uploadChunk.service.js';

@Module({
  controllers: [VideoController],
  providers: [VideoService, UploadVideoChunkService],
})
export class VideoModule {}
