import { Injectable } from '@nestjs/common';
import { CreateVideoDto } from './dto/create-video.dto.js';
import { UpdateVideoDto } from './dto/update-video.dto.js';

@Injectable()
export class VideoService {
  create(
    createVideoDto: CreateVideoDto,
    chepterThumbnail: Express.Multer.File | null | undefined,
  ) {
    console.log(createVideoDto, chepterThumbnail);
    return 'This action adds a new video';
  }

  findAll() {
    return `This action returns all video`;
  }

  findOne(id: number) {
    return `This action returns a #${id} video`;
  }

  update(id: number, updateVideoDto: UpdateVideoDto) {
    return `This action updates a #${id} video`;
  }

  remove(id: number) {
    return `This action removes a #${id} video`;
  }
}
