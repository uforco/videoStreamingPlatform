import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
// import { PrismaClient } from "../../generated/prisma/client";
import { PrismaClient } from '../../../generated/client.js';

@Injectable()
export class DatabaseService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(DatabaseService.name);
  constructor(configService: ConfigService) {
    const adapter = new PrismaPg({
      connectionString: configService.get('DATABASE_URL'),
    });
    super({ adapter });
  }
  async onModuleInit() {
    try {
      await this.$connect();
      await this.$queryRaw`SELECT 1`;
      this.logger.log('Database connected successfully');
    } catch (error) {
      this.logger.fatal(
        'Database connection failed. Server cannot start.',
        error instanceof Error ? error.stack : String(error),
      );
      process.exit(1);
    }
  }
  
  async onModuleDestroy() {
    try {
      await this.$disconnect();
      this.logger.log('Database disconnected');
    } catch (error) {
      // (error);
      this.logger.fatal('Database disconnection failed.');
    }
  }
}
