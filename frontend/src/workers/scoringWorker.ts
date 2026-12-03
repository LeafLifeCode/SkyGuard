import { normalizeAltitude, scoreAircraft } from '../engine/riskEngine';
import type {
  AircraftSample,
  ProfileSelection,
  RawAircraft,
  RiskProfilesConfig,
  ScoredAircraft,
} from '../types/aircraft';

export interface ScoreWorkerRequest {
  id: number;
  rawList: RawAircraft[];
  profileSelection: ProfileSelection;
  config: RiskProfilesConfig;
}

export interface ScoreWorkerResponse {
  id: number;
  scored: ScoredAircraft[];
}

const historyMap = new Map<string, AircraftSample[]>();

self.onmessage = (event: MessageEvent<ScoreWorkerRequest>) => {
  const { id, rawList, profileSelection, config } = event.data;
  const now = Date.now();
  const scored: ScoredAircraft[] = new Array(rawList.length);

  for (let i = 0; i < rawList.length; i += 1) {
    const ac = rawList[i];
    const hex = (ac.hex ?? '').toLowerCase();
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

    const prev = historyMap.get(hex) ?? [];
    const next = [...prev.slice(-7), sample];
    if (hex) {
      historyMap.set(hex, next);
    }

    scored[i] = scoreAircraft(ac, profileSelection, next, config);
  }

  // Prune stale history occasionally
  if (historyMap.size > 25000) {
    const cutoff = now - 180_000;
    for (const [hex, samples] of historyMap.entries()) {
      const last = samples[samples.length - 1];
      if (!last || last.timestamp < cutoff) {
        historyMap.delete(hex);
      }
    }
  }

  const response: ScoreWorkerResponse = { id, scored };
  self.postMessage(response);
};
