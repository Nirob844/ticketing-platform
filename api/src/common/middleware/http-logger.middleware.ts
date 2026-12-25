import { Logger } from '@nestjs/common';
import { NextFunction, Response } from 'express';
import { RequestWithId } from './request-id.middleware';

const httpLogger = new Logger('HTTP');

/**
 * Lightweight structured JSON request logger (zero external package overhead).
 * Never logs request bodies, passwords, cookies, or webhook signatures.
 */
export function httpLoggerMiddleware(req: RequestWithId, res: Response, next: NextFunction): void {
  const start = process.hrtime.bigint();

  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - start) / 1_000_000;
    const statusCode = res.statusCode;
    const payload = JSON.stringify({
      method: req.method,
      path: req.originalUrl || req.url,
      statusCode,
      durationMs: Math.round(durationMs * 100) / 100,
      requestId: req.requestId ?? null,
    });

    if (statusCode >= 500) {
      httpLogger.error(payload);
    } else if (statusCode >= 400) {
      httpLogger.warn(payload);
    } else {
      httpLogger.log(payload);
    }
  });

  next();
}
