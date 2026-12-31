# ZACK DNA Engine (`./engine/`) — Locked Three.js Production Modules

Compiled deterministically from Pass 1 (`ZACK_REVERSE_ENGINEERED_SPEC.md`) and Pass 2 (`MOTION_AND_PHYSICS_DNA.md`, `CAMERA_AND_MOTION_PRESETS.json`) for `MASTER_SKILL_v2.3_ANTIGRAVITY.md` 60fps capture pipelines.

---

## Quick Start

```js
import * as THREE from 'three';
import { createDnaScene } from './engine/index.js';

const dna = createDnaScene({
  THREE,
  scene,
  camera,
  renderer,
  lightingProfile: 'workshop', // 'workshop' | 'overcast' | 'highKey'
  strictEventGuard: false,     // set true to throw instead of warn on >2 hero events
});

// Register shots, audio sync, and rigged humanoids
dna.cameraRig.addShot({
  startTime: 0.0,
  endTime: 2.5,
  pushIn: {
    startTime: 0.0,
    duration: 1.8,
    fromPos: { x: 0, y: 1.4, z: 3.2 },
    toPos: { x: 0, y: 1.4, z: 1.9 },
    fromFov: 38,
    toFov: 34,
  },
  enableHandheld: true,
});

dna.timeline.scheduleFromAudio({
  wordTimestamps, // faster-whisper JSON
  sfxOnsets: [{ t: 2.0, kind: 'both', label: 'impact_cut' }],
});

// Deterministic 60fps capture loop (window.master is bound automatically)
window.master.seek(frame / 60);
```

---

## Module API Summary

| Module | Primary Exports | Locked Rules & Guards |
| :--- | :--- | :--- |
| **`./engine/index.js`** | `createDnaScene()`, `DNA_CONFIG` | Single entry point wiring camera, timeline, humans, and lighting from `dna_config.json`. |
| **`./engine/cameraRig.js`** | `createCameraRig()`, `getHandheldOffset()`, `whipPan()`, `tensionPushIn()`, `impactRecoil()`, `spatialDive()`, `crossDissolve()`, `evalCubicBezier()` | Zero `Math.random()`, zero `OrbitControls` damping. Uses measured FFT harmonics (`0.45 Hz` X/Y, `0.53 Hz` Roll), cubic-bezier `[0.586, 0.300, 0.542, 0.917]` whips (`200–350ms`), 4–8 frame dissolves (`67–133ms`), and `maxStaticHoldSec <= 1.0s` guard. |
| **`./engine/timelineSync.js`** | `createTimelineSync()`, `computeVisualCutTime()`, `computeUiPopTime()`, `computeVoCutTime()` | Pure 60fps clock (`window.master.seek(frame / 60)`, zero delta accumulation). Auto-schedules visual cuts at `t_audio - 0.025s` and UI pop-ins at `t_audio - 0.016s`. Enforces **max 2 simultaneous hero visual events**. |
| **`./engine/humanController.js`** | `createHumanController()`, `buildRestingMicroLifePose()`, `assertClipDrivenLimbControl()`, `AntiChopstickError` | Calls `action.play()` once at setup; drives frames strictly via `mixer.setTime(t)` (blocks `mixer.update()`). Enforces `THREE.AnimationUtils.makeClipAdditive()` on all additive clips. Locks resting finger curls (`15°/25°/35°/45°`, thumb `18°`). Throws `AntiChopstickError` on procedural leg/arm rotation without a clip. |
| **`./engine/lightingRig.js`** | `createLightingRig()`, `sanitizeGlslForLlvmPipe()`, `getPostProcessingSpec()`, `sphericalToCartesian()` | Locks Pass 2 key-to-fill ratios (`4.1:1` / `2.54:1` / `1.94:1`), overhead-rear rim (`155°` az / `60°` el), cool-teal `#0D1B24` backdrop, `1.32×` vignette lift (`1.15–1.50×`), `N8AO` defaults, `PCFSoftShadowMap` (`radius: 4.5`), and Mesa `llvmpipe` `NaN`-proof GLSL sanitizer (`pow(max(1e-4, ...))` + safe `normalize()`). |
| **`./engine/dna_config.json`** | Unified Pass 1 + Pass 2 constants | Zero `TODO`, `NaN`, `null`, or placeholder values. |

---

## Automated Verification Report (`node ./engine/verify_dna.mjs`)

```text
=== ZACK DNA ENGINE — STAGE 3 VERIFICATION SUITE ===

  [PASS] 1. Determinism Check (0.0 -> 2.4 -> 1.5 vs 0.0 -> 1.5 bit-identical)
  [PASS] 2. Audio-Lead Math Check (2.000s SFX -> 1.975s cut [-25ms], 1.984s UI pop [-16ms])
  [PASS] 3. Anti-Chopstick Guard & Additive Clip Safety Check
  [PASS] 4. Config Completeness Check (zero TODO, NaN, null, or placeholders in dna_config.json)
  [PASS] 5. Max-2 Hero Events Guard & Mesa llvmpipe GLSL Sanitizer Check

=== SUMMARY: 5/5 TESTS PASSED ===
```
