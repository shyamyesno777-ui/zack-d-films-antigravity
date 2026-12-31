#!/usr/bin/env node
/**
 * ./engine/verify_dna.mjs
 * Automated Node.js verification suite for the locked Stage 3 DNA engine.
 * Verifies:
 *  1. Out-of-order seek determinism (0.0 -> 2.4 -> 1.5 vs 0.0 -> 1.5 bit-identical)
 *  2. Audio-lead math (2.000s SFX -> 1.975s cut [-25ms], 1.984s UI pop [-16ms])
 *  3. Anti-chopstick guard (blocks procedural limbs, blocks mixer.update, verifies makeClipAdditive)
 *  4. Config completeness (zero TODO, NaN, null, undefined, or placeholder tokens)
 *  5. Max-2 simultaneous visual events guard & GLSL llvmpipe NaN-proof sanitizer
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DNA_CONFIG,
  createDnaScene,
  computeVisualCutTime,
  computeUiPopTime,
  AntiChopstickError,
  sanitizeGlslForLlvmPipe,
} from './index.js';

// Minimal deterministic Three.js mock for headless pure-Node unit testing (zero WebGL/Chromium)
function createMockThree() {
  const AdditiveAnimationBlendMode = 2501;
  const makeClipAdditiveCalls = [];

  class MockAction {
    constructor(clip) {
      this.clip = clip;
      this.blendMode = 2500;
      this.weight = 1;
      this.timeScale = 1;
      this.playCount = 0;
    }
    setEffectiveWeight(w) { this.weight = w; return this; }
    setEffectiveTimeScale(s) { this.timeScale = s; return this; }
    play() { this.playCount++; return this; }
  }

  class AnimationMixer {
    constructor(root) {
      this.root = root;
      this.time = 0;
      this.actions = [];
    }
    clipAction(clip) {
      const a = new MockAction(clip);
      this.actions.push(a);
      return a;
    }
    setTime(t) { this.time = t; }
    update() { throw new Error('raw update should be overridden'); }
  }

  const AnimationUtils = {
    makeClipAdditive(clip, refFrame = 0, refClip = clip, fps = 60) {
      makeClipAdditiveCalls.push({ name: clip.name, refFrame, fps });
      return { ...clip, _isAdditiveConverted: true };
    },
  };

  class Color { constructor(hex) { this.hex = hex; } }
  class Fog { constructor(hex, near, far) { this.hex = hex; this.near = near; this.far = far; } }
  class DirectionalLight {
    constructor(color, intensity) {
      this.color = color;
      this.intensity = intensity;
      this.position = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
      this.castShadow = false;
      this.shadow = { mapSize: { width: 0, height: 0 }, bias: 0, normalBias: 0, radius: 1 };
    }
  }
  class HemisphereLight {
    constructor(sky, ground, intensity) { this.sky = sky; this.ground = ground; this.intensity = intensity; }
  }

  return {
    AdditiveAnimationBlendMode,
    PCFSoftShadowMap: 2,
    ACESFilmicToneMapping: 4,
    AnimationMixer,
    AnimationUtils,
    Color,
    Fog,
    DirectionalLight,
    HemisphereLight,
    _makeClipAdditiveCalls: makeClipAdditiveCalls,
  };
}

function createMockCamera() {
  return {
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
    fov: 38,
    projectionUpdates: 0,
    updateProjectionMatrix() { this.projectionUpdates++; },
  };
}

const results = [];
function runTest(name, fn) {
  try {
    fn();
    results.push({ name, status: 'PASS' });
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    results.push({ name, status: 'FAIL', error: err.message });
    console.error(`  [FAIL] ${name}: ${err.message}`);
    process.exitCode = 1;
  }
}

console.log('=== ZACK DNA ENGINE — STAGE 3 VERIFICATION SUITE ===\n');

// TEST 1: Determinism Check (out-of-order seek produces bit-identical state)
runTest('1. Determinism Check (0.0 -> 2.4 -> 1.5 vs 0.0 -> 1.5 bit-identical)', () => {
  const THREE = createMockThree();
  const buildRiggedScene = () => {
    const cam = createMockCamera();
    const scene = { add() {} };
    const renderer = { shadowMap: {} };
    const dna = createDnaScene({ THREE, scene, camera: cam, renderer, globalTarget: {} });
    dna.cameraRig.addShot({
      startTime: 0.0,
      endTime: 3.0,
      pushIn: {
        startTime: 0.0,
        duration: 2.5,
        fromPos: { x: 0, y: 1.4, z: 3.2 },
        toPos: { x: 0, y: 1.4, z: 1.8 },
        fromFov: 38,
        toFov: 32,
      },
      enableHandheld: true,
      handheldProfile: 'standard',
    });
    dna.cameraRig.addRecoil({ impactTime: 1.48, preset: 'heavyCrash' });
    dna.timeline.scheduleFromAudio({ sfxOnsets: [{ t: 2.0, kind: 'both' }] });
    return dna;
  };

  const runA = buildRiggedScene();
  runA.seek(0.0);
  runA.seek(2.4);
  const snapA = runA.seek(1.5);

  const runB = buildRiggedScene();
  runB.seek(0.0);
  const snapB = runB.seek(1.5);

  assert.deepStrictEqual(snapA.camera.position, snapB.camera.position, 'Camera position mismatch');
  assert.deepStrictEqual(snapA.camera.rotation, snapB.camera.rotation, 'Camera rotation mismatch');
  assert.strictEqual(snapA.camera.fov, snapB.camera.fov, 'Camera FOV mismatch');
  assert.deepStrictEqual(snapA.timeline, snapB.timeline, 'Timeline state mismatch');
});

// TEST 2: Audio-Lead Math Check (2.000s SFX -> 1.975s cut, 1.984s UI pop)
runTest('2. Audio-Lead Math Check (2.000s SFX -> 1.975s cut [-25ms], 1.984s UI pop [-16ms])', () => {
  assert.strictEqual(computeVisualCutTime(2.0), 1.975, 'Visual cut must lead SFX by -25ms');
  assert.strictEqual(computeUiPopTime(2.0), 1.984, 'UI pop must lead SFX by -16ms');

  const THREE = createMockThree();
  const dna = createDnaScene({ THREE, camera: createMockCamera(), globalTarget: {} });
  const sched = dna.timeline.scheduleFromAudio({ sfxOnsets: [{ t: 2.0, kind: 'both', label: 'cash_pop' }] });
  assert.strictEqual(sched.scheduledCuts[0].visualTime, 1.975);
  assert.strictEqual(sched.scheduledUiPops[0].visualTime, 1.984);
});

// TEST 3: Anti-Chopstick Guard + mixer.setTime + makeClipAdditive Verification
runTest('3. Anti-Chopstick Guard & Additive Clip Safety Check', () => {
  const THREE = createMockThree();
  const dna = createDnaScene({ THREE, camera: createMockCamera(), globalTarget: {} });
  const human = dna.addHuman('protagonist', {
    rootObject: { name: 'HeroRig', getObjectByName: () => ({ rotation: { x: 0, y: 0, z: 0 } }) },
    clips: [{ name: 'Walk_Standard' }],
  });

  // 3a. Must throw AntiChopstickError on procedural leg/arm rotation
  assert.throws(
    () => human.setProceduralBoneRotation('LeftUpLeg', { x: Math.sin(1.0) }),
    AntiChopstickError,
    'Expected AntiChopstickError for procedural LeftUpLeg rotation'
  );
  assert.throws(
    () => human.setProceduralBoneRotation('mixamorigRightArm', { z: 0.4 }),
    AntiChopstickError,
    'Expected AntiChopstickError for procedural RightArm rotation'
  );

  // 3b. Must throw if non-deterministic mixer.update() is called
  assert.throws(
    () => human.mixer.update(0.016),
    /FORBIDDEN/,
    'Expected fatal error when calling mixer.update(delta)'
  );

  // 3c. Additive clips MUST pass through THREE.AnimationUtils.makeClipAdditive()
  human.registerAdditiveClip({ name: 'Breath_MicroLife' }, { weight: 0.4 });
  assert.strictEqual(THREE._makeClipAdditiveCalls.length, 1, 'makeClipAdditive must be called once');
  assert.strictEqual(THREE._makeClipAdditiveCalls[0].name, 'Breath_MicroLife');
  assert.ok(human.getAdditiveVerifiedClips().includes('Breath_MicroLife'));

  // 3d. Verify resting finger curl cascade matches locked spec (15/25/35/45/18)
  const snap = dna.seek(1.25);
  assert.deepStrictEqual(snap.humans.protagonist.microLife.fingerCurlDeg, {
    thumb: 18,
    index: 15,
    middle: 25,
    ring: 35,
    pinky: 45,
  });
});

// TEST 4: Config Completeness Check (zero TODO, NaN, null, undefined, or placeholders)
runTest('4. Config Completeness Check (zero TODO, NaN, null, or placeholders in dna_config.json)', () => {
  const raw = readFileSync(new URL('./dna_config.json', import.meta.url), 'utf8');
  assert.ok(!/\b(TODO|TBD|FIXME|PLACEHOLDER|NaN)\b/i.test(raw), 'Found forbidden placeholder/NaN token in dna_config.json');

  function walk(node, path = 'root') {
    assert.ok(node !== null && node !== undefined, `Null/undefined value at ${path}`);
    if (typeof node === 'number') {
      assert.ok(Number.isFinite(node), `Non-finite number at ${path}`);
    } else if (Array.isArray(node)) {
      assert.ok(node.length > 0, `Empty array at ${path}`);
      node.forEach((v, i) => walk(v, `${path}[${i}]`));
    } else if (typeof node === 'object') {
      const keys = Object.keys(node);
      assert.ok(keys.length > 0, `Empty object at ${path}`);
      for (const k of keys) walk(node[k], `${path}.${k}`);
    }
  }
  walk(DNA_CONFIG);
});

// TEST 5: Max-2 Simultaneous Hero Events Guard & Mesa llvmpipe GLSL Sanitizer
runTest('5. Max-2 Hero Events Guard & Mesa llvmpipe GLSL Sanitizer Check', () => {
  const THREE = createMockThree();
  const warnings = [];
  const dna = createDnaScene({
    THREE,
    camera: createMockCamera(),
    strictEventGuard: false,
    globalTarget: {},
    logger: { warn: (m) => warnings.push(m) },
  });

  dna.timeline.registerVisualEvent({ id: 'swab_dip', start: 0.0, end: 2.0 });
  dna.timeline.registerVisualEvent({ id: 'hud_badge', start: 0.5, end: 1.8 });
  assert.strictEqual(warnings.length, 0, '2 simultaneous events should pass cleanly');

  dna.timeline.registerVisualEvent({ id: 'third_clutter', start: 0.8, end: 1.5 });
  assert.strictEqual(warnings.length, 1, '3rd overlapping hero event must trigger Event Density Guard warning');

  const unsafeShader = `
    precision highp float;
    void main() {
      vec3 n = normalize(vNormal);
      float spec = pow(dot(n, lDir), 32.0);
    }
  `;
  const safeShader = sanitizeGlslForLlvmPipe(unsafeShader);
  assert.ok(safeShader.includes('pow(max(1e-4, (dot(n, lDir))), (32.0))'), 'pow() must be wrapped with max(1e-4, ...)');
  assert.ok(safeShader.includes('_zackSafeNormalize(vNormal)'), 'normalize() must be rewritten to safe guard');
  assert.ok(safeShader.includes('vec3 _zackSafeNormalize(vec3 v)'), 'safe normalize helper must be injected');
});

const passed = results.filter((r) => r.status === 'PASS').length;
console.log(`\n=== SUMMARY: ${passed}/${results.length} TESTS PASSED ===`);
if (passed !== results.length) process.exit(1);
