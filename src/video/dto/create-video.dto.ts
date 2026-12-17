import { IsInt, IsNotEmpty, IsOptional, IsString, Min } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';

export class CreateVideoDto {
  @ApiProperty({
    required: false,
    type: Number,
    example: 1,
    description: 'Chapter number',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  chepterNumber?: number;

  @ApiProperty({
    required: false,
    type: String,
    example: 'Introduction to Programming',
    description: 'Chapter title',
  })
  @IsOptional()
  @IsString()
  chepterTitle?: string;

  @ApiProperty({
    required: false,
    type: String,
    example: 'chapter-thumbnail.jpg',
    description: 'Chapter thumbnail filename',
  })
  @IsOptional()
  @IsString()
  chepterThumbnail?: string;

  @ApiProperty({
    required: true,
    type: String,
    example: 'video_173456789.mp4',
    description: 'Stored video filename',
  })
  @IsString()
  @IsNotEmpty()
  storedFileName!: string;

  @ApiProperty({
    type: 'string',
    format: 'binary',
  })
  @IsNotEmpty()
  videoFile: Express.Multer.File;
}

// export class CreateVideoDto extends UploadVideoDto {
//   //   @ApiProperty({ required: true, type: UploadVideoDto, isArray: true })
//   //   @IsNotEmpty()
//   //   uploadVideo: UploadVideoDto[];
// }
