import { NestFactory } from '@nestjs/core';
import { AppModule, ObserveInstrument } from './app.module.js';
import swaggerConfig from './config/swagger/index.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, {
    // instrument: ObserveInstrument,
  });
  // app.enableCsrfProtection();
  app.enableCors({
    origin: '*',
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE',
    preflightContinue: false,
  })

  // Swagger configuration
  swaggerConfig(app, 'docs');

  await app.listen(process.env.APP_PORT ?? 3000);
}
bootstrap();
