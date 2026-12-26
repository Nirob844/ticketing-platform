import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module';
import { validateEnv } from './common/config/env.validation';
import { GlobalExceptionFilter } from './common/filters/global-exception.filter';
import { httpLoggerMiddleware } from './common/middleware/http-logger.middleware';
import { requestIdMiddleware } from './common/middleware/request-id.middleware';
import { RedisIoAdapter } from './modules/realtime/redis-io.adapter';

async function bootstrap(): Promise<void> {
  validateEnv();

  // rawBody: true preserves exact request bytes for HMAC-SHA256 webhook verification (TC-19)
  const app = await NestFactory.create(AppModule, { rawBody: true });

  const redisIoAdapter = new RedisIoAdapter(app);
  await redisIoAdapter.connectToRedis();
  app.useWebSocketAdapter(redisIoAdapter);

  app.enableShutdownHooks();
  app.use(requestIdMiddleware);
  app.use(httpLoggerMiddleware);
  app.use(cookieParser());
  const allowedOrigins = (process.env.CORS_ORIGIN || 'http://localhost:3000')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  app.enableCors({
    origin: allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins,
    credentials: true,
  });
  app.useGlobalFilters(new GlobalExceptionFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  const enableSwagger =
    process.env.NODE_ENV !== 'production' || process.env.ENABLE_SWAGGER === 'true';
  if (enableSwagger) {
    const cookieName = process.env.SESSION_COOKIE_NAME || 'sid';
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Live Event Ticketing Platform API')
      .setDescription(
        'Seat holds, integer-poisha pricing, HMAC webhooks, real-time seat updates, and organizer reports.',
      )
      .setVersion('1.0')
      .addCookieAuth(cookieName)
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('docs', app, document, {
      swaggerOptions: { withCredentials: true },
    });
  }

  const port = Number(process.env.API_PORT || '3001');
  await app.listen(port, '0.0.0.0');
  // eslint-disable-next-line no-console
  console.log(`API server listening on http://0.0.0.0:${port}`);
  if (enableSwagger) {
    // eslint-disable-next-line no-console
    console.log(`Swagger docs available at http://0.0.0.0:${port}/docs`);
  }
}

void bootstrap();

