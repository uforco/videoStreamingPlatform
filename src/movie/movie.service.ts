import {
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { CreateMoveDto } from './dto/create-move.dto.js';
import { UpdateMoveDto } from './dto/update-move.dto.js';
import { DatabaseService as PrismaService } from '../config/database/database.service.js';

import {
  rootpath,
  StoreConfigService,
} from '../lib/store-config/store-config.service.js';
import { Videotype } from '../../generated/enums.js';

@Injectable()
export class MoveService {
  private readonly logger = new Logger(MoveService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly storeConfigService: StoreConfigService,
  ) {}

  private movieFlagName(flagName: string) {
    return flagName.toLowerCase().replace(/ /g, '-');
  }

  private async findByflagUniqeName(flagName: string) {
    return await this.prisma.movie.findFirst({
      where: {
        flagName,
      },
    });
  }

  async create(
    createMoveDto: CreateMoveDto,
    thumbnailFile: Express.Multer.File,
  ) {
    const flagName = this.movieFlagName(createMoveDto.name);

    // check movie is already exist
    const existsMovie = await this.findByflagUniqeName(flagName);
    if (existsMovie) throw new ConflictException('movie already exist');

    // check store and create
    const path = await this.storeConfigService.storePath({
      rootPath: rootpath.localStorePath,
      pathName: flagName,
    });
    if (!path) {
      this.logger.error(
        'local store path - internal store create error occu system falt',
      );
      throw new InternalServerErrorException('internal server error occur');
    }

    // inser data with db
    const videotype: Videotype =
      createMoveDto.videotype === Videotype.SERIES
        ? Videotype.SERIES
        : Videotype.SINGLE;

    const createMovie = await this.prisma.movie.create({
      data: {
        name: createMoveDto.name,
        flagName,
        description: createMoveDto.description ?? null,
        videotype,
        ...path,
      },
    });

    console.log({
      name: createMoveDto.name,
      flagName,
      description: createMoveDto.description ?? null,
      videotype,
      ...path,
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

  async likeNameSearch(search: string) {
    console.log(search);
    const searchResult = await this.prisma.movie.findMany({
      where: {
        OR: [
          {
            name: {
              contains: search,
              mode: 'insensitive',
            },
          },
          {
            flagName: {
              contains: search,
              mode: 'insensitive',
            },
          },
        ],
      },
      orderBy: {
        name: 'asc',
      },
      select: {
        id: true,
        name: true,
        thumbnail: true,
      },
    });

    return searchResult;
  }

  async findAll() {
    const allVideoList = await this.prisma.movie.findMany({
      select: {
        id: true,
        name: true,
        flagName: true,
        description: true,
        thumbnail: true,
        createdAt: true,
      },
      orderBy: {
        createdAt: 'desc',
      },
    });
    return allVideoList;
  }

  async findOne(id: string) {
    const searchResult = await this.prisma.movie.findFirst({
      where: { id },
      include: {
        videos: true,
      },
    });
    return searchResult;
  }

  async update(
    id: string,
    updateMoveDto: UpdateMoveDto,
    thumbnailFile: Express.Multer.File,
  ) {
    const privaoutData = await this.findOne(id);
    if (!privaoutData) throw new NotFoundException('movie not found');
    if (updateMoveDto.name) {
      privaoutData.flagName = this.movieFlagName(updateMoveDto.name);
    }
    //TODO: this area upload thumbnail image and update db
    if (thumbnailFile) {
      // (id, thumbnailFile) => void
    }
    //TODO: use concurrency this function sent paramiter with Movie Table Id and thumbnail image file: (id, file) => void

    const { name, flagName, description } = {
      ...privaoutData,
      ...updateMoveDto,
    };
    const videotype: Videotype =
      updateMoveDto.videotype === Videotype.SERIES
        ? Videotype.SERIES
        : Videotype.SINGLE;

    const update = await this.prisma.movie.update({
      where: { id },
      data: {
        name,
        flagName,
        description: description ?? null,
        videotype,
      },
      include: {
        videos: true,
      },
    });

    return {
      message: 'update success',
      data: update,
    };
  }

  remove(id: number) {
    return `This action removes a #${id} move`;
  }
}
