import { ApiErrorBody } from './types';

export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const WS_BASE_URL =
  process.env.NEXT_PUBLIC_WS_URL || 'http://localhost:3001';

export class ApiError extends Error {
  readonly statusCode: number;
  readonly code?: string;
  readonly seats?: string[];
  readonly violations?: ApiErrorBody['violations'];

  constructor(statusCode: number, body: ApiErrorBody) {
    const message = Array.isArray(body.message)
      ? body.message.join(' ')
      : body.message || `Request failed with status ${statusCode}`;
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = body.code;
    this.seats = body.seats;
    this.violations = body.violations;
  }
}

export async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers,
    credentials: 'include', // Always send HttpOnly Redis session cookie (`sid`)
    cache: 'no-store',
  });

  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { message: text };
    }
  }

  if (!response.ok) {
    throw new ApiError(response.status, (parsed ?? {}) as ApiErrorBody);
  }

  return parsed as T;
}

export function formatPoisha(poisha: number, currency = 'BDT'): string {
  const amount = poisha / 100;
  const formatted = amount.toLocaleString('en-US', {
    minimumFractionDigits: poisha % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return currency === 'BDT' ? `৳${formatted}` : `${currency} ${formatted}`;
}

export function formatBdtWhole(bdt: number): string {
  return `৳${bdt.toLocaleString('en-US')}`;
}
