export type ProfileId =
  | 'passenger'
  | 'cargo'
  | 'private_ga'
  | 'helicopter'
  | 'military'
  | 'light_piston';

export type ProfileSelection = 'auto' | ProfileId;

export interface RawAircraft {
  hex: string;
  flight?: string;
  callsign?: string;
  lat?: number;
  lon?: number;
  alt_baro?: number | 'ground';
  alt_geom?: number;
  gs?: number;
  track?: number;
  true_heading?: number;
  mag_heading?: number;
  nav_heading?: number;
  baro_rate?: number;
  geom_rate?: number;
  squawk?: string;
  t?: string;
  r?: string;
  category?: string;
  type?: string;
  nic?: number;
  nac_p?: number;
  sil?: number;
  rssi?: number;
  seen?: number;
  seen_pos?: number;
  emergency?: string;
  dst?: number;
  dir?: number;
}

export interface AircraftSample {
  timestamp: number;
  altFt: number | null;
  gsKnots: number | null;
  trackDeg: number | null;
  verticalRateFpm?: number | null;
}

export interface DataQualityConfig {
  stalePosSecondsWarning: number;
  stalePosSecondsCritical: number;
  lowNicThreshold: number;
  lowNacPThreshold: number;
  lowSilThreshold: number;
  mlatConfidencePenalty: number;
  tisbConfidencePenalty: number;
  staleWarningPenalty: number;
  staleCriticalPenalty: number;
  lowIntegrityPenalty: number;
  minRiskMultiplierForLowConfidence: number;
}

export interface ProfileDefinition {
  id: ProfileId;
  label: string;
  description: string;
  speedEnvelopeKnots: { minAirborne: number; maxNormal: number; hardOverspeed: number };
  verticalRateFpm: { maxNormalClimb: number; maxNormalDescent: number; extremeDescent: number };
  altitudeBandsFt: { lowAltitudeThreshold: number; lowAltHighDescentFpm: number; cruiseFloor: number };
  deviationThresholds: { altDeltaFt: number; speedDeltaKnots: number; trackDeltaDeg: number; circlingCumulativeDeg: number };
  weights: {
    emergencySquawk: number;
    abnormalVerticalRate: number;
    lowAltHighDescent: number;
    suddenDeviation: number;
    speedEnvelope: number;
    erraticPath: number;
  };
}

export interface RiskProfilesConfig {
  version: string;
  defaultProfile: ProfileId;
  dataQuality: DataQualityConfig;
  profiles: Record<ProfileId, ProfileDefinition>;
}

export interface RiskFactorBreakdown {
  id: string;
  label: string;
  points: number;
  detail: string;
}

export interface ConfidenceBreakdown {
  score: number;
  label: 'High' | 'Medium' | 'Low';
  isLowQualitySource: boolean;
  isStale: boolean;
  reasons: string[];
}

export interface ScoredAircraft {
  hex: string;
  callsign: string;
  registration: string;
  aircraftType: string;
  category: string;
  lat: number | null;
  lon: number | null;
  altitudeFt: number | null;
  altGeomFt: number | null;
  isOnGround: boolean;
  gsKnots: number | null;
  trackDeg: number | null;
  verticalRateFpm: number | null;
  squawk: string;
  positionSource: string;
  nic: number | null;
  nacP: number | null;
  sil: number | null;
  rssi: number | null;
  seenSec: number | null;
  seenPosSec: number | null;
  distanceNm: number | null;
  suggestedProfile: ProfileId;
  activeProfile: ProfileId;
  isPrivate: boolean;
  isStabilizedApproach?: boolean;
  riskScore: number;
  confidence: ConfidenceBreakdown;
  factors: RiskFactorBreakdown[];
  topReasons: string[];
}

const HELI_TYPES = new Set([
  'R22', 'R44', 'R66', 'B06', 'B407', 'B412', 'B429', 'EC35', 'EC45', 'EC55',
  'H125', 'H135', 'H145', 'H160', 'S76', 'S92', 'AW39', 'A139', 'AS50', 'AS55',
  'MD50', 'UH60', 'CH47', 'BK17', 'EC20',
]);
const MILITARY_TYPES = new Set([
  'F15', 'F16', 'F18', 'F22', 'F35', 'C17', 'C130', 'C30J', 'C5M', 'KC10',
  'KC46', 'K35R', 'E3CF', 'E3TF', 'P8', 'B52', 'B1', 'A400', 'EUFI', 'RFAL',
  'T38', 'T6', 'V22', 'H60', 'C2', 'E2', 'RQ4',
]);
const PISTON_TYPES = new Set([
  'C150', 'C152', 'C172', 'C177', 'C182', 'C206', 'C210', 'PA28', 'P28A',
  'P28R', 'PA32', 'PA34', 'PA44', 'PA46', 'SR20', 'SR22', 'DA20', 'DA40',
  'DA42', 'BE33', 'BE35', 'BE36', 'M20P', 'M20T', 'RV6', 'RV7', 'RV8', 'RV10',
  'DR40', 'P46T', 'AA5', 'C170',
]);
const GA_BIZ_TYPES = new Set([
  'GLEX', 'GL5T', 'GL7T', 'GLF4', 'GLF5', 'GLF6', 'CL30', 'CL35', 'CL60',
  'C510', 'C525', 'C550', 'C560', 'C56X', 'C680', 'C68A', 'C700', 'C750',
  'E50P', 'E55P', 'LJ35', 'LJ45', 'LJ60', 'LJ75', 'PC12', 'PC24', 'TBM7',
  'TBM8', 'TBM9', 'BE20', 'B350', 'BE9L', 'FA50', 'FA7X', 'FA8X', 'F900',
  'F2TH', 'HDJT', 'PRM1', 'SF50',
]);
const CARGO_PREFIXES = ['FDX', 'UPS', 'GTI', 'ABX', 'ATN', 'CLX', 'BOX', 'BCS', 'DHK', 'MPH', 'CKK', 'PAC'];
const MIL_PREFIXES = ['RCH', 'CNV', 'DUKE', 'PAT', 'RRR', 'GAF', 'FAF', 'IAM', 'CFC', 'ASY', 'NATO'];
const EMERGENCY_SQUAWKS: Record<string, string> = {
  '7700': 'General Emergency (7700)',
  '7600': 'Radio / Comms Failure (7600)',
  '7500': 'Unlawful Interference / Hijack (7500)',
};

export function shortestAngleDiffDeg(a: number, b: number): number {
  const diff = Math.abs(a - b) % 360;
  return diff > 180 ? 360 - diff : diff;
}

export function normalizeAltitude(altBaro?: number | 'ground', altGeom?: number): {
  altitudeFt: number | null;
  isOnGround: boolean;
} {
  if (altBaro === 'ground') return { altitudeFt: 0, isOnGround: true };
  if (typeof altBaro === 'number' && Number.isFinite(altBaro)) {
    return { altitudeFt: altBaro, isOnGround: altBaro <= 50 };
  }
  if (typeof altGeom === 'number' && Number.isFinite(altGeom)) {
    return { altitudeFt: altGeom, isOnGround: altGeom <= 50 };
  }
  return { altitudeFt: null, isOnGround: false };
}

export function suggestProfile(ac: RawAircraft): ProfileId {
  const type = (ac.t ?? '').toUpperCase().trim();
  const cat = (ac.category ?? '').toUpperCase().trim();
  const cs = (ac.flight ?? ac.callsign ?? '').toUpperCase().trim();

  if (cat === 'A7' || HELI_TYPES.has(type)) return 'helicopter';
  if (cat === 'A6' || MILITARY_TYPES.has(type) || MIL_PREFIXES.some((p) => cs.startsWith(p))) return 'military';
  if (CARGO_PREFIXES.some((p) => cs.startsWith(p)) || ['B74F', 'B77F', 'B76F', 'B75F', 'MD11', 'A306'].includes(type)) {
    return 'cargo';
  }
  if (cat === 'A1' || PISTON_TYPES.has(type)) return 'light_piston';
  if (
    cat === 'A2' ||
    GA_BIZ_TYPES.has(type) ||
    /^N\d{1,5}[A-Z]{0,2}$/.test(cs) ||
    /^[GDC]-[A-Z]{4}$/.test(cs)
  ) {
    return 'private_ga';
  }
  return 'passenger';
}

function isPrivateAircraft(ac: RawAircraft, suggested: ProfileId): boolean {
  if (suggested === 'private_ga' || suggested === 'light_piston') return true;
  const cat = (ac.category ?? '').toUpperCase().trim();
  if (cat === 'A1' || cat === 'A2') return true;
  const cs = (ac.flight ?? ac.callsign ?? '').toUpperCase().trim();
  return /^N\d{1,5}[A-Z]{0,2}$/.test(cs);
}

function computeConfidence(ac: RawAircraft, dq: DataQualityConfig): ConfidenceBreakdown {
  let score = 100;
  const reasons: string[] = [];
  const source = (ac.type ?? 'adsb_icao').toLowerCase();
  let isLowQualitySource = false;
  let isStale = false;

  if (source.includes('mlat')) {
    score -= dq.mlatConfidencePenalty;
    isLowQualitySource = true;
    reasons.push(`MLAT position (${source}) — lower accuracy than ADS-B`);
  } else if (source.includes('tisb') || source === 'mode_s' || source === 'other') {
    score -= dq.tisbConfidencePenalty;
    isLowQualitySource = true;
    reasons.push(`Non-direct source (${source})`);
  }

  const seenPos = typeof ac.seen_pos === 'number' ? ac.seen_pos : ac.seen;
  if (typeof seenPos === 'number') {
    if (seenPos >= dq.stalePosSecondsCritical) {
      score -= dq.staleCriticalPenalty;
      isStale = true;
      reasons.push(`Stale position (${seenPos.toFixed(0)}s old)`);
    } else if (seenPos >= dq.stalePosSecondsWarning) {
      score -= dq.staleWarningPenalty;
      isStale = true;
      reasons.push(`Aging position (${seenPos.toFixed(0)}s old)`);
    }
  }

  const lowNic = typeof ac.nic === 'number' && ac.nic < dq.lowNicThreshold;
  const lowNacP = typeof ac.nac_p === 'number' && ac.nac_p < dq.lowNacPThreshold;
  const lowSil = typeof ac.sil === 'number' && ac.sil < dq.lowSilThreshold;
  if (lowNic || lowNacP || lowSil) {
    score -= dq.lowIntegrityPenalty;
    reasons.push(`Low integrity (NIC:${ac.nic ?? '?'} NACp:${ac.nac_p ?? '?'} SIL:${ac.sil ?? '?'})`);
  }

  const clamped = Math.max(5, Math.min(100, Math.round(score)));
  const label: ConfidenceBreakdown['label'] =
    clamped >= 75 ? 'High' : clamped >= 45 ? 'Medium' : 'Low';
  if (reasons.length === 0) reasons.push('Direct ADS-B telemetry with healthy integrity');
  return { score: clamped, label, isLowQualitySource, isStale, reasons };
}

function countConsecutivePersistence(
  history: AircraftSample[],
  currentMatches: boolean,
  currentValueMatch: (tail: AircraftSample) => boolean,
  sampleMatches: (sample: AircraftSample) => boolean
): number {
  if (!currentMatches) return 0;
  if (history.length === 0) return 1;
  const last = history[history.length - 1];
  let count = currentValueMatch(last) ? 0 : 1;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    if (sampleMatches(history[i])) count += 1;
    else break;
  }
  return count;
}

function persistenceMultiplier(consecutiveCount: number): number {
  if (consecutiveCount < 2) return 0;
  if (consecutiveCount === 2) return 0.65;
  return 1;
}

function detectStabilizedApproach(
  altitudeFt: number | null,
  verticalRateFpm: number | null,
  gsKnots: number | null,
  profile: ProfileDefinition,
  history: AircraftSample[]
): boolean {
  if (altitudeFt === null || verticalRateFpm === null || gsKnots === null) return false;
  if (altitudeFt <= 100 || altitudeFt > profile.altitudeBandsFt.lowAltitudeThreshold) return false;
  if (verticalRateFpm >= 0 || verticalRateFpm <= profile.verticalRateFpm.extremeDescent) return false;
  if (verticalRateFpm < -2600) return false;
  const maxApproachSpeed = Math.max(150, profile.speedEnvelopeKnots.maxNormal * 0.52);
  if (gsKnots > maxApproachSpeed || history.length < 2) return false;

  const recent = history.slice(-3);
  let maxTrackStep = 0;
  for (let i = 1; i < recent.length; i += 1) {
    const a = recent[i - 1].trackDeg;
    const b = recent[i].trackDeg;
    if (a !== null && b !== null) {
      maxTrackStep = Math.max(maxTrackStep, shortestAngleDiffDeg(a, b));
    }
  }
  if (maxTrackStep > 15) return false;
  const firstSpd = recent[0].gsKnots;
  const lastSpd = recent[recent.length - 1].gsKnots;
  if (firstSpd !== null && lastSpd !== null && lastSpd - firstSpd > 10) return false;
  return true;
}

/**
 * Score an aircraft's telemetry on a 0–100 experimental risk scale using the selected
 * (or auto-suggested) aircraft profile from `config/risk-profiles.json`.
 *
 * Factors & default passenger weights:
 * 1. `emergencySquawk` (85): 7700/7600/7500 transponder codes — immediate, never debounced or down-weighted.
 * 2. `abnormalVerticalRate` (28): Rapid climb/descent exceeding profile limits (>= 2 consecutive samples).
 * 3. `lowAltHighDescent` (32): Low altitude + high sink rate, suppressed during stabilized airport approaches.
 * 4. `suddenDeviation` (22): Sharp multi-sample step changes in altitude, groundspeed, or track (>= 3 samples).
 * 5. `speedEnvelope` (20): Airborne speed outside profile min/max envelope (>= 2 consecutive samples).
 * 6. `erraticPath` (18): Cumulative heading change >= circling threshold over recent samples (>= 4 samples).
 *
 * Non-emergency factor points are scaled by `confidence.score / 100` (floored at `minRiskMultiplierForLowConfidence`)
 * when confidence drops below 75%.
 */
export function scoreAircraft(
  ac: RawAircraft,
  profileSelection: ProfileSelection,
  history: AircraftSample[],
  config: RiskProfilesConfig
): ScoredAircraft {
  const suggestedProfile = suggestProfile(ac);
  const resolvedProfileId: ProfileId =
    profileSelection === 'auto' ? suggestedProfile : profileSelection;
  const profile = config.profiles[resolvedProfileId] ?? config.profiles[config.defaultProfile];
  const confidence = computeConfidence(ac, config.dataQuality);
  const { altitudeFt, isOnGround } = normalizeAltitude(ac.alt_baro, ac.alt_geom);
  const verticalRateFpm =
    typeof ac.baro_rate === 'number'
      ? ac.baro_rate
      : typeof ac.geom_rate === 'number'
        ? ac.geom_rate
        : null;
  const gsKnots = typeof ac.gs === 'number' && Number.isFinite(ac.gs) ? ac.gs : null;
  const rawHeading =
    typeof ac.track === 'number' && Number.isFinite(ac.track)
      ? ac.track
      : typeof ac.true_heading === 'number' && Number.isFinite(ac.true_heading)
        ? ac.true_heading
        : typeof ac.mag_heading === 'number' && Number.isFinite(ac.mag_heading)
          ? ac.mag_heading
          : typeof ac.nav_heading === 'number' && Number.isFinite(ac.nav_heading)
            ? ac.nav_heading
            : null;
  const trackDeg = rawHeading !== null ? ((rawHeading % 360) + 360) % 360 : null;
  const squawk = (ac.squawk ?? '').trim();
  const callsign = (ac.flight ?? ac.callsign ?? '').trim() || ac.hex.toUpperCase();
  const isPrivate = isPrivateAircraft(ac, suggestedProfile);
  const isStabilizedApproach =
    !isOnGround && detectStabilizedApproach(altitudeFt, verticalRateFpm, gsKnots, profile, history);

  const factors: RiskFactorBreakdown[] = [];

  if (squawk in EMERGENCY_SQUAWKS) {
    factors.push({
      id: 'emergencySquawk',
      label: EMERGENCY_SQUAWKS[squawk],
      points: profile.weights.emergencySquawk,
      detail: `Transponder squawking ${squawk}`,
    });
  }

  if (!isOnGround && verticalRateFpm !== null) {
    const { maxNormalClimb, maxNormalDescent, extremeDescent } = profile.verticalRateFpm;
    const isAbnormalVr =
      verticalRateFpm <= extremeDescent ||
      verticalRateFpm < maxNormalDescent ||
      verticalRateFpm > maxNormalClimb;
    const vrPersistence = countConsecutivePersistence(
      history,
      isAbnormalVr,
      (tail) => tail.verticalRateFpm === verticalRateFpm,
      (s) =>
        typeof s.verticalRateFpm === 'number' &&
        (s.verticalRateFpm <= extremeDescent ||
          s.verticalRateFpm < maxNormalDescent ||
          s.verticalRateFpm > maxNormalClimb)
    );
    const vrMult = persistenceMultiplier(vrPersistence);

    if (vrMult > 0) {
      if (verticalRateFpm <= extremeDescent) {
        factors.push({
          id: 'abnormalVerticalRate',
          label: 'Extreme descent rate',
          points: Math.round(profile.weights.abnormalVerticalRate * vrMult),
          detail: `${verticalRateFpm} fpm (extreme threshold ${extremeDescent} fpm, ${vrPersistence} samples)`,
        });
      } else if (verticalRateFpm < maxNormalDescent) {
        const ratio = Math.min(
          1,
          (Math.abs(verticalRateFpm) - Math.abs(maxNormalDescent)) /
            Math.max(500, Math.abs(extremeDescent) - Math.abs(maxNormalDescent))
        );
        factors.push({
          id: 'abnormalVerticalRate',
          label: 'Rapid descent',
          points: Math.round(profile.weights.abnormalVerticalRate * (0.45 + 0.55 * ratio) * vrMult),
          detail: `${verticalRateFpm} fpm exceeds profile limit (${maxNormalDescent} fpm, ${vrPersistence} samples)`,
        });
      } else if (verticalRateFpm > maxNormalClimb) {
        const ratio = Math.min(1, (verticalRateFpm - maxNormalClimb) / 2000);
        factors.push({
          id: 'abnormalVerticalRate',
          label: 'Abnormal climb rate',
          points: Math.round(profile.weights.abnormalVerticalRate * (0.4 + 0.5 * ratio) * vrMult),
          detail: `+${verticalRateFpm} fpm exceeds profile limit (+${maxNormalClimb} fpm, ${vrPersistence} samples)`,
        });
      }
    }
  }

  if (
    !isOnGround &&
    !isStabilizedApproach &&
    altitudeFt !== null &&
    altitudeFt > 100 &&
    altitudeFt <= profile.altitudeBandsFt.lowAltitudeThreshold &&
    verticalRateFpm !== null &&
    verticalRateFpm <= profile.altitudeBandsFt.lowAltHighDescentFpm
  ) {
    const lowAltPersistence = countConsecutivePersistence(
      history,
      true,
      (tail) => tail.altFt === altitudeFt && tail.verticalRateFpm === verticalRateFpm,
      (s) =>
        s.altFt !== null &&
        s.altFt > 100 &&
        s.altFt <= profile.altitudeBandsFt.lowAltitudeThreshold &&
        typeof s.verticalRateFpm === 'number' &&
        s.verticalRateFpm <= profile.altitudeBandsFt.lowAltHighDescentFpm
    );
    const lowAltMult = persistenceMultiplier(lowAltPersistence);
    if (lowAltMult > 0) {
      const altRatio = 1 - altitudeFt / profile.altitudeBandsFt.lowAltitudeThreshold;
      const nearCenterBonus = typeof ac.dst === 'number' && ac.dst <= 25 ? 1.15 : 1.0;
      const pts = Math.min(
        profile.weights.lowAltHighDescent,
        Math.round(profile.weights.lowAltHighDescent * (0.55 + 0.45 * altRatio) * nearCenterBonus * lowAltMult)
      );
      factors.push({
        id: 'lowAltHighDescent',
        label: 'Low altitude with high descent',
        points: pts,
        detail: `${altitudeFt} ft at ${verticalRateFpm} fpm (${lowAltPersistence} samples)`,
      });
    }
  }

  if (history.length >= 3) {
    const prev2 = history[history.length - 3];
    const prev1 = history[history.length - 2];
    const curr = history[history.length - 1];
    const devReasons: string[] = [];
    let devFraction = 0;

    if (prev2.altFt !== null && prev1.altFt !== null && curr.altFt !== null) {
      const dAlt1 = Math.abs(prev1.altFt - prev2.altFt);
      const dAlt2 = Math.abs(curr.altFt - prev1.altFt);
      const dAltNet = Math.abs(curr.altFt - prev2.altFt);
      if (
        (dAlt1 >= profile.deviationThresholds.altDeltaFt && dAltNet >= profile.deviationThresholds.altDeltaFt * 0.7) ||
        dAlt2 >= profile.deviationThresholds.altDeltaFt
      ) {
        const maxD = Math.max(dAlt1, dAlt2);
        devFraction = Math.max(devFraction, Math.min(1, maxD / (profile.deviationThresholds.altDeltaFt * 1.8)));
        devReasons.push(`Δalt ${maxD} ft`);
      }
    }
    if (prev2.gsKnots !== null && prev1.gsKnots !== null && curr.gsKnots !== null) {
      const dSpd1 = Math.abs(prev1.gsKnots - prev2.gsKnots);
      const dSpd2 = Math.abs(curr.gsKnots - prev1.gsKnots);
      const dSpdNet = Math.abs(curr.gsKnots - prev2.gsKnots);
      if (
        (dSpd1 >= profile.deviationThresholds.speedDeltaKnots && dSpdNet >= profile.deviationThresholds.speedDeltaKnots * 0.7) ||
        dSpd2 >= profile.deviationThresholds.speedDeltaKnots
      ) {
        const maxS = Math.max(dSpd1, dSpd2);
        devFraction = Math.max(devFraction, Math.min(1, maxS / (profile.deviationThresholds.speedDeltaKnots * 1.8)));
        devReasons.push(`Δspd ${maxS.toFixed(0)} kt`);
      }
    }
    if (prev2.trackDeg !== null && prev1.trackDeg !== null && curr.trackDeg !== null && (curr.gsKnots ?? 0) > 25) {
      const dTrk1 = shortestAngleDiffDeg(prev1.trackDeg, prev2.trackDeg);
      const dTrk2 = shortestAngleDiffDeg(curr.trackDeg, prev1.trackDeg);
      const dTrkNet = shortestAngleDiffDeg(curr.trackDeg, prev2.trackDeg);
      if (
        (dTrk1 >= profile.deviationThresholds.trackDeltaDeg && dTrkNet >= profile.deviationThresholds.trackDeltaDeg * 0.65) ||
        (dTrk1 >= profile.deviationThresholds.trackDeltaDeg && dTrk2 >= profile.deviationThresholds.trackDeltaDeg)
      ) {
        const maxT = Math.max(dTrk1, dTrk2);
        devFraction = Math.max(devFraction, Math.min(1, maxT / (profile.deviationThresholds.trackDeltaDeg * 1.8)));
        devReasons.push(`Δtrk ${maxT.toFixed(0)}°`);
      }
    }
    if (devFraction > 0) {
      factors.push({
        id: 'suddenDeviation',
        label: 'Sudden trajectory deviation',
        points: Math.max(4, Math.round(profile.weights.suddenDeviation * devFraction)),
        detail: devReasons.join(', '),
      });
    }
  }

  if (!isOnGround && altitudeFt !== null && altitudeFt > 400 && gsKnots !== null) {
    const { minAirborne, maxNormal, hardOverspeed } = profile.speedEnvelopeKnots;
    const isLowSpeedAllowed = isStabilizedApproach && altitudeFt <= 800;
    const isSpeedOutOfRange =
      gsKnots > maxNormal || (!isLowSpeedAllowed && minAirborne > 0 && gsKnots < minAirborne);
    const spdPersistence = countConsecutivePersistence(
      history,
      isSpeedOutOfRange,
      (tail) => tail.gsKnots === gsKnots,
      (s) =>
        s.gsKnots !== null &&
        (s.gsKnots > maxNormal || (!isLowSpeedAllowed && minAirborne > 0 && s.gsKnots < minAirborne))
    );
    const spdMult = persistenceMultiplier(spdPersistence);
    if (spdMult > 0) {
      if (gsKnots > hardOverspeed) {
        factors.push({
          id: 'speedEnvelope',
          label: 'Severe overspeed',
          points: Math.round(profile.weights.speedEnvelope * spdMult),
          detail: `${gsKnots.toFixed(0)} kt > hard limit ${hardOverspeed} kt (${spdPersistence} samples)`,
        });
      } else if (gsKnots > maxNormal) {
        const ratio = (gsKnots - maxNormal) / Math.max(20, hardOverspeed - maxNormal);
        factors.push({
          id: 'speedEnvelope',
          label: 'Above normal speed envelope',
          points: Math.max(4, Math.round(profile.weights.speedEnvelope * (0.4 + 0.6 * ratio) * spdMult)),
          detail: `${gsKnots.toFixed(0)} kt > ${maxNormal} kt (${spdPersistence} samples)`,
        });
      } else if (!isLowSpeedAllowed && minAirborne > 0 && gsKnots < minAirborne) {
        const ratio = (minAirborne - gsKnots) / minAirborne;
        factors.push({
          id: 'speedEnvelope',
          label: 'Low airborne speed',
          points: Math.max(4, Math.round(profile.weights.speedEnvelope * (0.4 + 0.6 * ratio) * spdMult)),
          detail: `${gsKnots.toFixed(0)} kt < ${minAirborne} kt at ${altitudeFt} ft (${spdPersistence} samples)`,
        });
      }
    }
  }

  if (history.length >= 4 && !isOnGround) {
    let cumulativeTurn = 0;
    for (let i = 1; i < history.length; i += 1) {
      const a = history[i - 1].trackDeg;
      const b = history[i].trackDeg;
      if (a !== null && b !== null && (history[i].gsKnots ?? 0) > 30) {
        cumulativeTurn += shortestAngleDiffDeg(a, b);
      }
    }
    if (cumulativeTurn >= profile.deviationThresholds.circlingCumulativeDeg) {
      const ratio = Math.min(1, cumulativeTurn / (profile.deviationThresholds.circlingCumulativeDeg * 1.5));
      factors.push({
        id: 'erraticPath',
        label: 'Circling / holding pattern anomaly',
        points: Math.max(4, Math.round(profile.weights.erraticPath * ratio)),
        detail: `${cumulativeTurn.toFixed(0)}° cumulative heading change over last ${history.length} samples`,
      });
    }
  }

  const confMultiplier =
    confidence.score >= 75
      ? 1
      : Math.max(config.dataQuality.minRiskMultiplierForLowConfidence, confidence.score / 100);

  let rawScore = 0;
  for (const factor of factors) {
    rawScore += factor.id === 'emergencySquawk' ? factor.points : factor.points * confMultiplier;
  }

  const riskScore = Math.max(0, Math.min(100, Math.round(rawScore)));
  factors.sort((a, b) => b.points - a.points);

  return {
    hex: ac.hex.toLowerCase(),
    callsign,
    registration: (ac.r ?? '').trim(),
    aircraftType: (ac.t ?? '').trim(),
    category: (ac.category ?? '').trim(),
    lat: typeof ac.lat === 'number' ? ac.lat : null,
    lon: typeof ac.lon === 'number' ? ac.lon : null,
    altitudeFt,
    altGeomFt: typeof ac.alt_geom === 'number' ? ac.alt_geom : null,
    isOnGround,
    gsKnots,
    trackDeg,
    verticalRateFpm,
    squawk,
    positionSource: (ac.type ?? 'adsb_icao').toLowerCase(),
    nic: typeof ac.nic === 'number' ? ac.nic : null,
    nacP: typeof ac.nac_p === 'number' ? ac.nac_p : null,
    sil: typeof ac.sil === 'number' ? ac.sil : null,
    rssi: typeof ac.rssi === 'number' ? ac.rssi : null,
    seenSec: typeof ac.seen === 'number' ? ac.seen : null,
    seenPosSec: typeof ac.seen_pos === 'number' ? ac.seen_pos : null,
    distanceNm: typeof ac.dst === 'number' ? ac.dst : null,
    suggestedProfile,
    activeProfile: resolvedProfileId,
    isPrivate,
    isStabilizedApproach,
    riskScore,
    confidence,
    factors,
    topReasons: factors.slice(0, 3).map((f) => f.label),
  };
}
