/**
 * Idempotency key handling for public POST endpoints.
 *
 * Pattern:
 *   1. Client generates a UUID and sends it in `X-Idempotency-Key` header.
 *   2. Before doing the real work, we check if we've seen this key + scope.
 *      If yes, return the stored response. If no, run the work and store.
 *   3. On flaky networks the client retries the same request safely.
 *
 * Storage: IdempotencyKey table. Cleaned up after 24h by the daily cron.
 *
 * This is the pattern Stripe et al. use. It's how you make POST safe to retry.
 */
import { prisma } from './db';

const KEY_HEADER = 'x-idempotency-key';

export function getIdempotencyKey(req: Request): string | null {
  const k = req.headers.get(KEY_HEADER);
  if (!k) return null;
  // Only accept reasonable-looking keys (UUID-ish or similar).
  if (!/^[A-Za-z0-9_\-]{8,128}$/.test(k)) return null;
  return k;
}

/**
 * If we've seen this key before in this scope, return the cached response.
 * Otherwise run `fn`, store its result, and return it.
 *
 * `fn` should return a JSON-serializable object — that's what gets stored.
 */
export async function withIdempotency<T extends Record<string, unknown>>(
  req: Request,
  scope: string,
  fn: () => Promise<T>
): Promise<{ result: T; replayed: boolean }> {
  const key = getIdempotencyKey(req);
  if (!key) {
    // No key supplied → just run. Caller is opting out of idempotency.
    return { result: await fn(), replayed: false };
  }

  const existing = await prisma.idempotencyKey.findUnique({ where: { key } });
  if (existing && existing.scope === scope) {
    return { result: existing.responseJson as T, replayed: true };
  }

  const result = await fn();
  try {
    await prisma.idempotencyKey.create({ data: { key, scope, responseJson: result } });
  } catch {
    // Another concurrent request with the same key beat us to the insert
    // (the `key` column is @unique). `fn()` already ran side effects on
    // both requests by this point — for booking, the DB-level partial
    // unique index (see 20260824000000_unique_active_slot) turns the loser
    // into a clean rejection rather than a silent double-booking. For other
    // idempotency-guarded routes without an equivalent DB constraint, this
    // window still exists — return the WINNER's stored response so both
    // callers agree on one outcome instead of each seeing their own.
    const winner = await prisma.idempotencyKey.findUnique({ where: { key } });
    if (winner && winner.scope === scope) {
      return { result: winner.responseJson as T, replayed: true };
    }
  }
  return { result, replayed: false };
}
