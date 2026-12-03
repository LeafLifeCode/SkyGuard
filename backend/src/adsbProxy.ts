export interface CacheEntry<T = unknown> {
  data: T;
  fetchedAt: number;
  expiresAt: number;
}

export interface ProxyStatus {
  upstreamBase: string;
  cacheEntries: number;
  backoffUntil: number;
  consecutiveErrors: number;
  lastSuccessAt: number | null;
  lastError: string | null;
}

export interface ProxyResult<T = unknown> {
  data: T;
  cached: boolean;
  stale: boolean;
  fetchedAt: number;
  backoffActive: boolean;
  warning?: string;
}

/**
 * Caching + exponential-backoff proxy for the adsb.lol REST API.
 * Deduplicates concurrent requests for the same key and falls back
 * to stale cached responses when upstream is temporarily unavailable.
 */
export class AdsbProxyClient {
  private readonly baseUrl: string;
  private readonly userAgent: string;
  private readonly apiKey?: string;
  private readonly cacheTtlMs: number;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<ProxyResult>>();

  private consecutiveErrors = 0;
  private backoffUntil = 0;
  private lastSuccessAt: number | null = null;
  private lastError: string | null = null;

  constructor(options?: {
    baseUrl?: string;
    userAgent?: string;
    apiKey?: string;
    cacheTtlMs?: number;
  }) {
    this.baseUrl = (options?.baseUrl ?? 'https://api.adsb.lol').replace(/\/+$/, '');
    this.userAgent =
      options?.userAgent ??
      'SkyGuard-Risk-Monitor/1.0 (https://github.com/skyguard-risk-monitor; open-source-research)';
    this.apiKey = options?.apiKey?.trim() || undefined;
    this.cacheTtlMs = options?.cacheTtlMs ?? 7000;
  }

  getStatus(): ProxyStatus {
    return {
      upstreamBase: this.baseUrl,
      cacheEntries: this.cache.size,
      backoffUntil: this.backoffUntil,
      consecutiveErrors: this.consecutiveErrors,
      lastSuccessAt: this.lastSuccessAt,
      lastError: this.lastError,
    };
  }

  async fetchJson<T = unknown>(path: string, ttlMs = this.cacheTtlMs): Promise<ProxyResult<T>> {
    const now = Date.now();
    const existing = this.cache.get(path) as CacheEntry<T> | undefined;

    if (existing && now < existing.expiresAt) {
      return {
        data: existing.data,
        cached: true,
        stale: false,
        fetchedAt: existing.fetchedAt,
        backoffActive: now < this.backoffUntil,
      };
    }

    if (now < this.backoffUntil) {
      if (existing) {
        return {
          data: existing.data,
          cached: true,
          stale: true,
          fetchedAt: existing.fetchedAt,
          backoffActive: true,
          warning: `Upstream backoff active until ${new Date(this.backoffUntil).toISOString()}; serving stale cache.`,
        };
      }
      throw new Error(
        `Upstream rate-limit/error backoff active until ${new Date(this.backoffUntil).toISOString()}`
      );
    }

    const pending = this.inFlight.get(path) as Promise<ProxyResult<T>> | undefined;
    if (pending) {
      return pending;
    }

    const requestPromise = this.executeFetch<T>(path, ttlMs, existing);
    this.inFlight.set(path, requestPromise);

    try {
      return await requestPromise;
    } finally {
      this.inFlight.delete(path);
    }
  }

  private async executeFetch<T>(
    path: string,
    ttlMs: number,
    staleFallback?: CacheEntry<T>
  ): Promise<ProxyResult<T>> {
    const url = `${this.baseUrl}${path}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 9000);

    try {
      const headers: Record<string, string> = {
        Accept: 'application/json',
        'User-Agent': this.userAgent,
      };
      if (this.apiKey) {
        headers['x-api-key'] = this.apiKey;
      }
      const response = await fetch(url, {
        headers,
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`adsb.lol HTTP ${response.status} ${response.statusText}`);
      }

      const data = (await response.json()) as T;
      const fetchedAt = Date.now();

      this.consecutiveErrors = 0;
      this.backoffUntil = 0;
      this.lastSuccessAt = fetchedAt;
      this.lastError = null;

      this.pruneCacheIfLarge();
      this.cache.set(path, {
        data,
        fetchedAt,
        expiresAt: fetchedAt + ttlMs,
      });

      return {
        data,
        cached: false,
        stale: false,
        fetchedAt,
        backoffActive: false,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.consecutiveErrors += 1;
      this.lastError = message;

      // Exponential backoff: 5s, 10s, 20s, capped at 60s
      const backoffMs = Math.min(60_000, 5_000 * Math.pow(2, this.consecutiveErrors - 1));
      this.backoffUntil = Date.now() + backoffMs;

      if (staleFallback) {
        return {
          data: staleFallback.data,
          cached: true,
          stale: true,
          fetchedAt: staleFallback.fetchedAt,
          backoffActive: true,
          warning: `Upstream error (${message}); serving stale cached data.`,
        };
      }

      // Fallback to opendata.adsb.fi for point/radius queries when adsb.lol is rate-limited (429)
      const pointMatch = path.match(/^\/v2\/point\/([^/]+)\/([^/]+)\/([^/]+)$/);
      if (pointMatch) {
        try {
          const [, lat, lon, dist] = pointMatch;
          const fiUrl = `https://opendata.adsb.fi/api/v2/lat/${lat}/lon/${lon}/dist/${dist}`;
          const fiRes = await fetch(fiUrl, {
            headers: { Accept: 'application/json', 'User-Agent': this.userAgent },
          });
          if (fiRes.ok) {
            const fiData = (await fiRes.json()) as T;
            const fetchedAt = Date.now();
            this.cache.set(path, { data: fiData, fetchedAt, expiresAt: fetchedAt + ttlMs });
            return {
              data: fiData,
              cached: false,
              stale: false,
              fetchedAt,
              backoffActive: true,
              warning: `adsb.lol rate-limited (${message}); using opendata.adsb.fi fallback.`,
            };
          }
        } catch {
          // ignore fallback error and throw original
        }
      }

      throw new Error(`Failed to fetch ${path}: ${message}`);
    } finally {
      clearTimeout(timeout);
    }
  }

  private pruneCacheIfLarge(): void {
    if (this.cache.size < 200) return;
    const now = Date.now();
    for (const [key, entry] of this.cache.entries()) {
      if (now > entry.expiresAt + 60_000) {
        this.cache.delete(key);
      }
    }
  }
}
