import { applyDecorators } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiResponse } from '@nestjs/swagger';

export const ApiRegisterDoc = () =>
  applyDecorators(
    ApiOperation({ summary: 'Register a new customer account and start a session' }),
    ApiResponse({ status: 201, description: 'Customer registered and session cookie set' }),
    ApiResponse({ status: 409, description: 'Email is already registered' }),
  );

export const ApiLoginDoc = () =>
  applyDecorators(
    ApiOperation({ summary: 'Sign in with email & password (sets HttpOnly session cookie)' }),
    ApiResponse({ status: 200, description: 'Signed in; session rotated and cookie set' }),
    ApiResponse({ status: 401, description: 'Invalid email or password' }),
    ApiResponse({ status: 429, description: 'Too many login attempts' }),
  );

export const ApiLogoutDoc = () =>
  applyDecorators(
    ApiOperation({ summary: 'Sign out and revoke current Redis session' }),
    ApiResponse({ status: 200, description: 'Session revoked and cookie cleared' }),
  );

export const ApiMeDoc = () =>
  applyDecorators(
    ApiCookieAuth(),
    ApiOperation({ summary: 'Get the currently signed-in user profile' }),
    ApiResponse({ status: 200, description: 'Authenticated user info' }),
    ApiResponse({ status: 401, description: 'Authentication required' }),
  );
