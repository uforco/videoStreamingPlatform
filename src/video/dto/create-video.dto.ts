import { IsInt, IsNotEmpty, IsOptional, IsString, Min } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';

export class CreateVideoDto {
  @ApiProperty({
    required: false,
    type: String,
    example: '8475-v34857-v348576-48v57y',
    description: 'this is a movie db table uuid',
  })
  @IsNotEmpty({ message: 'Movie ID is required' })
  @IsString()
  movieId?: string;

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
}

// export class CreateVideoDto extends UploadVideoDto {
//   //   @ApiProperty({ required: true, type: UploadVideoDto, isArray: true })
//   //   @IsNotEmpty()
//   //   uploadVideo: UploadVideoDto[];
// }
