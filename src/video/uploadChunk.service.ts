import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { mkdir, writeFile, stat, readdir, rename, rm } from 'node:fs/promises';

import { join } from 'node:path';
import { UploadChunkDto } from './dto/uploadVideoChank.dto.js';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

@Injectable()
export class UploadVideoChunkService {
  private readonly uploadDirectory = join(process.cwd(), 'temp', 'uploads');

  private readonly CHUNK_SIZE = 10 * 1024 * 1024;

  async uploadChunk(chunk: Express.Multer.File, dto: UploadChunkDto) {
    const { uploadId, chunkIndex, totalChunks } = dto;

    console.log(dto);

    if (Number(chunk.size) === 0 || Number(chunk.size) > this.CHUNK_SIZE) {
      throw new BadRequestException('Invalid chunk size');
    }

    if (Number(chunkIndex) > Number(totalChunks)) {
      throw new BadRequestException('Invalid chunk index');
    }

    // Create upload directory
    const uploadPath = join(this.uploadDirectory, uploadId);

    await mkdir(uploadPath, { recursive: true });

    // Generate chunk filename
    const chunkName = `chunk_${String(chunkIndex).padStart(4, '0')}.m4s`;

    const chunkPath = join(uploadPath, chunkName);

    // Prevent duplicate chunk overwrite
    try {
      await stat(chunkPath);

      throw new ConflictException(`Chunk ${chunkIndex} already exists`);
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

  // merge
  async mergeChunks(uploadId: string) {
    const uploadPath = join(process.cwd(), 'temp', 'uploads', uploadId);

    const outputDirectory = join(process.cwd(), 'store');

    await mkdir(outputDirectory, { recursive: true });

    const files = await readdir(uploadPath).catch(() => {
      throw new NotFoundException('Upload not found');
    });

    const chunkFiles = files
      .filter((file) => /^chunk_\d{4}\.m4s$/.test(file))
      .sort((a, b) => {
        const indexA = Number(a.match(/\d+/)?.[0]);
        const indexB = Number(b.match(/\d+/)?.[0]);

        return indexA - indexB;
      });

    if (chunkFiles.length === 0) {
      throw new BadRequestException('No chunks found');
    }

    // Verify sequential chunk numbering
    for (let i = 0; i < chunkFiles.length; i++) {
      const expectedName = `chunk_${String(i + 1).padStart(4, '0')}.m4s`;

      if (chunkFiles[i] !== expectedName) {
        throw new BadRequestException(`Missing chunk: ${expectedName}`);
      }
    }

    const outputFile = join(outputDirectory, `${uploadId}.mp4`);
    const temporaryFile = `${outputFile}.merging`;

    try {
      const output = createWriteStream(temporaryFile, {
        flags: 'wx',
      });

      for (const chunkFile of chunkFiles) {
        const chunkPath = join(uploadPath, chunkFile);

        await pipeline(createReadStream(chunkPath), output, { end: false });
      }

      output.end();

      await new Promise<void>((resolve, reject) => {
        output.once('finish', resolve);
        output.once('error', reject);
      });

      await rename(temporaryFile, outputFile);

      await rm(uploadPath, {
        recursive: true,
        force: true,
      });

      return {
        success: true,
        uploadId,
        filePath: outputFile,
        totalChunks: chunkFiles.length,
        message: 'Video merged successfully',
      };
    } catch (error) {
      await rm(temporaryFile, { force: true });
      throw error;
    }
  }
}
