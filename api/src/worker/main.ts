import 'reflect-metadata';

async function bootstrapWorker(): Promise<void> {
  // BullMQ workers (outbox tickets, hold expiry sweep, gateway retries) will attach here in Step 4.
  // eslint-disable-next-line no-console
  console.log('Worker process started and ready.');
  setInterval(() => {
    // Keep process alive until Step 4 attaches active BullMQ workers
  }, 60_000);
}

void bootstrapWorker();

