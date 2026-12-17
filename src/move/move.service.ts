import {
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { CreateMoveDto } from './dto/create-move.dto.js';
import { UpdateMoveDto } from './dto/update-move.dto.js';
import { DatabaseService as PrismaService } from '../config/database/database.service.js';
import { randomUUID } from 'crypto';
import { cwd } from 'process';
import { mkdir } from 'fs/promises';
import {
  rootpath,
  StoreConfigService,
} from '../lib/store-config/store-config.service.js';

@Injectable()
export class MoveService {
  private readonly logger = new Logger(MoveService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly storeConfigService: StoreConfigService,
  ) {}

  movieFlagName(flagName: string) {
    return flagName.toLowerCase().replace(/ /g, '-');
  }

  async create(
    createMoveDto: CreateMoveDto,
    thumbnailFile: Express.Multer.File,
  ) {
    const flagName = this.movieFlagName(createMoveDto.name);

    // check movie is already exist
    const existsMovie = await this.findByflagName(flagName);
    if (existsMovie) throw new ConflictException('movie already exist');

    // check store and create
    const path = await this.storeConfigService.storePath({
      rootPath: rootpath.localStorePath,
      pathName: 'test',
    });
    if (!path) {
      this.logger.error(
        'local store path - internal store create error occu system falt',
      );
      throw new InternalServerErrorException('internal server error occur');
    }

    // inser data with db
    const createMovie = await this.prisma.movie.create({
      data: {
        name: createMoveDto.name,
        flagName,
        description: createMoveDto.description ?? null,
        ...path,
      },
    });

    // data inser seccessfully then return movie table uuid -
    // TODO: [*** this function call worker thread ***]
    // after work to upload movie thumbnail this function area call
    // note: this function work to concurrency system
    // this concurrency worker function paramiter created table id and thumbnail file image like: { id, thumbnailFile }
    // this worker node not return anything notifiy to websocket for notify client side

    return createMovie;
  }

  // TODO: movie thumbnail upload - this concurrency worker function
  async uploadThumbnail(thumbnail: Express.Multer.File, flagName: string) {
    // thumbnail.originalname = `${flagName}_${randomUUID()}`
  }

  async findByflagName(flagName: string) {
    return await this.prisma.movie.findFirst({
      where: {
        flagName,
      },
    });
  }

  findAll() {
    return `This action returns all move`;
  }

  findOne(id: number) {
    return `This action returns a #${id} move`;
  }

  update(id: number, updateMoveDto: UpdateMoveDto) {
    return `This action updates a #${id} move`;
  }

  remove(id: number) {
    return `This action removes a #${id} move`;
  }
}
