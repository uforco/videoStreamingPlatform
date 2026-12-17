import { Module } from '@nestjs/common';
import { MoveService } from './movie.service.js';
import { MoveController } from './movie.controller.js';
import { StoreConfigModule } from '../lib/store-config/store-config.module.js';

@Module({
  imports: [StoreConfigModule],
  controllers: [MoveController],
  providers: [MoveService],
})
export class MoveModule {}
