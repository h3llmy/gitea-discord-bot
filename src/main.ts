import { NestApplication, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { Logger } from '@nestjs/common';

async function bootstrap() {
  const logger = new Logger(NestApplication.name);
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
  });
  app.enableShutdownHooks();
  const PORT = Number(process.env.WEBHOOK_PORT ?? 3000);
  await app.listen(PORT, () => {
    logger.log(`Application is running on: ${PORT}`);
  });
}
await bootstrap();
