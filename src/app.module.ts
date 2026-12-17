import { Module } from '@nestjs/common';
import { createObserveModule } from '@nestjs/observe';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { DatabaseModule } from './config/database/database.module.js';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { VideoModule } from './video/video.module.js';
import { MoveModule } from './movie/movie.module.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    // Load environment variables from .env file and make them globally available
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: '.env',
    }),
    // Distributed tracing, auto-correlated logs, request/job metrics, error
    // telemetry, alarms, and more — out of the box. Sign up at https://observe.nestjs.com,
    // then run `npx @nestjs/observe link` to write your key pair into .env.
    // ObserveModule.forRootAsync({
    //   imports: [ConfigModule],
    //   inject: [ConfigService],
    //   useFactory: async (configService: ConfigService) => ({
    //     appKey: (await configService.get('OBSERVE_APP_KEY')) ?? 'YOUR_APP_KEY',
    //     appSecret:
    //       (await configService.get('OBSERVE_APP_SECRET')) ?? 'YOUR_APP_SECRET',
    //     serviceId: 'videoStreamingPlatform',
    //   }),
    // }),
    DatabaseModule,
    MoveModule,
    VideoModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
