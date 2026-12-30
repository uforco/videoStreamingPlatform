import { IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class CreateMoveDto {
  @ApiProperty({
    required: true,
    type: String,
    description: 'The name of the Movie',
    example: 'Spider Man',
  })
  @IsString()
  @IsNotEmpty()
  name: string;

  @ApiProperty({
    required: false,
    type: 'string',
    format: 'binary',
    description: 'The genre of the Movie',
  })
  @IsOptional()
  @IsString()
  thumbnail?: Express.Multer.File;

  @ApiProperty({
    required: true,
    type: String,
    description: 'The videotype of the Movie',
    example: 'movie',
  })
  @IsString()
  @IsNotEmpty()
  videotype: string;

  @ApiProperty({
    required: false,
    type: String,
    description: 'The description of the Movie',
    example: 'Spider Man is a marvel movie',
  })
  @IsString()
  @IsOptional()
  description?: string;
}
