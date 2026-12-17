import { Test, TestingModule } from '@nestjs/testing';
import { MoveService } from './movie.service.js';

describe('MoveService', () => {
  let service: MoveService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [MoveService],
    }).compile();

    service = module.get<MoveService>(MoveService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
