import { describe, expect, it, vi } from 'vitest';
import { GUMROAD_VERIFY_URL, hashKey, type LicenseCache, MemoryLicenseCache, verifyLicense, type VerifyOptions } from '../src/license';

const DAY = 24 * 60 * 60 * 1000;
/** Network paths need a real-looking product id; the shipped placeholder short-circuits (tested below). */
const verify = (key: string | undefined, options: VerifyOptions) => verifyLicense(key, { productId: 'prod_test', ...options });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const mockFetch = (impl: () => Response | Promise<Response>) =>
  vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => impl()) as unknown as typeof fetch & ReturnType<typeof vi.fn>;

describe('verifyLicense (Prop Finder)', () => {
  it('is invalid with no key and makes no request', async () => {
    const fetchImpl = mockFetch(() => json({}));
    expect(await verify('  ', { cache: new MemoryLicenseCache(), fetchImpl })).toMatchObject({ valid: false });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('posts product_id + license_key and caches a hashed success', async () => {
    const cache = new MemoryLicenseCache();
    const fetchImpl = mockFetch(() => json({ success: true, purchase: { email: 'me@x.dev' } }));
    const status = await verify('ABC', { cache, fetchImpl, productId: 'pf', now: () => 5 });
    expect(status).toEqual({ valid: true, source: 'network', email: 'me@x.dev' });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(GUMROAD_VERIFY_URL);
    expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({
      product_id: 'pf',
      license_key: 'ABC',
      increment_uses_count: 'false',
    });
    expect(cache.entry).toEqual({ keyHash: hashKey('ABC'), verifiedAt: 5, email: 'me@x.dev' });
  });

  it('uses the cache for 24h, then re-verifies', async () => {
    const cache = new MemoryLicenseCache();
    cache.write({ keyHash: hashKey('ABC'), verifiedAt: 0 });
    const fetchImpl = mockFetch(() => json({ success: true, purchase: {} }));
    expect(await verify('ABC', { cache, fetchImpl, now: () => DAY - 1 })).toMatchObject({ source: 'cache' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await verify('ABC', { cache, fetchImpl, now: () => DAY + 1 })).toMatchObject({ source: 'network' });
  });

  it('rejects refunded purchases and clears the cache', async () => {
    const cache = new MemoryLicenseCache();
    cache.write({ keyHash: hashKey('ABC'), verifiedAt: 0 });
    const fetchImpl = mockFetch(() => json({ success: true, purchase: { refunded: true } }));
    const status = await verify('ABC', { cache, fetchImpl, now: () => 2 * DAY });
    expect(status).toMatchObject({ valid: false, reason: 'This purchase was refunded' });
    expect(cache.entry).toBeUndefined();
  });

  it('rejects unknown keys (Gumroad 404)', async () => {
    const fetchImpl = mockFetch(() => json({ success: false, message: 'That license does not exist for the provided product.' }, 404));
    const status = await verify('NOPE', { cache: new MemoryLicenseCache(), fetchImpl });
    expect(status).toMatchObject({ valid: false, source: 'network', reason: expect.stringContaining('does not exist') });
  });

  it('grants a 7-day offline grace after a previous success', async () => {
    const cache = new MemoryLicenseCache();
    cache.write({ keyHash: hashKey('ABC'), verifiedAt: 0 });
    const offline = mockFetch(() => Promise.reject(new TypeError('fetch failed')));
    expect(await verify('ABC', { cache, fetchImpl: offline, now: () => 6 * DAY })).toMatchObject({
      valid: true,
      source: 'offline-grace',
    });
    expect(await verify('ABC', { cache, fetchImpl: offline, now: () => 8 * DAY })).toMatchObject({ valid: false });
  });

  it('treats Gumroad 5xx as offline, not as an invalid key', async () => {
    const cache = new MemoryLicenseCache();
    cache.write({ keyHash: hashKey('ABC'), verifiedAt: 0 });
    const down = mockFetch(() => json({}, 502));
    expect(await verify('ABC', { cache, fetchImpl: down, now: () => 2 * DAY })).toMatchObject({
      valid: true,
      source: 'offline-grace',
    });
    expect(cache.entry).toBeDefined();
  });

  it('refuses to call Gumroad while the product id is still the placeholder', async () => {
    const fetchImpl = mockFetch(() => json({ success: true, purchase: {} }));
    const status = await verifyLicense('ABC', { cache: new MemoryLicenseCache(), fetchImpl });
    expect(status).toMatchObject({ valid: false, reason: expect.stringContaining('GUMROAD_PRODUCT_ID') });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('times out when the response body stalls (not only the headers)', async () => {
    const stalled = mockFetch(() => ({ status: 200, json: () => new Promise(() => {}) }) as unknown as Response);
    const started = Date.now();
    const status = await verify('ABC', { cache: new MemoryLicenseCache(), fetchImpl: stalled, timeoutMs: 50 });
    expect(status.valid).toBe(false);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('never grants offline grace when clearing the cache fails after a definitive rejection', async () => {
    const cache: LicenseCache = {
      read: () => ({ keyHash: hashKey('ABC'), verifiedAt: 0 }),
      write: () => {},
      clear: () => {
        throw new Error('EPERM');
      },
    };
    const refunded = mockFetch(() => json({ success: true, purchase: { refunded: true } }));
    expect(await verify('ABC', { cache, fetchImpl: refunded, now: () => 2 * DAY })).toMatchObject({ valid: false, source: 'network' });
  });

  it('keeps a scheduled-cancellation subscription active until it actually ends', async () => {
    const cancelled = mockFetch(() => json({ success: true, purchase: { subscription_cancelled_at: '2026-01-01' } }));
    expect(await verify('ABC', { cache: new MemoryLicenseCache(), fetchImpl: cancelled })).toMatchObject({ valid: true });
    const ended = mockFetch(() => json({ success: true, purchase: { subscription_ended_at: '2026-01-01' } }));
    expect(await verify('ABC', { cache: new MemoryLicenseCache(), fetchImpl: ended })).toMatchObject({ valid: false });
  });

  it('re-verifies (rather than trusting) a cache timestamp from the future, but still allows offline grace', async () => {
    const cache = new MemoryLicenseCache();
    cache.write({ keyHash: hashKey('ABC'), verifiedAt: 10 * DAY }); // clock moved backwards since
    const online = mockFetch(() => json({ success: true, purchase: {} }));
    expect(await verify('ABC', { cache, fetchImpl: online, now: () => 9 * DAY })).toMatchObject({ source: 'network' });

    cache.write({ keyHash: hashKey('ABC'), verifiedAt: 10 * DAY });
    const offline = mockFetch(() => Promise.reject(new TypeError('fetch failed')));
    expect(await verify('ABC', { cache, fetchImpl: offline, now: () => 9 * DAY })).toMatchObject({ valid: true, source: 'offline-grace' });
  });

  it('describes proxy / HTML error pages as a connectivity problem, not "not valid"', async () => {
    const html = mockFetch(() => new Response('<html>Forbidden</html>', { status: 403 }));
    const status = await verify('ABC', { cache: new MemoryLicenseCache(), fetchImpl: html });
    expect(status).toMatchObject({ valid: false, source: 'none' });
    expect(status.reason).toMatch(/unexpected response.*proxy/s);
  });
});
