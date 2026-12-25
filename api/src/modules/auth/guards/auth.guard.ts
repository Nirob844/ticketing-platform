import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthenticatedRequest } from '../interfaces/session.interface';
import { SessionService } from '../session.service';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly sessions: SessionService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const cookieName = this.sessions.getCookieName();
    const token = req.cookies?.[cookieName] as string | undefined;
    const session = await this.sessions.getSession(token, { refresh: true });
    if (!session) {
      throw new UnauthorizedException('Authentication required');
    }
    req.user = session;
    req.sessionToken = token;
    return true;
  }
}
