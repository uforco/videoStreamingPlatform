import {
  Injectable,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';

import {
  mkdir,
  writeFile,
  stat,
} from 'node:fs/promises';

import { join } from 'node:path';
import { UploadChunkDto } from './dto/uploadVideoChank.dto.js';


@Injectable()
export class UploadVideoChunkService {
  private readonly uploadDirectory = join(
    process.cwd(),
    'temp',
    'uploads',
  );

  private readonly CHUNK_SIZE = 10 * 1024 * 1024;

  async uploadChunk(
    chunk: Express.Multer.File,
    dto: UploadChunkDto,
  ) {
    const { uploadId, chunkIndex, totalChunks } = dto;

    if (chunk.size === 0 || chunk.size > this.CHUNK_SIZE) {
      throw new BadRequestException('Invalid chunk size');
    }

    if (chunkIndex > totalChunks) {
      throw new BadRequestException('Invalid chunk index');
    }

    // Create upload directory
    const uploadPath = join(
      this.uploadDirectory,
      uploadId,
    );

    await mkdir(uploadPath, { recursive: true });

    // Generate chunk filename
    const chunkName =
      `chunk_${String(chunkIndex).padStart(4, '0')}.m4s`;

    const chunkPath = join(uploadPath, chunkName);

    // Prevent duplicate chunk overwrite
    try {
      await stat(chunkPath);

      throw new ConflictException(
        `Chunk ${chunkIndex} already exists`,
      );
    } catch (error) {
      if (error instanceof ConflictException) {
        throw error;
      }

      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }

    // Save chunk
    await writeFile(chunkPath, chunk.buffer, {
      flag: 'wx',
    });

    return {
      success: true,
      uploadId,
      chunkIndex,
      totalChunks,
      chunkName,
      size: chunk.size,
      message: 'Chunk uploaded successfully',
    };
  }
}