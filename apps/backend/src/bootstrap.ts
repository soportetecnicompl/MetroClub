import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';

/**
 * Configuración común de la app (proceso persistente en src/main.ts y serverless en api/index.ts).
 */
export function configureApp(app: INestApplication) {
  const expressApp = app as NestExpressApplication;

  // En Vercel el borde agrega x-forwarded-for: sin esto, req.ip sería la del proxy y el
  // limitador por IP trataría a todos los compradores como una sola persona.
  if (process.env.VERCEL) expressApp.set('trust proxy', true);
  expressApp.disable('x-powered-by');

  // CORS: con CORS_ORIGINS se restringe a esos dominios; sin ella queda abierto (compatibilidad).
  const origins = (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  if (origins.length) {
    app.enableCors({ origin: origins, methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'], maxAge: 600 });
  } else {
    if (process.env.NODE_ENV === 'production') {
      new Logger('Bootstrap').warn('CORS_ORIGINS no está definido: la API acepta llamadas de cualquier dominio');
    }
    app.enableCors();
  }

  // Encabezados de seguridad básicos para respuestas JSON de la API.
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });

  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.setGlobalPrefix('api');
}
