/**
 * ./engine/index.js
 * Single entry point bundling Pass 1 + Pass 2 DNA config and wiring:
 *  - cameraRig.js
 *  - timelineSync.js
 *  - humanController.js
 *  - lightingRig.js
 */

import {
  DEFAULT_DNA_CONFIG,
  createCameraRig,
  getHandheldOffset,
  whipPan,
  tensionPushIn,
  impactRecoil,
  spatialDive,
  crossDissolve,
  assertSecondaryInFrame,
  evalCubicBezier,
  EASINGS,
} from './cameraRig.js';
import {
  createTimelineSync,
  computeVisualCutTime,
  computeUiPopTime,
  computeVoCutTime,
} from './timelineSync.js';
import {
  createHumanController,
  buildRestingMicroLifePose,
  assertClipDrivenLimbControl,
  AntiChopstickError,
} from './humanController.js';
import {
  createLightingRig,
  sanitizeGlslForLlvmPipe,
  getPostProcessingSpec,
  sphericalToCartesian,
} from './lightingRig.js';

export const DNA_CONFIG = Object.freeze(DEFAULT_DNA_CONFIG);

/**
 * Create a fully wired, deterministic 60fps DNA scene controller.
 * Binds window.master.seek(t) to synchronously evaluate camera, humans, and timeline state.
 */
export function createDnaScene({
  THREE = globalThis.THREE,
  scene = null,
  camera,
  renderer = null,
  lightingProfile = 'workshop',
  strictEventGuard = false,
  globalTarget = globalThis,
  config = DNA_CONFIG,
  logger = console,
} = {}) {
  const cameraRig = createCameraRig(camera, config);
  const lightingRig = createLightingRig({ scene, renderer, THREE, profile: lightingProfile, config });
  const timeline = createTimelineSync({ config, strictEventGuard, globalTarget, logger });
  const humans = new Map();

  function addHuman(id, { rootObject, clips = [] }) {
    const ctrl = createHumanController({ rootObject, THREE, config, clips });
    humans.set(id, ctrl);
    return ctrl;
  }

  let lastFrameSnapshot = null;

  timeline.subscribe((t, timelineState) => {
    const cameraState = cameraRig.evaluateAt(t);
    const humanStates = {};
    for (const [id, ctrl] of humans.entries()) {
      humanStates[id] = ctrl.seek(t);
    }
    lastFrameSnapshot = {
      t,
      frame: timelineState.frame,
      timeline: timelineState,
      camera: cameraState,
      humans: humanStates,
    };
  });

  function getSnapshot() {
    return lastFrameSnapshot;
  }

  return {
    config,
    cameraRig,
    lightingRig,
    timeline,
    master: timeline,
    addHuman,
    getHuman: (id) => humans.get(id),
    seek: (t) => {
      timeline.seek(t);
      return lastFrameSnapshot;
    },
    seekFrame: (frame) => {
      timeline.seekFrame(frame);
      return lastFrameSnapshot;
    },
    getSnapshot,
    sanitizeGlsl: sanitizeGlslForLlvmPipe,
  };
}

export {
  createCameraRig,
  getHandheldOffset,
  whipPan,
  tensionPushIn,
  impactRecoil,
  spatialDive,
  crossDissolve,
  assertSecondaryInFrame,
  evalCubicBezier,
  EASINGS,
  createTimelineSync,
  computeVisualCutTime,
  computeUiPopTime,
  computeVoCutTime,
  createHumanController,
  buildRestingMicroLifePose,
  assertClipDrivenLimbControl,
  AntiChopstickError,
  createLightingRig,
  sanitizeGlslForLlvmPipe,
  getPostProcessingSpec,
  sphericalToCartesian,
};
