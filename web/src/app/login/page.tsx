'use client';

import { FormEvent, Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/components/auth/AuthProvider';
import { ApiError, apiFetch } from '@/lib/api';
import { PublicUser } from '@/lib/types';

type AuthMode = 'login' | 'register';

function safeNextPath(raw: string | null): string | null {
  if (!raw) return null;
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;
  return raw;
}

function LoginFormContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { setUser } = useAuth();

  const [mode, setMode] = useState<AuthMode>('login');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSubmitting(true);

    try {
      const endpoint = mode === 'login' ? '/auth/login' : '/auth/register';
      const body =
        mode === 'login'
          ? { email: email.trim(), password }
          : { fullName: fullName.trim(), email: email.trim(), password };

      const res = await apiFetch<{ user: PublicUser }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(body),
      });

      setUser(res.user);
      const next = safeNextPath(searchParams.get('next'));
      if (next) {
        router.push(next);
      } else if (res.user.role === 'ORGANIZER') {
        router.push('/organizer');
      } else {
        router.push('/');
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage('Could not reach the server. Check your connection and try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const fillDemoAccount = (demoEmail: string, demoPassword: string) => {
    setMode('login');
    setEmail(demoEmail);
    setPassword(demoPassword);
    setErrorMessage(null);
  };

  return (
    <main className="mx-auto max-w-md py-4 sm:py-8">
      <div className="mb-6">
        <h1 className="font-display text-3xl font-bold tracking-[-0.02em] text-ink">
          {mode === 'login' ? 'Sign in to book seats' : 'Create a customer account'}
        </h1>
        <p className="mt-2 max-w-[60ch] text-sm leading-relaxed text-muted-ink">
          {mode === 'login'
            ? 'Your session is stored securely in an HTTP-only cookie for both seat holds and live updates.'
            : 'Register once to hold seats, pay through the simulated gateway, and manage tickets.'}
        </p>
      </div>

      <section className="rounded-md border border-hairline bg-hall">
        <div
          role="tablist"
          aria-label="Account access"
          className="grid grid-cols-2 border-b border-hairline"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            onClick={() => {
              setMode('login');
              setErrorMessage(null);
            }}
            className={`px-4 py-3 text-sm font-medium transition-colors ${
              mode === 'login'
                ? 'border-b-2 border-boxwood bg-hall text-ink'
                : 'bg-stock text-muted-ink hover:text-ink'
            }`}
          >
            Sign in
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'register'}
            onClick={() => {
              setMode('register');
              setErrorMessage(null);
            }}
            className={`px-4 py-3 text-sm font-medium transition-colors ${
              mode === 'register'
                ? 'border-b-2 border-boxwood bg-hall text-ink'
                : 'bg-stock text-muted-ink hover:text-ink'
            }`}
          >
            Create account
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 p-5 sm:p-6">
          {errorMessage && (
            <div
              role="alert"
              className="rounded border border-punch-rose bg-rose-50 px-3.5 py-2.5 text-sm font-medium text-punch-rose"
            >
              {errorMessage}
            </div>
          )}

          {mode === 'register' && (
            <div>
              <label htmlFor="fullName" className="mb-1.5 block text-sm font-medium text-ink">
                Full name
              </label>
              <input
                id="fullName"
                name="fullName"
                type="text"
                autoComplete="name"
                required
                minLength={2}
                maxLength={100}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full rounded border border-hairline bg-hall px-3 py-2 text-sm text-ink placeholder:text-muted-ink/70"
                placeholder="Tariqul Islam"
              />
            </div>
          )}

          <div>
            <label htmlFor="email" className="mb-1.5 block text-sm font-medium text-ink">
              Email address
            </label>
            <input
              id="email"
              name="email"
              type="email"
              autoComplete="email"
              required
              maxLength={254}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded border border-hairline bg-hall px-3 py-2 text-sm text-ink placeholder:text-muted-ink/70"
              placeholder="you@example.com"
            />
          </div>

          <div>
            <label htmlFor="password" className="mb-1.5 block text-sm font-medium text-ink">
              Password
            </label>
            <input
              id="password"
              name="password"
              type="password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              required
              minLength={mode === 'register' ? 6 : 1}
              maxLength={128}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded border border-hairline bg-hall px-3 py-2 text-sm text-ink placeholder:text-muted-ink/70"
              placeholder={mode === 'register' ? 'At least 6 characters' : 'Enter password'}
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded bg-boxwood px-4 py-2.5 text-sm font-semibold text-hall transition-colors hover:bg-boxwood-dark disabled:opacity-60"
          >
            {submitting
              ? mode === 'login'
                ? 'Signing in...'
                : 'Creating account...'
              : mode === 'login'
                ? 'Sign in'
                : 'Create account'}
          </button>
        </form>

        <div className="ticket-perforated-top px-5 py-4 sm:px-6">
          <p className="text-xs font-medium text-muted-ink">Seeded review accounts</p>
          <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => fillDemoAccount('customer@ticketing.local', 'Customer123!')}
              className="rounded border border-hairline bg-stock px-3 py-2 text-left text-xs text-ink hover:border-boxwood"
            >
              <span className="block font-semibold">Customer</span>
              <span className="block truncate text-muted-ink">customer@ticketing.local</span>
            </button>
            <button
              type="button"
              onClick={() => fillDemoAccount('organizer@ticketing.local', 'Organizer123!')}
              className="rounded border border-hairline bg-stock px-3 py-2 text-left text-xs text-ink hover:border-boxwood"
            >
              <span className="block font-semibold">Organizer</span>
              <span className="block truncate text-muted-ink">organizer@ticketing.local</span>
            </button>
          </div>
        </div>
      </section>
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-md py-8">
          <div className="h-8 w-56 animate-pulse rounded bg-hairline/50" />
          <div className="mt-6 h-80 animate-pulse rounded border border-hairline bg-hall" />
        </div>
      }
    >
      <LoginFormContent />
    </Suspense>
  );
}
