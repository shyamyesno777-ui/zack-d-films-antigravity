/**
 * ./engine/humanController.js
 * Deterministic THREE.AnimationMixer wrapper with:
 *  - Strict mixer.setTime(t) driving (action.play() once at setup; mixer.update() forbidden).
 *  - Additive micro-life layers (breathing, shoulder drift, resting finger curl cascade)
 *    enforcing THREE.AnimationUtils.makeClipAdditive() whenever AdditiveAnimationBlendMode is used.
 *  - HARD ANTI-CHOPSTICK GUARD: throws fatal error if procedural limb rotation is attempted
 *    on humanoid legs/arms without a loaded AnimationClip.
 */

import { DEFAULT_DNA_CONFIG } from './cameraRig.js';

const DEG2RAD = Math.PI / 180;
const TWO_PI = Math.PI * 2;

export class AntiChopstickError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AntiChopstickError';
  }
}

/**
 * Compute deterministic additive micro-life pose offsets at time t (seconds):
 *  - Chest breathing (0.32 Hz)
 *  - Shoulder roll drift (±4.5 deg)
 *  - Relaxed resting finger curl cascade (index 15°, middle 25°, ring 35°, pinky 45°, thumb 18° tucked)
 */
export function buildRestingMicroLifePose(t, config = DEFAULT_DNA_CONFIG) {
  const ml = config.biomechanics.microLife;
  const breath = Math.sin(TWO_PI * ml.breathingFreqHz * t);
  const shoulderDrift = Math.sin(TWO_PI * 0.27 * t + 0.6);
  const headSway = Math.cos(TWO_PI * 0.23 * t + 1.2);
  const fc = ml.restingFingerCurlDeg;

  return {
    chestBreathScaleY: 1 + ml.chestBreathScaleAmp * breath,
    spinePitchRad: 0.015 * breath,
    shoulderRollRad: ml.shoulderDriftAmpDeg * DEG2RAD * shoulderDrift,
    headYawRad: ml.headSwayAmpDeg * DEG2RAD * headSway,
    fingerCurlDeg: {
      thumb: fc.thumb,
      index: fc.index,
      middle: fc.middle,
      ring: fc.ring,
      pinky: fc.pinky,
    },
    fingerCurlRad: {
      thumb: fc.thumb * DEG2RAD,
      index: fc.index * DEG2RAD,
      middle: fc.middle * DEG2RAD,
      ring: fc.ring * DEG2RAD,
      pinky: fc.pinky * DEG2RAD,
    },
  };
}

/**
 * HARD ANTI-CHOPSTICK GUARD:
 * Rejects any attempt to drive humanoid walking legs/arms with manual procedural math
 * (e.g. Math.sin(t)) instead of a loaded AnimationClip.
 */
export function assertClipDrivenLimbControl(
  { boneName, source = 'procedural', hasLoadedClip = false },
  config = DEFAULT_DNA_CONFIG
) {
  const forbidden = new Set(config.biomechanics.forbiddenProceduralLimbBones.map((b) => b.toLowerCase()));
  const normalized = String(boneName ?? '').toLowerCase();
  const isLimb =
    forbidden.has(normalized) ||
    /(upleg|lowerleg|thigh|calf|shin|leg|arm|forearm|shoulder)/.test(normalized);

  if (isLimb && (source !== 'clip' || !hasLoadedClip)) {
    throw new AntiChopstickError(
      `ANTI-CHOPSTICK GUARD FATAL: Procedural limb rotation blocked on bone "${boneName}" (source="${source}", hasLoadedClip=${hasLoadedClip}). Load a real .glb/Mixamo AnimationClip and drive via AnimationMixer.setTime(t).`
    );
  }
  return true;
}

/**
 * Deterministic AnimationMixer wrapper for a rigged humanoid character.
 */
export function createHumanController({
  rootObject,
  THREE = globalThis.THREE,
  config = DEFAULT_DNA_CONFIG,
  clips = [],
} = {}) {
  if (!THREE || !THREE.AnimationMixer || !THREE.AnimationUtils) {
    throw new Error(
      'createHumanController requires a THREE instance with AnimationMixer and AnimationUtils.'
    );
  }
  if (!rootObject) {
    throw new Error('createHumanController requires rootObject (rigged humanoid Group/Scene).');
  }

  const mixer = new THREE.AnimationMixer(rootObject);
  const actions = new Map();
  const additiveClipsVerified = new Set();
  const additiveBlendMode = THREE.AdditiveAnimationBlendMode ?? 2501;

  // Hard block external non-deterministic mixer.update(delta) while allowing THREE.AnimationMixer.setTime() internal call
  const _rawMixerUpdate = mixer.update.bind(mixer);
  let _inDeterministicSetTime = false;
  mixer.update = (delta) => {
    if (!_inDeterministicSetTime) {
      throw new Error(
        'Deterministic Guard Violation: mixer.update(delta) is FORBIDDEN. Drive every frame strictly via humanController.seek(t) -> mixer.setTime(t).'
      );
    }
    return _rawMixerUpdate(delta);
  };

  /**
   * Register a base locomotion/action AnimationClip and call action.play() ONCE at setup.
   */
  function registerBaseClip(clip, { weight = 1.0, timeScale = 1.0 } = {}) {
    if (!clip || !clip.name) {
      throw new Error('registerBaseClip requires a valid THREE.AnimationClip with a name.');
    }
    const action = mixer.clipAction(clip);
    action.setEffectiveTimeScale(timeScale);
    action.setEffectiveWeight(weight);
    action.play(); // Called ONCE at setup
    actions.set(clip.name, { clip, action, isAdditive: false, weight });
    return action;
  }

  /**
   * Register an additive micro-life clip (breathing, shoulder drift, finger curl).
   * ALWAYS runs THREE.AnimationUtils.makeClipAdditive() before applying AdditiveAnimationBlendMode
   * so skeleton bones never double-scale or explode.
   */
  function registerAdditiveClip(clip, { weight = 0.5, timeScale = 1.0, referenceFrame = 0, fps = 60 } = {}) {
    if (!clip || !clip.name) {
      throw new Error('registerAdditiveClip requires a valid THREE.AnimationClip with a name.');
    }
    if (typeof THREE.AnimationUtils.makeClipAdditive !== 'function') {
      throw new Error('THREE.AnimationUtils.makeClipAdditive is required for additive layers.');
    }

    const additiveClip = THREE.AnimationUtils.makeClipAdditive(clip, referenceFrame, clip, fps);
    additiveClipsVerified.add(additiveClip.name);

    const action = mixer.clipAction(additiveClip);
    action.blendMode = additiveBlendMode;
    action.setEffectiveTimeScale(timeScale);
    action.setEffectiveWeight(weight);
    action.play(); // Called ONCE at setup

    actions.set(additiveClip.name, {
      clip: additiveClip,
      action,
      isAdditive: true,
      makeClipAdditiveCalled: true,
      weight,
    });
    return action;
  }

  // Auto-register any initial clips passed at construction
  for (const clip of clips) {
    registerBaseClip(clip, { weight: actions.size === 0 ? 1.0 : 0.0 });
  }

  /**
   * Pure time-parameterized crossfade between two registered base clips using Pass 2 Mixamo durations.
   */
  function evaluateCrossfade(t, { fromClip, toClip, startTime, transition = 'idleToWalk' }) {
    const dur = config.biomechanics.mixamoCrossfadeSec[transition] ?? 0.22;
    const u = Math.max(0, Math.min(1, (t - startTime) / dur));
    const fromEntry = actions.get(fromClip);
    const toEntry = actions.get(toClip);
    if (!fromEntry || !toEntry) {
      throw new Error(`evaluateCrossfade: missing clip(s) "${fromClip}" or "${toClip}".`);
    }
    fromEntry.action.setEffectiveWeight(1 - u);
    toEntry.action.setEffectiveWeight(u);
    return { progress: u, durationSec: dur };
  }

  /**
   * Guarded bone transform API: allows non-limb micro-life (spine/head/fingers),
   * throws AntiChopstickError if called on humanoid legs/arms without a clip.
   */
  function setProceduralBoneRotation(boneName, eulerObj) {
    assertClipDrivenLimbControl({ boneName, source: 'procedural', hasLoadedClip: false }, config);
    const bone = typeof rootObject.getObjectByName === 'function' ? rootObject.getObjectByName(boneName) : null;
    if (bone && bone.rotation) {
      bone.rotation.x = eulerObj.x ?? bone.rotation.x;
      bone.rotation.y = eulerObj.y ?? bone.rotation.y;
      bone.rotation.z = eulerObj.z ?? bone.rotation.z;
    }
    return { boneName, applied: Boolean(bone) };
  }

  /**
   * Deterministic per-frame evaluation strictly via mixer.setTime(t).
   */
  function seek(t) {
    const cleanT = Math.max(0, t);
    // Verify every additive action came through makeClipAdditive()
    for (const [name, entry] of actions.entries()) {
      if (entry.action.blendMode === additiveBlendMode && !additiveClipsVerified.has(name)) {
        throw new Error(
          `Additive Safety Violation: Clip "${name}" uses AdditiveAnimationBlendMode without makeClipAdditive().`
        );
      }
    }
    _inDeterministicSetTime = true;
    try {
      mixer.setTime(cleanT);
    } finally {
      _inDeterministicSetTime = false;
    }
    const microLife = buildRestingMicroLifePose(cleanT, config);
    return { t: cleanT, microLife, activeClipCount: actions.size };
  }

  return {
    mixer,
    registerBaseClip,
    registerAdditiveClip,
    evaluateCrossfade,
    setProceduralBoneRotation,
    seek,
    getAdditiveVerifiedClips: () => [...additiveClipsVerified],
    buildRestingMicroLifePose: (t) => buildRestingMicroLifePose(t, config),
  };
}
