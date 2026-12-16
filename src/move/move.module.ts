import { Module } from '@nestjs/common';
import { MoveService } from './move.service.js';
import { MoveController } from './move.controller.js';
import { StoreConfigModule } from '../lib/store-config/store-config.module.js';

@Module({
  imports: [StoreConfigModule],
  controllers: [MoveController],
  providers: [MoveService],
})
export class MoveModule {}
