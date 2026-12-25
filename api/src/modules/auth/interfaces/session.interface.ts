import { UserRole } from '@prisma/client';
import { Request } from 'express';

export interface PublicUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
}

export interface SessionData {
  userId: string;
  email: string;
  fullName: string;
  role: UserRole;
  createdAt: string;
}

export interface AuthenticatedRequest extends Request {
  user?: SessionData;
  sessionToken?: string;
}
