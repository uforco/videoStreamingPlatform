import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

export default function swaggerConfig(app: INestApplication, path: string = 'docs'): void {
  // Swagger configuration
  const config = new DocumentBuilder()
    .setTitle('Video Streaming API')
    .setDescription('The video streaming API description')
    .setVersion('1.0')
    .addTag('videos')
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        name: 'Authorization',
        in: 'header',
      },
      'access-token',
    )
    .build();

  // Setup Swagger module with the generated document
  const document = SwaggerModule.createDocument(app, config);

  // Add security requirement to all operations in the Swagger document
  document.paths = Object.fromEntries(
    Object.entries(document.paths).map(([path, ops]) => [
      path,
      Object.fromEntries(
        Object.entries(ops).map(([method, op]) => [
          method,
          {
            ...op,
            security: [{ 'access-token': [] }],
          },
        ]),
      ),
    ]),
  );

  // Setup Swagger UI at the '/docs' endpoint
  SwaggerModule.setup(path, app, document);
}
