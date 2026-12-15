import { Module } from '@nestjs/common';
import { MoveService } from './move.service.js';
import { MoveController } from './move.controller.js';

@Module({
  controllers: [MoveController],
  providers: [MoveService],
})
export class MoveModule {}
