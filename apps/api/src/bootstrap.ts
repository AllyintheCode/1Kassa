import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { env } from './config/env';

/** Shared HTTP setup for main.ts and e2e tests. */
export function configureApp(app: NestExpressApplication): void {
  app.set('trust proxy', 'loopback'); // dev: Next.js rewrite proxy; prod: nginx on the same host
  app.use(helmet());
  app.use(cookieParser());
  app.setGlobalPrefix('api/v1');
  app.enableCors({ origin: env.WEB_ORIGIN, credentials: true });
  app.enableShutdownHooks();

  if (env.NODE_ENV !== 'production') {
    const config = new DocumentBuilder()
      .setTitle('BirKassa API')
      .setVersion('v1')
      .addBearerAuth()
      .addGlobalParameters({ name: 'X-Company-Id', in: 'header', required: false, description: 'Active company (tenant) id' })
      .build();
    SwaggerModule.setup('api/docs', app, SwaggerModule.createDocument(app, config));
  }
}
