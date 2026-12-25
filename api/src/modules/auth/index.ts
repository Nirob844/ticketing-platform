export { AuthModule } from './auth.module';
export { SessionService } from './session.service';
export { AuthGuard } from './guards/auth.guard';
export { RolesGuard } from './guards/roles.guard';
export { Roles, ROLES_KEY } from './decorators/roles.decorator';
export { CurrentUser } from './decorators/current-user.decorator';
export type {
  AuthenticatedRequest,
  PublicUser,
  SessionData,
} from './interfaces/session.interface';
