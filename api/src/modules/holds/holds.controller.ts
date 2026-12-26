import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { AuthGuard, CurrentUser, SessionData } from '../auth';
import { CreateHoldDto } from './dto/create-hold.dto';
import { HoldsService } from './holds.service';
import { ApiCreateHoldDoc } from './holds.swagger';

const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

@ApiTags('Holds')
@Controller('holds')
export class HoldsController {
  constructor(private readonly holds: HoldsService) {}

  @Post()
  @UseGuards(AuthGuard)
  @ApiCreateHoldDoc()
  async create(
    @CurrentUser() user: SessionData,
    @Body() dto: CreateHoldDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (idempotencyKey && idempotencyKey.trim().length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      throw new BadRequestException({
        code: 'INVALID_IDEMPOTENCY_KEY',
        message: `Idempotency-Key must be at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters.`,
      });
    }
    const result = await this.holds.createHold(user, dto, idempotencyKey);
    res.status(result.statusCode);
    return result.body;
  }
}
