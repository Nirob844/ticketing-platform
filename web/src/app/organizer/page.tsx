import { Suspense } from 'react';
import { OrganizerDashboardClient } from '@/components/organizer/OrganizerDashboardClient';

export default function OrganizerPage() {
  return (
    <Suspense
      fallback={
        <main className="space-y-6" aria-label="Loading organizer dashboard">
          <div className="h-9 w-64 animate-pulse rounded bg-hairline/60" />
          <div className="h-20 animate-pulse rounded-md border border-hairline bg-hall" />
          <div className="h-72 animate-pulse rounded-md border border-hairline bg-hall" />
        </main>
      }
    >
      <OrganizerDashboardClient />
    </Suspense>
  );
}
