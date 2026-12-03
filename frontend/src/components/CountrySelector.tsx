import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Globe, Search } from 'lucide-react';
import type { CountrySummary } from '../utils/api';

interface CountrySelectorProps {
  countries: CountrySummary[];
  selectedCountry: string;
  onSelectCountry: (code: string) => void;
  buffer50Nm: boolean;
  onToggleBuffer50Nm: (val: boolean) => void;
}

export const CountrySelector: React.FC<CountrySelectorProps> = ({
  countries,
  selectedCountry,
  onSelectCountry,
  buffer50Nm,
  onToggleBuffer50Nm,
}) => {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const currentLabel = useMemo(() => {
    if (selectedCountry === 'GLOBAL') return 'Global (Worldwide)';
    if (selectedCountry === 'CUSTOM') return 'Custom Area (Map Viewport)';
    const match = countries.find((c) => c.code === selectedCountry);
    return match ? `${match.name} (${match.code})` : selectedCountry;
  }, [countries, selectedCountry]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return countries;
    return countries.filter(
      (c) => c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q)
    );
  }, [countries, search]);

  const isCountryCode = selectedCountry !== 'GLOBAL' && selectedCountry !== 'CUSTOM';

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <div ref={containerRef} style={{ position: 'relative' }}>
        <button
          type="button"
          className="sg-btn sg-btn--sm sg-btn--ghost"
          onClick={() => setOpen((o) => !o)}
          aria-haspopup="listbox"
          aria-expanded={open}
          title="Select country, Global, or Custom area"
        >
          <Globe size={14} />
          <span>{currentLabel}</span>
          <ChevronDown size={14} />
        </button>

        {open && (
          <div
            role="listbox"
            style={{
              position: 'absolute',
              top: 'calc(100% + 6px)',
              left: 0,
              width: 280,
              maxHeight: 340,
              background: '#0f1014',
              border: '1px solid #27272a',
              borderRadius: 8,
              boxShadow: '0 12px 32px rgba(0,0,0,0.65)',
              zIndex: 2000,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '8px 10px',
                borderBottom: '1px solid #27272a',
              }}
            >
              <Search size={14} className="sg-muted" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search country or ISO code..."
                autoFocus
                style={{
                  width: '100%',
                  background: 'transparent',
                  border: 'none',
                  outline: 'none',
                  color: '#fff',
                  fontSize: 13,
                }}
              />
            </div>

            <div style={{ overflowY: 'auto', maxHeight: 280 }}>
              <button
                type="button"
                className="sg-btn sg-btn--ghost"
                style={{
                  width: '100%',
                  justifyContent: 'flex-start',
                  borderRadius: 0,
                  background: selectedCountry === 'GLOBAL' ? 'rgba(225,6,0,0.18)' : undefined,
                }}
                onClick={() => {
                  onSelectCountry('GLOBAL');
                  setOpen(false);
                }}
              >
                Global (Worldwide)
              </button>
              <button
                type="button"
                className="sg-btn sg-btn--ghost"
                style={{
                  width: '100%',
                  justifyContent: 'flex-start',
                  borderRadius: 0,
                  borderBottom: '1px solid #1f1f23',
                  background: selectedCountry === 'CUSTOM' ? 'rgba(225,6,0,0.18)' : undefined,
                }}
                onClick={() => {
                  onSelectCountry('CUSTOM');
                  setOpen(false);
                }}
              >
                Custom Area (Map Viewport)
              </button>

              {filtered.map((c) => (
                <button
                  key={c.code}
                  type="button"
                  className="sg-btn sg-btn--ghost"
                  style={{
                    width: '100%',
                    justifyContent: 'space-between',
                    borderRadius: 0,
                    background: selectedCountry === c.code ? 'rgba(225,6,0,0.18)' : undefined,
                  }}
                  onClick={() => {
                    onSelectCountry(c.code);
                    setOpen(false);
                  }}
                >
                  <span>{c.name}</span>
                  <span className="sg-muted" style={{ fontSize: 11 }}>
                    {c.code}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {isCountryCode && (
        <label
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            fontSize: 12,
            color: '#d4d4d8',
            cursor: 'pointer',
          }}
          title="Include aircraft within 50 nm outside the country border"
        >
          <input
            type="checkbox"
            checked={buffer50Nm}
            onChange={(e) => onToggleBuffer50Nm(e.target.checked)}
          />
          <span>+50 nm</span>
        </label>
      )}
    </div>
  );
};
