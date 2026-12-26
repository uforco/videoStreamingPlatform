import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsUUID,
  Min,
} from 'class-validator';

export class UploadChunkDto {
  @ApiProperty({ example: '550e8400-e29b-41d4-a716-446655440000' })
  @IsUUID()
  uploadId: string;

  @ApiProperty({ example: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  chunkIndex: number;

  @ApiProperty({ example: 103 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  totalChunks: number;
}