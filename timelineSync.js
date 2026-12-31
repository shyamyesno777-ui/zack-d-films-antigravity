/**
 * ./engine/timelineSync.js
 * Pure deterministic 60fps frame clock (t = frame / 60, window.master.seek(t)).
 * Zero accumulated delta state.
 * Auto-schedules cuts at t_audio - 0.025s and UI pop-ins at t_audio - 0.016s.
 * Enforces the Pass 1 max 2 simultaneous hero visual events guard.
 */

import { DEFAULT_DNA_CONFIG } from './cameraRig.js';

function round6(v) {
  return Math.round(v * 1e6) / 1e6;
}

/**
 * Pure audio-lead math helpers.
 */
export function computeVisualCutTime(audioTimestampSec, config = DEFAULT_DNA_CONFIG) {
  return round6(Math.max(0, audioTimestampSec + config.sync.cutToSfxLeadSec));
}

export function computeUiPopTime(audioTimestampSec, config = DEFAULT_DNA_CONFIG) {
  return round6(Math.max(0, audioTimestampSec + config.sync.uiPopToSfxLeadSec));
}

export function computeVoCutTime(wordStartSec, config = DEFAULT_DNA_CONFIG) {
  return round6(Math.max(0, wordStartSec + config.sync.cutToVoLeadSec));
}

/**
 * Create a deterministic master timeline controller bound to globalTarget.master.
 */
export function createTimelineSync({
  config = DEFAULT_DNA_CONFIG,
  strictEventGuard = false,
  globalTarget = globalThis,
  logger = console,
} = {}) {
  const fps = config.render.fps;
  const maxEvents = config.render.maxSimultaneousHeroEvents;

  const scheduledCuts = [];
  const scheduledUiPops = [];
  const visualEvents = [];
  const seekSubscribers = [];

  let currentTime = 0;

  function subscribe(fn) {
    if (typeof fn !== 'function') throw new Error('subscribe expects a function(t, state)');
    seekSubscribers.push(fn);
    return () => {
      const idx = seekSubscribers.indexOf(fn);
      if (idx >= 0) seekSubscribers.splice(idx, 1);
    };
  }

  /**
   * Auto-schedule visual cuts and UI pops from faster-whisper word_timestamps.json & SFX onset JSON.
   */
  function scheduleFromAudio({ wordTimestamps = [], sfxOnsets = [], cutWords = [] } = {}) {
    const cutWordSet = new Set(cutWords.map((w) => w.toLowerCase()));

    for (const sfx of sfxOnsets) {
      const tAudio = typeof sfx === 'number' ? sfx : sfx.t ?? sfx.time;
      if (typeof tAudio !== 'number' || Number.isNaN(tAudio)) continue;
      const kind = typeof sfx === 'object' && sfx.kind ? sfx.kind : 'both';

      if (kind === 'cut' || kind === 'both') {
        scheduledCuts.push({
          source: 'sfx',
          audioTime: round6(tAudio),
          visualTime: computeVisualCutTime(tAudio, config),
          leadMs: Math.round(config.sync.cutToSfxLeadSec * 1000),
          label: sfx.label ?? 'sfx_cut',
        });
      }
      if (kind === 'ui_pop' || kind === 'both') {
        scheduledUiPops.push({
          source: 'sfx',
          audioTime: round6(tAudio),
          visualTime: computeUiPopTime(tAudio, config),
          leadMs: Math.round(config.sync.uiPopToSfxLeadSec * 1000),
          label: sfx.label ?? 'ui_pop',
        });
      }
    }

    for (const w of wordTimestamps) {
      const word = (w.word ?? '').trim();
      const tStart = w.start;
      if (typeof tStart !== 'number' || Number.isNaN(tStart)) continue;
      if (cutWordSet.size === 0 || cutWordSet.has(word.toLowerCase().replace(/[^a-z0-9]/g, ''))) {
        if (w.isCutTrigger || cutWordSet.has(word.toLowerCase().replace(/[^a-z0-9]/g, ''))) {
          scheduledCuts.push({
            source: 'vo',
            word,
            audioTime: round6(tStart),
            visualTime: computeVoCutTime(tStart, config),
            leadMs: Math.round(config.sync.cutToVoLeadSec * 1000),
          });
        }
      }
    }

    scheduledCuts.sort((a, b) => a.visualTime - b.visualTime);
    scheduledUiPops.sort((a, b) => a.visualTime - b.visualTime);
    return { scheduledCuts: [...scheduledCuts], scheduledUiPops: [...scheduledUiPops] };
  }

  /**
   * Register a hero visual event interval and check the Pass 1 max-2 simultaneous events rule.
   */
  function registerVisualEvent({ id, start, end, layer = 'hero' }) {
    if (typeof start !== 'number' || typeof end !== 'number' || end < start) {
      throw new Error(`Invalid visual event bounds for "${id}": [${start}, ${end}]`);
    }
    const ev = { id, start: round6(start), end: round6(end), layer };
    visualEvents.push(ev);

    if (layer === 'hero') {
      const checkPoints = [ev.start + 1e-4, 0.5 * (ev.start + ev.end)];
      for (const tp of checkPoints) {
        const overlapping = getActiveHeroEvents(tp);
        if (overlapping.length > maxEvents) {
          const msg = `TimelineSync Event Density Guard: ${overlapping.length} simultaneous hero events at t=${tp.toFixed(3)}s (max=${maxEvents}): [${overlapping.map((e) => e.id).join(', ')}]`;
          if (strictEventGuard) {
            throw new Error(msg);
          }
          logger.warn(msg);
          break;
        }
      }
    }
    return ev;
  }

  function getActiveHeroEvents(t) {
    return visualEvents.filter((e) => e.layer === 'hero' && t >= e.start && t <= e.end);
  }

  function getStateAt(t) {
    const cleanT = round6(Math.max(0, t));
    const frame = Math.round(cleanT * fps);
    const activeHeroEvents = getActiveHeroEvents(cleanT);
    const activeCutIndex = scheduledCuts.reduce((acc, c, idx) => (c.visualTime <= cleanT ? idx : acc), -1);
    const activeUiPops = scheduledUiPops.filter((u) => cleanT >= u.visualTime && cleanT <= u.visualTime + 0.18);

    return {
      t: cleanT,
      frame,
      fps,
      activeCutIndex,
      activeHeroEventIds: activeHeroEvents.map((e) => e.id),
      eventDensityViolation: activeHeroEvents.length > maxEvents,
      activeUiPops,
    };
  }

  /**
   * Pure deterministic seek: overwrites time from scratch with zero delta accumulation.
   */
  function seek(t) {
    currentTime = round6(Math.max(0, t));
    const state = getStateAt(currentTime);
    for (const fn of seekSubscribers) {
      fn(currentTime, state);
    }
    return state;
  }

  function seekFrame(frame) {
    if (!Number.isInteger(frame) || frame < 0) {
      throw new Error(`seekFrame requires a non-negative integer frame, got ${frame}`);
    }
    return seek(frame / fps);
  }

  const masterApi = {
    fps,
    seek,
    seekFrame,
    getStateAt,
    getCurrentTime: () => currentTime,
    subscribe,
    scheduleFromAudio,
    registerVisualEvent,
    getScheduledCuts: () => [...scheduledCuts],
    getScheduledUiPops: () => [...scheduledUiPops],
  };

  if (globalTarget && typeof globalTarget === 'object') {
    globalTarget.master = masterApi;
  }

  return masterApi;
}
