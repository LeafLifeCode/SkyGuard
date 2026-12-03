import React from 'react';
import { Download, Square, Trash2 } from 'lucide-react';
import { buildCsvContent, downloadCsv, type RecordedRow } from '../utils/csvRecorder';

interface RecordingPanelProps {
  recordingHex: string | null;
  recordingCallsign: string | null;
  rows: RecordedRow[];
  onStopRecording: () => void;
  onClearRows: () => void;
}

export const RecordingPanel: React.FC<RecordingPanelProps> = ({
  recordingHex,
  recordingCallsign,
  rows,
  onStopRecording,
  onClearRows,
}) => {
  const handleDownload = () => {
    if (rows.length === 0) return;
    const csv = buildCsvContent(rows);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const target = recordingCallsign || rows[0]?.callsign || 'flight';
    downloadCsv(`skyguard_${target}_${stamp}.csv`, csv);
  };

  return (
    <div className="sg-panel-scroll">
      <div className="sg-panel-header">
        <div>
          <h2>Recording / Export (CSV)</h2>
          <p className="sg-muted">
            User-triggered recording only. Nothing is logged unless you click &ldquo;Record&rdquo;.
          </p>
        </div>

        <div className="sg-row-actions">
          {recordingHex && (
            <button type="button" className="sg-btn sg-btn--red" onClick={onStopRecording}>
              <Square size={15} />
              <span>Stop Recording ({recordingCallsign || recordingHex})</span>
            </button>
          )}
          <button
            type="button"
            className="sg-btn sg-btn--primary"
            disabled={rows.length === 0}
            onClick={handleDownload}
          >
            <Download size={15} />
            <span>Download CSV ({rows.length} rows)</span>
          </button>
          <button
            type="button"
            className="sg-btn sg-btn--ghost"
            disabled={rows.length === 0}
            onClick={onClearRows}
          >
            <Trash2 size={15} />
            <span>Clear</span>
          </button>
        </div>
      </div>

      <div className="sg-card sg-odbl-box">
        <strong>Data Attribution Notice:</strong> Exported CSVs include an OpenSky Network attribution header
        (https://opensky-network.org).
      </div>

      {rows.length === 0 ? (
        <div className="sg-empty-state">
          <p>No recorded rows yet. Click &ldquo;Record&rdquo; on any Top 10 row or in Flight Detail to begin.</p>
        </div>
      ) : (
        <div className="sg-table-wrap">
          <table className="sg-table">
            <thead>
              <tr>
                <th>UTC Timestamp</th>
                <th>Type</th>
                <th>Hex</th>
                <th>Callsign</th>
                <th>Alt (ft)</th>
                <th>GS (kt)</th>
                <th>VS (fpm)</th>
                <th>SQK</th>
                <th>Score</th>
                <th>Profile</th>
                <th>Note / Factors</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(-100).reverse().map((r, i) => (
                <tr key={`${r.timestampUtc}-${i}`}>
                  <td className="sg-mono">{r.timestampUtc}</td>
                  <td>
                    <span className={`sg-badge ${r.rowType === 'EVENT' ? 'sg-badge--emergency' : ''}`}>
                      {r.rowType}
                    </span>
                  </td>
                  <td className="sg-mono">{r.hex}</td>
                  <td>{r.callsign}</td>
                  <td>{r.altBaroFt ?? '—'}</td>
                  <td>{r.gsKnots ?? '—'}</td>
                  <td>{r.verticalRateFpm ?? '—'}</td>
                  <td className="sg-mono">{r.squawk || '—'}</td>
                  <td className="sg-accent-text">{r.riskScore}</td>
                  <td>{r.selectedProfile}</td>
                  <td>{r.eventNote || r.riskFactors || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
