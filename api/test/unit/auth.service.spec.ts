import { ConflictException, HttpException, UnauthorizedException } from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { ClockService } from '../../src/common/clock/clock.service';
import { AuthService } from '../../src/modules/auth/auth.service';
import { hashPassword } from '../../src/modules/auth/utils/password.util';

describe('AuthService', () => {
  const clock = new ClockService();
  let prisma: { user: { create: jest.Mock; findUnique: jest.Mock } };
  let sessions: { createSession: jest.Mock; deleteSession: jest.Mock };
  let rateLimiter: { increment: jest.Mock; reset: jest.Mock };
  let service: AuthService;

  beforeEach(() => {
    clock.setFixed('2026-12-25T12:00:00.000Z');
    prisma = {
      user: {
        create: jest.fn(),
        findUnique: jest.fn(),
      },
    };
    sessions = {
      createSession: jest.fn().mockResolvedValue('a'.repeat(64)),
      deleteSession: jest.fn().mockResolvedValue(undefined),
    };
    rateLimiter = {
      increment: jest.fn().mockResolvedValue(1),
      reset: jest.fn().mockResolvedValue(undefined),
    };

    service = new AuthService(
      prisma as never,
      sessions as never,
      clock,
      rateLimiter as never,
    );
  });

  it('registers a customer and creates a session', async () => {
    prisma.user.create.mockResolvedValue({
      id: 'u1',
      email: 'alice@example.com',
      fullName: 'Alice',
      role: UserRole.CUSTOMER,
    });

    const result = await service.register({
      email: 'alice@example.com',
      password: 'Password123!',
      fullName: 'Alice',
    });

    expect(result.user.email).toBe('alice@example.com');
    expect(result.sessionToken).toHaveLength(64);
    expect(sessions.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u1',
        role: UserRole.CUSTOMER,
        createdAt: '2026-12-25T12:00:00.000Z',
      }),
    );
  });

  it('maps Prisma P2002 unique violation to 409 Conflict', async () => {
    prisma.user.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '5.22.0',
      }),
    );

    await expect(
      service.register({
        email: 'alice@example.com',
        password: 'Password123!',
        fullName: 'Alice',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rotates previous session token on successful login', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'u1',
      email: 'alice@example.com',
      fullName: 'Alice',
      role: UserRole.CUSTOMER,
      passwordHash: hashPassword('Secret123!'),
    });

    const oldToken = 'b'.repeat(64);
    const result = await service.login(
      { email: 'alice@example.com', password: 'Secret123!' },
      '127.0.0.1',
      oldToken,
    );

    expect(result.user.id).toBe('u1');
    expect(sessions.deleteSession).toHaveBeenCalledWith(oldToken);
    expect(rateLimiter.reset).toHaveBeenCalledWith('rl:login:127.0.0.1:alice@example.com');
  });

  it('rejects unknown email with 401 without leaking existence', async () => {
    prisma.user.findUnique.mockResolvedValue(null);

    await expect(
      service.login({ email: 'nobody@example.com', password: 'wrong' }, '127.0.0.1'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('blocks login when rate limit is exceeded', async () => {
    rateLimiter.increment.mockResolvedValue(11);

    await expect(
      service.login({ email: 'alice@example.com', password: 'wrong' }, '127.0.0.1'),
    ).rejects.toBeInstanceOf(HttpException);
  });
});
