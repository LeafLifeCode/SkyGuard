import {
  getClientIdLast4,
  OPENSKY_TOKEN_URL,
  redactSecrets,
} from './openskyAuth.js';
import {
  parseRetryAfterMs,
  ProviderHttpError,
  type BBox,
  type ProviderId,
} from './providers.js';
import { inBBox } from './regionPoller.js';
import {
  scoreAircraft,
  type ProfileId,
  type RawAircraft,
  type RiskProfilesConfig,
  type ScoredAircraft,
} from './riskEngine.js';

export interface StoredAircraftRecord {
  raw: RawAircraft & { source_provider: ProviderId };
  scored: ScoredAircraft;
  source_provider: ProviderId;
  last_seen: number;
  isEmergency: boolean;
  isMilitary: boolean;
  enrichedAt?: number;
}

export interface GlobalProviderStatus {
  id: 'opensky';
  name: string;
  status: 'ok' | 'degraded' | 'backoff' | 'idle';
  requestCount: number;
  successCount: number;
  errorCount: number;
  rateLimitCount: number;
  backoffUntil: number;
  lastSuccessAt: number | null;
  lastError: string | null;
  creditsUsed?: number;
  creditsRemaining?: number | null;
  oauthConfigured?: boolean;
  oauthClientIdLast4?: string | null;
  anonymousMode?: boolean;
}

export interface GlobalDiagnostics {
  totalTracked: number;
  emergencyCount: number;
  lastOpenSkyAt: number | null;
  stale: boolean;
  providers: GlobalProviderStatus[];
}

export interface OpenSkyStateParseResult {
  aircraft: Array<RawAircraft & { source_provider: 'opensky' }>;
  timeSec: number;
}

const OPENSKY_CATEGORY_MAP: Record<number, string> = {
  2: 'A1',
  3: 'A2',
  4: 'A3',
  5: 'A4',
  6: 'A5',
  7: 'A6',
  8: 'A7',
  9: 'B1',
  10: 'B2',
  11: 'B3',
  12: 'B4',
  14: 'B6',
  15: 'B7',
  16: 'C1',
  17: 'C2',
  18: 'C3',
  19: 'C4',
  20: 'C5',
};

export function parseOpenSkyStates(payload: unknown): OpenSkyStateParseResult {
  const obj = (payload && typeof payload === 'object' ? payload : {}) as {
    time?: number;
    states?: unknown[][];
  };
  const nowSec = typeof obj.time === 'number' ? obj.time : Math.floor(Date.now() / 1000);
  const states = Array.isArray(obj.states) ? obj.states : [];
  const aircraft: Array<RawAircraft & { source_provider: 'opensky' }> = [];

  for (const s of states) {
    if (!Array.isArray(s) || typeof s[0] !== 'string') continue;
    const hex = s[0].trim().toLowerCase();
    if (!hex) continue;

    const callsign = typeof s[1] === 'string' ? s[1].trim() : '';
    const timePos = typeof s[3] === 'number' ? s[3] : null;
    const lastContact = typeof s[4] === 'number' ? s[4] : null;
    const lon = typeof s[5] === 'number' ? s[5] : undefined;
    const lat = typeof s[6] === 'number' ? s[6] : undefined;
    const baroAltM = typeof s[7] === 'number' ? s[7] : null;
    const onGround = Boolean(s[8]);
    const velMs = typeof s[9] === 'number' ? s[9] : null;
    const trueTrack = typeof s[10] === 'number' ? s[10] : undefined;
    const vrMs = typeof s[11] === 'number' ? s[11] : null;
    const geoAltM = typeof s[13] === 'number' ? s[13] : null;
    const squawk = typeof s[14] === 'string' ? s[14].trim() : undefined;
    const posSource = typeof s[16] === 'number' ? s[16] : 0;
    const catNum = typeof s[17] === 'number' ? s[17] : 0;

    const seenPos =
      timePos !== null
        ? Math.max(0, nowSec - timePos)
        : lastContact !== null
          ? Math.max(0, nowSec - lastContact)
          : 10;

    aircraft.push({
      hex,
      flight: callsign || undefined,
      lat,
      lon,
      alt_baro: onGround
        ? 'ground'
        : baroAltM !== null
          ? Math.round(baroAltM * 3.28084)
          : undefined,
      alt_geom: geoAltM !== null ? Math.round(geoAltM * 3.28084) : undefined,
      gs: velMs !== null ? Math.round(velMs * 1.94384) : undefined,
      track: trueTrack,
      baro_rate: vrMs !== null ? Math.round(vrMs * 196.8504) : undefined,
      squawk,
      category: OPENSKY_CATEGORY_MAP[catNum] || undefined,
      seen_pos: seenPos,
      seen: lastContact !== null ? Math.max(0, nowSec - lastContact) : seenPos,
      type: posSource === 2 ? 'mlat' : posSource === 1 ? 'tisb_other' : 'adsb_icao',
      source_provider: 'opensky',
    });
  }

  return { aircraft, timeSec: nowSec };
}

export interface GlobalPollerOptions {
  userAgent: string;
  openSkyBaseUrl?: string;
  openSkyTokenUrl?: string;
  openSkyClientId?: string;
  openSkyClientSecret?: string;
  openSkyIntervalMs?: number;
  recordTtlMs?: number;
  fetchFn?: typeof fetch;
  nowFn?: () => number;
  randomFn?: () => number;
}

export class GlobalPoller {
  private readonly userAgent: string;
  private readonly openSkyBaseUrl: string;
  private readonly openSkyTokenUrl: string;
  private readonly openSkyClientId?: string;
  private readonly openSkyClientSecret?: string;
  private readonly openSkyIntervalMs: number;
  private readonly recordTtlMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly nowFn: () => number;
  private readonly randomFn: () => number;
  private readonly getConfig: () => RiskProfilesConfig | null;

  private readonly store = new Map<string, StoredAircraftRecord>();
  private oauthToken: { token: string; expiresAt: number } | null = null;

  private openSkyTimer: NodeJS.Timeout | null = null;
  private lastOpenSkyAt: number | null = null;

  private openSkyState: GlobalProviderStatus;

  constructor(getConfig: () => RiskProfilesConfig | null, options: GlobalPollerOptions) {
    this.getConfig = getConfig;
    this.userAgent = options.userAgent;
    this.openSkyBaseUrl = (options.openSkyBaseUrl ?? 'https://opensky-network.org/api').replace(/\/+$/, '');
    this.openSkyTokenUrl = options.openSkyTokenUrl ?? OPENSKY_TOKEN_URL;
    this.openSkyClientId = options.openSkyClientId?.trim() || undefined;
    this.openSkyClientSecret = options.openSkyClientSecret?.trim() || undefined;
    this.openSkyIntervalMs = Math.min(120_000, Math.max(90_000, options.openSkyIntervalMs ?? 105_000));
    this.recordTtlMs = options.recordTtlMs ?? 120_000;
    this.fetchFn = options.fetchFn ?? fetch;
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.randomFn = options.randomFn ?? (() => Math.random());

    const oauthConfigured = Boolean(this.openSkyClientId && this.openSkyClientSecret);
    this.openSkyState = {
      id: 'opensky',
      name: 'OpenSky Network',
      status: 'idle',
      requestCount: 0,
      successCount: 0,
      errorCount: 0,
      rateLimitCount: 0,
      backoffUntil: 0,
      lastSuccessAt: null,
      lastError: null,
      creditsUsed: 0,
      creditsRemaining: oauthConfigured ? 4000 : 400,
      oauthConfigured,
      oauthClientIdLast4: oauthConfigured ? getClientIdLast4(this.openSkyClientId) : null,
      anonymousMode: !oauthConfigured,
    };
  }

  start(): void {
    if (!this.openSkyTimer) {
      void this.pollOpenSkyGlobal();
      this.openSkyTimer = setInterval(() => {
        void this.pollOpenSkyGlobal();
      }, this.openSkyIntervalMs);
    }
  }

  stop(): void {
    if (this.openSkyTimer) {
      clearInterval(this.openSkyTimer);
      this.openSkyTimer = null;
    }
  }

  isAnonymousMode(): boolean {
    return !(this.openSkyClientId && this.openSkyClientSecret);
  }

  getAuthStatus(): { configured: boolean; clientIdLast4: string | null; anonymousMode: boolean } {
    const configured = Boolean(this.openSkyClientId && this.openSkyClientSecret);
    return {
      configured,
      clientIdLast4: configured ? getClientIdLast4(this.openSkyClientId) : null,
      anonymousMode: !configured,
    };
  }

  redactError(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err);
    return redactSecrets(raw, [this.openSkyClientSecret, this.oauthToken?.token]);
  }

  async getOpenSkyAccessToken(): Promise<string | null> {
    if (!this.openSkyClientId || !this.openSkyClientSecret) return null;
    const now = this.nowFn();
    if (this.oauthToken && now < this.oauthToken.expiresAt) {
      return this.oauthToken.token;
    }

    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: this.openSkyClientId,
      client_secret: this.openSkyClientSecret,
    });

    const res = await this.fetchFn(this.openSkyTokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': this.userAgent,
      },
      body: body.toString(),
    });
    if (!res.ok) {
      throw new ProviderHttpError(`OpenSky OAuth2 HTTP ${res.status}`, res.status, null);
    }
    const json = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!json.access_token) {
      throw new Error('OpenSky OAuth2 response missing access_token');
    }
    const expiresInSec = typeof json.expires_in === 'number' ? json.expires_in : 1800;
    // Refresh ~60 seconds before token expiry; cache in memory only
    this.oauthToken = {
      token: json.access_token,
      expiresAt: now + Math.max(0, expiresInSec - 60) * 1000,
    };
    return this.oauthToken.token;
  }

  private applyBackoff(state: GlobalProviderStatus, err: unknown, baseMs = 15_000): void {
    const now = this.nowFn();
    state.errorCount += 1;
    state.lastError = this.redactError(err);

    let retryAfterMs: number | null = null;
    if (err instanceof ProviderHttpError) {
      if (err.isRateLimit) state.rateLimitCount += 1;
      retryAfterMs = err.retryAfterMs;
    }

    const exp = Math.min(300_000, baseMs * 2 ** Math.min(5, state.errorCount - 1));
    const jitter = Math.round(exp * 0.25 * this.randomFn());
    const waitMs = Math.max(exp + jitter, retryAfterMs ?? 0);
    state.backoffUntil = now + waitMs;
    state.status = err instanceof ProviderHttpError && err.isRateLimit ? 'backoff' : 'degraded';
  }

  async pollOpenSkyGlobal(): Promise<void> {
    const now = this.nowFn();
    if (now < this.openSkyState.backoffUntil) return;

    this.openSkyState.requestCount += 1;
    try {
      const headers: Record<string, string> = {
        Accept: 'application/json',
        'User-Agent': this.userAgent,
      };
      const token = await this.getOpenSkyAccessToken();
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }

      const res = await this.fetchFn(`${this.openSkyBaseUrl}/states/all`, { headers });
      const remainingHdr = res.headers.get('x-rate-limit-remaining');
      if (remainingHdr !== null && Number.isFinite(Number(remainingHdr))) {
        this.openSkyState.creditsRemaining = Number(remainingHdr);
      }

      if (!res.ok) {
        const retryHdr =
          res.headers.get('retry-after') ?? res.headers.get('x-rate-limit-retry-after-seconds');
        throw new ProviderHttpError(
          `OpenSky HTTP ${res.status} ${res.statusText}`.trim(),
          res.status,
          parseRetryAfterMs(retryHdr, now)
        );
      }

      const payload = await res.json();
      const parsed = parseOpenSkyStates(payload);
      const doneAt = this.nowFn();

      this.openSkyState.successCount += 1;
      this.openSkyState.lastSuccessAt = doneAt;
      this.openSkyState.lastError = null;
      this.openSkyState.backoffUntil = 0;
      this.openSkyState.status = 'ok';
      this.openSkyState.creditsUsed = (this.openSkyState.creditsUsed ?? 0) + 4;
      if (remainingHdr === null && typeof this.openSkyState.creditsRemaining === 'number') {
        this.openSkyState.creditsRemaining = Math.max(0, this.openSkyState.creditsRemaining - 4);
      }
      this.lastOpenSkyAt = doneAt;

      this.ingestRecords(parsed.aircraft, 'opensky', { pruneStale: true });
    } catch (err) {
      this.applyBackoff(this.openSkyState, err, 20_000);
    }
  }

  getByHex(hex: string): StoredAircraftRecord | null {
    return this.store.get(hex.trim().toLowerCase()) ?? null;
  }

  findByCallsign(cs: string): StoredAircraftRecord | null {
    const target = cs.trim().toUpperCase();
    for (const rec of this.store.values()) {
      if (rec.scored.callsign.toUpperCase() === target) return rec;
    }
    return null;
  }

  ingestRecords(
    list: Array<RawAircraft & { source_provider?: ProviderId }>,
    defaultProvider: ProviderId,
    opts: { isEmergency?: boolean; isMilitary?: boolean; overrideExisting?: boolean; pruneStale?: boolean } = {}
  ): void {
    const config = this.getConfig();
    if (!config) return;
    const now = this.nowFn();

    for (const item of list) {
      if (!item.hex) continue;
      const hex = item.hex.toLowerCase();
      const provider = item.source_provider ?? defaultProvider;
      const prev = this.store.get(hex);

      const raw: RawAircraft & { source_provider: ProviderId } =
        prev && !opts.overrideExisting
          ? {
              ...prev.raw,
              ...item,
              hex,
              nic: item.nic ?? prev.raw.nic,
              nac_p: item.nac_p ?? prev.raw.nac_p,
              sil: item.sil ?? prev.raw.sil,
              r: item.r ?? prev.raw.r,
              t: item.t ?? prev.raw.t,
              source_provider: provider,
            }
          : { ...item, hex, source_provider: provider };

      const scored = scoreAircraft(raw, 'auto', [], config);
      const isEmergency =
        Boolean(opts.isEmergency) ||
        scored.squawk === '7700' ||
        scored.squawk === '7600' ||
        scored.squawk === '7500';

      this.store.set(hex, {
        raw,
        scored,
        source_provider: provider,
        last_seen: now,
        isEmergency,
        isMilitary: Boolean(opts.isMilitary) || Boolean(prev?.isMilitary),
        enrichedAt: prev?.enrichedAt,
      });
    }

    if (opts.pruneStale) {
      this.pruneOlderThan(this.recordTtlMs);
    }
  }

  pruneOlderThan(maxAgeMs = 120_000): void {
    const cutoff = this.nowFn() - maxAgeMs;
    for (const [hex, rec] of this.store.entries()) {
      if (rec.last_seen < cutoff) {
        this.store.delete(hex);
      }
    }
  }

  private getTop10Hexes(): string[] {
    return Array.from(this.store.values())
      .sort((a, b) => {
        if (a.isEmergency !== b.isEmergency) return a.isEmergency ? -1 : 1;
        if (b.scored.riskScore !== a.scored.riskScore) return b.scored.riskScore - a.scored.riskScore;
        return a.scored.hex.localeCompare(b.scored.hex);
      })
      .slice(0, 10)
      .map((r) => r.scored.hex);
  }

  query(options: {
    bbox?: BBox | null;
    profile?: ProfileId | 'all';
    limit?: number;
  } = {}): {
    ac: Array<RawAircraft & { source_provider: ProviderId; last_seen: number; isEmergency: boolean }>;
    totalGlobal: number;
    emergencyCount: number;
    stale: boolean;
    fetchedAt: number | null;
  } {
    const now = this.nowFn();
    const profile = options.profile ?? 'all';
    const bbox = options.bbox ?? null;

    const all = Array.from(this.store.values());
    let emergencyCount = 0;
    const matched: StoredAircraftRecord[] = [];

    for (const rec of all) {
      if (rec.isEmergency) emergencyCount += 1;
      if (bbox && !inBBox(rec.scored.lat, rec.scored.lon, bbox)) continue;
      if (profile !== 'all' && rec.scored.activeProfile !== profile) continue;
      matched.push(rec);
    }

    // Emergencies always shown first, then highest risk score
    matched.sort((a, b) => {
      if (a.isEmergency !== b.isEmergency) return a.isEmergency ? -1 : 1;
      if (b.scored.riskScore !== a.scored.riskScore) return b.scored.riskScore - a.scored.riskScore;
      return a.scored.hex.localeCompare(b.scored.hex);
    });

    const sliced =
      typeof options.limit === 'number' && options.limit > 0
        ? matched.slice(0, options.limit)
        : matched;

    const stale =
      this.openSkyState.status !== 'ok' &&
      (this.lastOpenSkyAt === null || now - this.lastOpenSkyAt > this.openSkyIntervalMs + 30_000);

    return {
      ac: sliced.map((r) => ({
        ...r.raw,
        source_provider: r.source_provider,
        last_seen: r.last_seen,
        isEmergency: r.isEmergency,
      })),
      totalGlobal: this.store.size,
      emergencyCount,
      stale,
      fetchedAt: this.lastOpenSkyAt,
    };
  }

  getDiagnostics(): GlobalDiagnostics {
    let emergencyCount = 0;
    for (const rec of this.store.values()) {
      if (rec.isEmergency) emergencyCount += 1;
    }
    return {
      totalTracked: this.store.size,
      emergencyCount,
      lastOpenSkyAt: this.lastOpenSkyAt,
      stale: this.openSkyState.status !== 'ok',
      providers: [this.openSkyState],
    };
  }
}
