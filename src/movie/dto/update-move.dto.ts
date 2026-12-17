import { PartialType } from '@nestjs/mapped-types';
import { CreateMoveDto } from './create-move.dto.js';

export class UpdateMoveDto extends PartialType(CreateMoveDto) {}
