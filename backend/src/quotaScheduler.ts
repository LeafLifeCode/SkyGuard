import { parseOpenSkyStates, type GlobalPoller } from './globalPoller.js';
import {
  OpenSkyBudgetGovernor,
  parseHeaderRetryAfterMs,
  type BudgetIntervals,
  type PersistedQuotaState,
  type ProviderBreakerSnapshot,
  type SchedulerProviderId,
} from './quotaGovernor.js';
import type { BBox } from './providers.js';
import type { RawAircraft } from './riskEngine.js';

export type SchedulerMode = 'global' | 'single' | 'degraded';

export interface ClientPresence {
  clientId: string;
  visible: boolean;
  lastSeenAt: number;
  selectedHex: string | null;
  viewportBBox: BBox | null;
}

export interface SchedulerDiagnostics {
  mode: SchedulerMode;
  paused: boolean;
  degradedBadge: string | null;
  currentIntervalMs: number;
  globalIntervalMs: number;
  singleIntervalMs: number;
  activeClients: number;
  visibleClients: number;
  selectedHex: string | null;
  lastPollAt: number | null;
  lastDegradedAt: number | null;
  quota: PersistedQuotaState & {
    budgetMinGlobalMs: number;
    budgetMinSingleMs: number;
    msToReset: number;
  };
  breakers: ProviderBreakerSnapshot[];
}

export interface SchedulerUpdateEvent {
  mode: SchedulerMode;
  degradedBadge: string | null;
  paused: boolean;
  fetchedAt: number;
  stale: boolean;
  currentIntervalMs: number;
}

export interface QuotaSchedulerOptions {
  userAgent: string;
  openSkyBaseUrl?: string;
  adsbFiBaseUrl?: string;
  airplanesLiveBaseUrl?: string;
  adsbLolBaseUrl?: string;
  adsbLolApiKey?: string;
  fetchFn?: typeof fetch;
  nowFn?: () => number;
  clientTimeoutMs?: number;
  degradedMinIntervalMs?: number;
}

const DEGRADED_BADGE_TEXT = 'DEGRADED: viewport only';

export function buildSmallBBoxAround(lat: number, lon: number, maxAreaSqDeg = 25): BBox {
  // Keep area <= 25 sq deg (e.g. 4 deg x 4 deg = 16 sq deg) so OpenSky charges 1 credit
  const halfSpan = Math.min(2.0, Math.sqrt(maxAreaSqDeg) / 2);
  return {
    minLat: Math.max(-90, lat - halfSpan),
    maxLat: Math.min(90, lat + halfSpan),
    minLon: Math.max(-180, lon - halfSpan),
    maxLon: Math.min(180, lon + halfSpan),
  };
}

export function bboxCenterAndRadiusNm(bbox: BBox | null): { lat: number; lon: number; radiusNm: number } {
  if (!bbox) {
    return { lat: 20.5937, lon: 78.9629, radiusNm: 250 };
  }
  const lat = (bbox.minLat + bbox.maxLat) / 2;
  const lon = (bbox.minLon + bbox.maxLon) / 2;
  const latNm = Math.abs(bbox.maxLat - bbox.minLat) * 30;
  const lonNm = Math.abs(bbox.maxLon - bbox.minLon) * 30 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const radiusNm = Math.max(25, Math.min(250, Math.round(Math.hypot(latNm, lonNm))));
  return { lat, lon, radiusNm };
}

export class QuotaScheduler {
  private readonly globalPoller: GlobalPoller;
  readonly governor: OpenSkyBudgetGovernor;
  private readonly userAgent: string;
  private readonly openSkyBaseUrl: string;
  private readonly adsbFiBaseUrl: string;
  private readonly airplanesLiveBaseUrl: string;
  private readonly adsbLolBaseUrl: string;
  private readonly adsbLolApiKey?: string;
  private readonly fetchFn: typeof fetch;
  private readonly nowFn: () => number;
  private readonly clientTimeoutMs: number;
  private readonly degradedMinIntervalMs: number;

  private readonly clients = new Map<string, ClientPresence>();
  private readonly listeners = new Set<(ev: SchedulerUpdateEvent) => void>();

  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private pollInFlight = false;
  private lastPollAt: number | null = null;
  private lastDegradedAt: number | null = null;
  private lastRadiusReqAt = 0;

  constructor(
    globalPoller: GlobalPoller,
    governor: OpenSkyBudgetGovernor,
    options: QuotaSchedulerOptions
  ) {
    this.globalPoller = globalPoller;
    this.governor = governor;
    this.userAgent = options.userAgent;
    this.openSkyBaseUrl = (options.openSkyBaseUrl ?? 'https://opensky-network.org/api').replace(/\/+$/, '');
    this.adsbFiBaseUrl = (options.adsbFiBaseUrl ?? 'https://opendata.adsb.fi/api/v2').replace(/\/+$/, '');
    this.airplanesLiveBaseUrl = (options.airplanesLiveBaseUrl ?? 'https://api.airplanes.live/v2').replace(/\/+$/, '');
    this.adsbLolBaseUrl = (options.adsbLolBaseUrl ?? 'https://api.adsb.lol').replace(/\/+$/, '');
    this.adsbLolApiKey = options.adsbLolApiKey?.trim() || undefined;
    this.fetchFn = options.fetchFn ?? fetch;
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.clientTimeoutMs = options.clientTimeoutMs ?? 45_000;
    this.degradedMinIntervalMs = Math.max(1000, options.degradedMinIntervalMs ?? 1200);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.scheduleNext(100);
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  subscribe(listener: (ev: SchedulerUpdateEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitUpdate(stale: boolean): void {
    const mode = this.getMode();
    const ev: SchedulerUpdateEvent = {
      mode,
      degradedBadge: mode === 'degraded' ? DEGRADED_BADGE_TEXT : null,
      paused: !this.hasVisibleClient(),
      fetchedAt: this.nowFn(),
      stale,
      currentIntervalMs: this.getCurrentIntervalMs(),
    };
    for (const fn of this.listeners) {
      try {
        fn(ev);
      } catch {
        // ignore listener errors
      }
    }
  }

  private pruneClients(): void {
    const cutoff = this.nowFn() - this.clientTimeoutMs;
    for (const [id, c] of this.clients.entries()) {
      if (c.lastSeenAt < cutoff) {
        this.clients.delete(id);
      }
    }
  }

  heartbeat(input: {
    clientId: string;
    visible: boolean;
    selectedHex?: string | null;
    viewportBBox?: BBox | null;
  }): { resumed: boolean } {
    const wasPaused = !this.hasVisibleClient();
    const now = this.nowFn();
    const prev = this.clients.get(input.clientId);
    this.clients.set(input.clientId, {
      clientId: input.clientId,
      visible: input.visible,
      lastSeenAt: now,
      selectedHex:
        input.selectedHex !== undefined
          ? (input.selectedHex ? input.selectedHex.trim().toLowerCase() : null)
          : (prev?.selectedHex ?? null),
      viewportBBox:
        input.viewportBBox !== undefined ? input.viewportBBox : (prev?.viewportBBox ?? null),
    });
    this.pruneClients();

    const isVisibleNow = this.hasVisibleClient();
    const resumed = wasPaused && isVisibleNow;
    if (resumed && this.running) {
      this.scheduleNext(10);
    }
    return { resumed };
  }

  removeClient(clientId: string): void {
    this.clients.delete(clientId);
    this.pruneClients();
  }

  hasVisibleClient(): boolean {
    this.pruneClients();
    for (const c of this.clients.values()) {
      if (c.visible) return true;
    }
    return false;
  }

  private getActiveSelectedHex(): string | null {
    this.pruneClients();
    for (const c of this.clients.values()) {
      if (c.visible && c.selectedHex) return c.selectedHex;
    }
    return null;
  }

  private getActiveViewportBBox(): BBox | null {
    this.pruneClients();
    for (const c of this.clients.values()) {
      if (c.visible && c.viewportBBox) return c.viewportBBox;
    }
    return null;
  }

  getMode(): SchedulerMode {
    const osState = this.governor.breakers.opensky.getState();
    if (osState === 'open') {
      return 'degraded';
    }
    if (this.getActiveSelectedHex()) {
      return 'single';
    }
    return 'global';
  }

  getCurrentIntervalMs(): number {
    const intervals = this.governor.getIntervals();
    const mode = this.getMode();
    if (mode === 'degraded') return Math.max(this.degradedMinIntervalMs, 5000);
    if (mode === 'single') return intervals.singleIntervalMs;
    return intervals.globalIntervalMs;
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.tick();
    }, Math.max(10, delayMs));
  }

  async tick(): Promise<void> {
    if (this.pollInFlight) return;
    if (!this.hasVisibleClient()) {
      if (this.running) this.scheduleNext(5000);
      return;
    }

    this.pollInFlight = true;
    try {
      const osState = this.governor.breakers.opensky.getState();
      if (osState === 'open') {
        await this.pollDegradedViewport();
      } else {
        const hex = this.getActiveSelectedHex();
        if (hex) {
          await this.pollSingle(hex);
        } else {
          await this.pollGlobal();
        }
      }
    } finally {
      this.pollInFlight = false;
      if (this.running) {
        this.scheduleNext(this.getCurrentIntervalMs());
      }
    }
  }

  private async buildOpenSkyHeaders(): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': this.userAgent,
    };
    const token = await this.globalPoller.getOpenSkyAccessToken().catch(() => null);
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return headers;
  }

  async pollGlobal(): Promise<boolean> {
    const breaker = this.governor.breakers.opensky;
    if (!breaker.canRequest()) {
      await this.pollDegradedViewport();
      return false;
    }

    breaker.recordAttempt();
    try {
      const headers = await this.buildOpenSkyHeaders();
      const res = await this.fetchFn(`${this.openSkyBaseUrl}/states/all`, { headers });
      this.governor.recordOpenSkyResponse({
        status: res.status,
        headers: res.headers,
        creditsCost: 4,
        errorMessage: res.ok ? null : `OpenSky HTTP ${res.status} ${res.statusText}`.trim(),
      });

      if (!res.ok) {
        if (breaker.getState() === 'open') {
          await this.pollDegradedViewport(true);
        } else {
          this.emitUpdate(true);
        }
        return false;
      }

      const payload = await res.json();
      const parsed = parseOpenSkyStates(payload);
      this.globalPoller.ingestRecords(parsed.aircraft, 'opensky', { pruneStale: true });
      this.lastPollAt = this.nowFn();
      this.emitUpdate(false);
      return true;
    } catch (err) {
      breaker.openWithBackoff(this.globalPoller.redactError(err));
      await this.pollDegradedViewport(true);
      return false;
    }
  }

  /**
   * Poll a single flight using OpenSky /states/all with icao24 AND a small bbox (<= 25 sq deg)
   * around the last known position (1 credit). Falls back to a wider bbox only if lost.
   */
  async pollSingle(hexInput: string): Promise<boolean> {
    const hex = hexInput.trim().toLowerCase();
    const breaker = this.governor.breakers.opensky;
    if (!breaker.canRequest()) {
      await this.pollDegradedViewport();
      return false;
    }

    const prev = this.globalPoller.getByHex(hex);
    const hasPos = prev && typeof prev.raw.lat === 'number' && typeof prev.raw.lon === 'number';
    const headers = await this.buildOpenSkyHeaders();

    if (hasPos) {
      const smallBox = buildSmallBBoxAround(prev.raw.lat!, prev.raw.lon!, 25);
      const smallUrl =
        `${this.openSkyBaseUrl}/states/all` +
        `?icao24=${encodeURIComponent(hex)}` +
        `&lamin=${smallBox.minLat.toFixed(4)}&lomin=${smallBox.minLon.toFixed(4)}` +
        `&lamax=${smallBox.maxLat.toFixed(4)}&lomax=${smallBox.maxLon.toFixed(4)}`;

      breaker.recordAttempt();
      try {
        const res = await this.fetchFn(smallUrl, { headers });
        this.governor.recordOpenSkyResponse({
          status: res.status,
          headers: res.headers,
          creditsCost: 1,
          errorMessage: res.ok ? null : `OpenSky HTTP ${res.status}`,
        });

        if (!res.ok) {
          this.emitUpdate(true);
          return false;
        }

        const payload = await res.json();
        const parsed = parseOpenSkyStates(payload);
        if (parsed.aircraft.length > 0) {
          this.globalPoller.ingestRecords(parsed.aircraft, 'opensky', { pruneStale: false });
          this.lastPollAt = this.nowFn();
          this.emitUpdate(false);
          return true;
        }
        // Aircraft moved out of small bbox -> fall back to wider bbox below
      } catch (err) {
        breaker.openWithBackoff(this.globalPoller.redactError(err));
        this.emitUpdate(true);
        return false;
      }
    }

    // Wider fallback (no bbox or wide bbox) when aircraft is lost / unknown position
    if (!breaker.canRequest()) {
      return false;
    }
    breaker.recordAttempt();
    try {
      const wideUrl = `${this.openSkyBaseUrl}/states/all?icao24=${encodeURIComponent(hex)}`;
      const res = await this.fetchFn(wideUrl, { headers });
      this.governor.recordOpenSkyResponse({
        status: res.status,
        headers: res.headers,
        creditsCost: 4,
        errorMessage: res.ok ? null : `OpenSky HTTP ${res.status}`,
      });

      if (!res.ok) {
        this.emitUpdate(true);
        return false;
      }

      const payload = await res.json();
      const parsed = parseOpenSkyStates(payload);
      if (parsed.aircraft.length > 0) {
        this.globalPoller.ingestRecords(parsed.aircraft, 'opensky', { pruneStale: false });
      }
      this.lastPollAt = this.nowFn();
      this.emitUpdate(false);
      return parsed.aircraft.length > 0;
    } catch (err) {
      breaker.openWithBackoff(err instanceof Error ? err.message : String(err));
      this.emitUpdate(true);
      return false;
    }
  }

  /**
   * Degraded viewport mode: queries adsb.fi, airplanes.live, or adsb.lol (<=250 nm, ~1 req/s).
   * Keeps existing global snapshot marked stale while updating viewport targets.
   */
  async pollDegradedViewport(force = false): Promise<boolean> {
    const now = this.nowFn();
    if (!force && now - this.lastRadiusReqAt < 1000) {
      return false;
    }

    const { lat, lon, radiusNm } = bboxCenterAndRadiusNm(this.getActiveViewportBBox());
    const clampedRadius = Math.min(250, Math.max(10, radiusNm));

    const candidates: Array<{
      id: SchedulerProviderId;
      url: string;
      headers: Record<string, string>;
    }> = [
      {
        id: 'adsb_fi',
        url: `${this.adsbFiBaseUrl}/lat/${lat.toFixed(4)}/lon/${lon.toFixed(4)}/dist/${clampedRadius}`,
        headers: { Accept: 'application/json', 'User-Agent': this.userAgent },
      },
      {
        id: 'airplanes_live',
        url: `${this.airplanesLiveBaseUrl}/point/${lat.toFixed(4)}/${lon.toFixed(4)}/${clampedRadius}`,
        headers: { Accept: 'application/json', 'User-Agent': this.userAgent },
      },
      {
        id: 'adsb_lol',
        url: `${this.adsbLolBaseUrl}/v2/lat/${lat.toFixed(4)}/lon/${lon.toFixed(4)}/dist/${clampedRadius}`,
        headers: {
          Accept: 'application/json',
          'User-Agent': this.userAgent,
          ...(this.adsbLolApiKey ? { 'X-Api-Key': this.adsbLolApiKey } : {}),
        },
      },
    ];

    for (const candidate of candidates) {
      const breaker = this.governor.breakers[candidate.id];
      if (!breaker.canRequest()) continue;

      this.lastRadiusReqAt = this.nowFn();
      breaker.recordAttempt();
      try {
        const res = await this.fetchFn(candidate.url, { headers: candidate.headers });
        if (!res.ok) {
          const retryMs = parseHeaderRetryAfterMs(res.headers.get('retry-after'), this.nowFn());
          breaker.openWithBackoff(`${candidate.id} HTTP ${res.status}`, {
            isRateLimit: res.status === 429,
            retryAfterMs: retryMs,
          });
          continue;
        }
        const json = (await res.json()) as { ac?: RawAircraft[]; aircraft?: RawAircraft[] };
        const rawList = Array.isArray(json.ac) ? json.ac : Array.isArray(json.aircraft) ? json.aircraft : [];
        const normalized = rawList
          .filter((a) => a && typeof a.hex === 'string')
          .map((a) => ({
            ...a,
            hex: a.hex.toLowerCase(),
            source_provider: candidate.id === 'airplanes_live' ? ('adsb_fi' as const) : candidate.id,
          }));

        breaker.recordSuccess();
        if (normalized.length > 0) {
          this.globalPoller.ingestRecords(normalized, normalized[0].source_provider, { pruneStale: false });
        }
        this.lastDegradedAt = this.nowFn();
        this.emitUpdate(true);
        return true;
      } catch (err) {
        breaker.openWithBackoff(err instanceof Error ? err.message : String(err));
      }
    }

    this.emitUpdate(true);
    return false;
  }

  getDiagnostics(): SchedulerDiagnostics {
    this.pruneClients();
    const intervals: BudgetIntervals = this.governor.getIntervals();
    const quota = this.governor.getQuotaState();
    const mode = this.getMode();
    let visibleClients = 0;
    for (const c of this.clients.values()) {
      if (c.visible) visibleClients += 1;
    }

    return {
      mode,
      paused: visibleClients === 0,
      degradedBadge: mode === 'degraded' ? DEGRADED_BADGE_TEXT : null,
      currentIntervalMs: this.getCurrentIntervalMs(),
      globalIntervalMs: intervals.globalIntervalMs,
      singleIntervalMs: intervals.singleIntervalMs,
      activeClients: this.clients.size,
      visibleClients,
      selectedHex: this.getActiveSelectedHex(),
      lastPollAt: this.lastPollAt,
      lastDegradedAt: this.lastDegradedAt,
      quota: {
        ...quota,
        budgetMinGlobalMs: intervals.budgetMinGlobalMs,
        budgetMinSingleMs: intervals.budgetMinSingleMs,
        msToReset: intervals.msToReset,
      },
      breakers: this.governor.getBreakerSnapshots(),
    };
  }
}
