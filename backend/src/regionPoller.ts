import {
  ProviderHttpError,
  tileToBBox,
  type BBox,
  type NormalizedAircraft,
  type ProviderAdapter,
  type ProviderAttribution,
  type ProviderId,
} from './providers.js';

export interface RegionTile {
  id: string;
  name: string;
  lat: number;
  lon: number;
  radiusNm: number;
}

export interface RegionTilesConfig {
  region: string;
  label: string;
  defaultCenter: { lat: number; lon: number };
  staggerDelayMs: number;
  cacheTtlMs: number;
  tiles: RegionTile[];
}

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface ProviderDiagnostics {
  id: ProviderId;
  name: string;
  configured: boolean;
  circuitState: CircuitState;
  backoffUntil: number;
  consecutiveFailures: number;
  requestCount: number;
  successCount: number;
  errorCount: number;
  rateLimitCount: number;
  lastSuccessAt: number | null;
  lastErrorAt: number | null;
  lastError: string | null;
}

export interface TileDiagnostics {
  id: string;
  name: string;
  lat: number;
  lon: number;
  radiusNm: number;
  aircraftCount: number;
  fetchedAt: number | null;
  stale: boolean;
  provider: ProviderId | null;
  successCount: number;
  failureCount: number;
  lastError: string | null;
}

export interface PollerDiagnostics {
  region: string;
  label: string;
  cacheTtlMs: number;
  staggerDelayMs: number;
  lastSweepAt: number | null;
  isPolling: boolean;
  totalRequests: number;
  total429s: number;
  tileSuccessCount: number;
  tileFailureCount: number;
  totalTiles: number;
  providers: ProviderDiagnostics[];
  tiles: TileDiagnostics[];
}

export interface RegionQueryOptions {
  bbox?: BBox | null;
  mode?: 'region' | 'viewport';
  lat?: number | null;
  lon?: number | null;
  radiusNm?: number | null;
  tileId?: string | null;
  waitForInitial?: boolean;
}

export interface RegionAircraftResponse {
  ac: NormalizedAircraft[];
  total: number;
  meta: {
    cached: boolean;
    stale: boolean;
    fetchedAt: number | null;
    mode: 'region' | 'viewport';
    region: string;
    activeTiles: string[];
    tileSuccessCount: number;
    tileTotalCount: number;
    providersUsed: ProviderId[];
    attributions: ProviderAttribution[];
    warning: string | null;
  };
}

interface TileCacheEntry {
  tile: RegionTile;
  aircraft: NormalizedAircraft[];
  fetchedAt: number | null;
  expiresAt: number;
  provider: ProviderId | null;
  lastError: string | null;
  successCount: number;
  failureCount: number;
}

interface ProviderRuntimeState {
  adapter: ProviderAdapter;
  circuitState: CircuitState;
  consecutiveFailures: number;
  backoffUntil: number;
  requestCount: number;
  successCount: number;
  errorCount: number;
  rateLimitCount: number;
  lastSuccessAt: number | null;
  lastErrorAt: number | null;
  lastError: string | null;
}

export function haversineNm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R_NM = 3440.065;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_NM * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function inBBox(lat: number | undefined | null, lon: number | undefined | null, bbox: BBox): boolean {
  if (typeof lat !== 'number' || typeof lon !== 'number') return false;
  if (lat < bbox.minLat || lat > bbox.maxLat) return false;
  if (bbox.minLon <= bbox.maxLon) {
    return lon >= bbox.minLon && lon <= bbox.maxLon;
  }
  return lon >= bbox.minLon || lon <= bbox.maxLon;
}

export function tileIntersectsBBox(tile: RegionTile, bbox: BBox): boolean {
  const clampedLat = Math.max(bbox.minLat, Math.min(bbox.maxLat, tile.lat));
  let clampedLon: number;
  if (bbox.minLon <= bbox.maxLon) {
    clampedLon = Math.max(bbox.minLon, Math.min(bbox.maxLon, tile.lon));
  } else {
    clampedLon = tile.lon >= bbox.minLon || tile.lon <= bbox.maxLon ? tile.lon : bbox.minLon;
  }
  return haversineNm(tile.lat, tile.lon, clampedLat, clampedLon) <= tile.radiusNm;
}

function getSeenPosRank(ac: NormalizedAircraft): number {
  if (typeof ac.seen_pos === 'number' && Number.isFinite(ac.seen_pos)) return ac.seen_pos;
  if (typeof ac.seen === 'number' && Number.isFinite(ac.seen)) return ac.seen;
  return Number.POSITIVE_INFINITY;
}

export function mergeAircraftByHex(lists: NormalizedAircraft[][]): NormalizedAircraft[] {
  const byHex = new Map<string, NormalizedAircraft>();
  for (const list of lists) {
    for (const ac of list) {
      if (!ac.hex) continue;
      const hex = ac.hex.toLowerCase();
      const existing = byHex.get(hex);
      if (!existing) {
        byHex.set(hex, { ...ac, hex });
        continue;
      }
      const nextRank = getSeenPosRank(ac);
      const prevRank = getSeenPosRank(existing);
      const nextHasPos = typeof ac.lat === 'number' && typeof ac.lon === 'number';
      const prevHasPos = typeof existing.lat === 'number' && typeof existing.lon === 'number';
      if (nextRank < prevRank || (nextRank === prevRank && nextHasPos && !prevHasPos)) {
        byHex.set(hex, { ...ac, hex });
      }
    }
  }
  return Array.from(byHex.values());
}

export interface RegionPollerOptions {
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  circuitBreakerThreshold?: number;
  requestTimeoutMs?: number;
  nowFn?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  randomFn?: () => number;
}

export class RegionPoller {
  private readonly config: RegionTilesConfig;
  private readonly cacheTtlMs: number;
  private readonly staggerDelayMs: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly circuitBreakerThreshold: number;
  private readonly requestTimeoutMs: number;
  private readonly nowFn: () => number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly randomFn: () => number;

  private readonly providerStates: ProviderRuntimeState[];
  private readonly tileCache = new Map<string, TileCacheEntry>();
  private pollTimer: NodeJS.Timeout | null = null;
  private activeSweep: Promise<void> | null = null;
  private lastSweepAt: number | null = null;

  constructor(
    config: RegionTilesConfig,
    providers: ProviderAdapter[],
    options: RegionPollerOptions = {}
  ) {
    this.config = config;
    this.cacheTtlMs = Math.min(15_000, Math.max(10_000, config.cacheTtlMs || 12_000));
    this.staggerDelayMs = Math.max(0, config.staggerDelayMs ?? 1000);
    this.baseBackoffMs = options.baseBackoffMs ?? 5000;
    this.maxBackoffMs = options.maxBackoffMs ?? 120_000;
    this.circuitBreakerThreshold = options.circuitBreakerThreshold ?? 3;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 9000;
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.sleepFn =
      options.sleepFn ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.randomFn = options.randomFn ?? (() => Math.random());

    this.providerStates = providers.map((adapter) => ({
      adapter,
      circuitState: 'CLOSED',
      consecutiveFailures: 0,
      backoffUntil: 0,
      requestCount: 0,
      successCount: 0,
      errorCount: 0,
      rateLimitCount: 0,
      lastSuccessAt: null,
      lastErrorAt: null,
      lastError: null,
    }));

    for (const tile of config.tiles) {
      this.tileCache.set(tile.id, {
        tile,
        aircraft: [],
        fetchedAt: null,
        expiresAt: 0,
        provider: null,
        lastError: null,
        successCount: 0,
        failureCount: 0,
      });
    }
  }

  start(intervalMs = this.cacheTtlMs): void {
    if (this.pollTimer) return;
    void this.pollTiles();
    this.pollTimer = setInterval(() => {
      void this.pollTiles();
    }, Math.max(10_000, intervalMs));
  }

  stop(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private async fetchTileWithFallback(
    tile: RegionTile
  ): Promise<{ aircraft: NormalizedAircraft[]; provider: ProviderId }> {
    const bbox = tileToBBox(tile.lat, tile.lon, tile.radiusNm);
    const errors: string[] = [];

    for (const state of this.providerStates) {
      if (!state.adapter.isConfigured()) continue;
      const now = this.nowFn();

      if (state.circuitState === 'OPEN') {
        if (now < state.backoffUntil) {
          errors.push(`${state.adapter.name}: circuit OPEN`);
          continue;
        }
        state.circuitState = 'HALF_OPEN';
      } else if (now < state.backoffUntil) {
        errors.push(`${state.adapter.name}: backoff active`);
        continue;
      }

      state.requestCount += 1;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);

      try {
        const aircraft = await state.adapter.fetchTile(
          {
            lat: tile.lat,
            lon: tile.lon,
            radiusNm: tile.radiusNm,
            bbox,
          },
          controller.signal
        );
        const doneAt = this.nowFn();
        state.circuitState = 'CLOSED';
        state.consecutiveFailures = 0;
        state.backoffUntil = 0;
        state.successCount += 1;
        state.lastSuccessAt = doneAt;
        state.lastError = null;
        return { aircraft, provider: state.adapter.id };
      } catch (err) {
        const failAt = this.nowFn();
        const message = err instanceof Error ? err.message : String(err);
        state.errorCount += 1;
        state.consecutiveFailures += 1;
        state.lastErrorAt = failAt;
        state.lastError = message;

        let retryAfterMs: number | null = null;
        if (err instanceof ProviderHttpError) {
          if (err.isRateLimit) state.rateLimitCount += 1;
          retryAfterMs = err.retryAfterMs;
        }

        const expMs = Math.min(
          this.maxBackoffMs,
          this.baseBackoffMs * 2 ** Math.max(0, state.consecutiveFailures - 1)
        );
        const jitterMs = Math.round(expMs * 0.3 * this.randomFn());
        const waitMs = Math.max(expMs + jitterMs, retryAfterMs ?? 0);
        state.backoffUntil = failAt + waitMs;

        if (
          state.circuitState === 'HALF_OPEN' ||
          state.consecutiveFailures >= this.circuitBreakerThreshold ||
          (err instanceof ProviderHttpError && err.isRateLimit)
        ) {
          state.circuitState = 'OPEN';
        }

        errors.push(`${state.adapter.name}: ${message}`);
      } finally {
        clearTimeout(timer);
      }
    }

    throw new Error(errors.join(' | ') || 'All providers unavailable');
  }

  async pollTiles(tileIds?: string[]): Promise<void> {
    if (this.activeSweep) {
      return this.activeSweep;
    }

    const targets = tileIds?.length
      ? this.config.tiles.filter((t) => tileIds.includes(t.id))
      : this.config.tiles;

    this.activeSweep = (async () => {
      try {
        for (let i = 0; i < targets.length; i += 1) {
          if (i > 0 && this.staggerDelayMs > 0) {
            await this.sleepFn(this.staggerDelayMs);
          }
          const tile = targets[i];
          const entry = this.tileCache.get(tile.id);
          if (!entry) continue;

          try {
            const { aircraft, provider } = await this.fetchTileWithFallback(tile);
            const now = this.nowFn();
            entry.aircraft = aircraft;
            entry.fetchedAt = now;
            entry.expiresAt = now + this.cacheTtlMs;
            entry.provider = provider;
            entry.lastError = null;
            entry.successCount += 1;
          } catch (err) {
            entry.lastError = err instanceof Error ? err.message : String(err);
            entry.failureCount += 1;
          }
        }
        this.lastSweepAt = this.nowFn();
      } finally {
        this.activeSweep = null;
      }
    })();

    return this.activeSweep;
  }

  private selectTiles(options: RegionQueryOptions): RegionTile[] {
    if (options.tileId) {
      const match = this.config.tiles.find(
        (t) => t.id.toLowerCase() === options.tileId!.toLowerCase()
      );
      if (match) return [match];
    }

    if (options.mode === 'viewport' && options.bbox) {
      return this.config.tiles.filter((t) => tileIntersectsBBox(t, options.bbox!));
    }

    if (
      typeof options.lat === 'number' &&
      typeof options.lon === 'number' &&
      typeof options.radiusNm === 'number'
    ) {
      const reqBBox = tileToBBox(options.lat, options.lon, options.radiusNm);
      const intersecting = this.config.tiles.filter((t) => tileIntersectsBBox(t, reqBBox));
      if (intersecting.length > 0) return intersecting;
    }

    return this.config.tiles;
  }

  async getAircraft(options: RegionQueryOptions = {}): Promise<RegionAircraftResponse> {
    const selectedTiles = this.selectTiles(options);
    const now = this.nowFn();

    const anyNeverFetched = selectedTiles.some((t) => this.tileCache.get(t.id)?.fetchedAt === null);
    const anyExpired = selectedTiles.some((t) => (this.tileCache.get(t.id)?.expiresAt ?? 0) <= now);

    if (options.waitForInitial && anyNeverFetched) {
      await this.pollTiles(selectedTiles.map((t) => t.id));
    } else if (anyExpired && !this.activeSweep) {
      void this.pollTiles(selectedTiles.map((t) => t.id));
    }

    const afterNow = this.nowFn();
    const lists: NormalizedAircraft[][] = [];
    const providersUsed = new Set<ProviderId>();
    const warnings: string[] = [];
    let stale = false;
    let latestFetchedAt: number | null = null;
    let tileSuccessCount = 0;

    for (const tile of selectedTiles) {
      const entry = this.tileCache.get(tile.id);
      if (!entry) continue;
      lists.push(entry.aircraft);
      if (entry.provider) providersUsed.add(entry.provider);
      if (entry.fetchedAt !== null) {
        if (latestFetchedAt === null || entry.fetchedAt > latestFetchedAt) {
          latestFetchedAt = entry.fetchedAt;
        }
      }
      if (entry.lastError) {
        stale = true;
        warnings.push(`${tile.name}: ${entry.lastError}`);
      } else if (entry.fetchedAt === null || entry.expiresAt <= afterNow) {
        stale = true;
      } else {
        tileSuccessCount += 1;
      }
    }

    let merged = mergeAircraftByHex(lists);

    if (options.bbox) {
      merged = merged.filter((ac) => inBBox(ac.lat, ac.lon, options.bbox!));
    } else if (
      typeof options.lat === 'number' &&
      typeof options.lon === 'number' &&
      typeof options.radiusNm === 'number'
    ) {
      merged = merged.filter((ac) => {
        if (typeof ac.lat !== 'number' || typeof ac.lon !== 'number') return false;
        return haversineNm(options.lat!, options.lon!, ac.lat, ac.lon) <= options.radiusNm!;
      });
    }

    const attributions: ProviderAttribution[] = this.providerStates
      .filter((s) => s.adapter.isConfigured())
      .map((s) => ({
        id: s.adapter.id,
        name: s.adapter.name,
        attribution: s.adapter.attribution,
        url: s.adapter.attributionUrl,
      }));

    return {
      ac: merged,
      total: merged.length,
      meta: {
        cached: true,
        stale,
        fetchedAt: latestFetchedAt,
        mode: options.mode === 'viewport' ? 'viewport' : 'region',
        region: this.config.region,
        activeTiles: selectedTiles.map((t) => t.id),
        tileSuccessCount,
        tileTotalCount: selectedTiles.length,
        providersUsed: Array.from(providersUsed),
        attributions,
        warning: warnings.length > 0 ? warnings.slice(0, 3).join(' | ') : null,
      },
    };
  }

  getDiagnostics(): PollerDiagnostics {
    const now = this.nowFn();
    let totalRequests = 0;
    let total429s = 0;
    let tileSuccessCount = 0;
    let tileFailureCount = 0;

    const providers: ProviderDiagnostics[] = this.providerStates.map((s) => {
      totalRequests += s.requestCount;
      total429s += s.rateLimitCount;
      return {
        id: s.adapter.id,
        name: s.adapter.name,
        configured: s.adapter.isConfigured(),
        circuitState: s.circuitState,
        backoffUntil: s.backoffUntil,
        consecutiveFailures: s.consecutiveFailures,
        requestCount: s.requestCount,
        successCount: s.successCount,
        errorCount: s.errorCount,
        rateLimitCount: s.rateLimitCount,
        lastSuccessAt: s.lastSuccessAt,
        lastErrorAt: s.lastErrorAt,
        lastError: s.lastError,
      };
    });

    const tiles: TileDiagnostics[] = this.config.tiles.map((t) => {
      const entry = this.tileCache.get(t.id)!;
      tileSuccessCount += entry.successCount;
      tileFailureCount += entry.failureCount;
      const isStale =
        entry.fetchedAt === null || entry.expiresAt <= now || entry.lastError !== null;
      return {
        id: t.id,
        name: t.name,
        lat: t.lat,
        lon: t.lon,
        radiusNm: t.radiusNm,
        aircraftCount: entry.aircraft.length,
        fetchedAt: entry.fetchedAt,
        stale: isStale,
        provider: entry.provider,
        successCount: entry.successCount,
        failureCount: entry.failureCount,
        lastError: entry.lastError,
      };
    });

    return {
      region: this.config.region,
      label: this.config.label,
      cacheTtlMs: this.cacheTtlMs,
      staggerDelayMs: this.staggerDelayMs,
      lastSweepAt: this.lastSweepAt,
      isPolling: this.activeSweep !== null,
      totalRequests,
      total429s,
      tileSuccessCount,
      tileFailureCount,
      totalTiles: this.config.tiles.length,
      providers,
      tiles,
    };
  }
}
