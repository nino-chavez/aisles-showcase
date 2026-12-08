/** Integration tests mutate cluster roles; only an explicitly selected disposable cluster is allowed. */
export function disposableDatabaseUrl(): string {
  const value = process.env.AISLES_TEST_DATABASE_URL;
  if (!value) throw new Error('AISLES_TEST_DATABASE_URL must explicitly select a disposable loopback PostgreSQL cluster');
  const url = new URL(value);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error('Integration tests require a disposable loopback PostgreSQL cluster');
  return value;
}
