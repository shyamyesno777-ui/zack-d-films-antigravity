/**
 * ./engine/lightingRig.js
 * Locks Pass 2 lighting, key-to-fill ratios, rim-light spherical coordinates, cool-teal/dark
 * periphery backdrop, 1.15x-1.50x center vignette lift, N8AO contact occlusion defaults,
 * shadow penumbra softness, and mandatory GLSL NaN-proof sanitizer for Mesa llvmpipe.
 */

import { DEFAULT_DNA_CONFIG } from './cameraRig.js';

const DEG2RAD = Math.PI / 180;

/**
 * Convert spherical coordinates (azimuth behind subject, elevation above horizon) to Cartesian XYZ.
 */
export function sphericalToCartesian(azimuthDeg, elevationDeg, distance) {
  const az = azimuthDeg * DEG2RAD;
  const el = elevationDeg * DEG2RAD;
  const horiz = distance * Math.cos(el);
  return {
    x: Number((horiz * Math.sin(az)).toFixed(4)),
    y: Number((distance * Math.sin(el)).toFixed(4)),
    z: Number((horiz * Math.cos(az)).toFixed(4)),
  };
}

/**
 * Helper to find matching closing parenthesis index for balanced nested expressions.
 */
function findMatchingParen(src, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Split top-level comma-separated arguments inside a GLSL function call.
 */
function splitTopLevelArgs(argStr) {
  const args = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < argStr.length; i++) {
    const ch = argStr[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      args.push(argStr.slice(start, i).trim());
      start = i + 1;
    }
  }
  args.push(argStr.slice(start).trim());
  return args;
}

const SAFE_NORMALIZE_GLSL = `
// [ZACK_DNA_ENGINE] Mesa llvmpipe NaN-proof normalize guards
vec2 _zackSafeNormalize(vec2 v) { float l = length(v); return l > 1e-5 ? v / l : vec2(0.0, 1.0); }
vec3 _zackSafeNormalize(vec3 v) { float l = length(v); return l > 1e-5 ? v / l : vec3(0.0, 1.0, 0.0); }
vec4 _zackSafeNormalize(vec4 v) { float l = length(v); return l > 1e-5 ? v / l : vec4(0.0, 1.0, 0.0, 0.0); }
`.trim();

/**
 * Mandatory GLSL shader sanitizer for Mesa llvmpipe software WebGL rendering:
 *  1. Wraps every pow(base, exp) as pow(max(1e-4, (base)), (exp)) to prevent NaN on negative/zero base.
 *  2. Replaces every normalize(v) with _zackSafeNormalize(v) to prevent 0/0 NaN black pixels.
 */
export function sanitizeGlslForLlvmPipe(glslSource) {
  if (typeof glslSource !== 'string') {
    throw new Error('sanitizeGlslForLlvmPipe expects a GLSL source string.');
  }

  // 1. Rewrite pow(a, b) -> pow(max(1e-4, (a)), (b)) recursively from innermost out
  let out = glslSource;
  let guardIter = 0;
  const powRegex = /\bpow\s*\(/g;
  while (guardIter < 64) {
    powRegex.lastIndex = 0;
    let match;
    let replaced = false;
    while ((match = powRegex.exec(out)) !== null) {
      const openIdx = match.index + match[0].length - 1;
      const closeIdx = findMatchingParen(out, openIdx);
      if (closeIdx === -1) break;
      const inner = out.slice(openIdx + 1, closeIdx);
      const args = splitTopLevelArgs(inner);
      if (args.length === 2 && !args[0].startsWith('max(1e-4,')) {
        const safeCall = `pow(max(1e-4, (${args[0]})), (${args[1]}))`;
        out = out.slice(0, match.index) + safeCall + out.slice(closeIdx + 1);
        replaced = true;
        break;
      }
    }
    if (!replaced) break;
    guardIter++;
  }

  // 2. Rewrite normalize(v) -> _zackSafeNormalize(v)
  const hadNormalize = /\bnormalize\s*\(/.test(out);
  if (hadNormalize) {
    out = out.replace(/\bnormalize\s*\(/g, '_zackSafeNormalize(');
    if (!out.includes('_zackSafeNormalize(vec3 v)')) {
      // Inject after #version or precision lines if present
      const lines = out.split('\n');
      let insertIdx = 0;
      for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (trimmed.startsWith('#version') || trimmed.startsWith('precision ')) {
          insertIdx = i + 1;
        }
      }
      lines.splice(insertIdx, 0, SAFE_NORMALIZE_GLSL);
      out = lines.join('\n');
    }
  }

  return out;
}

/**
 * Return locked N8AO + center-vignette + split-tone post-processing configuration.
 */
export function getPostProcessingSpec(config = DEFAULT_DNA_CONFIG) {
  const lit = config.lighting;
  return {
    n8ao: { ...lit.n8ao },
    vignette: {
      centerLiftRatio: lit.centerVignetteLift.default,
      allowedRange: [lit.centerVignetteLift.min, lit.centerVignetteLift.max],
      darkness: Number((1 - 1 / lit.centerVignetteLift.default).toFixed(3)),
      offset: 0.35,
    },
    splitTone: { ...lit.splitTone },
    toneMapping: lit.toneMapping,
    exposure: lit.exposure,
  };
}

/**
 * Build and attach the locked Pass 2 Three.js lighting rig to a scene & renderer.
 */
export function createLightingRig({
  scene,
  renderer,
  THREE = globalThis.THREE,
  profile = 'workshop',
  config = DEFAULT_DNA_CONFIG,
} = {}) {
  const lit = config.lighting;
  const prof = lit.profiles[profile] ?? lit.profiles.workshop;
  const rimPos = sphericalToCartesian(
    lit.rimLight.azimuthDeg,
    lit.rimLight.elevationDeg,
    lit.rimLight.distance
  );

  const spec = {
    profile,
    keyToFillRatio: prof.keyToFillRatio,
    backdropColorHex: lit.backdropColorHex,
    rimPosition: rimPos,
    shadow: { ...lit.shadow, radius: prof.shadowRadius },
    postProcessing: getPostProcessingSpec(config),
  };

  const lights = {};

  if (THREE && scene) {
    if (THREE.Color) {
      scene.background = new THREE.Color(lit.backdropColorHex);
    }
    if (THREE.Fog) {
      scene.fog = new THREE.Fog(lit.fogColorHex, lit.fogNear, lit.fogFar);
    }

    // 1. Key Light (warm/neutral directional with soft PCF penumbra)
    if (THREE.DirectionalLight) {
      const keyLight = new THREE.DirectionalLight(prof.keyColorHex, prof.keyIntensity);
      keyLight.position.set(4.5, 7.2, 5.0);
      keyLight.castShadow = true;
      if (keyLight.shadow) {
        keyLight.shadow.mapSize.width = lit.shadow.mapSize;
        keyLight.shadow.mapSize.height = lit.shadow.mapSize;
        keyLight.shadow.bias = lit.shadow.bias;
        keyLight.shadow.normalBias = lit.shadow.normalBias;
        keyLight.shadow.radius = prof.shadowRadius;
      }
      scene.add(keyLight);
      lights.keyLight = keyLight;

      // 2. Rim Light (overhead-rear cool cyan separation)
      const rimLight = new THREE.DirectionalLight(lit.rimLight.colorHex, lit.rimLight.intensity);
      rimLight.position.set(rimPos.x, rimPos.y, rimPos.z);
      scene.add(rimLight);
      lights.rimLight = rimLight;
    }

    // 3. Hemisphere Fill Light (cool teal sky / dark ground)
    if (THREE.HemisphereLight) {
      const fillLight = new THREE.HemisphereLight(
        prof.fillSkyColorHex,
        prof.fillGroundColorHex,
        prof.fillIntensity
      );
      scene.add(fillLight);
      lights.fillLight = fillLight;
    }
  }

  if (renderer && THREE) {
    if (renderer.shadowMap) {
      renderer.shadowMap.enabled = true;
      if (THREE.PCFSoftShadowMap !== undefined) {
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      }
    }
    if (THREE.ACESFilmicToneMapping !== undefined) {
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
    }
    renderer.toneMappingExposure = lit.exposure;
  }

  return {
    spec,
    lights,
    sanitizeGlslForLlvmPipe,
    getPostProcessingSpec: () => getPostProcessingSpec(config),
  };
}
