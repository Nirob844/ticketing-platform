import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { ClockService } from '../../common/clock/clock.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { PublicUser, SessionData } from './interfaces/session.interface';
import { SessionService } from './session.service';
import { hashPassword, verifyDummyPassword, verifyPassword } from './utils/password.util';

const LOGIN_MAX_ATTEMPTS = 10;
const LOGIN_WINDOW_SECONDS = 60;
const INCR_WITH_TTL_LUA = `
  local count = redis.call('INCR', KEYS[1])
  if count == 1 then
    redis.call('EXPIRE', KEYS[1], ARGV[1])
  end
  return count
`;

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly clock: ClockService,
    private readonly redis: RedisService,
  ) {}

  private async enforceLoginRateLimit(email: string, ip: string): Promise<void> {
    const bucket = `rl:login:${ip}:${email}`;
    const count = Number(
      await this.redis.getClient().eval(INCR_WITH_TTL_LUA, 1, bucket, LOGIN_WINDOW_SECONDS),
    );
    if (count > LOGIN_MAX_ATTEMPTS) {
      throw new HttpException(
        'Too many login attempts. Please wait a minute and try again.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private async clearLoginRateLimit(email: string, ip: string): Promise<void> {
    await this.redis.getClient().del(`rl:login:${ip}:${email}`);
  }

  private toSessionData(user: PublicUser): SessionData {
    return {
      userId: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      createdAt: this.clock.now().toISOString(),
    };
  }

  async register(dto: RegisterDto): Promise<{ user: PublicUser; sessionToken: string }> {
    let user: PublicUser;
    try {
      user = await this.prisma.user.create({
        data: {
          email: dto.email,
          fullName: dto.fullName,
          passwordHash: hashPassword(dto.password),
          role: UserRole.CUSTOMER,
        },
        select: { id: true, email: true, fullName: true, role: true },
      });
    } catch (err) {
      // Handle parallel signup race cleanly via unique constraint error (P2002)
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException('Email is already registered');
      }
      throw err;
    }

    const sessionToken = await this.sessions.createSession(this.toSessionData(user));
    return { user, sessionToken };
  }

  async login(
    dto: LoginDto,
    clientIp: string,
    previousToken?: string,
  ): Promise<{ user: PublicUser; sessionToken: string }> {
    await this.enforceLoginRateLimit(dto.email, clientIp);

    const record = await this.prisma.user.findUnique({
      where: { email: dto.email },
      select: { id: true, email: true, fullName: true, role: true, passwordHash: true },
    });

    if (!record) {
      // Keep scrypt timing consistent to prevent email enumeration
      verifyDummyPassword(dto.password);
      throw new UnauthorizedException('Invalid email or password');
    }

    const valid = verifyPassword(dto.password, record.passwordHash);
    if (!valid) {
      throw new UnauthorizedException('Invalid email or password');
    }

    await this.clearLoginRateLimit(dto.email, clientIp);

    // Rotate session ID on login to prevent session fixation
    if (previousToken) {
      await this.sessions.deleteSession(previousToken);
    }

    const user: PublicUser = {
      id: record.id,
      email: record.email,
      fullName: record.fullName,
      role: record.role,
    };
    const sessionToken = await this.sessions.createSession(this.toSessionData(user));
    return { user, sessionToken };
  }

  async logout(token?: string): Promise<void> {
    await this.sessions.deleteSession(token);
  }
}
