import 'reflect-metadata';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { mkdirSync } from 'node:fs';
import { AppModule } from './app.module';
import { config } from './config';
import { AppDataSource } from './database/data-source';

export async function createApp() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn', 'log'] });
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.enableCors({ origin: config.webOrigin, credentials: true, exposedHeaders: ['Content-Disposition', 'Content-Range', 'Accept-Ranges'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.enableShutdownHooks();
  const doc = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('NAVITARA Studio API').setDescription('AI video creation pipeline').setVersion('0.1').addBearerAuth().build());
  SwaggerModule.setup('docs', app, doc);
  return app;
}

async function bootstrap() {
  mkdirSync(config.storage, { recursive: true });
  // apply pending migrations on boot so a fresh clone "just works"
  const ds = await AppDataSource.initialize();
  const ran = await ds.runMigrations();
  if (ran.length) new Logger('DB').log(`applied ${ran.length} migration(s)`);
  await ds.destroy();
  const app = await createApp();
  await app.listen(config.port);
  new Logger('API').log(`NAVITARA API on http://localhost:${config.port}  (Swagger: /docs)`);
}
if (require.main === module) bootstrap();
