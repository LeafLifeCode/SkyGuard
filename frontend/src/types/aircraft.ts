export interface MapBBox {
  minLat: number;
  minLon: number;
  maxLat: number;
  maxLon: number;
}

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
  source_provider?: string;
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
  speedEnvelopeKnots: {
    minAirborne: number;
    maxNormal: number;
    hardOverspeed: number;
  };
  verticalRateFpm: {
    maxNormalClimb: number;
    maxNormalDescent: number;
    extremeDescent: number;
  };
  altitudeBandsFt: {
    lowAltitudeThreshold: number;
    lowAltHighDescentFpm: number;
    cruiseFloor: number;
  };
  deviationThresholds: {
    altDeltaFt: number;
    speedDeltaKnots: number;
    trackDeltaDeg: number;
    circlingCumulativeDeg: number;
  };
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
  sourceProvider?: string;
  suggestedProfile: ProfileId;
  activeProfile: ProfileId;
  isPrivate: boolean;
  isStabilizedApproach?: boolean;
  riskScore: number;
  confidence: ConfidenceBreakdown;
  factors: RiskFactorBreakdown[];
  topReasons: string[];
}
