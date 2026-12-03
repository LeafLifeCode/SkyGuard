import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import configJson from '../config/risk-profiles.json';
import { GlobalPoller } from '../backend/src/globalPoller';
import {
  OpenSkyBudgetGovernor,
  projectRuntimeHoursPerDay,
} from '../backend/src/quotaGovernor';
import {
  buildSmallBBoxAround,
  QuotaScheduler,
} from '../backend/src/quotaScheduler';
import type { RiskProfilesConfig } from '../backend/src/riskEngine';
import { extrapolateAircraft } from '../frontend/src/utils/extrapolate';
import type { ScoredAircraft } from '../frontend/src/types/aircraft';

const riskConfig = configJson as unknown as RiskProfilesConfig;

function makeTempStatePath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skyguard-quota-'));
  return path.join(dir, 'quota-state.json');
}

describe('Quota-Aware Data Scheduler', () => {
  it('persists OpenSky credits & reset time to disk and enforces 70/30 budget intervals', () => {
    const now = Date.UTC(2026, 11, 2, 12, 0, 0); // 12h until UTC midnight
    const stateFile = makeTempStatePath();

    const gov1 = new OpenSkyBudgetGovernor({
      dailyBudget: 4000,
      stateFilePath: stateFile,
      nowFn: () => now,
      randomFn: () => 0,
    });

    // Simulate a response with 3996 remaining credits
    gov1.recordOpenSkyResponse({
      status: 200,
      headers: new Headers({ 'X-Rate-Limit-Remaining': '3996' }),
      creditsCost: 4,
    });

    expect(fs.existsSync(stateFile)).toBe(true);
    const intervals = gov1.getIntervals();
    expect(intervals.globalIntervalMs).toBeGreaterThanOrEqual(100_000);
    expect(intervals.singleIntervalMs).toBeGreaterThanOrEqual(12_000);

    // Reload from disk in a fresh governor instance
    const gov2 = new OpenSkyBudgetGovernor({
      dailyBudget: 4000,
      stateFilePath: stateFile,
      nowFn: () => now,
      randomFn: () => 0,
    });
    expect(gov2.getQuotaState().creditsUsed).toBe(4);
    expect(gov2.getQuotaState().creditsRemaining).toBe(3996);

    // Tight budget: 800 credits remaining for 12h -> 70% global = 560 credits = 140 calls -> ~308s min interval
    gov2.recordOpenSkyResponse({
      status: 200,
      headers: new Headers({ 'X-Rate-Limit-Remaining': '800' }),
      creditsCost: 4,
    });
    const tight = gov2.getIntervals();
    expect(tight.globalIntervalMs).toBeGreaterThan(100_000);
    expect(tight.globalIntervalMs).toBeGreaterThanOrEqual(tight.budgetMinGlobalMs);
  });

  it('opens OpenSky breaker on 429 and on <15% remaining credits, then recovers via half-open probe', async () => {
    let now = Date.UTC(2026, 11, 2, 10, 0, 0);
    let mode: 'ok' | '429' | 'low_credits' = '429';

    const fetchMock = vi.fn(async () => {
      if (mode === '429') {
        return new Response('Too Many Requests', {
          status: 429,
          headers: { 'Retry-After': '120', 'X-Rate-Limit-Remaining': '500' },
        });
      }
      if (mode === 'low_credits') {
        return new Response(JSON.stringify({ time: 1000, states: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'X-Rate-Limit-Remaining': '500' }, // 500/4000 = 12.5% < 15%
        });
      }
      return new Response(
        JSON.stringify({
          time: 1000,
          states: [
            ['a00001', 'UAL123 ', 'US', 998, 999, -74.0, 40.7, 10000, false, 230, 90, 0, null, 10100, '1200', false, 0, 4],
          ],
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'X-Rate-Limit-Remaining': '3500' },
        }
      );
    }) as unknown as typeof fetch;

    const poller = new GlobalPoller(() => riskConfig, {
      userAgent: 'SkyGuard-Test/1.0',
      fetchFn: fetchMock,
      nowFn: () => now,
      randomFn: () => 0,
    });
    const gov = new OpenSkyBudgetGovernor({
      dailyBudget: 4000,
      stateFilePath: null,
      nowFn: () => now,
      randomFn: () => 0,
    });
    const scheduler = new QuotaScheduler(poller, gov, {
      userAgent: 'SkyGuard-Test/1.0',
      fetchFn: fetchMock,
      nowFn: () => now,
    });
    scheduler.heartbeat({ clientId: 'tab-1', visible: true });

    // 1. 429 opens breaker with Retry-After=120s
    await scheduler.pollGlobal();
    let snap = gov.breakers.opensky.getSnapshot();
    expect(snap.state).toBe('open');
    expect(snap.rateLimitCount).toBe(1);
    expect(snap.nextRetryAt).toBe(now + 120_000);
    expect(scheduler.getMode()).toBe('degraded');

    // 2. Advance past cooldown -> half-open probe succeeds with 3500 credits -> closed
    now += 121_000;
    expect(gov.breakers.opensky.getState()).toBe('half-open');
    mode = 'ok';
    const ok = await scheduler.pollGlobal();
    expect(ok).toBe(true);
    expect(gov.breakers.opensky.getState()).toBe('closed');
    expect(scheduler.getMode()).toBe('global');

    // 3. Low credits (<15%) opens breaker even on HTTP 200
    mode = 'low_credits';
    await scheduler.pollGlobal();
    snap = gov.breakers.opensky.getSnapshot();
    expect(snap.state).toBe('open');
    expect(scheduler.getMode()).toBe('degraded');
  });

  it('degrades to viewport radius providers with failover when OpenSky is open and keeps stale global snapshot', async () => {
    let now = Date.UTC(2026, 11, 2, 10, 0, 0);
    const seenUrls: string[] = [];
    const seenUserAgents: string[] = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      seenUrls.push(url);
      const hostname = new URL(url).hostname;
      const headers = new Headers(init?.headers);
      seenUserAgents.push(headers.get('user-agent') ?? '');

      if (hostname === 'opensky-network.org') {
        return new Response('Rate limited', {
          status: 429,
          headers: { 'Retry-After': '180' },
        });
      }
      if (hostname === 'opendata.adsb.fi') {
        return new Response('adsb.fi 429', { status: 429 });
      }
      if (hostname === 'api.airplanes.live') {
        return new Response(
          JSON.stringify({
            ac: [{ hex: '800123', flight: 'AIC101', lat: 28.6, lon: 77.2, alt_baro: 32000, gs: 450, track: 90 }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ac: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const poller = new GlobalPoller(() => riskConfig, {
      userAgent: 'SkyGuard-DegradedTest/1.0',
      fetchFn: fetchMock,
      nowFn: () => now,
      randomFn: () => 0,
    });
    // Seed a prior global aircraft so we verify stale global snapshot is preserved
    poller.ingestRecords([{ hex: 'a00001', flight: 'UAL1', lat: 40.7, lon: -74.0 }], 'opensky');

    const gov = new OpenSkyBudgetGovernor({
      dailyBudget: 4000,
      stateFilePath: null,
      nowFn: () => now,
      randomFn: () => 0,
    });
    const scheduler = new QuotaScheduler(poller, gov, {
      userAgent: 'SkyGuard-DegradedTest/1.0',
      fetchFn: fetchMock,
      nowFn: () => now,
    });
    scheduler.heartbeat({
      clientId: 'tab-1',
      visible: true,
      viewportBBox: { minLat: 26, minLon: 75, maxLat: 30, maxLon: 79 },
    });

    // OpenSky 429 -> degraded mode -> immediate failover adsb.fi (429) -> airplanes.live
    await scheduler.pollGlobal();
    expect(scheduler.getMode()).toBe('degraded');
    expect(scheduler.getDiagnostics().degradedBadge).toBe('DEGRADED: viewport only');

    now += 2000;
    const degradedOk = await scheduler.pollDegradedViewport();
    expect(degradedOk).toBe(true);
    expect(gov.breakers.adsb_fi.getState()).toBe('open');
    expect(gov.breakers.airplanes_live.getState()).toBe('closed');
    expect(
      seenUrls.some((u) => {
        const parsed = new URL(u);
        return parsed.hostname === 'api.airplanes.live' && parsed.pathname.startsWith('/v2/point/');
      })
    ).toBe(true);
    expect(seenUserAgents.every((ua) => ua === 'SkyGuard-DegradedTest/1.0')).toBe(true);

    // Both prior global snapshot and degraded viewport aircraft are present; global is stale
    const queryRes = poller.query();
    expect(queryRes.totalGlobal).toBe(2);
    expect(poller.getByHex('800123')).not.toBeNull();
  });

  it('pollSingle uses <=25 sq deg bbox (1 credit) and falls back to wider query when aircraft is lost', async () => {
    const now = Date.UTC(2026, 11, 2, 10, 0, 0);
    const urls: string[] = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      // Small bbox returns empty (aircraft lost); wide query returns aircraft
      if (url.includes('lamin=')) {
        return new Response(JSON.stringify({ time: 1000, states: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'X-Rate-Limit-Remaining': '3999' },
        });
      }
      return new Response(
        JSON.stringify({
          time: 1005,
          states: [
            ['800999', 'IGO222 ', 'IN', 1004, 1005, 78.5, 19.2, 10000, false, 220, 45, 0, null, 10100, '1200', false, 0, 4],
          ],
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'X-Rate-Limit-Remaining': '3995' },
        }
      );
    }) as unknown as typeof fetch;

    const smallBox = buildSmallBBoxAround(28.6, 77.2, 25);
    const areaSqDeg = (smallBox.maxLat - smallBox.minLat) * (smallBox.maxLon - smallBox.minLon);
    expect(areaSqDeg).toBeLessThanOrEqual(25);

    const poller = new GlobalPoller(() => riskConfig, {
      userAgent: 'SkyGuard-Test/1.0',
      fetchFn: fetchMock,
      nowFn: () => now,
    });
    poller.ingestRecords([{ hex: '800999', flight: 'IGO222', lat: 28.6, lon: 77.2 }], 'opensky');

    const gov = new OpenSkyBudgetGovernor({
      dailyBudget: 4000,
      stateFilePath: null,
      nowFn: () => now,
    });
    const scheduler = new QuotaScheduler(poller, gov, {
      userAgent: 'SkyGuard-Test/1.0',
      fetchFn: fetchMock,
      nowFn: () => now,
    });
    scheduler.heartbeat({ clientId: 'tab-1', visible: true, selectedHex: '800999' });
    expect(scheduler.getMode()).toBe('single');

    const ok = await scheduler.pollSingle('800999');
    expect(ok).toBe(true);
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain('icao24=800999');
    expect(urls[0]).toContain('lamin=');
    expect(urls[1]).toBe('https://opensky-network.org/api/states/all?icao24=800999');
    expect(gov.getQuotaState().creditsUsed).toBe(5); // 1 credit small bbox + 4 credits wide fallback
  });

  it('pauses polling when all clients are hidden and resumes on first visible client', () => {
    const now = Date.UTC(2026, 11, 2, 10, 0, 0);
    const poller = new GlobalPoller(() => riskConfig, {
      userAgent: 'SkyGuard-Test/1.0',
      nowFn: () => now,
    });
    const gov = new OpenSkyBudgetGovernor({
      dailyBudget: 4000,
      stateFilePath: null,
      nowFn: () => now,
    });
    const scheduler = new QuotaScheduler(poller, gov, {
      userAgent: 'SkyGuard-Test/1.0',
      nowFn: () => now,
    });

    expect(scheduler.hasVisibleClient()).toBe(false);
    expect(scheduler.getDiagnostics().paused).toBe(true);

    const hb1 = scheduler.heartbeat({ clientId: 'tab-1', visible: false });
    expect(hb1.resumed).toBe(false);
    expect(scheduler.getDiagnostics().paused).toBe(true);

    const hb2 = scheduler.heartbeat({ clientId: 'tab-1', visible: true });
    expect(hb2.resumed).toBe(true);
    expect(scheduler.getDiagnostics().paused).toBe(false);
  });

  it('extrapolates client-side position and altitude between updates', () => {
    const sample: ScoredAircraft = {
      hex: 'a00001',
      callsign: 'UAL123',
      registration: null,
      aircraftType: null,
      category: '',
      lat: 0,
      lon: 0,
      altitudeFt: 10_000,
      altGeomFt: null,
      isOnGround: false,
      gsKnots: 360, // 0.1 NM/sec
      trackDeg: 0, // due North
      verticalRateFpm: 1200, // +20 ft/sec
      squawk: '1200',
      positionSource: 'ADS-B',
      nic: null,
      nacP: null,
      sil: null,
      rssi: null,
      seenSec: 0,
      seenPosSec: 0,
      distanceNm: null,
      suggestedProfile: 'passenger',
      activeProfile: 'passenger',
      isPrivate: false,
      riskScore: 0,
      confidence: { score: 90, label: 'High', isLowQualitySource: false, isStale: false, reasons: [] },
      factors: [],
      topReasons: [],
    };

    const next = extrapolateAircraft(sample, 10);
    expect(next.lat).toBeGreaterThan(0.015);
    expect(next.lon).toBeCloseTo(0, 6);
    expect(next.altitudeFt).toBe(10_200);
  });

  it('computes projected hours of runtime per day for polling intervals', () => {
    // 4000/day OAuth2 budget, 70% global = 2800 credits, 30% single = 1200 credits
    expect(projectRuntimeHoursPerDay(100_000, 4, 2800)).toBe(19.44);
    expect(projectRuntimeHoursPerDay(120_000, 4, 2800)).toBe(23.33);
    expect(projectRuntimeHoursPerDay(12_000, 1, 1200)).toBe(4);
    expect(projectRuntimeHoursPerDay(15_000, 1, 1200)).toBe(5);
  });
});
