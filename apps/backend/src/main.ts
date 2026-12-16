import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';

async function bootstrap() {
  // rawBody: el webhook de n1co se verifica sobre el cuerpo exacto recibido.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  configureApp(app);

  const port = process.env.PORT ?? 3000;
  await app.listen(port);
}

bootstrap();
