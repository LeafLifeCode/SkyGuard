import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CloudSun,
  Crosshair,
  EyeOff,
  PanelRightClose,
  PanelRightOpen,
  Radio,
  RefreshCw,
} from 'lucide-react';
import riskProfilesJson from '@config/risk-profiles.json';
import {
  ActiveFlightsPanel,
  type ActiveFlightFilters,
  type SquawkTimestampInfo,
} from './components/ActiveFlightsPanel';
import { CountrySelector } from './components/CountrySelector';
import { CredentialsGuidePanel } from './components/CredentialsGuidePanel';
import { DiagnosticsPanel } from './components/DiagnosticsPanel';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FlightDetailPanel } from './components/FlightDetailPanel';
import { LiveMap } from './components/LiveMap';
import { RecordingPanel } from './components/RecordingPanel';
import { Sidebar, type SystemSubTab, type TabId } from './components/Sidebar';
import { Top10Panel } from './components/Top10Panel';
import { rankTopRisk, scoreAircraft } from './engine/riskEngine';
import type {
  MapBBox,
  ProfileId,
  ProfileSelection,
  RawAircraft,
  RiskProfilesConfig,
  ScoredAircraft,
} from './types/aircraft';
import {
  fetchCountries,
  fetchDiagnostics,
  fetchFlightDetail,
  fetchRegionAircraft,
  fetchSurfaceWeather,
  lookupByCallsign,
  lookupByHex,
  sendHeartbeat,
  type CountrySummary,
  type DiagnosticsResponse,
  type ProviderAttribution,
  type WeatherResponse,
} from './utils/api';
import { createRecordedRow, type RecordedRow } from './utils/csvRecorder';
import { extrapolateBatch } from './utils/extrapolate';
import type { ScoreWorkerRequest, ScoreWorkerResponse } from './workers/scoringWorker';

const config = riskProfilesJson as unknown as RiskProfilesConfig;

const REGION_PRESETS = [
  { label: 'India Overview (20.59, 78.96)', lat: 20.5937, lon: 78.9629 },
  { label: 'Chennai (13.08, 80.27)', lat: 13.0827, lon: 80.2707 },
  { label: 'Madurai (9.93, 78.12)', lat: 9.9252, lon: 78.1198 },
  { label: 'Delhi (28.61, 77.21)', lat: 28.6139, lon: 77.209 },
  { label: 'Mumbai (19.08, 72.88)', lat: 19.076, lon: 72.8777 },
  { label: 'Bengaluru (12.97, 77.59)', lat: 12.9716, lon: 77.5946 },
  { label: 'Hyderabad (17.39, 78.49)', lat: 17.385, lon: 78.4867 },
  { label: 'Kolkata (22.57, 88.36)', lat: 22.5726, lon: 88.3639 },
  { label: 'Ahmedabad (23.02, 72.57)', lat: 23.0225, lon: 72.5714 },
];

const DEFAULT_ATTRIBUTIONS: ProviderAttribution[] = [
  { id: 'opensky', name: 'OpenSky Network', attribution: 'Data © The OpenSky Network', url: 'https://opensky-network.org' },
];

function format24hTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

const DEFAULT_FLIGHT_FILTERS: ActiveFlightFilters = {
  searchQuery: '',
  minRisk: 0,
  squawkFilter: 'all',
  profileFilter: 'all',
  confidenceFilter: 'all',
  viewportOnly: false,
};

const SYSTEM_TABS: Array<{ id: SystemSubTab; label: string }> = [
  { id: 'recording', label: 'Recording' },
  { id: 'settings', label: 'Settings' },
  { id: 'guide', label: 'Guide' },
  { id: 'about', label: 'About & Attribution' },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>('map');
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('skyguard_sidebar_collapsed') === 'true';
    } catch {
      return false;
    }
  });
  const [systemMenuOpen, setSystemMenuOpen] = useState<boolean>(false);
  const [warningCollapsed, setWarningCollapsed] = useState<boolean>(false);
  const [detailDrawerOpen, setDetailDrawerOpen] = useState<boolean>(false);

  const [selectedProfile, setSelectedProfile] = useState<ProfileSelection>('passenger');
  const [countries, setCountries] = useState<CountrySummary[]>([]);
  const [selectedCountry, setSelectedCountry] = useState<string>('IN');
  const [buffer50Nm, setBuffer50Nm] = useState<boolean>(false);
  const [fitBBox, setFitBBox] = useState<MapBBox | null>({ minLat: 6.75, minLon: 68.1, maxLat: 35.5, maxLon: 97.4 });
  const [fitBBoxVersion, setFitBBoxVersion] = useState<number>(1);
  const [totalGlobalCount, setTotalGlobalCount] = useState<number | null>(null);
  const [centerLat, setCenterLat] = useState<number>(20.5937);
  const [centerLon, setCenterLon] = useState<number>(78.9629);
  const [radiusMiles, setRadiusMiles] = useState<number>(250);
  const [recenterVersion, setRecenterVersion] = useState<number>(0);
  const [geoStatus, setGeoStatus] = useState<string>('India region active');
  const [pollMode, setPollMode] = useState<'poll_global' | 'poll_single'>('poll_global');
  const [pollIntervalMs, setPollIntervalMs] = useState<number>(100000);
  const [weatherEnabled, setWeatherEnabled] = useState<boolean>(true);
  const [hideLowConfidence, setHideLowConfidence] = useState<boolean>(false);

  const [viewportBBox, setViewportBBox] = useState<MapBBox | null>(null);
  const viewCenterRef = useRef<{ lat: number; lon: number }>({ lat: 20.5937, lon: 78.9629 });
  const lastFetchedCenterRef = useRef<{ lat: number; lon: number }>({ lat: 20.5937, lon: 78.9629 });
  const panFetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [squawkTimestamps, setSquawkTimestamps] = useState<Record<string, SquawkTimestampInfo>>({});
  const [erasedSquawks, setErasedSquawks] = useState<Set<string>>(() => new Set());
  const [rawRegionScored, setRawRegionScored] = useState<ScoredAircraft[]>([]);
  const [extrapolationNow, setExtrapolationNow] = useState<number>(() => Date.now());
  const snapshotAtRef = useRef<number>(Date.now());
  const clientIdRef = useRef<string>(`sg-${Math.random().toString(36).slice(2, 10)}`);
  const [degradedBadge, setDegradedBadge] = useState<string | null>(null);
  const [anonymousBadge, setAnonymousBadge] = useState<string | null>(null);
  const regionScored = useMemo<ScoredAircraft[]>(() => {
    const elapsedSec = Math.max(0, (extrapolationNow - snapshotAtRef.current) / 1000);
    return extrapolateBatch(rawRegionScored, elapsedSec);
  }, [rawRegionScored, extrapolationNow]);
  const [attributions, setAttributions] = useState<ProviderAttribution[]>(DEFAULT_ATTRIBUTIONS);
  const [diagnostics, setDiagnostics] = useState<DiagnosticsResponse | null>(null);
  const [isDiagRefreshing, setIsDiagRefreshing] = useState<boolean>(false);
  const [weather, setWeather] = useState<WeatherResponse | null>(null);
  const [selectedHex, setSelectedHex] = useState<string | null>(null);
  const [isolatedHex, setIsolatedHex] = useState<string | null>(null);
  const [focusTarget, setFocusTarget] = useState<{ lat: number; lon: number; version: number } | null>(null);
  const [flightFilters, setFlightFilters] = useState<ActiveFlightFilters>(() => {
    try {
      const raw = localStorage.getItem('skyguard_flight_filters');
      if (raw) return { ...DEFAULT_FLIGHT_FILTERS, ...(JSON.parse(raw) as Partial<ActiveFlightFilters>) };
    } catch {
      // ignore storage errors
    }
    return DEFAULT_FLIGHT_FILTERS;
  });
  const [detailOverride, setDetailOverride] = useState<ScoredAircraft | null>(null);
  const [lookupResult, setLookupResult] = useState<RawAircraft | null>(null);

  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>('Connecting to regional poller...');
  const [isStaleOrError, setIsStaleOrError] = useState<boolean>(false);
  const [isPolling, setIsPolling] = useState<boolean>(false);

  const [recordingHex, setRecordingHex] = useState<string | null>(null);
  const [recordingCallsign, setRecordingCallsign] = useState<string | null>(null);
  const [recordedRows, setRecordedRows] = useState<RecordedRow[]>([]);

  const workerRef = useRef<Worker | null>(null);
  const workerReqIdRef = useRef<number>(0);
  const workerResolversRef = useRef<Map<number, (scored: ScoredAircraft[]) => void>>(new Map());

  useEffect(() => {
    try {
      localStorage.setItem('skyguard_sidebar_collapsed', String(sidebarCollapsed));
    } catch {
      // ignore storage errors
    }
  }, [sidebarCollapsed]);

  useEffect(() => {
    try {
      localStorage.setItem('skyguard_flight_filters', JSON.stringify(flightFilters));
    } catch {
      // ignore storage errors
    }
  }, [flightFilters]);

  // Initialize off-main-thread scoring Web Worker
  useEffect(() => {
    if (typeof Worker === 'undefined') return;
    const worker = new Worker(new URL('./workers/scoringWorker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (event: MessageEvent<ScoreWorkerResponse>) => {
      const resolver = workerResolversRef.current.get(event.data.id);
      if (resolver) {
        workerResolversRef.current.delete(event.data.id);
        resolver(event.data.scored);
      }
    };
    workerRef.current = worker;
    return () => {
      worker.terminate();
      workerRef.current = null;
      workerResolversRef.current.clear();
    };
  }, []);

  const scoreBatchOffMainThread = useCallback(
    (rawList: RawAircraft[], profileSelection: ProfileSelection): Promise<ScoredAircraft[]> => {
      const worker = workerRef.current;
      if (!worker) {
        return Promise.resolve(rawList.map((ac) => scoreAircraft(ac, profileSelection, [], config)));
      }
      const id = ++workerReqIdRef.current;
      return new Promise((resolve) => {
        workerResolversRef.current.set(id, resolve);
        const msg: ScoreWorkerRequest = {
          id,
          rawList,
          profileSelection,
          config,
        };
        worker.postMessage(msg);
      });
    },
    []
  );

  // Request user's approximate location on initial load with 150-mile default radius
  const requestUserLocation = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGeoStatus('Geolocation unavailable (using default center)');
      return;
    }
    setGeoStatus('Locating...');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCenterLat(Number(pos.coords.latitude.toFixed(4)));
        setCenterLon(Number(pos.coords.longitude.toFixed(4)));
        setRadiusMiles(150);
        setRecenterVersion((v) => v + 1);
        setGeoStatus(`Approx. location (${pos.coords.latitude.toFixed(2)}, ${pos.coords.longitude.toFixed(2)}) · 150 mi`);
      },
      () => {
        setGeoStatus('Location permission denied (using default center · 150 mi)');
      },
      { enableHighAccuracy: false, timeout: 6000, maximumAge: 300_000 }
    );
  }, []);

  useEffect(() => {
    requestUserLocation();
  }, [requestUserLocation]);

  const refreshDiagnostics = useCallback(async () => {
    setIsDiagRefreshing(true);
    try {
      const diag = await fetchDiagnostics();
      setDiagnostics(diag);
    } catch {
      // ignore transient diagnostics error
    } finally {
      setIsDiagRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchCountries()
      .then((res) => {
        if (Array.isArray(res.countries)) {
          setCountries(res.countries);
          const def = res.countries.find((c) => c.code === 'IN');
          if (def) {
            setFitBBox(def.bbox);
            setFitBBoxVersion((v) => v + 1);
          }
        }
      })
      .catch(() => {
        // ignore transient error
      });
  }, []);

  const handleSelectCountry = useCallback(
    (code: string) => {
      setSelectedCountry(code);
      if (code === 'GLOBAL') {
        setFitBBox({ minLat: -55, minLon: -160, maxLat: 70, maxLon: 160 });
        setFitBBoxVersion((v) => v + 1);
      } else if (code !== 'CUSTOM') {
        const match = countries.find((c) => c.code === code);
        if (match) {
          setFitBBox(match.bbox);
          setFitBBoxVersion((v) => v + 1);
          setCenterLat((match.bbox.minLat + match.bbox.maxLat) / 2);
          setCenterLon((match.bbox.minLon + match.bbox.maxLon) / 2);
        }
      }
    },
    [countries]
  );

  const pollAll = useCallback(async () => {
    setIsPolling(true);
    const queryLat = viewCenterRef.current.lat || centerLat;
    const queryLon = viewCenterRef.current.lon || centerLon;
    lastFetchedCenterRef.current = { lat: queryLat, lon: queryLon };

    try {
      const res = await fetchRegionAircraft({
        country: selectedCountry,
        bufferNm: buffer50Nm ? 50 : 0,
        profile: selectedProfile === 'auto' ? 'all' : selectedProfile,
        bbox: selectedCountry === 'CUSTOM' ? viewportBBox : null,
      });

      const list = Array.isArray(res.ac) ? res.ac : [];
      const scored = await scoreBatchOffMainThread(list, selectedProfile);
      snapshotAtRef.current = res.meta?.fetchedAt ?? Date.now();
      setExtrapolationNow(Date.now());
      setRawRegionScored(scored);
      setDegradedBadge(res.meta?.degradedBadge ?? null);
      if (res.meta?.anonymousBadge !== undefined) {
        setAnonymousBadge(res.meta.anonymousBadge);
      }
      if (typeof res.totalGlobal === 'number') {
        setTotalGlobalCount(res.totalGlobal);
      }

      if (Array.isArray(res.meta?.attributions) && res.meta.attributions.length > 0) {
        setAttributions(res.meta.attributions);
      }

      const tsNow = Date.now();
      setSquawkTimestamps((prev) => {
        const updated = { ...prev };
        for (const ac of scored) {
          if (ac.squawk === '7700' || ac.squawk === '7600' || ac.squawk === '7500') {
            const key = `${ac.hex}:${ac.squawk}`;
            if (!updated[key]) {
              updated[key] = { firstSeenAt: tsNow, lastSeenAt: tsNow };
            } else {
              updated[key] = { ...updated[key], lastSeenAt: tsNow };
            }
          }
        }
        return updated;
      });

      const fetchedAt = res.meta?.fetchedAt ?? tsNow;
      setLastUpdated(fetchedAt);
      const stale = Boolean(res.meta?.stale);
      setIsStaleOrError(stale);
      const countsMap = res.meta?.providerCounts ?? {};
      const providerSummary = Object.entries(countsMap)
        .map(([k, v]) => `${k}: ${v}`)
        .join(', ');
      if (stale) {
        const lastStr = fetchedAt ? format24hTime(fetchedAt) : 'never';
        setStatusMessage(
          `STALE · Last updated ${lastStr}${res.meta?.warning ? ` (${res.meta.warning})` : ''}`
        );
      } else {
        setStatusMessage(`Live (${providerSummary || 'OpenSky Network'})`);
      }

      if (activeTab === 'diagnostics') {
        void refreshDiagnostics();
      }
    } catch (err) {
      setIsStaleOrError(true);
      setStatusMessage(
        `STALE · Feed error: ${err instanceof Error ? err.message : 'unavailable'}`
      );
    } finally {
      setIsPolling(false);
    }
  }, [
    centerLat,
    centerLon,
    selectedCountry,
    buffer50Nm,
    viewportBBox,
    selectedProfile,
    scoreBatchOffMainThread,
    activeTab,
    refreshDiagnostics,
  ]);

  const pollSingle = useCallback(
    async (hex: string) => {
      setIsPolling(true);
      try {
        const res = await fetchFlightDetail(hex);
        if (res.flight && res.flight.hex === hex) {
          setDetailOverride(res.flight);
          snapshotAtRef.current = res.meta?.fetchedAt ?? Date.now();
          setExtrapolationNow(Date.now());
          setRawRegionScored((prev) => {
            const idx = prev.findIndex((a) => a.hex === hex);
            if (idx === -1) return [res.flight!, ...prev];
            const next = [...prev];
            next[idx] = res.flight!;
            return next;
          });
        }
        if (res.meta?.degradedBadge !== undefined) {
          setDegradedBadge(res.meta.degradedBadge);
        }
        const fetchedAt = res.meta?.fetchedAt ?? Date.now();
        setLastUpdated(fetchedAt);
        setIsStaleOrError(res.meta?.schedulerMode === 'degraded');
        setStatusMessage(`Single-flight (${hex.toUpperCase()}) · cached store`);
      } catch (err) {
        setIsStaleOrError(true);
        setStatusMessage(`STALE · Single-flight error: ${err instanceof Error ? err.message : 'unavailable'}`);
      } finally {
        setIsPolling(false);
      }
    },
    []
  );

  const handleViewportChange = useCallback(
    (bbox: MapBBox, zoom: number) => {
      setViewportBBox(bbox);
      const vLat = (bbox.minLat + bbox.maxLat) / 2;
      const vLon = (bbox.minLon + bbox.maxLon) / 2;
      viewCenterRef.current = { lat: vLat, lon: vLon };

      if (pollMode === 'poll_single' && zoom <= 5) {
        setPollMode('poll_global');
        return;
      }

      if (pollMode === 'poll_global') {
        const dLat = Math.abs(vLat - lastFetchedCenterRef.current.lat);
        const dLon = Math.abs(vLon - lastFetchedCenterRef.current.lon);
        if (dLat > 1.5 || dLon > 1.5) {
          if (panFetchTimerRef.current) clearTimeout(panFetchTimerRef.current);
          panFetchTimerRef.current = setTimeout(() => {
            void pollAll();
          }, 350);
        }
      }
    },
    [pollAll, pollMode]
  );

  // Page Visibility API heartbeat + SSE stream from backend scheduler
  useEffect(() => {
    const pushHeartbeat = () => {
      const visible = typeof document === 'undefined' ? true : document.visibilityState !== 'hidden';
      void sendHeartbeat({
        clientId: clientIdRef.current,
        visible,
        selectedHex: pollMode === 'poll_single' ? selectedHex : null,
        bbox: viewportBBox ?? fitBBox,
      })
        .then((hb) => {
          setDegradedBadge(hb.degradedBadge ?? null);
          if (hb.anonymousBadge !== undefined) {
            setAnonymousBadge(hb.anonymousBadge);
          }
        })
        .catch(() => {
          // ignore transient heartbeat failure
        });
    };

    pushHeartbeat();
    const hbTimer = setInterval(pushHeartbeat, 20_000);
    const onVisChange = () => {
      pushHeartbeat();
    };
    document.addEventListener('visibilitychange', onVisChange);

    return () => {
      clearInterval(hbTimer);
      document.removeEventListener('visibilitychange', onVisChange);
    };
  }, [pollMode, selectedHex, viewportBBox, fitBBox]);

  useEffect(() => {
    // Initial cached read
    if (pollMode === 'poll_single' && selectedHex) {
      void pollSingle(selectedHex);
    } else {
      void pollAll();
    }

    if (typeof EventSource === 'undefined') return;
    const es = new EventSource(`/api/stream?clientId=${encodeURIComponent(clientIdRef.current)}`);
    const handleEvent = (ev: MessageEvent) => {
      try {
        const data = JSON.parse(ev.data) as {
          mode?: 'global' | 'single' | 'degraded';
          degradedBadge?: string | null;
          anonymousBadge?: string | null;
          stale?: boolean;
        };
        setDegradedBadge(data.degradedBadge ?? null);
        if (data.anonymousBadge !== undefined) {
          setAnonymousBadge(data.anonymousBadge);
        }
        if (data.stale !== undefined) setIsStaleOrError(Boolean(data.stale));
      } catch {
        // ignore parse error
      }
      if (document.visibilityState === 'hidden') return;
      if (pollMode === 'poll_single' && selectedHex) {
        void pollSingle(selectedHex);
      } else {
        void pollAll();
      }
    };
    es.addEventListener('state', handleEvent);
    es.addEventListener('update', handleEvent);

    // Fallback cached-store check every 4s while store is still empty (zero upstream calls)
    const warmupTimer = setInterval(() => {
      if (document.visibilityState === 'visible' && rawRegionScored.length === 0) {
        void pollAll();
      }
    }, 4000);

    return () => {
      clearInterval(warmupTimer);
      es.close();
    };
  }, [pollMode, selectedHex, pollSingle, pollAll, rawRegionScored.length]);

  // Client-side 1s extrapolation ticker between backend updates (paused when tab hidden)
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        setExtrapolationNow(Date.now());
      }
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!weatherEnabled) {
      setWeather(null);
      return;
    }
    fetchSurfaceWeather(centerLat, centerLon)
      .then(setWeather)
      .catch(() => setWeather(null));
  }, [centerLat, centerLon, weatherEnabled]);

  useEffect(() => {
    if (activeTab === 'diagnostics') {
      void refreshDiagnostics();
    }
  }, [activeTab, refreshDiagnostics]);

  const emergencyScored = useMemo<ScoredAircraft[]>(() => {
    return regionScored.filter(
      (ac) => ac.squawk === '7700' || ac.squawk === '7600' || ac.squawk === '7500'
    );
  }, [regionScored]);

  const visibleEmergencyScored = useMemo<ScoredAircraft[]>(() => {
    return emergencyScored.filter((ac) => !erasedSquawks.has(`${ac.hex}:${ac.squawk}`));
  }, [emergencyScored, erasedSquawks]);

  const handleEraseSquawk = useCallback((hex: string, squawk: string) => {
    setErasedSquawks((prev) => {
      const next = new Set(prev);
      next.add(`${hex}:${squawk}`);
      return next;
    });
  }, []);

  const handleEraseAllSquawks = useCallback(() => {
    setErasedSquawks((prev) => {
      const next = new Set(prev);
      for (const ac of emergencyScored) {
        next.add(`${ac.hex}:${ac.squawk}`);
      }
      return next;
    });
  }, [emergencyScored]);

  // Strictly use the merged, deduplicated set inside the current region/viewport
  const allActiveFlights = useMemo<ScoredAircraft[]>(() => {
    const map = new Map<string, ScoredAircraft>();
    for (const ac of regionScored) {
      map.set(ac.hex, ac);
    }
    return Array.from(map.values());
  }, [regionScored]);

  const top10Flights = useMemo<ScoredAircraft[]>(() => {
    return rankTopRisk(allActiveFlights, 10);
  }, [allActiveFlights]);

  const mapVisibleFlights = useMemo<ScoredAircraft[]>(() => {
    const base = isolatedHex
      ? allActiveFlights.filter((ac) => ac.hex === isolatedHex)
      : allActiveFlights;
    if (!hideLowConfidence) return base;
    return base.filter(
      (ac) => !ac.confidence.isLowQualitySource && !ac.confidence.isStale && ac.confidence.label !== 'Low'
    );
  }, [allActiveFlights, hideLowConfidence, isolatedHex]);

  const handleZoomAndIsolate = useCallback((ac: ScoredAircraft) => {
    setIsolatedHex((prev) => {
      if (prev === ac.hex) return null;
      setSelectedHex(ac.hex);
      setPollMode('poll_single');
      setDetailDrawerOpen(true);
      setActiveTab('map');
      if (ac.lat !== null && ac.lon !== null) {
        setFocusTarget((f) => ({ lat: ac.lat!, lon: ac.lon!, version: (f?.version ?? 0) + 1 }));
      }
      return ac.hex;
    });
  }, []);

  const selectedAircraft = useMemo<ScoredAircraft | null>(() => {
    if (!selectedHex) return null;
    if (detailOverride && detailOverride.hex === selectedHex) return detailOverride;
    const found = regionScored.find((a) => a.hex === selectedHex);
    if (found) return found;
    if (lookupResult && lookupResult.hex.toLowerCase() === selectedHex) {
      return scoreAircraft(lookupResult, selectedProfile, [], config);
    }
    return null;
  }, [selectedHex, detailOverride, regionScored, lookupResult, selectedProfile]);

  // Append CSV sample on each poll when user-triggered recording is active
  useEffect(() => {
    if (!recordingHex || !lastUpdated) return;
    const target = allActiveFlights.find((a) => a.hex === recordingHex);
    if (!target) return;
    const profileUsed: ProfileId =
      selectedProfile === 'auto' ? target.activeProfile : selectedProfile;
    setRecordedRows((prev) => [...prev, createRecordedRow(target, profileUsed, 'SAMPLE')]);
  }, [lastUpdated, recordingHex, allActiveFlights, selectedProfile]);

  const handleSelectAircraft = useCallback(
    (hex: string, openFullTab = false) => {
      const normalized = hex.toLowerCase();
      setSelectedHex(normalized);
      setPollMode('poll_single');
      setDetailOverride(null);
      if (openFullTab) {
        setActiveTab('detail');
      } else {
        setDetailDrawerOpen(true);
      }

      // Fetch full breakdown from backend if factors aren't populated (e.g. compact global flight)
      fetchFlightDetail(normalized, { live: true, profile: selectedProfile })
        .then((res) => {
          if (res.flight && res.flight.hex === normalized) {
            setDetailOverride(res.flight);
          }
        })
        .catch(() => {
          // ignore if unavailable (e.g. Worker mode)
        });
    },
    [selectedProfile]
  );

  const handleToggleRecord = useCallback(
    (ac: ScoredAircraft) => {
      const profileUsed: ProfileId =
        selectedProfile === 'auto' ? ac.activeProfile : selectedProfile;
      if (recordingHex === ac.hex) {
        setRecordingHex(null);
        setRecordingCallsign(null);
      } else {
        setRecordingHex(ac.hex);
        setRecordingCallsign(ac.callsign);
        setRecordedRows((prev) => [
          ...prev,
          createRecordedRow(ac, profileUsed, 'EVENT', 'Recording started by user'),
        ]);
      }
    },
    [recordingHex, selectedProfile]
  );

  const handleLogEvent = useCallback(
    (note: string) => {
      if (!selectedAircraft || recordingHex !== selectedAircraft.hex) return;
      const profileUsed: ProfileId =
        selectedProfile === 'auto' ? selectedAircraft.activeProfile : selectedProfile;
      setRecordedRows((prev) => [
        ...prev,
        createRecordedRow(selectedAircraft, profileUsed, 'EVENT', note),
      ]);
    },
    [selectedAircraft, recordingHex, selectedProfile]
  );

  const handleSearchHexOrCallsign = useCallback(async (query: string) => {
    const clean = query.trim();
    const isHex = /^[0-9a-fA-F]{6}$/.test(clean);
    const res = isHex ? await lookupByHex(clean) : await lookupByCallsign(clean);
    const first = res.ac?.[0];
    if (first) {
      setLookupResult(first);
      setSelectedHex(first.hex.toLowerCase());
      setPollMode('poll_single');
      setDetailOverride(null);
    }
  }, []);

  const isSystemTab =
    activeTab === 'recording' || activeTab === 'settings' || activeTab === 'guide' || activeTab === 'about';

  return (
    <div className="sg-app">
      <header className="sg-topbar">
        <div className="sg-brand">
          <img
            src="/red-airplane-shield-emblem.png"
            alt="SkyGuard Risk Monitor logo"
            width={28}
            height={28}
            className="sg-brand-logo"
          />
          <h1>SkyGuard Risk Monitor</h1>
        </div>

        <div className="sg-topbar-controls">
          <label className="sg-control-group">
            <span>Profile</span>
            <select
              value={selectedProfile}
              onChange={(e) => setSelectedProfile(e.target.value as ProfileSelection)}
              aria-label="Select aircraft risk profile"
            >
              <option value="auto">Auto-Detect per Aircraft (Default)</option>
              {Object.values(config.profiles).map((p) => (
                <option key={p.id} value={p.id}>
                  Override: {p.label}
                </option>
              ))}
            </select>
          </label>

          <CountrySelector
            countries={countries}
            selectedCountry={selectedCountry}
            onSelectCountry={handleSelectCountry}
            buffer50Nm={buffer50Nm}
            onToggleBuffer50Nm={setBuffer50Nm}
          />

          <button
            type="button"
            className={`sg-btn sg-btn--sm ${hideLowConfidence ? 'sg-btn--primary' : 'sg-btn--ghost'}`}
            onClick={() => setHideLowConfidence((v) => !v)}
            title="Hide low-confidence MLAT / TIS-B / stale targets"
          >
            <EyeOff size={14} />
            <span>{hideLowConfidence ? 'Low-Conf Hidden' : 'All Sources'}</span>
          </button>

          <button
            type="button"
            className="sg-btn sg-btn--ghost sg-btn--sm"
            onClick={requestUserLocation}
            title={geoStatus}
          >
            <Crosshair size={14} />
            <span>My Location (150 mi)</span>
          </button>

          {weatherEnabled && weather?.current && (
            <div className="sg-status-pill" title="Surface weather at monitored center (Open-Meteo)">
              <CloudSun size={14} />
              <span>
                {weather.current.temperature_2m ?? '—'}°C · Wind {weather.current.wind_speed_10m ?? '—'} kt
              </span>
            </div>
          )}

          {anonymousBadge && (
            <div
              className="sg-status-pill sg-status-pill--warn"
              title="OpenSky OAuth2 credentials not configured; running in anonymous mode (400 credits/day)"
            >
              <span>{anonymousBadge}</span>
            </div>
          )}

          {degradedBadge && (
            <div
              className="sg-status-pill sg-status-pill--warn"
              title="OpenSky circuit breaker open; serving stale global snapshot + radius viewport feeds"
            >
              <span>{degradedBadge}</span>
            </div>
          )}

          <div
            className={`sg-status-pill ${isStaleOrError ? 'sg-status-pill--warn' : ''}`}
            title={statusMessage}
          >
            <Activity size={14} />
            <span>
              {allActiveFlights.length.toLocaleString()}{' '}
              {selectedCountry === 'GLOBAL' ? 'global' : selectedCountry} flights
              {selectedCountry !== 'GLOBAL' && totalGlobalCount !== null
                ? ` (${totalGlobalCount.toLocaleString()} global)`
                : ''}
              {' · '}
              {visibleEmergencyScored.length} emerg
              {isStaleOrError ? ' · STALE' : ''} ·{' '}
              {lastUpdated ? format24hTime(lastUpdated) : '—'}
            </span>
          </div>

          <button
            type="button"
            className="sg-btn sg-btn--ghost sg-btn--sm"
            onClick={() => void pollAll()}
            disabled={isPolling}
            title="Refresh telemetry now"
          >
            <RefreshCw size={14} className={isPolling ? 'sg-spin' : ''} />
            <span>Refresh</span>
          </button>
        </div>
      </header>

      <div className="sg-workspace">
        <Sidebar
          activeTab={activeTab}
          onSelectTab={(tab) => {
            setActiveTab(tab);
            if (tab === 'recording' || tab === 'settings' || tab === 'about') {
              setSystemMenuOpen(true);
            }
          }}
          collapsed={sidebarCollapsed}
          onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
          systemMenuOpen={systemMenuOpen}
          onToggleSystemMenu={() => setSystemMenuOpen((o) => !o)}
          activeCount={allActiveFlights.length}
          emergencyCount={visibleEmergencyScored.length}
          isRecording={Boolean(recordingHex)}
          recordedCount={recordedRows.length}
        />

        <main className="sg-main">
          {activeTab === 'map' && (
            <div className="sg-map-layout">
              <div className="sg-map-pane">
                <ErrorBoundary title="Map view failed to render">
                  <LiveMap
                    aircraft={mapVisibleFlights}
                    centerLat={centerLat}
                    centerLon={centerLon}
                    radiusMiles={radiusMiles}
                    selectedHex={selectedHex}
                    dimLowConfidence={!hideLowConfidence}
                    recenterVersion={recenterVersion}
                    fitBBox={fitBBox}
                    fitBBoxVersion={fitBBoxVersion}
                    focusTarget={focusTarget}
                    statusNote={isStaleOrError ? statusMessage : undefined}
                    onSelectAircraft={(hex) => handleSelectAircraft(hex, false)}
                    onViewportChange={handleViewportChange}
                  />
                </ErrorBoundary>

                {isolatedHex && (
                  <button
                    type="button"
                    className="sg-btn sg-btn--red sg-btn--sm"
                    style={{ position: 'absolute', top: 12, left: 56, zIndex: 1000 }}
                    onClick={() => setIsolatedHex(null)}
                    title="Exit flight isolation and show all flights"
                  >
                    <Crosshair size={14} />
                    <span>Isolated: {isolatedHex.toUpperCase()} · Show All</span>
                  </button>
                )}

                {selectedHex && !detailDrawerOpen && (
                  <button
                    type="button"
                    className="sg-right-drawer-reopen"
                    onClick={() => setDetailDrawerOpen(true)}
                    title="Expand Flight Detail sidebar"
                  >
                    <PanelRightOpen size={15} />
                    <span>{selectedAircraft?.callsign ?? selectedHex.toUpperCase()}</span>
                  </button>
                )}
              </div>

              {detailDrawerOpen && (
                <aside className="sg-right-drawer" aria-label="Selected flight details">
                  <div className="sg-right-drawer-header">
                    <span className="sg-right-drawer-title">
                      {selectedAircraft ? `${selectedAircraft.callsign} (${selectedAircraft.hex.toUpperCase()})` : 'Flight Information'}
                    </span>
                    <button
                      type="button"
                      className="sg-btn sg-btn--sm sg-btn--ghost"
                      onClick={() => setDetailDrawerOpen(false)}
                      aria-label="Collapse flight information sidebar"
                      title="Collapse right sidebar"
                    >
                      <PanelRightClose size={15} />
                      <ChevronRight size={14} />
                    </button>
                  </div>
                  <div className="sg-right-drawer-body">
                    <FlightDetailPanel
                      aircraft={selectedAircraft}
                      activeProfile={selectedProfile}
                      config={config}
                      isRecording={Boolean(selectedAircraft && recordingHex === selectedAircraft.hex)}
                      isIsolated={Boolean(selectedAircraft && isolatedHex === selectedAircraft.hex)}
                      onToggleRecord={handleToggleRecord}
                      onZoomAndIsolate={handleZoomAndIsolate}
                      onLogEvent={handleLogEvent}
                      onSearchHexOrCallsign={handleSearchHexOrCallsign}
                    />
                  </div>
                </aside>
              )}
            </div>
          )}

          {activeTab === 'top10' && (
            <Top10Panel
              top10={top10Flights}
              selectedHex={selectedHex}
              recordingHex={recordingHex}
              isolatedHex={isolatedHex}
              onSelectAircraft={(hex) => {
                handleSelectAircraft(hex, false);
                setActiveTab('map');
              }}
              onToggleRecord={handleToggleRecord}
              onZoomAndIsolate={handleZoomAndIsolate}
            />
          )}

          {activeTab === 'flights' && (
            <ActiveFlightsPanel
              aircraft={allActiveFlights}
              config={config}
              viewportBBox={viewportBBox}
              selectedHex={selectedHex}
              recordingHex={recordingHex}
              isolatedHex={isolatedHex}
              hideLowConfidence={hideLowConfidence}
              onToggleHideLowConfidence={setHideLowConfidence}
              onSelectAircraft={(hex) => {
                handleSelectAircraft(hex, false);
                setActiveTab('map');
              }}
              onToggleRecord={handleToggleRecord}
              onZoomAndIsolate={handleZoomAndIsolate}
              filters={flightFilters}
              onChangeFilters={setFlightFilters}
            />
          )}

          {activeTab === 'emergency' && (
            <div className="sg-panel-scroll">
              {visibleEmergencyScored.length === 0 ? (
                <>
                  <div className="sg-panel-header">
                    <div>
                      <h2>Emergency Squawks (7700 / 7600 / 7500)</h2>
                      <p className="sg-muted">
                        Transponder emergency codes from OpenSky Network. Research &amp; situational awareness only — cannot contact rescue services.
                      </p>
                    </div>
                    {erasedSquawks.size > 0 && (
                      <button
                        type="button"
                        className="sg-btn sg-btn--sm sg-btn--ghost"
                        onClick={() => setErasedSquawks(new Set())}
                      >
                        Restore Erased ({erasedSquawks.size})
                      </button>
                    )}
                  </div>
                  <div className="sg-empty-state">
                    <Radio size={28} strokeWidth={1.5} />
                    <p>No active 7700, 7600, or 7500 squawks currently displayed.</p>
                  </div>
                </>
              ) : (
                <ActiveFlightsPanel
                  aircraft={visibleEmergencyScored}
                  config={config}
                  viewportBBox={viewportBBox}
                  selectedHex={selectedHex}
                  recordingHex={recordingHex}
                  isolatedHex={isolatedHex}
                  hideLowConfidence={hideLowConfidence}
                  onToggleHideLowConfidence={setHideLowConfidence}
                  onSelectAircraft={(hex) => {
                    handleSelectAircraft(hex, false);
                    setActiveTab('map');
                  }}
                  onToggleRecord={handleToggleRecord}
                  onZoomAndIsolate={handleZoomAndIsolate}
                  filters={flightFilters}
                  onChangeFilters={setFlightFilters}
                  squawkTimestamps={squawkTimestamps}
                  onEraseSquawk={handleEraseSquawk}
                  onEraseAllSquawks={handleEraseAllSquawks}
                  title="Emergency Squawks (7700 / 7600 / 7500)"
                  subtitle="Transponder emergency codes from OpenSky Network with detection timestamps. Research & situational awareness only."
                />
              )}
            </div>
          )}

          {activeTab === 'detail' && (
            <FlightDetailPanel
              aircraft={selectedAircraft}
              activeProfile={selectedProfile}
              config={config}
              isRecording={Boolean(selectedAircraft && recordingHex === selectedAircraft.hex)}
              isIsolated={Boolean(selectedAircraft && isolatedHex === selectedAircraft.hex)}
              onToggleRecord={handleToggleRecord}
              onZoomAndIsolate={handleZoomAndIsolate}
              onLogEvent={handleLogEvent}
              onSearchHexOrCallsign={handleSearchHexOrCallsign}
            />
          )}

          {activeTab === 'diagnostics' && (
            <DiagnosticsPanel
              diagnostics={diagnostics}
              onRefresh={() => void refreshDiagnostics()}
              isRefreshing={isDiagRefreshing}
            />
          )}

          {isSystemTab && (
            <div className="sg-system-shell">
              <div className="sg-system-tabs" role="tablist" aria-label="System sections">
                {SYSTEM_TABS.map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === st.id}
                    className={`sg-system-tab ${activeTab === st.id ? 'sg-system-tab--active' : ''}`}
                    onClick={() => setActiveTab(st.id)}
                  >
                    {st.label}
                  </button>
                ))}
              </div>

              {activeTab === 'recording' && (
                <RecordingPanel
                  recordingHex={recordingHex}
                  recordingCallsign={recordingCallsign}
                  rows={recordedRows}
                  onStopRecording={() => {
                    setRecordingHex(null);
                    setRecordingCallsign(null);
                  }}
                  onClearRows={() => setRecordedRows([])}
                />
              )}

              {activeTab === 'settings' && (
                <div className="sg-panel-scroll">
                  <div className="sg-panel-header">
                    <div>
                      <h2>Settings &amp; Monitored Region</h2>
                      <p className="sg-muted">
                        Configure default center (150-mile local radius), polling interval, and weather overlay.
                      </p>
                    </div>
                    <button
                      type="button"
                      className="sg-btn sg-btn--primary"
                      onClick={requestUserLocation}
                    >
                      <Crosshair size={14} />
                      <span>Use My Location (150 mi)</span>
                    </button>
                  </div>

                  <div className="sg-settings-grid">
                    <div className="sg-card">
                      <h3>Quick Region Presets</h3>
                      <div className="sg-preset-grid">
                        {REGION_PRESETS.map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            className="sg-btn sg-btn--ghost"
                            onClick={() => {
                              setCenterLat(preset.lat);
                              setCenterLon(preset.lon);
                              setRecenterVersion((v) => v + 1);
                            }}
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="sg-card">
                      <h3>Custom Coordinates &amp; Polling</h3>
                      <p className="sg-muted" style={{ marginTop: 0 }}>
                        Location status: {geoStatus}
                      </p>
                      <div className="sg-form-grid">
                        <label>
                          <span>Latitude</span>
                          <input
                            type="number"
                            step="0.01"
                            min={-90}
                            max={90}
                            value={centerLat}
                            onChange={(e) => setCenterLat(Number(e.target.value))}
                          />
                        </label>
                        <label>
                          <span>Longitude</span>
                          <input
                            type="number"
                            step="0.01"
                            min={-180}
                            max={180}
                            value={centerLon}
                            onChange={(e) => setCenterLon(Number(e.target.value))}
                          />
                        </label>
                        <label>
                          <span>Local Radius (miles, 10–280)</span>
                          <input
                            type="number"
                            min={10}
                            max={280}
                            value={radiusMiles}
                            onChange={(e) =>
                              setRadiusMiles(Math.min(280, Math.max(10, Number(e.target.value) || 150)))
                            }
                          />
                        </label>
                        <label>
                          <span>Global Poll Interval (ms, 10000–180000)</span>
                          <input
                            type="number"
                            step={5000}
                            min={10000}
                            max={180000}
                            value={pollIntervalMs}
                            onChange={(e) =>
                              setPollIntervalMs(
                                Math.min(180000, Math.max(10000, Number(e.target.value) || 100000))
                              )
                            }
                          />
                        </label>
                      </div>

                      <label className="sg-checkbox-row">
                        <input
                          type="checkbox"
                          checked={weatherEnabled}
                          onChange={(e) => setWeatherEnabled(e.target.checked)}
                        />
                        <span>Enable optional Open-Meteo surface wind/weather overlay</span>
                      </label>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'guide' && <CredentialsGuidePanel />}

              {activeTab === 'about' && (
                <div className="sg-panel-scroll">
                  <div className="sg-panel-header">
                    <div>
                      <h2>About &amp; Attribution</h2>
                      <p className="sg-muted">Purpose, limitations, data licensing, and privacy commitments.</p>
                    </div>
                  </div>

                  <div className="sg-detail-grid">
                    <div className="sg-card">
                      <h3>Purpose &amp; Operational Limits</h3>
                      <p>
                        SkyGuard Risk Monitor is an open-source research and situational-awareness tool.
                        It is <strong>NOT certified</strong> for operational, air-traffic-control,
                        safety-critical, or emergency-response use, and <strong>cannot contact rescue services</strong>.
                      </p>
                    </div>

                    <div className="sg-card">
                      <h3>OpenSky Network Attribution</h3>
                      <p>
                        Live telemetry ©{' '}
                        <a
                          href="https://opensky-network.org"
                          target="_blank"
                          rel="noreferrer"
                        >
                          The OpenSky Network
                        </a>
                        . Used strictly for non-commercial research and situational awareness.
                      </p>
                    </div>

                    <div className="sg-card">
                      <h3>Private Flight Monitoring</h3>
                      <p>
                        Private / General Aviation flights are flagged with a <code>PRIVATE</code> badge.
                        Monitoring is strictly for research; owner information is never queried or displayed.
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      {warningCollapsed ? (
        <button
          type="button"
          className="sg-warning-corner-pill"
          onClick={() => setWarningCollapsed(false)}
          aria-label="Expand experimental warning and attribution"
          title="Click to expand experimental disclaimer and ODbL 1.0 attribution"
        >
          <span className="sg-warning-pill">EXPERIMENTAL</span>
          <ChevronUp size={14} />
        </button>
      ) : (
        <footer className="sg-warning-footer" role="contentinfo">
          <div className="sg-warning-footer-main">
            <div className="sg-warning-line">
              <span className="sg-warning-pill">EXPERIMENTAL</span>
              <span>Model in development: scores are experimental.</span>
              <span>·</span>
              <span>
                Inaccurate accountability: ADS-B data may be incomplete, delayed, or wrong; do not rely
                on this for decisions.
              </span>
              <span>·</span>
              <span>Private flight monitoring: for research only; respect privacy.</span>
            </div>
            <div className="sg-attribution-line">
              <span>
                Sources:{' '}
                {attributions.map((attr, idx) => (
                  <React.Fragment key={attr.id}>
                    {idx > 0 ? ' · ' : ''}
                    <a href={attr.url} target="_blank" rel="noreferrer">
                      {attr.attribution}
                    </a>
                  </React.Fragment>
                ))}
              </span>
              <span>Status: {statusMessage}</span>
            </div>
          </div>
          <button
            type="button"
            className="sg-btn sg-btn--sm sg-btn--ghost sg-warning-collapse-btn"
            onClick={() => setWarningCollapsed(true)}
            aria-label="Collapse warning bar to corner"
            title="Collapse warning bar"
          >
            <ChevronDown size={14} />
            <span>Collapse</span>
          </button>
        </footer>
      )}
    </div>
  );
}
