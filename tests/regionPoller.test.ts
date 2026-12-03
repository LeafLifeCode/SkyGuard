import { describe, expect, it, vi } from 'vitest';
import {
  AdsbFiAdapter,
  AdsbLolAdapter,
  OpenSkyAdapter,
  parseRetryAfterMs,
  ProviderHttpError,
  type NormalizedAircraft,
  type ProviderAdapter,
  type ProviderQuery,
} from '../backend/src/providers';
import {
  mergeAircraftByHex,
  RegionPoller,
  type RegionTilesConfig,
} from '../backend/src/regionPoller';

const TEST_CONFIG: RegionTilesConfig = {
  region: 'india',
  label: 'India Test',
  defaultCenter: { lat: 13.0827, lon: 80.2707 },
  staggerDelayMs: 0,
  cacheTtlMs: 12000,
  tiles: [
    { id: 'chennai', name: 'Chennai', lat: 13.0827, lon: 80.2707, radiusNm: 250 },
    { id: 'madurai', name: 'Madurai', lat: 9.9252, lon: 78.1198, radiusNm: 200 },
  ],
};

function makeAdapter(
  id: ProviderAdapter['id'],
  name: string,
  handler: (query: ProviderQuery) => Promise<NormalizedAircraft[]>
): ProviderAdapter {
  return {
    id,
    name,
    attribution: `Data © ${name}`,
    attributionUrl: 'https://example.com',
    isConfigured: () => true,
    fetchTile: (q) => handler(q),
  };
}

describe('RegionPoller & Providers', () => {
  it('parses Retry-After seconds and HTTP-date headers', () => {
    expect(parseRetryAfterMs('45', 1000)).toBe(45000);
    const future = new Date(61000).toUTCString();
    expect(parseRetryAfterMs(future, 1000)).toBe(60000);
    expect(parseRetryAfterMs(null, 1000)).toBeNull();
  });

  it('handles mocked 429s with Retry-After, opens circuit, falls back to next provider, and serves stale cache when all fail', async () => {
    let now = 1_000_000;
    let lolShouldFail = true;
    let fiShouldFail = false;

    const lol = makeAdapter('adsb_lol', 'adsb.lol', async () => {
      if (lolShouldFail) {
        throw new ProviderHttpError('adsb.lol HTTP 429 Too Many Requests', 429, 30_000);
      }
      return [];
    });

    const fi = makeAdapter('adsb_fi', 'adsb.fi', async (q) => {
      if (fiShouldFail) {
        throw new ProviderHttpError('adsb.fi HTTP 503 Unavailable', 503, null);
      }
      return [
        {
          hex: '800123',
          flight: 'IGO101',
          lat: q.lat,
          lon: q.lon,
          alt_baro: 32000,
          gs: 440,
          seen_pos: 2,
          source_provider: 'adsb_fi',
        },
      ];
    });

    const poller = new RegionPoller(TEST_CONFIG, [lol, fi], {
      nowFn: () => now,
      sleepFn: async () => {},
      randomFn: () => 0,
      circuitBreakerThreshold: 2,
    });

    // Poll 1: adsb.lol returns 429 -> falls back to adsb.fi
    await poller.pollTiles();
    const res1 = await poller.getAircraft();
    expect(res1.ac).toHaveLength(1); // deduplicated hex 800123 across both tiles
    expect(res1.ac[0]?.source_provider).toBe('adsb_fi');
    expect(res1.meta.stale).toBe(false);

    const diag1 = poller.getDiagnostics();
    expect(diag1.total429s).toBe(1);
    const lolDiag = diag1.providers.find((p) => p.id === 'adsb_lol');
    expect(lolDiag?.circuitState).toBe('OPEN');
    expect(lolDiag?.backoffUntil).toBe(now + 30_000);

    // Poll 2: advance past TTL, both providers fail -> keeps serving last good data as stale
    now += 15_000;
    fiShouldFail = true;
    await poller.pollTiles();
    const res2 = await poller.getAircraft();
    expect(res2.ac).toHaveLength(1);
    expect(res2.meta.stale).toBe(true);
    expect(res2.meta.fetchedAt).toBe(1_000_000);
  });

  it('handles empty responses cleanly without treating 200 [] as an error', async () => {
    const lol = makeAdapter('adsb_lol', 'adsb.lol', async () => []);
    const poller = new RegionPoller(TEST_CONFIG, [lol], {
      nowFn: () => 500_000,
      sleepFn: async () => {},
    });

    await poller.pollTiles();
    const res = await poller.getAircraft();
    expect(res.ac).toEqual([]);
    expect(res.total).toBe(0);
    expect(res.meta.stale).toBe(false);
    expect(res.meta.tileSuccessCount).toBe(2);

    const diag = poller.getDiagnostics();
    expect(diag.tileFailureCount).toBe(0);
    expect(diag.tileSuccessCount).toBe(2);
  });

  it('merges duplicate hexes across overlapping tiles keeping the lowest seen_pos', async () => {
    const merged = mergeAircraftByHex([
      [
        { hex: 'AABBCC', flight: 'AIC501', lat: 11.0, lon: 79.0, seen_pos: 14, source_provider: 'adsb_lol' },
        { hex: '112233', flight: 'IGO202', lat: 13.0, lon: 80.2, seen_pos: 3, source_provider: 'adsb_lol' },
      ],
      [
        { hex: 'aabbcc', flight: 'AIC501', lat: 11.1, lon: 79.1, seen_pos: 2, source_provider: 'adsb_fi' },
      ],
    ]);

    expect(merged).toHaveLength(2);
    const aabbcc = merged.find((a) => a.hex === 'aabbcc');
    expect(aabbcc?.seen_pos).toBe(2);
    expect(aabbcc?.source_provider).toBe('adsb_fi');
    expect(aabbcc?.lat).toBe(11.1);
  });

  it('supports viewport mode filtering to intersecting tiles and bbox only', async () => {
    const lol = makeAdapter('adsb_lol', 'adsb.lol', async (q) => {
      if (Math.abs(q.lat - 13.0827) < 0.1) {
        return [
          { hex: 'c00001', lat: 13.1, lon: 80.2, seen_pos: 1, source_provider: 'adsb_lol' },
        ];
      }
      return [
        { hex: 'm00001', lat: 8.0, lon: 77.0, seen_pos: 1, source_provider: 'adsb_lol' },
      ];
    });

    const poller = new RegionPoller(TEST_CONFIG, [lol], {
      nowFn: () => 100_000,
      sleepFn: async () => {},
    });
    await poller.pollTiles();

    const maduraiViewport = await poller.getAircraft({
      mode: 'viewport',
      bbox: { minLat: 7.0, minLon: 76.5, maxLat: 8.5, maxLon: 77.5 },
    });
    expect(maduraiViewport.ac.map((a) => a.hex)).toEqual(['m00001']);
    expect(maduraiViewport.meta.mode).toBe('viewport');
    expect(maduraiViewport.meta.activeTiles).toEqual(['madurai']);
  });

  it('normalizes OpenSky state vectors and sends explicit User-Agent on HTTP adapters', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          time: 1000,
          states: [
            ['800abc', 'AIC432 ', 'India', 996, 998, 80.25, 13.08, 3048, false, 100, 180, 5, null, 3100, '1234', false, 0],
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    ) as unknown as typeof fetch;

    const opensky = new OpenSkyAdapter({
      userAgent: 'SkyGuard-Test/1.0',
      fetchFn: fetchMock,
    });
    const list = await opensky.fetchTile(
      {
        lat: 13.08,
        lon: 80.27,
        radiusNm: 250,
        bbox: { minLat: 9, minLon: 76, maxLat: 17, maxLon: 84 },
      },
      new AbortController().signal
    );

    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      hex: '800abc',
      flight: 'AIC432',
      lat: 13.08,
      lon: 80.25,
      alt_baro: 10000,
      gs: 194,
      track: 180,
      squawk: '1234',
      seen_pos: 4,
      source_provider: 'opensky',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const callInit = (fetchMock as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as RequestInit;
    expect((callInit.headers as Record<string, string>)['User-Agent']).toBe('SkyGuard-Test/1.0');

    // Also verify AdsbLolAdapter and AdsbFiAdapter parse 429 Retry-After
    const rateLimitFetch = vi.fn(async () =>
      new Response('Too Many Requests', { status: 429, headers: { 'Retry-After': '12' } })
    ) as unknown as typeof fetch;

    const lol = new AdsbLolAdapter({ userAgent: 'SkyGuard-Test/1.0', fetchFn: rateLimitFetch });
    await expect(
      lol.fetchTile(
        { lat: 13, lon: 80, radiusNm: 200, bbox: { minLat: 10, minLon: 77, maxLat: 16, maxLon: 83 } },
        new AbortController().signal
      )
    ).rejects.toMatchObject({ status: 429, retryAfterMs: 12000, isRateLimit: true });

    const fi = new AdsbFiAdapter({ userAgent: 'SkyGuard-Test/1.0', fetchFn: rateLimitFetch });
    await expect(
      fi.fetchTile(
        { lat: 13, lon: 80, radiusNm: 200, bbox: { minLat: 10, minLon: 77, maxLat: 16, maxLon: 83 } },
        new AbortController().signal
      )
    ).rejects.toMatchObject({ status: 429, retryAfterMs: 12000, isRateLimit: true });
  });
});
