import type { ProfileId, ScoredAircraft } from '../types/aircraft';

export interface RecordedRow {
  timestampUtc: string;
  rowType: 'SAMPLE' | 'EVENT';
  eventNote: string;
  hex: string;
  callsign: string;
  registration: string;
  aircraftType: string;
  lat: number | null;
  lon: number | null;
  altBaroFt: number | null;
  altGeomFt: number | null;
  gsKnots: number | null;
  trackDeg: number | null;
  verticalRateFpm: number | null;
  squawk: string;
  positionSource: string;
  nicNacpSil: string;
  riskScore: number;
  riskFactors: string;
  selectedProfile: ProfileId;
}

export function createRecordedRow(
  ac: ScoredAircraft,
  selectedProfile: ProfileId,
  rowType: 'SAMPLE' | 'EVENT' = 'SAMPLE',
  eventNote = ''
): RecordedRow {
  return {
    timestampUtc: new Date().toISOString(),
    rowType,
    eventNote,
    hex: ac.hex,
    callsign: ac.callsign,
    registration: ac.registration,
    aircraftType: ac.aircraftType,
    lat: ac.lat,
    lon: ac.lon,
    altBaroFt: ac.altitudeFt,
    altGeomFt: ac.altGeomFt,
    gsKnots: ac.gsKnots,
    trackDeg: ac.trackDeg,
    verticalRateFpm: ac.verticalRateFpm,
    squawk: ac.squawk,
    positionSource: ac.positionSource,
    nicNacpSil: `${ac.nic ?? ''}/${ac.nacP ?? ''}/${ac.sil ?? ''}`,
    riskScore: ac.riskScore,
    riskFactors: ac.factors.map((f) => `${f.label} (+${f.points})`).join('; '),
    selectedProfile,
  };
}

function escapeCsvCell(value: string | number | null | undefined): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildCsvContent(rows: RecordedRow[]): string {
  const attributionHeader = [
    '# SkyGuard Risk Monitor - Recorded Flight Telemetry (Experimental Research Only)',
    '# Data (c) The OpenSky Network (https://opensky-network.org)',
  ];

  const columns = [
    'timestamp_utc',
    'row_type',
    'event_note',
    'hex',
    'callsign',
    'registration',
    'type',
    'lat',
    'lon',
    'alt_baro',
    'alt_geom',
    'gs',
    'track',
    'vertical_rate',
    'squawk',
    'position_source',
    'nic_nacp_sil',
    'risk_score',
    'risk_factors',
    'selected_profile',
  ];

  const lines = rows.map((r) =>
    [
      r.timestampUtc,
      r.rowType,
      r.eventNote,
      r.hex,
      r.callsign,
      r.registration,
      r.aircraftType,
      r.lat,
      r.lon,
      r.altBaroFt,
      r.altGeomFt,
      r.gsKnots,
      r.trackDeg,
      r.verticalRateFpm,
      r.squawk,
      r.positionSource,
      r.nicNacpSil,
      r.riskScore,
      r.riskFactors,
      r.selectedProfile,
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  return [...attributionHeader, columns.join(','), ...lines].join('\r\n');
}

export function downloadCsv(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
