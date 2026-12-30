import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  ValidationPipe,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
} from '@nestjs/common';
import { VideoService } from './video.service.js';
import { CreateVideoDto } from './dto/create-video.dto.js';
import { UpdateVideoDto } from './dto/update-video.dto.js';
import { ApiBody, ApiConsumes } from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';

import { UploadChunkDto } from './dto/uploadVideoChank.dto.js';
import { memoryStorage } from 'multer';
import { UploadVideoChunkService } from './uploadChunk.service.js';

@Controller('video')
export class VideoController {
  constructor(
    private readonly videoService: VideoService,
    private readonly uploadVideoChunkService: UploadVideoChunkService,
  ) {}

  @Post()
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('chepterThumbnail'))
  @ApiBody({ type: CreateVideoDto })
  create(
    @Body() createVideoDto: CreateVideoDto,
    @UploadedFile() chepterThumbnail: Express.Multer.File,
  ) {
    return this.videoService.create(createVideoDto, chepterThumbnail);
  }

  // chunk upload system start
  @Post('chunk_upload')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        chunk: {
          type: 'string',
          format: 'binary',
        },
        uploadId: {
          type: 'string',
          format: 'uuid',
        },
        chunkIndex: {
          type: 'integer',
        },
        totalChunks: {
          type: 'integer',
        },
      },
      required: ['chunk', 'uploadId', 'chunkIndex', 'totalChunks'],
    },
  })
  @UseInterceptors(
    FileInterceptor('chunk', {
      storage: memoryStorage(),
      limits: {
        fileSize: 10 * 1024 * 1024,
      },
    }),
  )
  async uploadChunk(
    @UploadedFile() chunk: Express.Multer.File,
    @Body() dto: UploadChunkDto,
  ) {
    if (!chunk) {
      throw new BadRequestException('Chunk file is required');
    }

    return this.uploadVideoChunkService.uploadChunk(chunk, dto);
    // console.log(chunk, dto);
    // return { message: 'Chunk uploaded successfully' };
  }

  @Post('chunk_upload/complete')
  async completeUpload(@Body() body: { uploadId: string }) {
    const { uploadId } = body;
    return this.uploadVideoChunkService.mergeChunks(uploadId);
  }

  // chunk upload system end

  @Get()
  findAll() {
    return this.videoService.findAll();
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.videoService.findOne(+id);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() updateVideoDto: UpdateVideoDto) {
    return this.videoService.update(+id, updateVideoDto);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.videoService.remove(+id);
  }
}
