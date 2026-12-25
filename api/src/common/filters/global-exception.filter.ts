import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Response } from 'express';
import { RequestWithId } from '../middleware/request-id.middleware';

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<RequestWithId>();
    const res = ctx.getResponse<Response>();

    const timestamp = new Date().toISOString();
    const path = req.originalUrl || req.url;
    const requestId = req.requestId;

    // 1. Standard NestJS HttpException (preserves structured domain fields like `seats` & `violations`)
    if (exception instanceof HttpException) {
      const statusCode = exception.getStatus();
      const rawResponse = exception.getResponse();

      if (typeof rawResponse === 'object' && rawResponse !== null) {
        const body = rawResponse as Record<string, unknown>;
        res.status(statusCode).json({
          statusCode,
          ...body,
          path,
          timestamp,
          requestId,
        });
        return;
      }

      res.status(statusCode).json({
        statusCode,
        message: String(rawResponse),
        path,
        timestamp,
        requestId,
      });
      return;
    }

    // 2. Prisma known database errors -> clean HTTP status mapping
    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') {
        res.status(HttpStatus.CONFLICT).json({
          statusCode: HttpStatus.CONFLICT,
          code: 'UNIQUE_CONFLICT',
          message: 'A conflicting record already exists.',
          path,
          timestamp,
          requestId,
        });
        return;
      }
      if (exception.code === 'P2025') {
        res.status(HttpStatus.NOT_FOUND).json({
          statusCode: HttpStatus.NOT_FOUND,
          code: 'NOT_FOUND',
          message: 'Requested record was not found.',
          path,
          timestamp,
          requestId,
        });
        return;
      }
      if (exception.code === 'P2028') {
        res.status(HttpStatus.SERVICE_UNAVAILABLE).json({
          statusCode: HttpStatus.SERVICE_UNAVAILABLE,
          code: 'TRANSACTION_TIMEOUT',
          message: 'Database transaction timed out. Please retry.',
          path,
          timestamp,
          requestId,
        });
        return;
      }
    }

    // 3. Unexpected errors: log full detail server-side, return safe generic message to client
    this.logger.error(
      `Unhandled error [${requestId ?? 'no-req-id'}] ${req.method} ${path}`,
      exception instanceof Error ? exception.stack : String(exception),
    );

    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected error occurred.',
      path,
      timestamp,
      requestId,
    });
  }
}
