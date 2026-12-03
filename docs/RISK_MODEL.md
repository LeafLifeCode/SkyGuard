# SkyGuard Experimental Risk Model

> **Disclaimer:** SkyGuard's 0–100 risk score is an **experimental research heuristic**, not a certified safety metric. ADS-B telemetry can be incomplete, delayed, or erroneous. Never use these scores for operational, air-traffic-control, or emergency decisions.

## Overview

Each aircraft is evaluated against one of 6 configurable profiles in [`config/risk-profiles.json`](../config/risk-profiles.json):

| Profile ID | Label | Typical Use |
| :--- | :--- | :--- |
| `passenger` | Passenger Flight (default) | Commercial airliners and regional jets |
| `cargo` | Cargo | Dedicated freighters and heavy cargo transports |
| `private_ga` | Private / General Aviation | Business jets and private turboprops |
| `helicopter` | Helicopter | Rotorcraft with low-altitude hover/turn profiles |
| `military` | Military / Government | Tactical, patrol, tanker, and government aircraft |
| `light_piston` | Light / Small Piston | General aviation single/twin piston aircraft |

When **Auto** profile selection is enabled, `suggestProfile()` infers the profile from ICAO type code (`t`), emitter category (`category`), and callsign prefixes.

---

## Risk Factors & Default (`passenger`) Weights

| # | Factor ID | Default Weight | Persistence / Debouncing | Description |
| :--- | :--- | :---: | :--- | :--- |
| 1 | `emergencySquawk` | **85** | Immediate (no debounce) | Transponder squawk `7700` (general emergency), `7600` (comms failure), or `7500` (unlawful interference). Never down-weighted by confidence. |
| 2 | `abnormalVerticalRate` | **28** | ≥ 2 consecutive samples | Climb > `maxNormalClimb` (+4,200 fpm) or descent < `maxNormalDescent` (-3,800 fpm) or ≤ `extremeDescent` (-5,500 fpm). |
| 3 | `lowAltHighDescent` | **32** | ≥ 2 consecutive samples | Altitude between 100 ft and `lowAltitudeThreshold` (3,000 ft) with sink rate ≤ `lowAltHighDescentFpm` (-1,800 fpm). Suppressed if `detectStabilizedApproach()` identifies a steady airport approach. |
| 4 | `suddenDeviation` | **22** | ≥ 3 samples | Sustained step changes across recent samples exceeding `altDeltaFt` (1,800 ft), `speedDeltaKnots` (45 kt), or `trackDeltaDeg` (45°). |
| 5 | `speedEnvelope` | **20** | ≥ 2 consecutive samples | Airborne (> 400 ft) groundspeed below `minAirborne` (130 kt, unless on stabilized approach ≤ 800 ft) or above `maxNormal` (540 kt) / `hardOverspeed` (590 kt). |
| 6 | `erraticPath` | **18** | ≥ 4 samples | Cumulative heading change ≥ `circlingCumulativeDeg` (240°) over recent samples while airborne (> 30 kt). |

---

## Confidence Scoring & Weight Scaling

`computeConfidence()` starts at **100** and subtracts penalties defined in `dataQuality` (clamped to `[5, 100]`):

- **MLAT source**: `-25`
- **TIS-B / Mode-S / other non-direct source**: `-20`
- **Aging position** (`seen_pos >= 15s`): `-15`
- **Stale position** (`seen_pos >= 45s`): `-35`
- **Low integrity** (`NIC < 6`, `NACp < 7`, or `SIL < 2`): `-15`

Confidence labels: **High** (≥ 75), **Medium** (45–74), **Low** (< 45).

When `confidence.score < 75`, all non-emergency factor points are multiplied by:

$$\text{multiplier} = \max\left(0.45,\ \frac{\text{confidence.score}}{100}\right)$$

The final `riskScore` is rounded and clamped to `[0, 100]`.
