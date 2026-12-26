'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';
import { useAuth } from '@/components/auth/AuthProvider';

export function SiteHeader() {
  const pathname = usePathname();
  const router = useRouter();
  const { user, loading, logout } = useAuth();
  const [signingOut, setSigningOut] = useState(false);

  const handleLogout = async () => {
    setSigningOut(true);
    try {
      await logout();
      router.push('/login');
    } finally {
      setSigningOut(false);
    }
  };

  const navLinkClass = (active: boolean) =>
    `whitespace-nowrap px-2 py-1 text-sm font-medium transition-colors ${
      active
        ? 'text-boxwood underline decoration-2 underline-offset-8'
        : 'text-muted-ink hover:text-ink'
    }`;

  return (
    <header className="border-b border-hairline bg-hall">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-6">
          <Link
            href="/"
            className="font-display text-lg font-bold tracking-[-0.02em] text-ink"
          >
            Dhaka Box Office
          </Link>

          <nav aria-label="Main navigation" className="hidden items-center gap-4 sm:flex">
            <Link href="/" className={navLinkClass(pathname === '/')}>
              Events
            </Link>
            {user && user.role === 'CUSTOMER' && (
              <Link
                href="/bookings"
                className={navLinkClass(pathname.startsWith('/bookings'))}
              >
                My bookings
              </Link>
            )}
            {user && user.role === 'ORGANIZER' && (
              <Link
                href="/organizer"
                className={navLinkClass(pathname.startsWith('/organizer'))}
              >
                Organizer
              </Link>
            )}
          </nav>
        </div>

        <div className="flex items-center gap-3">
          {loading ? (
            <span className="h-7 w-20 animate-pulse rounded bg-stock" aria-hidden="true" />
          ) : user ? (
            <>
              <span className="hidden max-w-[180px] truncate text-sm text-muted-ink md:inline">
                {user.fullName}
              </span>
              <button
                type="button"
                onClick={() => void handleLogout()}
                disabled={signingOut}
                className="rounded border border-hairline bg-hall px-3 py-1.5 text-sm font-medium text-ink hover:bg-stock disabled:opacity-50"
              >
                {signingOut ? 'Signing out' : 'Sign out'}
              </button>
            </>
          ) : (
            <Link
              href="/login"
              className="rounded bg-boxwood px-3.5 py-1.5 text-sm font-medium text-hall hover:bg-boxwood-dark"
            >
              Sign in
            </Link>
          )}
        </div>
      </div>

      {/* Compact mobile nav links */}
      {user && (
        <nav
          aria-label="Mobile navigation"
          className="flex items-center gap-4 overflow-x-auto border-t border-hairline px-4 py-2 sm:hidden"
        >
          <Link href="/" className={navLinkClass(pathname === '/')}>
            Events
          </Link>
          {user.role === 'CUSTOMER' && (
            <Link
              href="/bookings"
              className={navLinkClass(pathname.startsWith('/bookings'))}
            >
              My bookings
            </Link>
          )}
          {user.role === 'ORGANIZER' && (
            <Link
              href="/organizer"
              className={navLinkClass(pathname.startsWith('/organizer'))}
            >
              Organizer
            </Link>
          )}
        </nav>
      )}
    </header>
  );
}
