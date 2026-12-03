import fs from 'node:fs';
import path from 'node:path';

export type BreakerState = 'closed' | 'open' | 'half-open';
export type SchedulerProviderId = 'opensky' | 'adsb_fi' | 'airplanes_live' | 'adsb_lol';

export interface PersistedQuotaState {
  creditsUsed: number;
  creditsRemaining: number | null;
  dailyBudget: number;
  resetAt: number;
  updatedAt: number;
}

export interface ProviderBreakerSnapshot {
  id: SchedulerProviderId;
  name: string;
  state: BreakerState;
  requestCount: number;
  successCount: number;
  errorCount: number;
  rateLimitCount: number;
  consecutiveFailures: number;
  nextRetryAt: number;
  lastSuccessAt: number | null;
  lastErrorAt: number | null;
  lastError: string | null;
}

export interface BudgetIntervals {
  globalIntervalMs: number;
  singleIntervalMs: number;
  budgetMinGlobalMs: number;
  budgetMinSingleMs: number;
  remainingCredits: number;
  msToReset: number;
}

const DEFAULT_GLOBAL_INTERVAL_MS = 100_000;
const DEFAULT_SINGLE_INTERVAL_MS = 12_000; // 10-15s target
const MIN_COOLDOWN_MS = 60_000;
const MAX_COOLDOWN_MS = 15 * 60_000;

export function nextUtcMidnightMs(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0, 0);
}

export function parseHeaderRetryAfterMs(headerValue: string | null, now: number): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;
  const sec = Number(trimmed);
  if (Number.isFinite(sec) && sec >= 0) {
    return Math.round(sec * 1000);
  }
  const parsed = Date.parse(trimmed);
  if (Number.isFinite(parsed)) {
    return Math.max(0, parsed - now);
  }
  return null;
}

/**
 * Projects how many hours per day a polling interval can run within a daily credit budget.
 */
export function projectRuntimeHoursPerDay(
  intervalMs: number,
  creditsPerCall: number,
  dailyBudget: number
): number {
  if (intervalMs <= 0 || creditsPerCall <= 0 || dailyBudget <= 0) return 0;
  const callsPerHour = 3_600_000 / intervalMs;
  const creditsPerHour = callsPerHour * creditsPerCall;
  return Math.min(24, Number((dailyBudget / creditsPerHour).toFixed(2)));
}

export class ProviderCircuitBreaker {
  readonly id: SchedulerProviderId;
  readonly name: string;
  private state: BreakerState = 'closed';
  private requestCount = 0;
  private successCount = 0;
  private errorCount = 0;
  private rateLimitCount = 0;
  private consecutiveFailures = 0;
  private nextRetryAt = 0;
  private lastSuccessAt: number | null = null;
  private lastErrorAt: number | null = null;
  private lastError: string | null = null;
  private probeInFlight = false;
  private readonly nowFn: () => number;
  private readonly randomFn: () => number;

  constructor(
    id: SchedulerProviderId,
    name: string,
    opts?: { nowFn?: () => number; randomFn?: () => number }
  ) {
    this.id = id;
    this.name = name;
    this.nowFn = opts?.nowFn ?? (() => Date.now());
    this.randomFn = opts?.randomFn ?? (() => Math.random());
  }

  getState(): BreakerState {
    const now = this.nowFn();
    if (this.state === 'open' && now >= this.nextRetryAt) {
      return 'half-open';
    }
    return this.state;
  }

  canRequest(): boolean {
    const now = this.nowFn();
    if (this.state === 'closed') return true;
    if (this.state === 'open') {
      if (now >= this.nextRetryAt) {
        this.state = 'half-open';
        this.probeInFlight = true;
        return true;
      }
      return false;
    }
    // half-open: allow only one probe at a time
    if (!this.probeInFlight) {
      this.probeInFlight = true;
      return true;
    }
    return false;
  }

  recordAttempt(): void {
    this.requestCount += 1;
  }

  recordSuccess(): void {
    const now = this.nowFn();
    this.successCount += 1;
    this.consecutiveFailures = 0;
    this.nextRetryAt = 0;
    this.lastSuccessAt = now;
    this.lastError = null;
    this.state = 'closed';
    this.probeInFlight = false;
  }

  openWithBackoff(reason: string, opts?: { isRateLimit?: boolean; retryAfterMs?: number | null }): void {
    const now = this.nowFn();
    this.errorCount += 1;
    if (opts?.isRateLimit) {
      this.rateLimitCount += 1;
    }
    this.consecutiveFailures += 1;
    this.lastErrorAt = now;
    this.lastError = reason;
    this.probeInFlight = false;

    let cooldownMs: number;
    if (typeof opts?.retryAfterMs === 'number' && opts.retryAfterMs > 0) {
      cooldownMs = Math.max(MIN_COOLDOWN_MS, Math.min(MAX_COOLDOWN_MS, opts.retryAfterMs));
    } else {
      const exp = Math.min(MAX_COOLDOWN_MS, MIN_COOLDOWN_MS * 2 ** Math.min(4, this.consecutiveFailures - 1));
      const jitter = Math.round(exp * 0.2 * this.randomFn());
      cooldownMs = Math.min(MAX_COOLDOWN_MS, exp + jitter);
    }

    this.state = 'open';
    this.nextRetryAt = now + cooldownMs;
  }

  forceHalfOpenForTest(): void {
    this.state = 'half-open';
    this.probeInFlight = false;
  }

  getSnapshot(): ProviderBreakerSnapshot {
    return {
      id: this.id,
      name: this.name,
      state: this.getState(),
      requestCount: this.requestCount,
      successCount: this.successCount,
      errorCount: this.errorCount,
      rateLimitCount: this.rateLimitCount,
      consecutiveFailures: this.consecutiveFailures,
      nextRetryAt: this.nextRetryAt,
      lastSuccessAt: this.lastSuccessAt,
      lastErrorAt: this.lastErrorAt,
      lastError: this.lastError,
    };
  }
}

export interface OpenSkyGovernorOptions {
  dailyBudget?: number;
  stateFilePath?: string | null;
  nowFn?: () => number;
  randomFn?: () => number;
}

export class OpenSkyBudgetGovernor {
  private readonly stateFilePath: string | null;
  private readonly nowFn: () => number;
  private state: PersistedQuotaState;
  readonly breakers: Record<SchedulerProviderId, ProviderCircuitBreaker>;

  constructor(options: OpenSkyGovernorOptions = {}) {
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.stateFilePath = options.stateFilePath === undefined
      ? path.resolve(process.cwd(), 'data', 'quota-state.json')
      : options.stateFilePath;

    const now = this.nowFn();
    const defaultBudget = options.dailyBudget ?? 4000;
    this.state = {
      creditsUsed: 0,
      creditsRemaining: defaultBudget,
      dailyBudget: defaultBudget,
      resetAt: nextUtcMidnightMs(now),
      updatedAt: now,
    };

    this.loadFromDisk();

    const breakerOpts = { nowFn: this.nowFn, randomFn: options.randomFn };
    this.breakers = {
      opensky: new ProviderCircuitBreaker('opensky', 'OpenSky Network', breakerOpts),
      adsb_fi: new ProviderCircuitBreaker('adsb_fi', 'adsb.fi', breakerOpts),
      airplanes_live: new ProviderCircuitBreaker('airplanes_live', 'airplanes.live', breakerOpts),
      adsb_lol: new ProviderCircuitBreaker('adsb_lol', 'adsb.lol', breakerOpts),
    };
  }

  private loadFromDisk(): void {
    if (!this.stateFilePath) return;
    try {
      if (!fs.existsSync(this.stateFilePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.stateFilePath, 'utf-8')) as Partial<PersistedQuotaState>;
      const now = this.nowFn();
      if (typeof raw.resetAt === 'number' && raw.resetAt > now) {
        const savedBudget = typeof raw.dailyBudget === 'number' ? raw.dailyBudget : this.state.dailyBudget;
        const targetBudget = this.state.dailyBudget;
        const budgetChanged = savedBudget !== targetBudget;
        const creditsUsed = typeof raw.creditsUsed === 'number' ? raw.creditsUsed : 0;
        this.state = {
          creditsUsed,
          creditsRemaining: budgetChanged
            ? Math.max(0, targetBudget - creditsUsed)
            : typeof raw.creditsRemaining === 'number'
              ? raw.creditsRemaining
              : targetBudget,
          dailyBudget: targetBudget,
          resetAt: raw.resetAt,
          updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : now,
        };
      }
    } catch {
      // ignore corrupt or missing state file
    }
  }

  private saveToDisk(): void {
    if (!this.stateFilePath) return;
    try {
      const dir = path.dirname(this.stateFilePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(this.stateFilePath, JSON.stringify(this.state, null, 2), 'utf-8');
    } catch {
      // ignore disk write errors
    }
  }

  private rolloverIfNeeded(): void {
    const now = this.nowFn();
    if (now >= this.state.resetAt) {
      this.state.creditsUsed = 0;
      this.state.creditsRemaining = this.state.dailyBudget;
      this.state.resetAt = nextUtcMidnightMs(now);
      this.state.updatedAt = now;
      this.saveToDisk();
    }
  }

  /**
   * Process OpenSky response headers on every response (200 or error).
   * Opens the OpenSky breaker on 429 or when remaining credits drop below 15%.
   */
  recordOpenSkyResponse(opts: {
    status: number;
    headers: Headers;
    creditsCost: number;
    errorMessage?: string | null;
  }): void {
    this.rolloverIfNeeded();
    const now = this.nowFn();
    const remHdr = opts.headers.get('x-rate-limit-remaining');
    const retryHdr =
      opts.headers.get('retry-after') ?? opts.headers.get('x-rate-limit-retry-after-seconds');
    const retryAfterMs = parseHeaderRetryAfterMs(retryHdr, now);

    if (remHdr !== null && Number.isFinite(Number(remHdr))) {
      const rem = Math.max(0, Number(remHdr));
      this.state.creditsRemaining = rem;
      if (rem > this.state.dailyBudget) {
        this.state.dailyBudget = rem;
      }
    } else if (opts.status >= 200 && opts.status < 300) {
      const current = this.state.creditsRemaining ?? this.state.dailyBudget;
      this.state.creditsRemaining = Math.max(0, current - opts.creditsCost);
    }

    if (opts.status >= 200 && opts.status < 300) {
      this.state.creditsUsed += opts.creditsCost;
    }

    if (retryAfterMs !== null && opts.status === 429) {
      this.state.resetAt = Math.max(this.state.resetAt, now + retryAfterMs);
    }
    this.state.updatedAt = now;
    this.saveToDisk();

    const remaining = this.state.creditsRemaining ?? this.state.dailyBudget;
    const remainingRatio = this.state.dailyBudget > 0 ? remaining / this.state.dailyBudget : 1;

    if (opts.status === 429) {
      this.breakers.opensky.openWithBackoff(
        opts.errorMessage || 'OpenSky HTTP 429 rate limited',
        { isRateLimit: true, retryAfterMs }
      );
      return;
    }

    if (opts.status < 200 || opts.status >= 300) {
      this.breakers.opensky.openWithBackoff(
        opts.errorMessage || `OpenSky HTTP ${opts.status}`,
        { isRateLimit: false, retryAfterMs }
      );
      return;
    }

    if (remainingRatio < 0.15) {
      this.breakers.opensky.openWithBackoff(
        `OpenSky remaining credits below 15% (${remaining}/${this.state.dailyBudget})`,
        { isRateLimit: false, retryAfterMs: retryAfterMs ?? Math.min(MAX_COOLDOWN_MS, 5 * 60_000) }
      );
      return;
    }

    this.breakers.opensky.recordSuccess();
  }

  getIntervals(): BudgetIntervals {
    this.rolloverIfNeeded();
    const now = this.nowFn();
    const msToReset = Math.max(60_000, this.state.resetAt - now);
    const remaining = Math.max(0, this.state.creditsRemaining ?? this.state.dailyBudget);

    // 70% global (/states/all costs 4 credits), 30% single-flight (small bbox costs 1 credit)
    const globalCredits = Math.max(4, remaining * 0.7);
    const maxGlobalCalls = Math.max(1, Math.floor(globalCredits / 4));
    const budgetMinGlobalMs = Math.ceil(msToReset / maxGlobalCalls);
    const globalIntervalMs = Math.max(DEFAULT_GLOBAL_INTERVAL_MS, budgetMinGlobalMs);

    const singleCredits = Math.max(1, remaining * 0.3);
    const maxSingleCalls = Math.max(1, Math.floor(singleCredits / 1));
    const budgetMinSingleMs = Math.ceil(msToReset / maxSingleCalls);
    const singleIntervalMs = Math.max(DEFAULT_SINGLE_INTERVAL_MS, budgetMinSingleMs);

    return {
      globalIntervalMs,
      singleIntervalMs,
      budgetMinGlobalMs,
      budgetMinSingleMs,
      remainingCredits: remaining,
      msToReset,
    };
  }

  getQuotaState(): PersistedQuotaState {
    this.rolloverIfNeeded();
    return { ...this.state };
  }

  getBreakerSnapshots(): ProviderBreakerSnapshot[] {
    return [
      this.breakers.opensky.getSnapshot(),
      this.breakers.adsb_fi.getSnapshot(),
      this.breakers.airplanes_live.getSnapshot(),
      this.breakers.adsb_lol.getSnapshot(),
    ];
  }
}
