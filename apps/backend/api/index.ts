import 'reflect-metadata';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import express, { type Express } from 'express';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';

/**
 * Entrypoint serverless para Vercel. A diferencia de src/main.ts (proceso
 * persistente vía `nest start`), aquí el handler se re-invoca en cada
 * request; cacheamos la instancia de Nest/Express a nivel de módulo para
 * reutilizarla entre invocaciones "warm" del mismo contenedor de Vercel.
 */
let cachedApp: Express | null = null;

async function bootstrap(): Promise<Express> {
  const expressApp = express();
  // rawBody: el webhook de n1co se verifica sobre el cuerpo exacto recibido.
  const app = await NestFactory.create(AppModule, new ExpressAdapter(expressApp), { rawBody: true });
  configureApp(app);
  await app.init();
  return expressApp;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (!cachedApp) {
    cachedApp = await bootstrap();
  }
  cachedApp(req, res);
}
