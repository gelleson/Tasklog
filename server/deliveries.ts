/** A failed delivery must not let the worker exit while other recipients still have work in flight. */
export async function waitForDeliveries(jobs: Promise<unknown>[]) {
  const results = await Promise.allSettled(jobs);
  const errors = results.filter((result) => result.status === 'rejected').map((result) => result.reason);
  if (errors.length) throw new AggregateError(errors, 'Notification delivery failed');
}
