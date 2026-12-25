import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { AuthService } from './auth.service';
import { ApiLoginDoc, ApiLogoutDoc, ApiMeDoc, ApiRegisterDoc } from './auth.swagger';
import { CurrentUser } from './decorators/current-user.decorator';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { AuthGuard } from './guards/auth.guard';
import { AuthenticatedRequest, SessionData } from './interfaces/session.interface';
import { SessionService } from './session.service';

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
  ) {}

  private setSessionCookie(res: Response, token: string): void {
    res.cookie(this.sessions.getCookieName(), token, {
      ...this.sessions.getCookieOptions(),
      maxAge: this.sessions.getTtlSeconds() * 1000,
    });
  }

  private clearSessionCookie(res: Response): void {
    res.clearCookie(this.sessions.getCookieName(), this.sessions.getCookieOptions());
  }

  @Post('register')
  @ApiRegisterDoc()
  async register(@Body() dto: RegisterDto, @Res({ passthrough: true }) res: Response) {
    const { user, sessionToken } = await this.auth.register(dto);
    this.setSessionCookie(res, sessionToken);
    return { user };
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiLoginDoc()
  async login(
    @Body() dto: LoginDto,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const previousToken = req.cookies?.[this.sessions.getCookieName()] as string | undefined;
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const { user, sessionToken } = await this.auth.login(dto, clientIp, previousToken);
    this.setSessionCookie(res, sessionToken);
    return { user };
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiLogoutDoc()
  async logout(@Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: Response) {
    const token = req.cookies?.[this.sessions.getCookieName()] as string | undefined;
    await this.auth.logout(token);
    this.clearSessionCookie(res);
    return { ok: true };
  }

  @Get('me')
  @UseGuards(AuthGuard)
  @ApiMeDoc()
  me(@CurrentUser() user: SessionData) {
    return {
      user: {
        id: user.userId,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
      },
    };
  }
}
