/**
 * ./engine/cameraRig.js
 * Deterministic, pure time-parameterized camera choreography engine.
 * Zero Math.random(), zero OrbitControls damping, zero accumulated delta state.
 * Grounded in Pass 1 & Pass 2 FFT drift harmonics, whip-pan cubic-bezier, and shake decay envelopes.
 */

import { readFileSync } from 'node:fs';

function loadDefaultConfig() {
  try {
    const raw = readFileSync(new URL('./dna_config.json', import.meta.url), 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export const DEFAULT_DNA_CONFIG = loadDefaultConfig();

const TWO_PI = Math.PI * 2;

function clamp01(v) {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function lerp(a, b, u) {
  return a + (b - a) * u;
}

function lerpVec3(a, b, u) {
  return {
    x: lerp(a.x, b.x, u),
    y: lerp(a.y, b.y, u),
    z: lerp(a.z, b.z, u),
  };
}

/**
 * Deterministic cubic-bezier evaluator (Newton-Raphson + bisection fallback).
 * Matches CSS/GSAP CustomEase cubic-bezier(x1, y1, x2, y2).
 */
export function evalCubicBezier(t, [x1, y1, x2, y2]) {
  const x = clamp01(t);
  if (x === 0 || x === 1) return x;

  const sampleX = (u) => 3 * (1 - u) * (1 - u) * u * x1 + 3 * (1 - u) * u * u * x2 + u * u * u;
  const sampleDX = (u) => 3 * (1 - u) * (1 - u) * x1 + 6 * (1 - u) * u * (x2 - x1) + 3 * u * u * (1 - x2);
  const sampleY = (u) => 3 * (1 - u) * (1 - u) * u * y1 + 3 * (1 - u) * u * u * y2 + u * u * u;

  let u = x;
  for (let i = 0; i < 6; i++) {
    const err = sampleX(u) - x;
    const dx = sampleDX(u);
    if (Math.abs(err) < 1e-6 || Math.abs(dx) < 1e-6) break;
    u = clamp01(u - err / dx);
  }
  // Bisection polish for guaranteed monotonicity
  let lo = 0;
  let hi = 1;
  if (Math.abs(sampleX(u) - x) > 1e-5) {
    u = x;
    for (let i = 0; i < 16; i++) {
      const val = sampleX(u);
      if (val < x) lo = u;
      else hi = u;
      u = 0.5 * (lo + hi);
    }
  }
  return sampleY(u);
}

export const EASINGS = {
  linear: (t) => clamp01(t),
  'power2.out': (t) => {
    const u = clamp01(t);
    return 1 - (1 - u) * (1 - u);
  },
  'power3.in': (t) => {
    const u = clamp01(t);
    return u * u * u;
  },
  'power3.out': (t) => {
    const u = clamp01(t);
    return 1 - Math.pow(1 - u, 3);
  },
  'power3.inOut': (t) => {
    const u = clamp01(t);
    return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
  },
  'sine.out': (t) => Math.sin(clamp01(t) * (Math.PI / 2)),
  'sine.inOut': (t) => -(Math.cos(Math.PI * clamp01(t)) - 1) / 2,
};

/**
 * Pure deterministic handheld micro-drift from Pass 2 FFT spectrum.
 * Fundamental: 0.45 Hz (Yaw X / Pitch Y), 0.53 Hz (Roll Z) + 0.25x secondary micro-tremor.
 */
export function getHandheldOffset(t, profile = 'standard', config = DEFAULT_DNA_CONFIG) {
  const drift = config.camera.handheldFftDrift;
  const mult = drift.profileMultipliers[profile] ?? 1.0;
  const f1 = drift.fundamentalHz;
  const f2 = drift.secondaryHarmonicHz;
  const aRad = drift.fundamentalAmpRad;
  const aPos = drift.positionDriftAmpMeters;
  const p = drift.phaseOffsetsRad;
  const s2 = drift.secondaryScale;

  const waveYaw = Math.sin(TWO_PI * f1.yawX * t) + s2 * Math.sin(TWO_PI * f2.yawX * t + p.yawX);
  const wavePitch = Math.cos(TWO_PI * f1.pitchY * t + p.pitchBase) + s2 * Math.sin(TWO_PI * f2.pitchY * t + p.pitchY);
  const waveRoll = Math.sin(TWO_PI * f1.rollZ * t + p.rollZ) + s2 * Math.cos(TWO_PI * f2.rollZ * t + p.rollSecondary);

  return {
    posX: aPos.x * mult * waveYaw,
    posY: aPos.y * mult * wavePitch,
    posZ: 0,
    rotX: aRad.pitchY * mult * wavePitch,
    rotY: aRad.yawX * mult * waveYaw,
    rotZ: aRad.rollZ * mult * waveRoll,
  };
}

/**
 * Pure time-parameterized whip-pan using Pass 2 measured cubic-bezier [0.586, 0.3, 0.542, 0.917].
 * Enforces 200-350ms whip duration band.
 */
export function whipPan(t, { startTime, duration, from, to, fromRot, toRot }, config = DEFAULT_DNA_CONFIG) {
  const wp = config.camera.whipPan;
  const dur = Math.min(wp.durationSecMax, Math.max(wp.durationSecMin, duration ?? wp.durationSecDefault));
  const raw = clamp01((t - startTime) / dur);
  const eased = evalCubicBezier(raw, wp.cubicBezier);
  const active = t >= startTime && t <= startTime + dur;

  // Approximate velocity bell for shutter-angle motion blur modulation
  const velBell = active ? Math.sin(Math.PI * raw) : 0;
  const shutterAngleDeg = lerp(wp.shutterAngleDeg.standard, wp.shutterAngleDeg.aggressive, velBell);

  return {
    active,
    progress: eased,
    position: lerpVec3(from, to, eased),
    rotation: fromRot && toRot ? lerpVec3(fromRot, toRot, eased) : { x: 0, y: 0, z: 0 },
    shutterAngleDeg,
  };
}

/**
 * Pure time-parameterized tension push-in (power2.out default).
 */
export function tensionPushIn(
  t,
  { startTime, duration, fromPos, toPos, fromFov, toFov },
  config = DEFAULT_DNA_CONFIG
) {
  const dur = duration ?? config.camera.tensionPushIn.durationSecDefault;
  const raw = clamp01((t - startTime) / dur);
  const eased = EASINGS['power2.out'](raw);
  return {
    active: t >= startTime && t <= startTime + dur,
    progress: eased,
    position: lerpVec3(fromPos, toPos, eased),
    fov: fromFov !== undefined && toFov !== undefined ? lerp(fromFov, toFov, eased) : undefined,
  };
}

/**
 * Pure time-parameterized damped impact camera recoil / shake.
 * Visual impulse leads SFX peak by leadSec (-16ms default).
 */
export function impactRecoil(
  t,
  { impactTime, preset = 'heavyCrash', leadSec },
  config = DEFAULT_DNA_CONFIG
) {
  const lead = leadSec ?? config.sync.recoilToImpactLeadSec;
  const env = config.camera.impactRecoil[preset] ?? config.camera.impactRecoil.heavyCrash;
  const dt = t - (impactTime + lead);
  if (dt < 0 || dt > env.settleSec * 2.5) {
    return { active: false, posX: 0, posY: 0, rotX: 0, rotY: 0, rotZ: 0 };
  }

  const decay = Math.exp(-env.decayRatePerSec * dt);
  const osc = Math.sin(TWO_PI * env.freqHz * dt);
  const osc2 = Math.cos(TWO_PI * env.freqHz * 0.82 * dt);

  return {
    active: dt <= env.settleSec,
    posX: env.posAmpMeters * decay * osc2 * 0.7,
    posY: env.posAmpMeters * decay * osc,
    rotX: env.initialImpulseRad * decay * osc * 0.65,
    rotY: env.initialImpulseRad * decay * osc2 * 0.45,
    rotZ: env.initialImpulseRad * decay * osc,
  };
}

/**
 * Two-phase 3D spatial dive-through (power3.in into portal -> power3.out into cutaway) + crossfade alpha.
 */
export function spatialDive(
  t,
  { startTime, fromPos, portalPos, toPos, inDuration, outDuration },
  config = DEFAULT_DNA_CONFIG
) {
  const sd = config.camera.spatialDive;
  const dIn = inDuration ?? sd.inDurationSec;
  const dOut = outDuration ?? sd.outDurationSec;
  const midTime = startTime + dIn;
  const endTime = midTime + dOut;

  if (t <= startTime) {
    return { phase: 'before', position: { ...fromPos }, dissolveAlpha: 0 };
  }
  if (t < midTime) {
    const u = EASINGS['power3.in']((t - startTime) / dIn);
    const fadeStart = midTime - sd.crossfadeTailSec * 0.5;
    const alpha = clamp01((t - fadeStart) / sd.crossfadeTailSec);
    return { phase: 'dive_in', position: lerpVec3(fromPos, portalPos, u), dissolveAlpha: alpha };
  }
  if (t <= endTime) {
    const u = EASINGS['power3.out']((t - midTime) / dOut);
    const fadeStart = midTime - sd.crossfadeTailSec * 0.5;
    const alpha = clamp01((t - fadeStart) / sd.crossfadeTailSec);
    return { phase: 'dive_out', position: lerpVec3(portalPos, toPos, u), dissolveAlpha: alpha };
  }
  return { phase: 'after', position: { ...toPos }, dissolveAlpha: 1 };
}

/**
 * Pass 1 & 2 default cross-dissolve (4-8 frames @ 60fps = 67ms-133ms).
 */
export function crossDissolve(t, { cutTime, duration }, config = DEFAULT_DNA_CONFIG) {
  const cd = config.camera.crossDissolve;
  const dur = Math.min(cd.durationSecMax, Math.max(cd.durationSecMin, duration ?? cd.durationSecDefault));
  const half = dur * 0.5;
  const alpha = clamp01((t - (cutTime - half)) / dur);
  return {
    active: alpha > 0 && alpha < 1,
    alpha,
    durationSec: dur,
  };
}

/**
 * Horizontal safe-margin framing guard for 2-person confrontation / OTS shots.
 * Keeps secondary characters within x ∈ [-maxAbsNdcX, +maxAbsNdcX] NDC (default ±0.35)
 * so they never crop off the left/right frame edge in 9:16 portrait renders.
 * Works with both Three.js PerspectiveCamera + Vector3 and lightweight mock cameras/plain {x,y,z}.
 */
export function assertSecondaryInFrame(
  camera,
  targetWorldPos,
  { maxAbsNdcX = 0.35, throwOnViolation = true, label = 'secondaryCharacter' } = {}
) {
  if (!camera || !camera.position || !targetWorldPos) {
    throw new Error('assertSecondaryInFrame requires a camera and targetWorldPos.');
  }

  let ndcX;
  let ndcY;
  let inFront = true;

  if (
    typeof targetWorldPos.clone === 'function' &&
    typeof targetWorldPos.project === 'function' &&
    camera.projectionMatrix
  ) {
    if (typeof camera.updateMatrixWorld === 'function') camera.updateMatrixWorld();
    const projected = targetWorldPos.clone().project(camera);
    ndcX = projected.x;
    ndcY = projected.y;
    inFront = projected.z >= -1 && projected.z <= 1;
  } else {
    const dx = targetWorldPos.x - camera.position.x;
    const dy = targetWorldPos.y - camera.position.y;
    const dz = targetWorldPos.z - camera.position.z;

    const yaw = -(camera.rotation?.y ?? 0);
    const pitch = -(camera.rotation?.x ?? 0);

    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const rx = dx * cosY + dz * sinY;
    const rz = -dx * sinY + dz * cosY;

    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);
    const ry = dy * cosP - rz * sinP;
    const cz = dy * sinP + rz * cosP;

    inFront = cz < 0;
    const depth = Math.max(1e-6, -cz);
    const fovRad = ((camera.fov ?? 40) * Math.PI) / 180;
    const aspect = camera.aspect ?? 9 / 16;
    const tanHalfY = Math.tan(fovRad * 0.5);
    const tanHalfX = tanHalfY * aspect;

    ndcX = rx / (depth * tanHalfX);
    ndcY = ry / (depth * tanHalfY);
  }

  const ok = inFront && Math.abs(ndcX) <= maxAbsNdcX;
  const result = { ok, ndcX, ndcY, inFront, maxAbsNdcX, label };

  if (!ok && throwOnViolation) {
    throw new Error(
      `CameraRig Framing Violation: ${label} projected at NDC x=${ndcX.toFixed(3)} (inFront=${inFront}), outside horizontal safe margin [-${maxAbsNdcX}, +${maxAbsNdcX}]. Pull camera back or shift framing.`
    );
  }

  return result;
}

/**
 * Stateful-free CameraRig controller bound to a Three.js PerspectiveCamera (or compatible mock).
 * Enforces maxStaticHold <= 1.0s guardrail on registered shots.
 */
export function createCameraRig(camera, config = DEFAULT_DNA_CONFIG) {
  if (!camera || !camera.position || !camera.rotation) {
    throw new Error('createCameraRig requires a Three.js camera with position and rotation.');
  }

  const shots = [];
  const recoils = [];

  function addShot(shot) {
    const holdDur = (shot.endTime ?? 0) - (shot.startTime ?? 0);
    const isStatic = shot.motionType === 'static' && !shot.hasUiUpdates && !shot.enableHandheld;
    if (isStatic && holdDur > config.render.maxStaticHoldSec) {
      throw new Error(
        `CameraRig Guard Violation: Static camera hold (${holdDur.toFixed(2)}s) exceeds maxStaticHoldSec (${config.render.maxStaticHoldSec}s). Enable handheld FFT drift or add motion/UI beats.`
      );
    }
    shots.push({ enableHandheld: true, handheldProfile: 'standard', ...shot });
    shots.sort((a, b) => a.startTime - b.startTime);
  }

  function addRecoil(recoilSpec) {
    recoils.push(recoilSpec);
  }

  function evaluateAt(t) {
    const activeShot =
      shots.find((s) => t >= s.startTime && t < s.endTime) ??
      shots[shots.length - 1] ?? {
        basePosition: { x: 0, y: 1.5, z: 3.0 },
        baseRotation: { x: 0, y: 0, z: 0 },
        fov: config.camera.fovDeg.mediumCharacterOts,
        enableHandheld: true,
        handheldProfile: 'standard',
      };

    let pos = { ...(activeShot.basePosition ?? { x: 0, y: 1.5, z: 3.0 }) };
    let rot = { ...(activeShot.baseRotation ?? { x: 0, y: 0, z: 0 }) };
    let fov = activeShot.fov ?? config.camera.fovDeg.mediumCharacterOts;
    let shutterAngleDeg = config.camera.whipPan.shutterAngleDeg.standard;

    if (activeShot.whip) {
      const w = whipPan(t, activeShot.whip, config);
      pos = w.position;
      rot = w.rotation;
      shutterAngleDeg = w.shutterAngleDeg;
    } else if (activeShot.pushIn) {
      const p = tensionPushIn(t, activeShot.pushIn, config);
      pos = p.position;
      if (p.fov !== undefined) fov = p.fov;
    } else if (activeShot.dive) {
      const d = spatialDive(t, activeShot.dive, config);
      pos = d.position;
    }

    if (activeShot.enableHandheld) {
      const h = getHandheldOffset(t, activeShot.handheldProfile, config);
      pos.x += h.posX;
      pos.y += h.posY;
      rot.x += h.rotX;
      rot.y += h.rotY;
      rot.z += h.rotZ;
    }

    for (const rSpec of recoils) {
      const r = impactRecoil(t, rSpec, config);
      if (r.active) {
        pos.x += r.posX;
        pos.y += r.posY;
        rot.x += r.rotX;
        rot.y += r.rotY;
        rot.z += r.rotZ;
      }
    }

    camera.position.x = pos.x;
    camera.position.y = pos.y;
    camera.position.z = pos.z;
    camera.rotation.x = rot.x;
    camera.rotation.y = rot.y;
    camera.rotation.z = rot.z;
    if (camera.fov !== undefined && camera.fov !== fov) {
      camera.fov = fov;
      if (typeof camera.updateProjectionMatrix === 'function') {
        camera.updateProjectionMatrix();
      }
    }

    return { t, position: pos, rotation: rot, fov, shutterAngleDeg };
  }

  return {
    addShot,
    addRecoil,
    evaluateAt,
    assertSecondaryInFrame: (targetWorldPos, opts) => assertSecondaryInFrame(camera, targetWorldPos, opts),
    getHandheldOffset: (t, profile) => getHandheldOffset(t, profile, config),
    whipPan: (t, spec) => whipPan(t, spec, config),
    tensionPushIn: (t, spec) => tensionPushIn(t, spec, config),
    impactRecoil: (t, spec) => impactRecoil(t, spec, config),
    spatialDive: (t, spec) => spatialDive(t, spec, config),
    crossDissolve: (t, spec) => crossDissolve(t, spec, config),
  };
}
