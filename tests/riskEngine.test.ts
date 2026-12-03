import { describe, expect, it } from 'vitest';
import configJson from '../config/risk-profiles.json';
import {
  computeConfidence,
  rankTopRisk,
  scoreAircraft,
  suggestProfile,
} from '../frontend/src/engine/riskEngine';
import type { AircraftSample, RawAircraft, RiskProfilesConfig } from '../frontend/src/types/aircraft';

const config = configJson as unknown as RiskProfilesConfig;

describe('SkyGuard Risk Engine', () => {
  it('flags emergency squawks (7700/7600/7500) immediately without debouncing', () => {
    const ac7700: RawAircraft = {
      hex: '4ca87c',
      flight: 'RYR123 ',
      alt_baro: 18000,
      gs: 410,
      baro_rate: -1500,
      squawk: '7700',
      t: 'B738',
      type: 'adsb_icao',
      nic: 8,
      nac_p: 10,
      sil: 3,
      seen_pos: 1,
    };
    const scored = scoreAircraft(ac7700, 'auto', [], config);
    expect(scored.riskScore).toBeGreaterThanOrEqual(80);
    expect(scored.factors[0]?.id).toBe('emergencySquawk');
    expect(scored.confidence.label).toBe('High');
    expect(scored.activeProfile).toBe('passenger');
  });

  it('penalizes confidence and down-weights risk for MLAT and stale positions', () => {
    const baseAc: RawAircraft = {
      hex: 'abc123',
      flight: 'TEST01',
      alt_baro: 2000,
      gs: 260,
      track: 90,
      baro_rate: -4200,
      t: 'A320',
      type: 'adsb_icao',
      nic: 8,
      nac_p: 10,
      sil: 3,
      seen_pos: 1,
    };
    const persistentHistory: AircraftSample[] = [
      { timestamp: 1000, altFt: 3400, gsKnots: 260, trackDeg: 90, verticalRateFpm: -4200 },
      { timestamp: 2000, altFt: 2700, gsKnots: 260, trackDeg: 90, verticalRateFpm: -4200 },
      { timestamp: 3000, altFt: 2000, gsKnots: 260, trackDeg: 90, verticalRateFpm: -4200 },
    ];

    const highConf = scoreAircraft(baseAc, 'passenger', persistentHistory, config);

    const lowConfAc: RawAircraft = {
      ...baseAc,
      type: 'mlat',
      nic: 3,
      nac_p: 4,
      sil: 1,
      seen_pos: 50,
    };
    const lowConf = scoreAircraft(lowConfAc, 'passenger', persistentHistory, config);

    expect(lowConf.confidence.score).toBeLessThan(45);
    expect(lowConf.confidence.label).toBe('Low');
    expect(lowConf.confidence.isLowQualitySource).toBe(true);
    expect(lowConf.confidence.isStale).toBe(true);
    expect(lowConf.riskScore).toBeLessThan(highConf.riskScore);
  });

  it('uses auto-profile per aircraft by default and allows manual override', () => {
    // 105 kt at 1500 ft: normal for light piston, abnormally slow for passenger jet
    const slowAc: RawAircraft = {
      hex: 'a12345',
      flight: 'N172SP',
      alt_baro: 1500,
      gs: 105,
      baro_rate: -500,
      t: 'C172',
      category: 'A1',
      type: 'adsb_icao',
      nic: 9,
      nac_p: 10,
      sil: 3,
      seen_pos: 1,
    };
    const history: AircraftSample[] = [
      { timestamp: 1000, altFt: 1600, gsKnots: 105, trackDeg: 180, verticalRateFpm: -500 },
      { timestamp: 2000, altFt: 1550, gsKnots: 105, trackDeg: 180, verticalRateFpm: -500 },
      { timestamp: 3000, altFt: 1500, gsKnots: 105, trackDeg: 180, verticalRateFpm: -500 },
    ];

    const autoScored = scoreAircraft(slowAc, 'auto', history, config);
    const asPassenger = scoreAircraft(slowAc, 'passenger', history, config);

    expect(autoScored.activeProfile).toBe('light_piston');
    expect(autoScored.riskScore).toBe(0);
    expect(asPassenger.activeProfile).toBe('passenger');
    expect(asPassenger.riskScore).toBeGreaterThan(0);
    expect(asPassenger.factors.some((f) => f.id === 'speedEnvelope')).toBe(true);
  });

  it('debounces single-sample spikes and scores persistent anomalies across 2-3 samples', () => {
    const spikeAc: RawAircraft = {
      hex: 'bb1122',
      flight: 'UAL101',
      alt_baro: 12000,
      gs: 610, // above hardOverspeed 590
      baro_rate: -4600, // rapid descent
      t: 'B738',
      type: 'adsb_icao',
      nic: 9,
      nac_p: 10,
      sil: 3,
      seen_pos: 1,
    };

    // Sample 1 only (empty history) -> debounced to 0
    const singleSample = scoreAircraft(spikeAc, 'auto', [], config);
    expect(singleSample.riskScore).toBe(0);

    // 2 consecutive samples -> provisional risk
    const twoSamplesHist: AircraftSample[] = [
      { timestamp: 1000, altFt: 12800, gsKnots: 605, trackDeg: 90, verticalRateFpm: -4500 },
      { timestamp: 2000, altFt: 12000, gsKnots: 610, trackDeg: 90, verticalRateFpm: -4600 },
    ];
    const twoSamples = scoreAircraft(spikeAc, 'auto', twoSamplesHist, config);
    expect(twoSamples.riskScore).toBeGreaterThan(0);

    // 3 consecutive samples -> full risk
    const threeSamplesHist: AircraftSample[] = [
      { timestamp: 500, altFt: 13600, gsKnots: 602, trackDeg: 90, verticalRateFpm: -4400 },
      ...twoSamplesHist,
    ];
    const threeSamples = scoreAircraft(spikeAc, 'auto', threeSamplesHist, config);
    expect(threeSamples.riskScore).toBeGreaterThan(twoSamples.riskScore);
  });

  it('suppresses false positives during normal stabilized airport approaches', () => {
    const approachAc: RawAircraft = {
      hex: 'cc3344',
      flight: 'DLH400',
      alt_baro: 1800,
      gs: 145,
      track: 270,
      baro_rate: -1950,
      t: 'A320',
      type: 'adsb_icao',
      nic: 9,
      nac_p: 10,
      sil: 3,
      seen_pos: 1,
    };
    const approachHistory: AircraftSample[] = [
      { timestamp: 1000, altFt: 2450, gsKnots: 162, trackDeg: 269, verticalRateFpm: -1900 },
      { timestamp: 2000, altFt: 2120, gsKnots: 153, trackDeg: 270, verticalRateFpm: -1950 },
      { timestamp: 3000, altFt: 1800, gsKnots: 145, trackDeg: 270, verticalRateFpm: -1950 },
    ];

    const approachScored = scoreAircraft(approachAc, 'auto', approachHistory, config);
    expect(approachScored.isStabilizedApproach).toBe(true);
    expect(approachScored.factors.some((f) => f.id === 'lowAltHighDescent')).toBe(false);
    expect(approachScored.riskScore).toBe(0);

    // Unstabilized steep dive with accelerating speed and sharp turn at low altitude
    const diveAc: RawAircraft = {
      ...approachAc,
      gs: 295,
      track: 320,
      baro_rate: -4300,
    };
    const diveHistory: AircraftSample[] = [
      { timestamp: 1000, altFt: 2900, gsKnots: 250, trackDeg: 270, verticalRateFpm: -4100 },
      { timestamp: 2000, altFt: 2350, gsKnots: 275, trackDeg: 295, verticalRateFpm: -4200 },
      { timestamp: 3000, altFt: 1800, gsKnots: 295, trackDeg: 320, verticalRateFpm: -4300 },
    ];
    const diveScored = scoreAircraft(diveAc, 'auto', diveHistory, config);
    expect(diveScored.isStabilizedApproach).toBe(false);
    expect(diveScored.factors.some((f) => f.id === 'lowAltHighDescent')).toBe(true);
    expect(diveScored.riskScore).toBeGreaterThan(30);
  });

  it('detects sustained sudden deviations and circling anomalies from sample history', () => {
    const history: AircraftSample[] = [
      { timestamp: 1000, altFt: 10000, gsKnots: 300, trackDeg: 0 },
      { timestamp: 2000, altFt: 10000, gsKnots: 300, trackDeg: 100 },
      { timestamp: 3000, altFt: 10000, gsKnots: 300, trackDeg: 200 },
      { timestamp: 4000, altFt: 7500, gsKnots: 230, trackDeg: 310 },
    ];
    const ac: RawAircraft = {
      hex: 'def456',
      flight: 'BAW456',
      alt_baro: 7500,
      gs: 230,
      track: 310,
      baro_rate: -1200,
      type: 'adsb_icao',
      nic: 8,
      nac_p: 9,
      sil: 3,
      seen_pos: 2,
    };

    const scored = scoreAircraft(ac, 'passenger', history, config);
    expect(scored.factors.some((f) => f.id === 'suddenDeviation')).toBe(true);
    expect(scored.factors.some((f) => f.id === 'erraticPath')).toBe(true);
  });

  it('auto-suggests appropriate profiles and marks private GA flights', () => {
    expect(suggestProfile({ hex: '1', t: 'R44', category: 'A7' })).toBe('helicopter');
    expect(suggestProfile({ hex: '2', flight: 'FDX102', t: 'B77F' })).toBe('cargo');
    expect(suggestProfile({ hex: '3', flight: 'RCH401', t: 'C17' })).toBe('military');
    expect(suggestProfile({ hex: '4', flight: 'N123AB', t: 'C172', category: 'A1' })).toBe('light_piston');
    expect(suggestProfile({ hex: '5', flight: 'DAL123', t: 'A320', category: 'A3' })).toBe('passenger');

    const privateScored = scoreAircraft(
      { hex: '6', flight: 'N888GA', t: 'GLF5', category: 'A2' },
      'auto',
      [],
      config
    );
    expect(privateScored.isPrivate).toBe(true);
    expect(privateScored.activeProfile).toBe('private_ga');
  });

  it('ranks top flights sorted by riskScore descending', () => {
    const items = Array.from({ length: 15 }, (_, idx) => {
      const ac: RawAircraft = {
        hex: `aa00${idx.toString(16).padStart(2, '0')}`,
        alt_baro: 2500,
        gs: 260,
        baro_rate: idx === 12 ? -6000 : -300 * idx,
        squawk: idx === 5 ? '7700' : '1200',
        type: 'adsb_icao',
        nic: 9,
        nac_p: 10,
        sil: 3,
        seen_pos: 1,
      };
      const hist: AircraftSample[] = [
        { timestamp: 1000, altFt: 3000, gsKnots: 260, trackDeg: 90, verticalRateFpm: ac.baro_rate },
        { timestamp: 2000, altFt: 2750, gsKnots: 260, trackDeg: 90, verticalRateFpm: ac.baro_rate },
        { timestamp: 3000, altFt: 2500, gsKnots: 260, trackDeg: 90, verticalRateFpm: ac.baro_rate },
      ];
      return scoreAircraft(ac, 'auto', hist, config);
    });

    const top10 = rankTopRisk(items, 10);
    expect(top10).toHaveLength(10);
    expect(top10[0].squawk).toBe('7700');
    for (let i = 1; i < top10.length; i += 1) {
      expect(top10[i - 1].riskScore).toBeGreaterThanOrEqual(top10[i].riskScore);
    }
  });

  it('computes high confidence for clean ADS-B telemetry', () => {
    const conf = computeConfidence(
      { hex: '1', type: 'adsb_icao', nic: 8, nac_p: 10, sil: 3, seen_pos: 2 },
      config.dataQuality
    );
    expect(conf.score).toBe(100);
    expect(conf.label).toBe('High');
  });
});
