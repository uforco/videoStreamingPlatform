import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  UseInterceptors,
  UploadedFile,
} from '@nestjs/common';
import { MoveService } from './movie.service.js';
import { CreateMoveDto } from './dto/create-move.dto.js';
import { UpdateMoveDto } from './dto/update-move.dto.js';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes } from '@nestjs/swagger';

@Controller('movie')
export class MoveController {
  constructor(private readonly moveService: MoveService) {}

  @Post('upload')
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: CreateMoveDto })
  @UseInterceptors(FileInterceptor('thumbnail'))
  create(
    @UploadedFile() thumbnail: Express.Multer.File,
    @Body() createMoveDto: CreateMoveDto,
  ) {
    return this.moveService.create(createMoveDto, thumbnail);
  }

  @Patch('update/:id')
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: UpdateMoveDto })
  @UseInterceptors(FileInterceptor('thumbnail'))
  update(
    @Param('id') id: string,
    @Body() updateMoveDto: UpdateMoveDto,
    @UploadedFile() thumbnail: Express.Multer.File,
  ) {
    return this.moveService.update(id, updateMoveDto, thumbnail);
  }

  // like name based movie find out by this api search
  @Get('search/:name')
  likeNameSearch(@Param('name') name: string) {
    return this.moveService.likeNameSearch(name);
  }

  @Get()
  findAll() {
    return this.moveService.findAll();
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.moveService.findOne(id);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.moveService.remove(+id);
  }
}
