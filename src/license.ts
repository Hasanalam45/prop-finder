/**
 * Prop Finder Pro license validation against Gumroad's license verification API.
 *
 * This file is self-contained and has no VS Code imports; the extension passes
 * in a cache backed by `ExtensionContext.globalState`, and tests pass an
 * in-memory one.
 *
 * Flow:
 *   1. Cached success for the same key that's under 24h old -> valid, no network call.
 *   2. Otherwise POST https://api.gumroad.com/v2/licenses/verify.
 *        - success, and not refunded or charged back -> valid; cache it.
 *        - a definitive "no" (4xx or success:false) -> invalid; clear the cache.
 *   3. Network error, timeout, or Gumroad 5xx/429 -> offline grace: stay valid
 *      if the last success for this key is under 7 days old, otherwise invalid.
 *
 * The raw key is never cached, only its SHA-256 hash. The key itself lives in
 * the user's VS Code settings, where they entered it.
 */
import { createHash } from 'node:crypto';

/**
 * Gumroad product ID for Prop Finder Pro. It's shown on the Gumroad product
 * edit page in the license key section. Fill it in before publishing.
 */
export const GUMROAD_PRODUCT_ID = 'REPLACE_WITH_PROP_FINDER_GUMROAD_PRODUCT_ID';

export const GUMROAD_VERIFY_URL = 'https://api.gumroad.com/v2/licenses/verify';

const DAY = 24 * 60 * 60 * 1000;

export type LicenseSource = 'network' | 'cache' | 'offline-grace' | 'none';

export interface LicenseStatus {
  valid: boolean;
  source: LicenseSource;
  reason?: string;
  email?: string;
}

export interface LicenseCacheEntry {
  keyHash: string;
  /** Epoch ms of the last successful online verification. */
  verifiedAt: number;
  email?: string;
}

/** Storage for the last successful verification. */
export interface LicenseCache {
  read(): LicenseCacheEntry | undefined;
  write(entry: LicenseCacheEntry): void | PromiseLike<void>;
  clear(): void | PromiseLike<void>;
}

export class MemoryLicenseCache implements LicenseCache {
  entry?: LicenseCacheEntry;
  read() {
    return this.entry;
  }
  write(entry: LicenseCacheEntry) {
    this.entry = entry;
  }
  clear() {
    this.entry = undefined;
  }
}

export interface VerifyOptions {
  cache: LicenseCache;
  productId?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** How long a success is trusted without re-checking. Default 24h. */
  cacheTtlMs?: number;
  /** How long a success keeps working while Gumroad is unreachable. Default 7 days. */
  offlineGraceMs?: number;
  /** Network timeout. Default 8s. */
  timeoutMs?: number;
}

export function hashKey(key: string): string {
  return createHash('sha256').update(key.trim()).digest('hex');
}

interface GumroadVerifyResponse {
  success: boolean;
  message?: string;
  purchase?: {
    email?: string;
    refunded?: boolean;
    disputed?: boolean;
    chargebacked?: boolean;
    subscription_ended_at?: string | null;
    subscription_cancelled_at?: string | null;
    subscription_failed_at?: string | null;
  };
}

/** A failure where we can't tell whether the key is valid, which triggers offline grace. */
class TransientLicenseError extends Error {}

/** Resolves `promise`, or rejects when `signal` aborts, so a stalled body read also times out. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('timed out'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('timed out'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

async function callGumroad(
  key: string,
  productId: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ valid: boolean; reason?: string; email?: string }> {
  const controller = new AbortController();
  // The timeout covers the whole exchange, including reading the body.
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let res: Response;
    try {
      res = await untilAborted(
        fetchImpl(GUMROAD_VERIFY_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            product_id: productId,
            license_key: key.trim(),
            increment_uses_count: 'false',
          }).toString(),
          signal: controller.signal,
        }),
        controller.signal,
      );
    } catch (err) {
      throw new TransientLicenseError(`Could not reach Gumroad (${(err as Error).message})`);
    }

    if (res.status >= 500 || res.status === 429) throw new TransientLicenseError(`Gumroad returned HTTP ${res.status}`);

    let body: GumroadVerifyResponse;
    try {
      body = (await untilAborted(res.json(), controller.signal)) as GumroadVerifyResponse;
    } catch {
      // e.g. an HTML error page from a proxy or captive portal.
      throw new TransientLicenseError(`Gumroad returned an unexpected response (HTTP ${res.status})`);
    }

    if (!body.success) return { valid: false, reason: body.message ?? 'License key not recognised' };
    const p = body.purchase ?? {};
    if (p.refunded) return { valid: false, reason: 'This purchase was refunded' };
    if (p.chargebacked || p.disputed) return { valid: false, reason: 'This purchase was disputed or charged back' };
    // `subscription_cancelled_at` is set as soon as a cancellation is *scheduled*;
    // access only ends once the subscription has actually ended or payment failed.
    if (p.subscription_ended_at || p.subscription_failed_at) {
      return { valid: false, reason: 'This subscription is no longer active' };
    }
    return { valid: true, email: p.email };
  } finally {
    clearTimeout(timer);
  }
}

/** True while the maintainer hasn't configured the real Gumroad product ID. */
export function isProductIdPlaceholder(productId: string): boolean {
  return productId.startsWith('REPLACE_WITH');
}

/** Runs a cache operation; storage failures must never change the licensing outcome. */
async function safely(op: () => void | PromiseLike<void>): Promise<void> {
  try {
    await op();
  } catch {
    // Losing the cache only means re-verifying online next time.
  }
}

/** Verifies a license key. Never throws. */
export async function verifyLicense(key: string | undefined, options: VerifyOptions): Promise<LicenseStatus> {
  const {
    cache,
    productId = GUMROAD_PRODUCT_ID,
    fetchImpl = globalThis.fetch,
    now = Date.now,
    cacheTtlMs = DAY,
    offlineGraceMs = 7 * DAY,
    timeoutMs = 8000,
  } = options;

  if (!key || !key.trim()) return { valid: false, source: 'none', reason: 'No license key set' };
  if (isProductIdPlaceholder(productId)) {
    return {
      valid: false,
      source: 'none',
      reason: 'This build of Prop Finder has no Gumroad product configured (maintainer: set GUMROAD_PRODUCT_ID in src/license.ts)',
    };
  }

  const keyHash = hashKey(key);
  let cached: LicenseCacheEntry | undefined;
  try {
    cached = cache.read();
  } catch {
    cached = undefined;
  }
  const cachedForKey = cached?.keyHash === keyHash ? cached : undefined;
  const age = cachedForKey ? now() - cachedForKey.verifiedAt : Infinity;

  // A timestamp in the future (clock moved backwards) isn't trusted as "fresh"; re-verify.
  if (cachedForKey && age >= 0 && age < cacheTtlMs) return { valid: true, source: 'cache', email: cachedForKey.email };

  let result: { valid: boolean; reason?: string; email?: string };
  try {
    result = await callGumroad(key, productId, fetchImpl, timeoutMs);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    // Offline grace; |age| tolerates a clock that moved backwards since the last check.
    if (cachedForKey && Math.abs(age) < offlineGraceMs) {
      return { valid: true, source: 'offline-grace', email: cachedForKey.email, reason };
    }
    return {
      valid: false,
      source: 'none',
      reason: `${reason}. Check your internet connection or proxy, then try again.`,
    };
  }

  // A definitive answer from Gumroad: cache errors can't turn it into anything else.
  if (result.valid) {
    await safely(() => cache.write({ keyHash, verifiedAt: now(), email: result.email }));
    return { valid: true, source: 'network', email: result.email };
  }
  if (cachedForKey) await safely(() => cache.clear());
  return { valid: false, source: 'network', reason: result.reason };
}
