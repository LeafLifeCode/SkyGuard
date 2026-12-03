import type { AdsbProxyClient } from './adsbProxy.js';
import {
  normalizeAltitude,
  scoreAircraft,
  type AircraftSample,
  type ProfileId,
  type RawAircraft,
  type RiskProfilesConfig,
  type ScoredAircraft,
} from './riskEngine.js';

export interface BBox {
  minLat: number;
  minLon: number;
  maxLat: number;
  maxLon: number;
}

export interface CompactFlight {
  hex: string;
  callsign: string;
  lat: number | null;
  lon: number | null;
  alt: number | null;
  gnd: boolean;
  gs: number | null;
  trk: number | null;
  vr: number | null;
  sqk: string;
  type: string;
  reg: string;
  src: string;
  risk: number;
  conf: number;
  confLabel: 'High' | 'Medium' | 'Low';
  lowQ: boolean;
  stale: boolean;
  prof: ProfileId;
  priv: boolean;
  reasons: string[];
}

export interface GlobalQueryOptions {
  bbox?: BBox | null;
  minRisk?: number;
  squawk?: string;
  profile?: ProfileId | 'all';
  minConf?: number;
  hideLowConf?: boolean;
  q?: string;
  limit?: number;
  offset?: number;
  compact?: boolean;
}

// Strategic 250nm-radius global hubs covering major aviation corridors
const GLOBAL_TILES: ReadonlyArray<{ name: string; lat: number; lon: number }> = [
  { name: 'London/UK', lat: 51.5, lon: -0.1 },
  { name: 'Frankfurt/EU', lat: 50.0, lon: 8.6 },
  { name: 'Madrid/SW-EU', lat: 40.4, lon: -3.7 },
  { name: 'Rome/Med', lat: 41.9, lon: 12.5 },
  { name: 'Istanbul/SE-EU', lat: 41.0, lon: 29.0 },
  { name: 'NewYork/US-E', lat: 40.7, lon: -74.0 },
  { name: 'Chicago/US-C', lat: 41.9, lon: -87.6 },
  { name: 'Atlanta/US-SE', lat: 33.7, lon: -84.4 },
  { name: 'Dallas/US-S', lat: 32.8, lon: -96.8 },
  { name: 'LosAngeles/US-W', lat: 33.9, lon: -118.4 },
  { name: 'Seattle/US-NW', lat: 47.6, lon: -122.3 },
  { name: 'Dubai/ME', lat: 25.2, lon: 55.3 },
  { name: 'Delhi/IN-N', lat: 28.6, lon: 77.2 },
  { name: 'Mumbai/IN-W', lat: 19.1, lon: 72.9 },
  { name: 'Singapore/SEA', lat: 1.4, lon: 104.0 },
  { name: 'HongKong/E-Asia', lat: 22.3, lon: 114.2 },
  { name: 'Tokyo/JP', lat: 35.5, lon: 139.8 },
  { name: 'Sydney/AU', lat: -33.9, lon: 151.2 },
  { name: 'SaoPaulo/SA', lat: -23.5, lon: -46.6 },
  { name: 'Johannesburg/AF', lat: -26.2, lon: 28.0 },
];

export function parseBBox(raw: unknown): BBox | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const parts = raw.split(',').map((p) => Number(p.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  const [minLat, minLon, maxLat, maxLon] = parts;
  return {
    minLat: Math.max(-90, Math.min(90, minLat)),
    minLon: Math.max(-180, Math.min(180, minLon)),
    maxLat: Math.max(-90, Math.min(90, maxLat)),
    maxLon: Math.max(-180, Math.min(180, maxLon)),
  };
}

export function inBBox(lat: number | null, lon: number | null, bbox: BBox): boolean {
  if (lat === null || lon === null) return false;
  if (lat < bbox.minLat || lat > bbox.maxLat) return false;
  if (bbox.minLon <= bbox.maxLon) {
    return lon >= bbox.minLon && lon <= bbox.maxLon;
  }
  // Antimeridian wrap
  return lon >= bbox.minLon || lon <= bbox.maxLon;
}

export function toCompactFlight(ac: ScoredAircraft): CompactFlight {
  return {
    hex: ac.hex,
    callsign: ac.callsign,
    lat: ac.lat,
    lon: ac.lon,
    alt: ac.altitudeFt,
    gnd: ac.isOnGround,
    gs: ac.gsKnots,
    trk: ac.trackDeg,
    vr: ac.verticalRateFpm,
    sqk: ac.squawk,
    type: ac.aircraftType,
    reg: ac.registration,
    src: ac.positionSource,
    risk: ac.riskScore,
    conf: ac.confidence.score,
    confLabel: ac.confidence.label,
    lowQ: ac.confidence.isLowQualitySource,
    stale: ac.confidence.isStale,
    prof: ac.suggestedProfile,
    priv: ac.isPrivate,
    reasons: ac.topReasons,
  };
}

export class GlobalFlightStore {
  private readonly flights = new Map<string, { scored: ScoredAircraft; updatedAt: number }>();
  private readonly history = new Map<string, AircraftSample[]>();
  private tileCursor = 0;
  private sweepTimer: NodeJS.Timeout | null = null;
  private lastSweepAt: number | null = null;
  private isSweeping = false;

  constructor(
    private readonly proxy: AdsbProxyClient,
    private readonly getConfig: () => RiskProfilesConfig | null
  ) {}

  startBackgroundSweep(intervalMs = 14000): void {
    if (this.sweepTimer) return;
    // Initial gentle seed of 2 tiles + emergency squawks
    void this.runSweepBatch(2, true);
    this.sweepTimer = setInterval(() => {
      void this.runSweepBatch(2, false);
    }, Math.max(8000, intervalMs));
  }

  stopBackgroundSweep(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  private async runSweepBatch(tileCount: number, includeGlobalSpecials: boolean): Promise<void> {
    if (this.isSweeping) return;
    const status = this.proxy.getStatus();
    if (Date.now() < status.backoffUntil) return;

    this.isSweeping = true;
    try {
      const paths: string[] = [];
      for (let i = 0; i < tileCount; i += 1) {
        const tile = GLOBAL_TILES[this.tileCursor % GLOBAL_TILES.length];
        this.tileCursor = (this.tileCursor + 1) % GLOBAL_TILES.length;
        paths.push(`/v2/point/${tile.lat.toFixed(2)}/${tile.lon.toFixed(2)}/250`);
      }
      if (includeGlobalSpecials || this.tileCursor === 0) {
        paths.push('/v2/mil');
        paths.push('/v2/sqk/7700');
        paths.push('/v2/sqk/7600');
        paths.push('/v2/sqk/7500');
      }

      const results = await Promise.allSettled(
        paths.map((p) => this.proxy.fetchJson<{ ac?: RawAircraft[] }>(p, 15000))
      );
      for (const res of results) {
        if (res.status === 'fulfilled' && Array.isArray(res.value.data?.ac)) {
          this.ingestRawList(res.value.data.ac);
        }
      }
      this.pruneStale();
      this.lastSweepAt = Date.now();
    } finally {
      this.isSweeping = false;
    }
  }

  ingestRawList(list: RawAircraft[]): void {
    const config = this.getConfig();
    if (!config) return;
    const now = Date.now();

    for (const ac of list) {
      if (!ac.hex) continue;
      const hex = ac.hex.toLowerCase();
      const { altitudeFt } = normalizeAltitude(ac.alt_baro, ac.alt_geom);
      const vr =
        typeof ac.baro_rate === 'number'
          ? ac.baro_rate
          : typeof ac.geom_rate === 'number'
            ? ac.geom_rate
            : null;
      const sample: AircraftSample = {
        timestamp: now,
        altFt: altitudeFt,
        gsKnots: typeof ac.gs === 'number' && Number.isFinite(ac.gs) ? ac.gs : null,
        trackDeg: typeof ac.track === 'number' && Number.isFinite(ac.track) ? ac.track : null,
        verticalRateFpm: vr,
      };
      const prevHist = this.history.get(hex) ?? [];
      const nextHist = [...prevHist.slice(-7), sample];
      this.history.set(hex, nextHist);

      const scored = scoreAircraft(ac, 'auto', nextHist, config);
      this.flights.set(hex, { scored, updatedAt: now });
    }
  }

  pruneStale(maxAgeMs = 150_000): void {
    const cutoff = Date.now() - maxAgeMs;
    for (const [hex, entry] of this.flights.entries()) {
      if (entry.updatedAt < cutoff) {
        this.flights.delete(hex);
        this.history.delete(hex);
      }
    }
  }

  getFlightByHex(hex: string): ScoredAircraft | null {
    return this.flights.get(hex.toLowerCase())?.scored ?? null;
  }

  getStats(): { totalTracked: number; lastSweepAt: number | null; tileCursor: number; totalTiles: number } {
    return {
      totalTracked: this.flights.size,
      lastSweepAt: this.lastSweepAt,
      tileCursor: this.tileCursor,
      totalTiles: GLOBAL_TILES.length,
    };
  }

  query(options: GlobalQueryOptions): {
    items: Array<ScoredAircraft | CompactFlight>;
    totalGlobal: number;
    totalFiltered: number;
  } {
    const minRisk = options.minRisk ?? 0;
    const minConf = options.minConf ?? 0;
    const squawkFilter = (options.squawk ?? '').trim();
    const q = (options.q ?? '').trim().toUpperCase();
    const profile = options.profile ?? 'all';
    const hideLowConf = Boolean(options.hideLowConf);
    const bbox = options.bbox ?? null;

    const matched: ScoredAircraft[] = [];
    for (const { scored } of this.flights.values()) {
      if (bbox && !inBBox(scored.lat, scored.lon, bbox)) continue;
      if (scored.riskScore < minRisk) continue;
      if (scored.confidence.score < minConf) continue;
      if (hideLowConf && (scored.confidence.isLowQualitySource || scored.confidence.isStale || scored.confidence.label === 'Low')) {
        continue;
      }
      if (profile !== 'all' && scored.suggestedProfile !== profile) continue;
      if (squawkFilter) {
        if (squawkFilter === 'emergency') {
          if (scored.squawk !== '7700' && scored.squawk !== '7600' && scored.squawk !== '7500') continue;
        } else if (scored.squawk !== squawkFilter) {
          continue;
        }
      }
      if (q) {
        const hay = `${scored.callsign} ${scored.hex.toUpperCase()} ${scored.aircraftType.toUpperCase()} ${scored.registration.toUpperCase()}`;
        if (!hay.includes(q)) continue;
      }
      matched.push(scored);
    }

    matched.sort((a, b) => {
      if (b.riskScore !== a.riskScore) return b.riskScore - a.riskScore;
      if (b.confidence.score !== a.confidence.score) return b.confidence.score - a.confidence.score;
      return a.hex.localeCompare(b.hex);
    });

    const offset = Math.max(0, options.offset ?? 0);
    const limit = Math.max(1, Math.min(20000, options.limit ?? 15000));
    const sliced = matched.slice(offset, offset + limit);

    return {
      items: options.compact ? sliced.map(toCompactFlight) : sliced,
      totalGlobal: this.flights.size,
      totalFiltered: matched.length,
    };
  }
}
