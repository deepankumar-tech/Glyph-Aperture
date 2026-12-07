(() => {
  "use strict";

  /** Logical 16:9 single-screen camera resolution. */
  const LOGICAL_WIDTH = 1280;
  const LOGICAL_HEIGHT = 720;
  const TIDE_SYNC_LEVEL = 0.72;
  const ENVIRONMENT_MIN_SUNLIGHT = 0.62;
  const ENVIRONMENT_MIN_VISIBILITY = 0.42;
  const SILHOUETTE_MIN_SHARPNESS = 80;
  const SILHOUETTE_RADIUS_TOLERANCE = 4;
  const SILHOUETTE_CENTER_TOLERANCE = 8;
  const WIND_TRIM_TOLERANCE = 1;

  /** Extra horizontal/vertical buffer margin so parallax shifts never expose edges. */
  const PARALLAX_OVERSCAN = 64;

  /** Canonical game states established in Phase 1. */
  const GameState = Object.freeze({
    MENU: "MENU",
    PLAYING: "PLAYING",
    PAUSED: "PAUSED",
    VICTORY: "VICTORY",
    GAME_OVER: "GAME-OVER",
  });

  /** Playable temple terrace boundaries below the distant desert vista. */
  const COURT_BOUNDS = Object.freeze({
    left: 88,
    top: 204,
    right: LOGICAL_WIDTH - 88,
    bottom: LOGICAL_HEIGHT - 44,
    width: LOGICAL_WIDTH - 176,
    height: LOGICAL_HEIGHT - 248,
    centerX: LOGICAL_WIDTH / 2,
    centerY: 438,
  });

  /** Deterministic PRNG (Mulberry32) for consistent stone weathering and dunes. */
  function createRng(seed) {
    let t = seed >>> 0;
    return () => {
      t += 0x6d2b79f5;
      let r = Math.imul(t ^ (t >>> 15), 1 | t);
      r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function lerpRgb(c1, c2, t) {
    return [
      Math.round(lerp(c1[0], c2[0], t)),
      Math.round(lerp(c1[1], c2[1], t)),
      Math.round(lerp(c1[2], c2[2], t)),
    ];
  }

  function rgbStr(rgb, alpha = 1) {
    return alpha >= 1
      ? `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`
      : `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
  }

  function formatTime(seconds) {
    const whole = Math.max(0, Math.floor(seconds));
    const mins = Math.floor(whole / 60);
    const secs = whole % 60;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }

  function drawRoundedRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }

  /** Creates an offscreen canvas with optional parallax overscan dimensions. */
  function createLayerCanvas(width, height) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }

  /** Axis-Aligned Bounding Box collider for walls, platforms, stairs, obelisks, and water canals. */
  class AABBCollider {
    constructor({ id, kind, x, y, w, h, label = "", meta = {} }) {
      this.shape = "aabb";
      this.id = id;
      this.kind = kind;
      this.x = x;
      this.y = y;
      this.w = w;
      this.h = h;
      this.label = label || id;
      this.meta = meta;
    }

    get left() {
      return this.x;
    }

    get right() {
      return this.x + this.w;
    }

    get top() {
      return this.y;
    }

    get bottom() {
      return this.y + this.h;
    }

    get cx() {
      return this.x + this.w / 2;
    }

    get cy() {
      return this.y + this.h / 2;
    }
  }

  /** Circular collider for braziers, oasis water pools, and glyph interaction zones. */
  class CircleCollider {
    constructor({ id, kind, x, y, radius, label = "", meta = {} }) {
      this.shape = "circle";
      this.id = id;
      this.kind = kind;
      this.x = x;
      this.y = y;
      this.radius = radius;
      this.label = label || id;
      this.meta = meta;
    }
  }

  function testCircleVsAABB(cx, cy, radius, box) {
    const closestX = clamp(cx, box.left, box.right);
    const closestY = clamp(cy, box.top, box.bottom);
    const dx = cx - closestX;
    const dy = cy - closestY;
    return dx * dx + dy * dy <= radius * radius;
  }

  function testCircleVsCircle(ax, ay, ar, bx, by, br) {
    const dx = ax - bx;
    const dy = ay - by;
    const rSum = ar + br;
    return dx * dx + dy * dy <= rSum * rSum;
  }

  function resolveCircleVsAABB(cx, cy, radius, box) {
    const closestX = clamp(cx, box.left, box.right);
    const closestY = clamp(cy, box.top, box.bottom);
    const dx = cx - closestX;
    const dy = cy - closestY;
    const distSq = dx * dx + dy * dy;

    if (distSq >= radius * radius) {
      return null;
    }

    const dist = Math.sqrt(distSq);
    if (dist > 0.0001) {
      const nx = dx / dist;
      const ny = dy / dist;
      const penetration = radius - dist;
      return {
        x: cx + nx * penetration,
        y: cy + ny * penetration,
        nx,
        ny,
        penetration,
      };
    }

    // Circle center is inside the AABB: push out along nearest edge
    const penLeft = cx - box.left;
    const penRight = box.right - cx;
    const penTop = cy - box.top;
    const penBottom = box.bottom - cy;
    const minPen = Math.min(penLeft, penRight, penTop, penBottom);

    if (minPen === penLeft) {
      return { x: box.left - radius, y: cy, nx: -1, ny: 0, penetration: penLeft + radius };
    }
    if (minPen === penRight) {
      return { x: box.right + radius, y: cy, nx: 1, ny: 0, penetration: penRight + radius };
    }
    if (minPen === penTop) {
      return { x: cx, y: box.top - radius, nx: 0, ny: -1, penetration: penTop + radius };
    }
    return { x: cx, y: box.bottom + radius, nx: 0, ny: 1, penetration: penBottom + radius };
  }

  function resolveCircleVsCircle(ax, ay, ar, bx, by, br) {
    const dx = ax - bx;
    const dy = ay - by;
    const minDist = ar + br;
    const distSq = dx * dx + dy * dy;

    if (distSq >= minDist * minDist) {
      return null;
    }

    const dist = Math.sqrt(distSq);
    const nx = dist > 0.0001 ? dx / dist : 0;
    const ny = dist > 0.0001 ? dy / dist : 1;
    const penetration = minDist - dist;
    return {
      x: ax + nx * penetration,
      y: ay + ny * penetration,
      nx,
      ny,
      penetration,
    };
  }

  /** Procedural Web Audio synthesizer for ancient-stone SFX, music, wind & water ambience. */
  class SoundController {
    constructor(settings) {
      this.settings = settings;
      this.ctx = null;
      this.lastIrisTick = 0;
      this.ambience = null;
      this.music = null;
      this.nextMusicNoteTime = 0;
    }

    ensureContext(allowWithoutSoundFlag = false) {
      if ((!allowWithoutSoundFlag && !this.settings.soundEnabled) || this.settings.volume <= 0) {
        return null;
      }
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) {
          return null;
        }
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }

    createNoiseBuffer(ctx, seconds = 2) {
      const length = Math.floor(ctx.sampleRate * seconds);
      const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      let lastOut = 0;
      for (let i = 0; i < length; i += 1) {
        const white = Math.random() * 2 - 1;
        lastOut = (lastOut + 0.04 * white) / 1.04;
        data[i] = lastOut * 2.4;
      }
      return buffer;
    }

    ensureAmbienceGraph() {
      const ctx = this.ctx;
      if (!ctx || this.ambience) {
        return;
      }
      const noiseBuffer = this.createNoiseBuffer(ctx, 3);

      // Wind: bandpass-filtered noise modulated by wind intensity and gusts
      const windSource = ctx.createBufferSource();
      windSource.buffer = noiseBuffer;
      windSource.loop = true;
      const windFilter = ctx.createBiquadFilter();
      windFilter.type = "bandpass";
      windFilter.frequency.value = 340;
      windFilter.Q.value = 1.6;
      const windGain = ctx.createGain();
      windGain.gain.value = 0;
      windSource.connect(windFilter);
      windFilter.connect(windGain);
      windGain.connect(ctx.destination);
      windSource.start();

      // Water: lowpass-filtered noise modulated by tide level
      const waterSource = ctx.createBufferSource();
      waterSource.buffer = noiseBuffer;
      waterSource.loop = true;
      const waterFilter = ctx.createBiquadFilter();
      waterFilter.type = "lowpass";
      waterFilter.frequency.value = 620;
      const waterGain = ctx.createGain();
      waterGain.gain.value = 0;
      waterSource.connect(waterFilter);
      waterFilter.connect(waterGain);
      waterGain.connect(ctx.destination);
      waterSource.start();

      this.ambience = { windFilter, windGain, waterFilter, waterGain };

      // Optional background music: warm desert sanctum drone (D3 + A3)
      const droneFilter = ctx.createBiquadFilter();
      droneFilter.type = "lowpass";
      droneFilter.frequency.value = 460;
      const droneGain = ctx.createGain();
      droneGain.gain.value = 0;

      const osc1 = ctx.createOscillator();
      osc1.type = "triangle";
      osc1.frequency.value = 146.83; // D3
      const osc2 = ctx.createOscillator();
      osc2.type = "sine";
      osc2.frequency.value = 220; // A3

      osc1.connect(droneFilter);
      osc2.connect(droneFilter);
      droneFilter.connect(droneGain);
      droneGain.connect(ctx.destination);
      osc1.start();
      osc2.start();

      this.music = { droneGain, droneFilter };
      this.nextMusicNoteTime = ctx.currentTime + 1.5;
    }

    updateAmbience({ windIntensity = 0.3, gustFactor = 0, tideLevel = 0.2, active = false } = {}) {
      if (!this.ctx) {
        return;
      }
      this.ensureAmbienceGraph();
      if (!this.ambience || !this.music) {
        return;
      }

      const now = this.ctx.currentTime;
      const master = this.settings.soundEnabled ? clamp(this.settings.volume, 0, 1) : 0;
      const canPlayAmb = active && this.settings.ambienceEnabled && master > 0;
      const canPlayMusic = active && this.settings.musicEnabled && master > 0;

      const windTarget = canPlayAmb ? (0.015 + windIntensity * 0.055 + gustFactor * 0.065) * master : 0;
      const windFreq = 260 + windIntensity * 280 + gustFactor * 340;
      this.ambience.windGain.gain.setTargetAtTime(windTarget, now, 0.18);
      this.ambience.windFilter.frequency.setTargetAtTime(windFreq, now, 0.2);

      const wavePulse = 0.78 + 0.22 * Math.sin(now * 1.1);
      const waterTarget = canPlayAmb ? (0.012 + tideLevel * 0.055) * wavePulse * master : 0;
      this.ambience.waterGain.gain.setTargetAtTime(waterTarget, now, 0.22);
      this.ambience.waterFilter.frequency.setTargetAtTime(480 + tideLevel * 380, now, 0.25);

      const droneTarget = canPlayMusic ? 0.032 * master : 0;
      this.music.droneGain.gain.setTargetAtTime(droneTarget, now, 0.45);

      if (canPlayMusic && now >= this.nextMusicNoteTime) {
        const scale = [293.66, 349.23, 392.0, 440.0, 523.25, 587.33];
        const note = scale[Math.floor(Math.random() * scale.length)];
        this.playTone({ freq: note, endFreq: note, duration: 1.6, type: "sine", gain: 0.045 });
        this.nextMusicNoteTime = now + 2.6 + Math.random() * 2.8;
      }
    }

    playTone({ freq = 440, endFreq = null, duration = 0.12, type = "sine", gain = 0.16, delay = 0 } = {}) {
      const ctx = this.ensureContext();
      if (!ctx) {
        return;
      }
      const now = ctx.currentTime + delay;
      const masterGain = clamp(this.settings.volume, 0, 1);
      const peak = Math.max(0.0001, gain * masterGain);

      const osc = ctx.createOscillator();
      const amp = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (endFreq !== null && endFreq > 0) {
        osc.frequency.exponentialRampToValueAtTime(endFreq, now + duration);
      }

      amp.gain.setValueAtTime(0.0001, now);
      amp.gain.linearRampToValueAtTime(peak, now + 0.012);
      amp.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      osc.connect(amp);
      amp.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    }

    playDialClick() {
      this.playTone({ freq: 155, endFreq: 84, duration: 0.09, type: "triangle", gain: 0.22 });
      this.playTone({ freq: 92, endFreq: 68, duration: 0.11, type: "sine", gain: 0.12, delay: 0.02 });
    }

    playObeliskActivate() {
      this.playTone({ freq: 293.66, duration: 0.25, type: "triangle", gain: 0.14, delay: 0 });
      this.playTone({ freq: 440.0, duration: 0.28, type: "sine", gain: 0.15, delay: 0.06 });
    }

    playIrisTick() {
      const now = performance.now();
      if (now - this.lastIrisTick < 70) {
        return;
      }
      this.lastIrisTick = now;
      this.playTone({ freq: 440, endFreq: 370, duration: 0.04, type: "sine", gain: 0.09 });
    }

    playFragmentPickup() {
      this.playTone({ freq: 587.33, endFreq: 880, duration: 0.16, type: "sine", gain: 0.18 });
    }

    playGlyphChime(stepIndex = 0) {
      const notes = [392, 440, 523.25, 659.25];
      const base = notes[clamp(stepIndex, 0, notes.length - 1)];
      this.playTone({ freq: base, endFreq: base * 1.25, duration: 0.2, type: "sine", gain: 0.2 });
    }

    playGlyphError() {
      this.playTone({ freq: 185, endFreq: 115, duration: 0.22, type: "sawtooth", gain: 0.14 });
    }

    playCaptureSuccess() {
      this.playTone({ freq: 440, duration: 0.22, type: "triangle", gain: 0.16, delay: 0 });
      this.playTone({ freq: 554.37, duration: 0.24, type: "triangle", gain: 0.15, delay: 0.06 });
      this.playTone({ freq: 659.25, duration: 0.3, type: "triangle", gain: 0.16, delay: 0.12 });
    }

    playStateCue(state) {
      if (state === GameState.PAUSED) {
        this.playTone({ freq: 330, endFreq: 247, duration: 0.14, type: "sine", gain: 0.12 });
      } else if (state === GameState.VICTORY) {
        this.playTone({ freq: 523.25, duration: 0.2, type: "triangle", gain: 0.16, delay: 0 });
        this.playTone({ freq: 659.25, duration: 0.22, type: "triangle", gain: 0.16, delay: 0.09 });
        this.playTone({ freq: 783.99, duration: 0.36, type: "triangle", gain: 0.18, delay: 0.18 });
      } else if (state === GameState.GAME_OVER) {
        this.playTone({ freq: 247, endFreq: 165, duration: 0.32, type: "triangle", gain: 0.16 });
      }
    }
  }

  /**
   * Single-screen 2D canvas engine for Glyph Aperture Control.
   * Phase 2 renders a multi-layered sandstone temple overlooking distant desert
   * dunes with ancient obelisks, stone platforms, carved glyphs, parallax depth,
   * and volumetric atmospheric lighting.
   */
  class GlyphApertureGame {
    constructor() {
      this.shell = document.getElementById("game-shell");
      this.stageFrame = document.getElementById("stage-frame");
      this.canvas = document.getElementById("game-canvas");
      this.ctx = this.canvas.getContext("2d", { alpha: false });

      this.ui = {
        hud: document.getElementById("hud"),
        hudBadge: document.getElementById("hud-state-badge"),
        hudSharpness: document.getElementById("hud-sharpness"),
        hudWind: document.getElementById("hud-wind"),
        hudTide: document.getElementById("hud-tide"),
        hudEnvironment: document.getElementById("hud-environment"),
        hudTimer: document.getElementById("hud-timer"),
        hudSunlight: document.getElementById("hud-sunlight"),
        hudSunBar: document.getElementById("hud-sun-bar"),
        hudNode1: document.getElementById("hud-node1"),
        hudNode2: document.getElementById("hud-node2"),
        hudGlyphProgress: document.getElementById("hud-glyph-progress"),
        btnSoundHud: document.getElementById("btn-sound-hud"),
        btnSettingsHud: document.getElementById("btn-settings-hud"),
        btnRestartHud: document.getElementById("btn-restart-hud"),
        btnPauseHud: document.getElementById("btn-pause-hud"),
        settingsOverlay: document.getElementById("overlay-settings"),
        settingSound: document.getElementById("setting-sound"),
        settingMusic: document.getElementById("setting-music"),
        settingAmbience: document.getElementById("setting-ambience"),
        settingVolume: document.getElementById("setting-volume"),
        settingVolumeLabel: document.getElementById("setting-volume-label"),
        settingParallax: document.getElementById("setting-parallax"),
        settingReducedParticles: document.getElementById("setting-reduced-particles"),
        settingColliders: document.getElementById("setting-colliders"),
        phaseControls: document.getElementById("phase-controls"),
        glyphHud: document.getElementById("glyph-puzzle-hud"),
        challengeHud: document.getElementById("silhouette-challenge-hud"),
        challengeProgress: document.getElementById("challenge-progress"),
        challengeSteps: Array.from(document.querySelectorAll(".challenge-step")),
        challengeStatus: document.getElementById("challenge-status"),
        challengeScore: document.getElementById("challenge-score"),
        victoryAlignmentScore: document.getElementById("victory-alignment-score"),
        glyphHudStatus: document.getElementById("glyph-hud-status"),
        glyphButtons: Array.from(document.querySelectorAll(".glyph-slot-btn")),
        glyphSeqSteps: Array.from(document.querySelectorAll(".seq-step")),
        contextBanner: document.getElementById("context-banner"),
        contextBadge: document.getElementById("context-badge"),
        contextText: document.getElementById("context-text"),
        lastLightBanner: document.getElementById("last-light-banner"),
        lastLightTimer: document.getElementById("last-light-timer"),
        lastLightReqs: Array.from(document.querySelectorAll(".last-light-req")),
        victoryTime: document.getElementById("victory-time"),
        gameoverTime: document.getElementById("gameover-time"),
        overlays: {
          [GameState.MENU]: document.getElementById("overlay-menu"),
          [GameState.PAUSED]: document.getElementById("overlay-paused"),
          [GameState.VICTORY]: document.getElementById("overlay-victory"),
          [GameState.GAME_OVER]: document.getElementById("overlay-gameover"),
        },
      };

      this.state = GameState.MENU;
      this.lastTimestamp = 0;
      this.rafId = null;
      this.scaleX = 1;
      this.scaleY = 1;

      this.ambientClock = 0;
      this.elapsedPlayTime = 0;
      this.stateFlash = 0;
      this.settings = this.loadSettings();
      this.sound = new SoundController(this.settings);
      this.settingsOpen = false;
      this.wasPlayingBeforeSettings = false;

      // Single-screen camera subtle parallax state (normalized -1..1)
      this.pointerTarget = { x: 0, y: 0, active: false };
      this.parallax = { x: 0, y: 0 };

      this.apertureRings = [
        { radius: 102, angle: 0, speed: 0.14, segments: 12 },
        { radius: 76, angle: 0.4, speed: -0.22, segments: 8 },
        { radius: 50, angle: 0.9, speed: 0.34, segments: 6 },
      ];

      this.stonePlatforms = this.createStonePlatforms();
      this.obelisks = this.createObelisks();
      this.interactiveObelisks = this.createInteractiveObelisks();
      this.braziers = this.createBraziers();
      this.waterBasins = this.createWaterBasins();
      this.carvedFloorGlyphs = this.createCarvedFloorGlyphs();
      this.tide = this.createTideState();
      this.environment = this.createEnvironmentalState();
      this.environmentHazards = this.createEnvironmentalHazards();
      this.dustMotes = this.createDustMotes(64);
      this.windRibbons = this.createWindRibbons(6);

      // Phase 3, 4, 7: Player, collision world, light network, and debug view
      this.keysDown = new Set();
      this.player = this.createPlayer();
      this.interactPulses = [];
      this.nearestInteractable = null;
      this.colliders = this.buildCollisionWorld();
      this.activeCollisions = [];
      this.overlappingZones = new Set();
      this.debugColliders = false;
      this.lightNetwork = this.createLightNetworkState();
      this.sunlight = this.createSunlightState();
      this.silhouette = this.createSilhouetteState();
      this.silhouetteChallenge = this.createSilhouetteChallengeState();
      this.lastLight = this.createLastLightState();
      this.glyphPuzzle = this.createGlyphPuzzleState();
      this.desertWind = this.createDesertWindState();
      this.sandPool = this.createSandPool(360);
      this.erosion = this.createErosionState();

      // Offscreen cached background & static masonry buffers
      this.bgLayers = this.buildParallaxBackgroundLayers();
      this.staticTempleCanvas = createLayerCanvas(LOGICAL_WIDTH, LOGICAL_HEIGHT);
      this.buildStaticTempleCourt();

      this.bindEvents();
      this.applySettingsToUi();
      this.resizeCanvas();
      this.initGame(GameState.MENU);
      this.startLoop();
    }

    /** Defines multi-tiered sandstone platforms around the temple terrace. */
    createStonePlatforms() {
      return [
        // North overlook dais connecting parapet stairs to the court
        {
          id: "north-dais",
          x: 470,
          y: 208,
          w: 340,
          h: 64,
          elevation: 12,
          steps: "south",
          glyphs: ["sun", "chevron", "sun"],
        },
        // West elevated stepped stone platform
        {
          id: "west-tier-1",
          x: 120,
          y: 308,
          w: 196,
          h: 256,
          elevation: 10,
          steps: "east",
          glyphs: ["triad", "wave", "diamond"],
        },
        {
          id: "west-tier-2",
          x: 138,
          y: 356,
          w: 112,
          h: 160,
          elevation: 8,
          steps: null,
          glyphs: ["eye"],
        },
        // East elevated stepped stone platform
        {
          id: "east-tier-1",
          x: 964,
          y: 308,
          w: 196,
          h: 256,
          elevation: 10,
          steps: "west",
          glyphs: ["diamond", "wave", "triad"],
        },
        {
          id: "east-tier-2",
          x: 1030,
          y: 356,
          w: 112,
          h: 160,
          elevation: 8,
          steps: null,
          glyphs: ["eye"],
        },
        // South threshold stone plinth
        {
          id: "south-plinth",
          x: 495,
          y: 604,
          w: 290,
          h: 52,
          elevation: 8,
          steps: "north",
          glyphs: ["chevron", "diamond", "chevron"],
        },
      ];
    }

    /** Creates the four towering tapered ancient sandstone obelisks with phase + pulse state. */
    createObelisks() {
      return [
        {
          id: "NW-OBELISK",
          x: 346,
          y: 266,
          baseW: 54,
          topW: 32,
          height: 146,
          glyphs: ["sun", "triad", "chevron"],
          phase: 0.0,
          pulseBoost: 0,
        },
        {
          id: "NE-OBELISK",
          x: 934,
          y: 266,
          baseW: 54,
          topW: 32,
          height: 146,
          glyphs: ["sun", "diamond", "chevron"],
          phase: 1.4,
          pulseBoost: 0,
        },
        {
          id: "SW-OBELISK",
          x: 346,
          y: 622,
          baseW: 58,
          topW: 34,
          height: 152,
          glyphs: ["diamond", "wave", "triad"],
          phase: 2.8,
          pulseBoost: 0,
        },
        {
          id: "SE-OBELISK",
          x: 934,
          y: 622,
          baseW: 58,
          topW: 34,
          height: 152,
          glyphs: ["triad", "wave", "diamond"],
          phase: 4.2,
          pulseBoost: 0,
        },
      ];
    }

    /** Creates Node 1 (Receiver) and Node 2 (Redirector) interactive obelisks with independent rotation & focus. */
    createInteractiveObelisks() {
      return [
        {
          id: "WEST-OBELISK",
          nodeIndex: 1,
          role: "RECEIVER",
          name: "Node 1 · West Solar Obelisk",
          x: 194,
          y: 454,
          baseW: 66,
          topW: 38,
          height: 176,
          glyphType: "sun",
          interactionRadius: 136,
          rotation: 0,
          displayRotation: 0,
          targetRotation: 90,
          focus: 0.25,
          displayFocus: 0.25,
          focusPercent: 25,
          requiredFocus: 0.75,
          apertureOpen: 0.25,
          displayOpen: 0.25,
          openingPercent: 25,
          irisRotation: 0,
          displayIrisRotation: 0,
          receivingLight: true,
          state: "TUNING",
          activated: false,
          phase: 1.5,
          pulseBoost: 0,
        },
        {
          id: "EAST-OBELISK",
          nodeIndex: 2,
          role: "REDIRECTOR",
          name: "Node 2 · East Lunar Obelisk",
          x: 1086,
          y: 454,
          baseW: 66,
          topW: 38,
          height: 176,
          glyphType: "diamond",
          interactionRadius: 136,
          rotation: 0,
          displayRotation: 0,
          targetRotation: 270,
          focus: 0.25,
          displayFocus: 0.25,
          focusPercent: 25,
          requiredFocus: 0.75,
          apertureOpen: 0.25,
          displayOpen: 0.25,
          openingPercent: 25,
          irisRotation: 0,
          displayIrisRotation: 0,
          receivingLight: false,
          state: "DORMANT",
          activated: false,
          phase: 3.4,
          pulseBoost: 0,
        },
      ];
    }

    /** Creates Phase 8 Dynamic Sunlight state (90s countdown from golden daylight to sunset). */
    createSunlightState() {
      return {
        duration: 90,
        remaining: 90,
        progress: 0,
        x: 320,
        y: 44,
        brightness: 1.0,
        skyTop: [74, 100, 132],
        skyMid: [184, 132, 74],
        skyHorizon: [246, 214, 140],
        sunCore: [255, 250, 218],
        sunHalo: [255, 216, 118],
        rayColor: [255, 232, 162],
      };
    }

    /** Creates Phase 11 Desert Wind Simulation state with periodic shifts and gusts. */
    createDesertWindState() {
      return {
        angle: 0.12,
        targetAngle: 0.12,
        dirX: Math.cos(0.12),
        dirY: Math.sin(0.12),
        intensity: 0.35,
        targetIntensity: 0.35,
        effectiveIntensity: 0.35,
        shiftIndex: 0,
        shiftTimer: 8.5,
        gustTimer: 14,
        gustElapsed: 4.5,
        gustDuration: 4.5,
        gustFactor: 0,
        activeCount: 0,
      };
    }

    /** Pre-allocates a fixed-size pool of 360 lightweight sand particles (zero GC churn). */
    createSandPool(capacity = 360) {
      const particles = new Array(capacity);
      for (let i = 0; i < capacity; i += 1) {
        particles[i] = {
          active: false,
          x: 0,
          y: 0,
          vx: 0,
          vy: 0,
          speed: 0,
          size: 1.5,
          alpha: 0.3,
          life: 0,
          maxLife: 3,
          depth: 0.5,
          streak: 1,
        };
      }
      return { particles, capacity, cursor: 0 };
    }

    /** Prepares fixed surface grains, temporary glyph drifts, and deterministic wear marks. */
    createErosionState() {
      const surfaceZones = [
        ...this.stonePlatforms
          .filter((platform) => platform.glyphs && platform.glyphs.length > 0)
          .map((platform) => ({
            left: platform.x + 8,
            right: platform.x + platform.w - 8,
            top: platform.y + 8,
            bottom: platform.y + platform.h - 8,
          })),
        { x: COURT_BOUNDS.centerX, y: COURT_BOUNDS.centerY, innerRadius: 98, outerRadius: 120 },
      ];
      const rng = createRng(12011);
      const grains = new Array(40);
      for (let i = 0; i < grains.length; i += 1) {
        const zoneIndex = i % surfaceZones.length;
        const zone = surfaceZones[zoneIndex];
        const grain = {
          zoneIndex,
          x: 0,
          y: 0,
          size: 0.7 + rng() * 1.1,
          phase: rng() * Math.PI * 2,
        };
        if (zone.innerRadius) {
          const angle = rng() * Math.PI * 2;
          const radius = zone.innerRadius + rng() * (zone.outerRadius - zone.innerRadius);
          grain.x = zone.x + Math.cos(angle) * radius;
          grain.y = zone.y + Math.sin(angle) * radius;
        } else {
          grain.x = zone.left + rng() * (zone.right - zone.left);
          grain.y = zone.top + rng() * (zone.bottom - zone.top);
        }
        grains[i] = grain;
      }

      const glyphDrifts = this.carvedFloorGlyphs.map((glyph, index) => ({
        x: glyph.x,
        y: glyph.y,
        phase: index * 0.83,
        amount: 0,
      }));
      for (const stone of this.stonePlatforms) {
        if (!stone.glyphs || stone.glyphs.length === 0) {
          continue;
        }
        const isWide = stone.w >= stone.h;
        stone.glyphs.forEach((_, index) => {
          const t = (index + 1) / (stone.glyphs.length + 1);
          glyphDrifts.push({
            x: isWide ? stone.x + stone.w * t : stone.x + stone.w - 22,
            y: isWide ? stone.y + stone.h - 18 : stone.y + stone.h * t,
            phase: glyphDrifts.length * 0.83,
            amount: 0,
          });
        });
      }

      const wearZones = surfaceZones.slice(0, -1);
      const wearMarks = new Array(30);
      for (let i = 0; i < wearMarks.length; i += 1) {
        const zone = wearZones[i % wearZones.length];
        wearMarks[i] = {
          x: zone.left + rng() * (zone.right - zone.left),
          y: zone.top + rng() * (zone.bottom - zone.top),
          length: 4 + rng() * 11,
          angle: rng() * Math.PI * 2,
          threshold: 0.015 + rng() * 0.42,
        };
      }

      return {
        surfaceZones,
        grains,
        glyphDrifts,
        wearMarks,
        wear: 0,
        projectionCover: 0,
      };
    }

    /** Creates Phase 10 collectible glyph fragments and sequence validation state. */
    createGlyphPuzzleState() {
      return {
        targetSequence: ["sun", "triad", "diamond", "eye"],
        activatedSequence: [],
        solved: false,
        errorFlash: 0,
        victoryDelay: 0,
        fragments: [
          { id: "FRAG-SUN", type: "sun", name: "Solar", x: 640, y: 242, collected: false, phase: 0.0 },
          { id: "FRAG-TRIAD", type: "triad", name: "Triad", x: 420, y: 344, collected: false, phase: 1.4 },
          { id: "FRAG-DIAMOND", type: "diamond", name: "Prism", x: 860, y: 344, collected: false, phase: 2.8 },
          { id: "FRAG-EYE", type: "eye", name: "Eye", x: 640, y: 630, collected: false, phase: 4.2 },
        ],
      };
    }

    /** Creates Phase 9 Shadow & Silhouette projection state for the central sandstone screen. */
    createSilhouetteState() {
      return {
        targetRadius: 56,
        projectedRadius: 12,
        offsetX: 10,
        offsetY: 8,
        sharpness: 0,
        sharpnessPercent: 0,
        penumbraWidth: 18,
        captureFlash: 0,
      };
    }

    /** Creates the ordered Phase 16 silhouette challenge and capture-score state. */
    createSilhouetteChallengeState() {
      return {
        stageIndex: 0,
        completed: false,
        windTrim: 0,
        windTrimTarget: 0,
        windTrimTouched: false,
        captureScore: null,
        feedback: "Activate the West obelisk with SPACE.",
        feedbackTimer: 0,
      };
    }

    /** Creates the Two-Node Sunlight Network state linking Sun -> Node 1 -> Node 2 -> Central Screen. */
    createLightNetworkState() {
      return {
        sunOrigin: { x: 108, y: 78 },
        node1Aligned: false,
        node2Aligned: false,
        node1Configured: false,
        node2Configured: false,
        tideSynchronized: false,
        environmentReady: false,
        requiredTide: "FLOOD",
        requiredTideLevel: TIDE_SYNC_LEVEL,
        relayActive: false,
        projectionActive: false,
        chargeProgress: 0,
      };
    }

    /** Creates the controllable Sanctum Adept player state. */
    createPlayer() {
      return {
        x: COURT_BOUNDS.centerX,
        y: 576,
        z: 0,
        groundZ: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        radius: 15,
        facingX: 0,
        facingY: -1,
        facingDir: 1,
        animState: "idle",
        animTime: 0,
        walkCycle: 0,
        interactTimer: 0,
        interactDuration: 0.55,
        landSquash: 0,
        stepDustTimer: 0,
        particles: [],
      };
    }

    /** Creates four pedestal braziers along the temple corners. */
    createBraziers() {
      return [
        { x: 132, y: 244, phase: 0.3 },
        { x: 1148, y: 244, phase: 1.7 },
        { x: 132, y: 636, phase: 3.1 },
        { x: 1148, y: 636, phase: 4.8 },
      ];
    }

    /** Defines sunken sacred reflection basins (rectangular canals + circular oasis pools). */
    createWaterBasins() {
      return [
        { id: "NW-WATER", shape: "aabb", x: 176, y: 218, w: 116, h: 56, phase: 0.2 },
        { id: "NE-WATER", shape: "aabb", x: 988, y: 218, w: 116, h: 56, phase: 1.6 },
        { id: "SW-WATER", shape: "circle", x: 222, y: 618, radius: 36, phase: 2.9 },
        { id: "SE-WATER", shape: "circle", x: 1058, y: 618, radius: 36, phase: 4.1 },
      ];
    }

    /** Creates the alternating tide, current, sluice channels, and fixed water-particle pool. */
    createTideState() {
      const particles = new Array(32);
      for (let i = 0; i < particles.length; i += 1) {
        particles[i] = {
          active: false,
          basinIndex: 0,
          x: 0,
          y: 0,
          life: 0,
          maxLife: 3,
          size: 1,
          phase: 0,
        };
      }
      const channelParticles = new Array(24);
      for (let i = 0; i < channelParticles.length; i += 1) {
        channelParticles[i] = {
          active: false,
          channelIndex: 0,
          progress: 0,
          speed: 0.24,
          size: 1,
          phase: 0,
        };
      }

      return {
        state: "EBB",
        timer: 18,
        phaseDuration: 18,
        level: 0.14,
        targetLevel: 0.14,
        currentDirection: "OUTBOUND",
        currentX: 0.8,
        currentY: 0.28,
        particles,
        particleCursor: 0,
        channelParticles,
        channelParticleCursor: 0,
        channels: [
          {
            id: "NORTHWEST SLUICE",
            points: [{ x: 292, y: 246 }, { x: 324, y: 250 }, { x: 352, y: 292 }, { x: 382, y: 329 }],
            gateX: 382,
            gateY: 329,
            glyph: "wave",
            phase: 0,
            charge: 0,
            active: false,
          },
          {
            id: "NORTHEAST SLUICE",
            points: [{ x: 988, y: 246 }, { x: 956, y: 250 }, { x: 928, y: 292 }, { x: 898, y: 329 }],
            gateX: 898,
            gateY: 329,
            glyph: "diamond",
            phase: 1.4,
            charge: 0,
            active: false,
          },
          {
            id: "SOUTHWEST SLUICE",
            points: [{ x: 256, y: 618 }, { x: 302, y: 604 }, { x: 346, y: 568 }, { x: 382, y: 542 }],
            gateX: 382,
            gateY: 542,
            glyph: "triad",
            phase: 2.8,
            charge: 0,
            active: false,
          },
          {
            id: "SOUTHEAST SLUICE",
            points: [{ x: 1024, y: 618 }, { x: 978, y: 604 }, { x: 934, y: 568 }, { x: 898, y: 542 }],
            gateX: 898,
            gateY: 542,
            glyph: "eye",
            phase: 4.2,
            charge: 0,
            active: false,
          },
        ],
      };
    }

    createEnvironmentalState() {
      return {
        visibility: 1,
        visibilityReady: true,
        sunlightReady: true,
        ready: false,
      };
    }

    createEnvironmentalHazards() {
      return [
        {
          id: "SAND ROLLER A",
          x: 0,
          y: 0,
          radius: 16,
          orbitX: 218,
          orbitY: 124,
          speed: 0.34,
          phase: 0,
          rotation: 0,
        },
        {
          id: "SAND ROLLER B",
          x: 0,
          y: 0,
          radius: 16,
          orbitX: 218,
          orbitY: 124,
          speed: 0.34,
          phase: Math.PI,
          rotation: 0,
        },
      ];
    }

    /** Builds all custom AABB and Circular collision objects for the temple court. */
    buildCollisionWorld() {
      const walls = [
        new AABBCollider({
          id: "WALL-NORTH",
          kind: "wall",
          x: 72,
          y: 174,
          w: 1136,
          h: 30,
          label: "NORTH PARAPET WALL",
        }),
        new AABBCollider({
          id: "WALL-SOUTH",
          kind: "wall",
          x: 72,
          y: COURT_BOUNDS.bottom,
          w: 1136,
          h: 44,
          label: "SOUTH WALL",
        }),
        new AABBCollider({
          id: "WALL-WEST",
          kind: "wall",
          x: 48,
          y: 196,
          w: 44,
          h: 492,
          label: "WEST WALL",
        }),
        new AABBCollider({
          id: "WALL-EAST",
          kind: "wall",
          x: COURT_BOUNDS.right - 4,
          y: 196,
          w: 44,
          h: 492,
          label: "EAST WALL",
        }),
      ];

      const platforms = this.stonePlatforms.map((p) => {
        const topZ = p.id === "west-tier-2" || p.id === "east-tier-2" ? 18 : p.elevation;
        return new AABBCollider({
          id: `PLAT-${p.id.toUpperCase()}`,
          kind: "platform",
          x: p.x,
          y: p.y,
          w: p.w,
          h: p.h,
          label: p.id.toUpperCase(),
          meta: { platformId: p.id, topZ },
        });
      });

      const stairs = [
        new AABBCollider({
          id: "STAIR-NORTH-DAIS",
          kind: "stair",
          x: 590,
          y: 264,
          w: 100,
          h: 34,
          label: "NORTH STAIRS",
          meta: { platformId: "north-dais" },
        }),
        new AABBCollider({
          id: "STAIR-WEST-TIER1",
          kind: "stair",
          x: 308,
          y: 394,
          w: 34,
          h: 84,
          label: "WEST STAIRS",
          meta: { platformId: "west-tier-1" },
        }),
        new AABBCollider({
          id: "STAIR-EAST-TIER1",
          kind: "stair",
          x: 938,
          y: 394,
          w: 34,
          h: 84,
          label: "EAST STAIRS",
          meta: { platformId: "east-tier-1" },
        }),
        new AABBCollider({
          id: "STAIR-SOUTH-PLINTH",
          kind: "stair",
          x: 594,
          y: 582,
          w: 92,
          h: 30,
          label: "SOUTH STAIRS",
          meta: { platformId: "south-plinth" },
        }),
      ];

      const obelisks = [
        ...this.obelisks.map(
          (ob) =>
            new AABBCollider({
              id: ob.id,
              kind: "obelisk",
              x: ob.x - ob.baseW / 2 - 4,
              y: ob.y - 15,
              w: ob.baseW + 8,
              h: 26,
              label: ob.id,
            })
        ),
        ...this.interactiveObelisks.map(
          (iob) =>
            new AABBCollider({
              id: iob.id,
              kind: "obelisk",
              x: iob.x - iob.baseW / 2 - 4,
              y: iob.y - 16,
              w: iob.baseW + 8,
              h: 28,
              label: iob.id,
            })
        ),
        ...this.braziers.map(
          (b, idx) =>
            new CircleCollider({
              id: `BRAZIER-${idx + 1}`,
              kind: "brazier",
              x: b.x,
              y: b.y,
              radius: 16,
              label: `BRAZIER-${idx + 1}`,
            })
        ),
      ];

      const water = this.waterBasins.map((wb) =>
        wb.shape === "aabb"
          ? new AABBCollider({
              id: wb.id,
              kind: "water",
              x: wb.x,
              y: wb.y,
              w: wb.w,
              h: wb.h,
              label: wb.id,
            })
          : new CircleCollider({
              id: wb.id,
              kind: "water",
              x: wb.x,
              y: wb.y,
              radius: wb.radius,
              label: wb.id,
            })
      );

      const interactions = [
        new CircleCollider({
          id: "ZONE-APERTURE-SEAL",
          kind: "interaction",
          x: COURT_BOUNDS.centerX,
          y: COURT_BOUNDS.centerY,
          radius: 128,
          label: "APERTURE SEAL",
          meta: { promptY: COURT_BOUNDS.centerY - 56, ref: null },
        }),
        ...this.obelisks.map(
          (ob) =>
            new CircleCollider({
              id: `ZONE-${ob.id}`,
              kind: "interaction",
              x: ob.x,
              y: ob.y,
              radius: 96,
              label: ob.id,
              meta: { promptY: ob.y - ob.height - 34, ref: ob },
            })
        ),
        ...this.interactiveObelisks.map(
          (iob) =>
            new CircleCollider({
              id: `ZONE-${iob.id}`,
              kind: "interaction",
              x: iob.x,
              y: iob.y,
              radius: iob.interactionRadius,
              label: iob.name,
              meta: {
                promptY: iob.y - iob.height - 46,
                ref: iob,
                isMechanism: true,
              },
            })
        ),
      ];

      const environmental = this.environmentHazards.map(
        (hazard) =>
          new CircleCollider({
            id: hazard.id,
            kind: "environment",
            x: hazard.x,
            y: hazard.y,
            radius: hazard.radius,
            label: hazard.id,
          })
      );

      return { walls, platforms, stairs, obelisks, water, environmental, interactions };
    }

    /** Creates recessed carved glyphs etched directly into the temple floor rings. */
    createCarvedFloorGlyphs() {
      const types = ["sun", "triad", "diamond", "chevron", "wave", "eye", "triad", "diamond"];
      const glyphs = [];
      for (let i = 0; i < 8; i += 1) {
        const angle = (i * Math.PI) / 4 + Math.PI / 8;
        glyphs.push({
          x: COURT_BOUNDS.centerX + Math.cos(angle) * 166,
          y: COURT_BOUNDS.centerY + Math.sin(angle) * 166,
          type: types[i],
          phase: i * 0.75,
        });
      }
      return glyphs;
    }

    /** Creates multi-depth floating sand and sunlit dust particles. */
    createDustMotes(count) {
      const rng = createRng(90210);
      const motes = [];
      for (let i = 0; i < count; i += 1) {
        const depth = 0.25 + rng() * 0.75;
        motes.push({
          x: rng() * LOGICAL_WIDTH,
          y: rng() * LOGICAL_HEIGHT,
          vx: (8 + rng() * 18) * (0.6 + depth * 0.6),
          vy: -2 + rng() * 4,
          size: 0.9 + depth * 2.1,
          alpha: 0.14 + depth * 0.36,
          depth,
          twinkle: rng() * Math.PI * 2,
        });
      }
      return motes;
    }

    /** Creates drifting horizon sand mist bands across distant dunes. */
    createWindRibbons(count) {
      const rng = createRng(7712);
      const ribbons = [];
      for (let i = 0; i < count; i += 1) {
        ribbons.push({
          x: rng() * LOGICAL_WIDTH,
          y: 118 + rng() * 76,
          w: 140 + rng() * 180,
          h: 6 + rng() * 10,
          speed: 18 + rng() * 22,
          alpha: 0.08 + rng() * 0.1,
        });
      }
      return ribbons;
    }

    /** Pre-renders layered distant desert dunes and temple horizon silhouettes. */
    buildParallaxBackgroundLayers() {
      const w = LOGICAL_WIDTH + PARALLAX_OVERSCAN * 2;
      const h = 290;

      // Layer 1: Far Misty Desert Dunes
      const farDunes = createLayerCanvas(w, h);
      this.paintDuneRidge(farDunes.getContext("2d"), w, h, {
        baseY: 146,
        amplitude: 28,
        freq: 0.0042,
        phase: 0.8,
        topColor: "#b56f3d",
        bottomColor: "#7e4827",
        crestColor: "rgba(255, 206, 134, 0.38)",
      });

      // Layer 2: Mid-Ground Dunes + Distant Ruined Temple Skyline & Silhouette Obelisks
      const midRuins = createLayerCanvas(w, h);
      const midCtx = midRuins.getContext("2d");
      this.paintDuneRidge(midCtx, w, h, {
        baseY: 170,
        amplitude: 22,
        freq: 0.0056,
        phase: 2.3,
        topColor: "#8f542c",
        bottomColor: "#583118",
        crestColor: "rgba(255, 192, 114, 0.3)",
      });
      this.paintDistantTempleRuins(midCtx, w);

      // Layer 3: Near Canyon Dune Ridge & Warm Sandstone Outcrops
      const nearDunes = createLayerCanvas(w, h);
      this.paintDuneRidge(nearDunes.getContext("2d"), w, h, {
        baseY: 192,
        amplitude: 14,
        freq: 0.0075,
        phase: 4.1,
        topColor: "#6d3e1e",
        bottomColor: "#381f0f",
        crestColor: "rgba(240, 174, 98, 0.25)",
      });

      return [
        { canvas: farDunes, shiftX: 14, shiftY: 5 },
        { canvas: midRuins, shiftX: 24, shiftY: 8 },
        { canvas: nearDunes, shiftX: 34, shiftY: 10 },
      ];
    }

    paintDuneRidge(ctx, w, h, opts) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let x = 0; x <= w; x += 12) {
        const y =
          opts.baseY +
          Math.sin(x * opts.freq + opts.phase) * opts.amplitude +
          Math.cos(x * opts.freq * 1.9 - opts.phase) * (opts.amplitude * 0.42);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(w, h);
      ctx.closePath();

      const grad = ctx.createLinearGradient(0, opts.baseY - opts.amplitude, 0, h);
      grad.addColorStop(0, opts.topColor);
      grad.addColorStop(1, opts.bottomColor);
      ctx.fillStyle = grad;
      ctx.fill();

      // Sun-kissed dune crest rim
      ctx.beginPath();
      for (let x = 0; x <= w; x += 12) {
        const y =
          opts.baseY +
          Math.sin(x * opts.freq + opts.phase) * opts.amplitude +
          Math.cos(x * opts.freq * 1.9 - opts.phase) * (opts.amplitude * 0.42);
        if (x === 0) {
          ctx.moveTo(x, y);
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.strokeStyle = opts.crestColor;
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.restore();
    }

    paintDistantTempleRuins(ctx, w) {
      ctx.save();
      // Distant weathered pylon temple silhouettes & horizon obelisks
      const structures = [
        { type: "obelisk", x: w * 0.14, y: 158, bw: 16, tw: 9, h: 74 },
        { type: "pylon", x: w * 0.24, y: 166, bw: 76, tw: 62, h: 52 },
        { type: "colonnade", x: w * 0.44, y: 168, count: 4, spacing: 26, h: 42 },
        { type: "obelisk", x: w * 0.69, y: 160, bw: 18, tw: 10, h: 82 },
        { type: "pylon", x: w * 0.83, y: 164, bw: 84, tw: 68, h: 56 },
      ];

      for (const s of structures) {
        ctx.fillStyle = "#4d2a15";
        ctx.strokeStyle = "rgba(246, 186, 110, 0.22)";
        ctx.lineWidth = 1;

        if (s.type === "obelisk") {
          ctx.beginPath();
          ctx.moveTo(s.x - s.bw / 2, s.y);
          ctx.lineTo(s.x - s.tw / 2, s.y - s.h + 14);
          ctx.lineTo(s.x, s.y - s.h);
          ctx.lineTo(s.x + s.tw / 2, s.y - s.h + 14);
          ctx.lineTo(s.x + s.bw / 2, s.y);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        } else if (s.type === "pylon") {
          ctx.beginPath();
          ctx.moveTo(s.x - s.bw / 2, s.y);
          ctx.lineTo(s.x - s.tw / 2, s.y - s.h);
          ctx.lineTo(s.x + s.tw / 2, s.y - s.h);
          ctx.lineTo(s.x + s.bw / 2, s.y);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        } else if (s.type === "colonnade") {
          for (let i = 0; i < s.count; i += 1) {
            const px = s.x + i * s.spacing;
            ctx.fillRect(px - 4, s.y - s.h, 8, s.h);
          }
          ctx.fillRect(s.x - 10, s.y - s.h - 6, (s.count - 1) * s.spacing + 20, 7);
        }
      }
      ctx.restore();
    }

    /** Pre-renders the foreground sandstone temple terrace, stone platforms, and masonry. */
    buildStaticTempleCourt() {
      const ctx = this.staticTempleCanvas.getContext("2d");
      const rng = createRng(4242);

      // Clear top sky band transparent so parallax layers show behind horizon parapet
      ctx.clearRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

      // Outer temple canyon foundation below horizon line (y >= 176)
      const terraceGrad = ctx.createLinearGradient(0, 176, 0, LOGICAL_HEIGHT);
      terraceGrad.addColorStop(0, "#684423");
      terraceGrad.addColorStop(0.18, "#472c16");
      terraceGrad.addColorStop(1, "#1c1008");
      ctx.fillStyle = terraceGrad;
      ctx.fillRect(0, 176, LOGICAL_WIDTH, LOGICAL_HEIGHT - 176);

      // North Horizon Overlook Parapet Wall & Broken Stone Balustrade
      this.drawHorizonParapet(ctx);

      // Stepped Temple Court Perimeter Frame
      const wallPad = 18;
      drawRoundedRect(
        ctx,
        COURT_BOUNDS.left - wallPad,
        COURT_BOUNDS.top - wallPad,
        COURT_BOUNDS.width + wallPad * 2,
        COURT_BOUNDS.height + wallPad * 2,
        14
      );
      const wallGrad = ctx.createLinearGradient(0, COURT_BOUNDS.top - wallPad, 0, COURT_BOUNDS.bottom + wallPad);
      wallGrad.addColorStop(0, "#a87b47");
      wallGrad.addColorStop(0.5, "#83592f");
      wallGrad.addColorStop(1, "#59391b");
      ctx.fillStyle = wallGrad;
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = "#2f1c0c";
      ctx.stroke();

      // Main Sunken Temple Flagstone Floor
      ctx.save();
      drawRoundedRect(
        ctx,
        COURT_BOUNDS.left,
        COURT_BOUNDS.top,
        COURT_BOUNDS.width,
        COURT_BOUNDS.height,
        10
      );
      ctx.clip();

      const floorBase = ctx.createRadialGradient(
        COURT_BOUNDS.centerX,
        COURT_BOUNDS.centerY,
        40,
        COURT_BOUNDS.centerX,
        COURT_BOUNDS.centerY,
        620
      );
      floorBase.addColorStop(0, "#dab178");
      floorBase.addColorStop(0.55, "#c09158");
      floorBase.addColorStop(1, "#946736");
      ctx.fillStyle = floorBase;
      ctx.fillRect(COURT_BOUNDS.left, COURT_BOUNDS.top, COURT_BOUNDS.width, COURT_BOUNDS.height);

      // Staggered weathered sandstone flagstones
      const tileW = 64;
      const tileH = 42;
      const sandPalette = ["#cfa36b", "#c3955c", "#d9b079", "#b7874e", "#ca9b61"];
      for (let row = 0; row * tileH < COURT_BOUNDS.height + tileH; row += 1) {
        const y = COURT_BOUNDS.top + row * tileH;
        const offsetX = (row % 2) * (tileW * 0.5);
        for (let col = -1; col * tileW < COURT_BOUNDS.width + tileW; col += 1) {
          const x = COURT_BOUNDS.left + col * tileW + offsetX;
          ctx.fillStyle = sandPalette[Math.floor(rng() * sandPalette.length)];
          ctx.globalAlpha = 0.34 + rng() * 0.25;
          ctx.fillRect(x + 1.5, y + 1.5, tileW - 3, tileH - 3);

          ctx.globalAlpha = 0.22;
          ctx.strokeStyle = "#f4dab0";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x + 2, y + tileH - 3);
          ctx.lineTo(x + 2, y + 2);
          ctx.lineTo(x + tileW - 3, y + 2);
          ctx.stroke();

          ctx.globalAlpha = 0.42;
          ctx.strokeStyle = "#5b3b1c";
          ctx.strokeRect(x + 0.5, y + 0.5, tileW - 1, tileH - 1);
        }
      }
      ctx.globalAlpha = 1;

      // Stone pitting, weathering cracks & desert sand grain
      for (let i = 0; i < 1500; i += 1) {
        const px = COURT_BOUNDS.left + rng() * COURT_BOUNDS.width;
        const py = COURT_BOUNDS.top + rng() * COURT_BOUNDS.height;
        const size = 1 + rng() * 1.8;
        ctx.fillStyle = rng() > 0.45 ? "rgba(74, 47, 22, 0.2)" : "rgba(252, 228, 186, 0.16)";
        ctx.fillRect(px, py, size, size);
      }

      // Wind-swept sand drifts pooling against stone corners
      for (const [cx, cy] of [
        [COURT_BOUNDS.left, COURT_BOUNDS.top],
        [COURT_BOUNDS.right, COURT_BOUNDS.top],
        [COURT_BOUNDS.left, COURT_BOUNDS.bottom],
        [COURT_BOUNDS.right, COURT_BOUNDS.bottom],
      ]) {
        const drift = ctx.createRadialGradient(cx, cy, 8, cx, cy, 165);
        drift.addColorStop(0, "rgba(236, 198, 138, 0.48)");
        drift.addColorStop(0.55, "rgba(216, 175, 114, 0.16)");
        drift.addColorStop(1, "rgba(216, 175, 114, 0)");
        ctx.fillStyle = drift;
        ctx.beginPath();
        ctx.arc(cx, cy, 165, 0, Math.PI * 2);
        ctx.fill();
      }

      // Concentric inlaid stone rings around the central aperture
      for (const r of [140, 194, 256]) {
        ctx.strokeStyle = "rgba(84, 52, 22, 0.56)";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(COURT_BOUNDS.centerX, COURT_BOUNDS.centerY, r, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = "rgba(248, 220, 172, 0.22)";
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(COURT_BOUNDS.centerX, COURT_BOUNDS.centerY, r + 2, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Cardinal inlaid stone pathways
      ctx.strokeStyle = "rgba(74, 46, 20, 0.44)";
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(COURT_BOUNDS.left, COURT_BOUNDS.centerY);
      ctx.lineTo(COURT_BOUNDS.right, COURT_BOUNDS.centerY);
      ctx.moveTo(COURT_BOUNDS.centerX, COURT_BOUNDS.top);
      ctx.lineTo(COURT_BOUNDS.centerX, COURT_BOUNDS.bottom);
      ctx.stroke();

      // Elevated Stepped Stone Platforms inside the temple court
      for (const platform of this.stonePlatforms) {
        this.drawStonePlatform(ctx, platform);
      }

      // Sunken Sandstone Water Basin Curbs
      for (const basin of this.waterBasins) {
        this.drawWaterBasinRim(ctx, basin);
      }

      // Inner top/left parapet cast shadow onto the temple floor
      const topShadow = ctx.createLinearGradient(0, COURT_BOUNDS.top, 0, COURT_BOUNDS.top + 24);
      topShadow.addColorStop(0, "rgba(24, 14, 6, 0.56)");
      topShadow.addColorStop(1, "rgba(24, 14, 6, 0)");
      ctx.fillStyle = topShadow;
      ctx.fillRect(COURT_BOUNDS.left, COURT_BOUNDS.top, COURT_BOUNDS.width, 24);

      ctx.restore();

      // Perimeter wall coping buttresses
      this.drawPerimeterButtresses(ctx);
    }

    /** Draws the carved sandstone parapet overlooking the desert dune vista. */
    drawHorizonParapet(ctx) {
      const y = 176;
      const grad = ctx.createLinearGradient(0, y, 0, y + 32);
      grad.addColorStop(0, "#b98950");
      grad.addColorStop(1, "#6d4824");
      ctx.fillStyle = grad;
      ctx.fillRect(40, y, LOGICAL_WIDTH - 80, 26);

      ctx.strokeStyle = "#331e0d";
      ctx.lineWidth = 2;
      ctx.strokeRect(40, y, LOGICAL_WIDTH - 80, 26);

      // Sunlit top bevel along the desert overlook ledge
      ctx.fillStyle = "rgba(255, 224, 166, 0.36)";
      ctx.fillRect(42, y + 1, LOGICAL_WIDTH - 84, 3);

      // Carved crenellated parapet merlons flanking the central desert overlook gap
      const merlonPositions = [94, 190, 286, 382, 844, 940, 1036, 1132];
      for (const mx of merlonPositions) {
        ctx.fillStyle = "#9d703f";
        ctx.strokeStyle = "#321e0d";
        drawRoundedRect(ctx, mx, y - 16, 54, 18, 3);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = "rgba(255, 226, 174, 0.32)";
        ctx.fillRect(mx + 3, y - 14, 48, 3);
      }

      // Central grand overlook archway pillars framing the sunset horizon
      for (const px of [464, 792]) {
        ctx.fillStyle = "#8a5e32";
        ctx.strokeStyle = "#2e1b0c";
        drawRoundedRect(ctx, px, y - 34, 24, 36, 3);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = "#b5864f";
        drawRoundedRect(ctx, px - 4, y - 40, 32, 8, 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    /** Draws an elevated sandstone platform with 3D bevels, risers, and stone stairs. */
    drawStonePlatform(ctx, p) {
      ctx.save();

      // Cast drop shadow onto lower court floor
      ctx.fillStyle = "rgba(24, 14, 6, 0.42)";
      drawRoundedRect(ctx, p.x + 8, p.y + 8, p.w, p.h + p.elevation, 7);
      ctx.fill();

      // Front shadowed stone riser face
      const riserGrad = ctx.createLinearGradient(0, p.y + p.h - 4, 0, p.y + p.h + p.elevation);
      riserGrad.addColorStop(0, "#754f29");
      riserGrad.addColorStop(1, "#4a3017");
      ctx.fillStyle = riserGrad;
      drawRoundedRect(ctx, p.x, p.y + 6, p.w, p.h + p.elevation - 6, 6);
      ctx.fill();
      ctx.strokeStyle = "#2d1a0a";
      ctx.lineWidth = 2;
      ctx.stroke();

      // Top sandstone slab surface
      const topGrad = ctx.createLinearGradient(p.x, p.y, p.x + p.w, p.y + p.h);
      topGrad.addColorStop(0, "#e1b97e");
      topGrad.addColorStop(0.55, "#c5965a");
      topGrad.addColorStop(1, "#9a6c39");
      ctx.fillStyle = topGrad;
      drawRoundedRect(ctx, p.x, p.y, p.w, p.h, 6);
      ctx.fill();
      ctx.stroke();

      // Sunlit upper-left rim bevel
      ctx.strokeStyle = "rgba(255, 236, 198, 0.42)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(p.x + 6, p.y + p.h - 6);
      ctx.lineTo(p.x + 6, p.y + 4);
      ctx.lineTo(p.x + p.w - 6, p.y + 4);
      ctx.stroke();

      // Recessed carved inner border
      ctx.strokeStyle = "rgba(74, 46, 20, 0.45)";
      ctx.lineWidth = 1.5;
      drawRoundedRect(ctx, p.x + 10, p.y + 10, p.w - 20, p.h - 20, 4);
      ctx.stroke();

      // Carved stone stair steps connecting platform to court floor
      if (p.steps === "south") {
        this.drawStoneStairs(ctx, p.x + p.w / 2 - 46, p.y + p.h - 2, 92, 22, 3, "vertical");
      } else if (p.steps === "north") {
        this.drawStoneStairs(ctx, p.x + p.w / 2 - 42, p.y - 18, 84, 20, 3, "vertical");
      } else if (p.steps === "east") {
        this.drawStoneStairs(ctx, p.x + p.w - 2, p.y + p.h / 2 - 38, 22, 76, 3, "horizontal");
      } else if (p.steps === "west") {
        this.drawStoneStairs(ctx, p.x - 20, p.y + p.h / 2 - 38, 22, 76, 3, "horizontal");
      }

      ctx.restore();
    }

    drawStoneStairs(ctx, x, y, w, h, stepCount, orientation) {
      ctx.fillStyle = "#b5854b";
      ctx.strokeStyle = "#36210f";
      ctx.lineWidth = 1.5;

      for (let i = 0; i < stepCount; i += 1) {
        if (orientation === "vertical") {
          const sh = h / stepCount;
          const sy = y + i * sh;
          ctx.fillRect(x, sy, w, sh);
          ctx.strokeRect(x, sy, w, sh);
        } else {
          const sw = w / stepCount;
          const sx = x + i * sw;
          ctx.fillRect(sx, y, sw, h);
          ctx.strokeRect(sx, y, sw, h);
        }
      }
    }

    /** Draws carved sandstone coping buttresses around the outer court perimeter. */
    drawPerimeterButtresses(ctx) {
      const topPositions = [180, 360, 920, 1100];
      const bottomPositions = [220, 420, 640, 860, 1060];
      const sidePositions = [290, 435, 580];

      ctx.fillStyle = "#8d6438";
      ctx.strokeStyle = "#3a2512";
      ctx.lineWidth = 2;

      for (const x of topPositions) {
        this.drawStoneBlock(ctx, x - 26, COURT_BOUNDS.top - 22, 52, 18);
      }
      for (const x of bottomPositions) {
        this.drawStoneBlock(ctx, x - 28, COURT_BOUNDS.bottom + 2, 56, 18);
      }
      for (const y of sidePositions) {
        this.drawStoneBlock(ctx, COURT_BOUNDS.left - 22, y - 24, 18, 48);
        this.drawStoneBlock(ctx, COURT_BOUNDS.right + 4, y - 24, 18, 48);
      }
    }

    drawStoneBlock(ctx, x, y, w, h) {
      drawRoundedRect(ctx, x, y, w, h, 4);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "rgba(245, 215, 165, 0.22)";
      ctx.fillRect(x + 3, y + 2, w - 6, 3);
      ctx.fillStyle = "#8d6438";
    }

    /** Binds resize, pointer parallax, keyboard shortcuts, and state buttons. */
    bindEvents() {
      window.addEventListener("resize", () => this.resizeCanvas());

      this.stageFrame.addEventListener("pointermove", (event) => {
        const rect = this.stageFrame.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
          return;
        }
        const nx = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        const ny = ((event.clientY - rect.top) / rect.height) * 2 - 1;
        this.pointerTarget.x = clamp(nx, -1, 1);
        this.pointerTarget.y = clamp(ny, -1, 1);
        this.pointerTarget.active = true;
      });

      this.stageFrame.addEventListener("pointerleave", () => {
        this.pointerTarget.active = false;
      });

      document.getElementById("btn-start").addEventListener("click", () => {
        this.initGame(GameState.PLAYING);
      });
      document.getElementById("btn-sound-hud").addEventListener("click", () => {
        this.toggleSound();
      });
      document.getElementById("btn-settings-hud").addEventListener("click", () => {
        this.openSettings();
      });
      document.getElementById("btn-restart-hud").addEventListener("click", () => {
        this.initGame(GameState.PLAYING);
      });
      document.getElementById("btn-settings-menu").addEventListener("click", () => {
        this.openSettings();
      });
      document.getElementById("btn-settings-paused").addEventListener("click", () => {
        this.openSettings();
      });
      document.getElementById("btn-close-settings").addEventListener("click", () => {
        this.closeSettings();
      });
      if (this.ui.settingSound) {
        this.ui.settingSound.addEventListener("change", (event) => {
          this.settings.soundEnabled = Boolean(event.target.checked);
          this.saveSettings();
          this.applySettingsToUi();
        });
      }
      if (this.ui.settingMusic) {
        this.ui.settingMusic.addEventListener("change", (event) => {
          this.settings.musicEnabled = Boolean(event.target.checked);
          this.saveSettings();
          this.applySettingsToUi();
        });
      }
      if (this.ui.settingAmbience) {
        this.ui.settingAmbience.addEventListener("change", (event) => {
          this.settings.ambienceEnabled = Boolean(event.target.checked);
          this.saveSettings();
          this.applySettingsToUi();
        });
      }
      if (this.ui.settingVolume) {
        this.ui.settingVolume.addEventListener("input", (event) => {
          this.settings.volume = clamp(Number(event.target.value) / 100, 0, 1);
          this.saveSettings();
          this.applySettingsToUi();
        });
      }
      if (this.ui.settingParallax) {
        this.ui.settingParallax.addEventListener("change", (event) => {
          this.settings.parallaxEnabled = Boolean(event.target.checked);
          this.saveSettings();
        });
      }
      if (this.ui.settingReducedParticles) {
        this.ui.settingReducedParticles.addEventListener("change", (event) => {
          this.settings.reducedParticles = Boolean(event.target.checked);
          this.saveSettings();
        });
      }
      if (this.ui.settingColliders) {
        this.ui.settingColliders.addEventListener("change", (event) => {
          if (Boolean(event.target.checked) !== this.debugColliders) {
            this.toggleColliderDebug();
          }
        });
      }
      document.getElementById("btn-pause-hud").addEventListener("click", () => {
        if (this.state === GameState.PLAYING) {
          this.setState(GameState.PAUSED);
        } else if (this.state === GameState.PAUSED) {
          this.setState(GameState.PLAYING);
        }
      });
      document.getElementById("btn-resume").addEventListener("click", () => {
        this.setState(GameState.PLAYING);
      });
      document.getElementById("btn-restart-paused").addEventListener("click", () => {
        this.initGame(GameState.PLAYING);
      });
      document.getElementById("btn-menu-paused").addEventListener("click", () => {
        this.initGame(GameState.MENU);
      });
      document.getElementById("btn-play-again-victory").addEventListener("click", () => {
        this.initGame(GameState.PLAYING);
      });
      document.getElementById("btn-menu-victory").addEventListener("click", () => {
        this.initGame(GameState.MENU);
      });
      document.getElementById("btn-retry-gameover").addEventListener("click", () => {
        this.initGame(GameState.PLAYING);
      });
      document.getElementById("btn-menu-gameover").addEventListener("click", () => {
        this.initGame(GameState.MENU);
      });
      document.getElementById("btn-preview-victory").addEventListener("click", () => {
        if (this.state === GameState.PLAYING) {
          this.setState(GameState.VICTORY);
        }
      });
      document.getElementById("btn-preview-gameover").addEventListener("click", () => {
        if (this.state === GameState.PLAYING) {
          this.setState(GameState.GAME_OVER);
        }
      });
      document.getElementById("btn-toggle-debug").addEventListener("click", () => {
        this.toggleColliderDebug();
      });

      for (const btn of this.ui.glyphButtons) {
        btn.addEventListener("click", () => {
          if (this.state === GameState.PLAYING) {
            this.activateGlyphInHud(btn.dataset.glyph);
          }
        });
      }

      window.addEventListener("blur", () => {
        this.keysDown.clear();
      });

      window.addEventListener("keyup", (event) => {
        this.keysDown.delete(event.key.toLowerCase());
      });

      window.addEventListener("keydown", (event) => {
        const key = event.key.toLowerCase();

        if (["arrowup", "arrowdown", "arrowleft", "arrowright", " "].includes(key)) {
          event.preventDefault();
        }

        if (this.settingsOpen) {
          if (key === "escape") {
            this.closeSettings();
          }
          return;
        }

        if (this.state === GameState.MENU && (key === "enter" || key === " ")) {
          this.initGame(GameState.PLAYING);
          return;
        }

        if (key === "m" && !event.repeat && this.state !== GameState.VICTORY && this.state !== GameState.GAME_OVER) {
          this.toggleSound();
          return;
        }

        if (key === "p" || key === "escape") {
          if (this.state === GameState.PLAYING) {
            this.setState(GameState.PAUSED);
          } else if (this.state === GameState.PAUSED) {
            this.setState(GameState.PLAYING);
          }
          return;
        }

        if (this.state === GameState.PLAYING) {
          this.keysDown.add(key);

          if (key === " " && !event.repeat) {
            const activeObelisk = this.getInteractiveObeliskInRange();
            if (activeObelisk) {
              this.interactWithObelisk(activeObelisk);
            } else {
              this.tryPlayerLeap();
            }
          } else if (key === "shift" && !event.repeat) {
            this.tryPlayerLeap();
          } else if ((key === "q" || key === "e") && !event.repeat) {
            const activeObelisk = this.getInteractiveObeliskInRange();
            if (activeObelisk) {
              this.adjustObeliskIris(activeObelisk, key === "e" ? 0.08 : -0.08, key === "e" ? 16 : -16);
            } else if (key === "e") {
              this.triggerPlayerInteraction();
            }
          } else if ((key === "z" || key === "x") && !event.repeat) {
            this.adjustWindTrim(key === "x" ? 1 : -1);
          } else if (key === "f" && !event.repeat) {
            if (this.silhouetteChallenge.stageIndex === 5) {
              this.captureSilhouette();
            } else {
              this.triggerPlayerInteraction();
            }
          } else if (key === "1" && !event.repeat) {
            this.activateGlyphInHud("sun");
          } else if (key === "2" && !event.repeat) {
            this.activateGlyphInHud("triad");
          } else if (key === "3" && !event.repeat) {
            this.activateGlyphInHud("diamond");
          } else if (key === "4" && !event.repeat) {
            this.activateGlyphInHud("eye");
          } else if ((key === "c" || key === "f3") && !event.repeat) {
            event.preventDefault();
            this.toggleColliderDebug();
          } else if (key === "v") {
            this.setState(GameState.VICTORY);
          } else if (key === "g") {
            this.setState(GameState.GAME_OVER);
          } else if (key === "r") {
            this.initGame(GameState.PLAYING);
          }
          return;
        }

        if (this.state === GameState.VICTORY || this.state === GameState.GAME_OVER) {
          if (key === "enter" || key === " ") {
            this.initGame(GameState.PLAYING);
          } else if (key === "m") {
            this.initGame(GameState.MENU);
          }
        }
      });
    }

    /** Responsively sizes the 16:9 single-screen stage with HiDPI backing scaling. */
    resizeCanvas() {
      const style = window.getComputedStyle(this.shell);
      const padX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      const padY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
      const availW = Math.max(320, this.shell.clientWidth - padX);
      const availH = Math.max(180, this.shell.clientHeight - padY);

      const targetAspect = LOGICAL_WIDTH / LOGICAL_HEIGHT;
      let displayW = availW;
      let displayH = displayW / targetAspect;

      if (displayH > availH) {
        displayH = availH;
        displayW = displayH * targetAspect;
      }

      displayW = Math.floor(displayW);
      displayH = Math.floor(displayH);

      this.stageFrame.style.width = `${displayW}px`;
      this.stageFrame.style.height = `${displayH}px`;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const backingW = Math.max(1, Math.round(displayW * dpr));
      const backingH = Math.max(1, Math.round(displayH * dpr));

      if (this.canvas.width !== backingW || this.canvas.height !== backingH) {
        this.canvas.width = backingW;
        this.canvas.height = backingH;
      }

      this.scaleX = backingW / LOGICAL_WIDTH;
      this.scaleY = backingH / LOGICAL_HEIGHT;
    }

    /** Resets court simulation state, player character, and transitions state. */
    initGame(targetState = GameState.PLAYING) {
      this.elapsedPlayTime = 0;
      this.apertureRings[0].angle = 0;
      this.apertureRings[1].angle = 0.4;
      this.apertureRings[2].angle = 0.9;
      this.player = this.createPlayer();
      this.interactPulses = [];
      this.nearestInteractable = null;
      this.activeCollisions = [];
      this.overlappingZones = new Set();
      this.keysDown.clear();
      for (const ob of this.obelisks) {
        ob.pulseBoost = 0;
      }
      this.interactiveObelisks = this.createInteractiveObelisks();
      this.lightNetwork = this.createLightNetworkState();
      this.sunlight = this.createSunlightState();
      this.silhouette = this.createSilhouetteState();
      this.silhouetteChallenge = this.createSilhouetteChallengeState();
      this.lastLight = this.createLastLightState();
      this.glyphPuzzle = this.createGlyphPuzzleState();
      this.desertWind = this.createDesertWindState();
      this.erosion = this.createErosionState();
      this.environment = this.createEnvironmentalState();
      this.environmentHazards = this.createEnvironmentalHazards();
      this.tide = this.createTideState();
      for (const sp of this.sandPool.particles) {
        sp.active = false;
      }
      this.sandPool.cursor = 0;
      this.desertWind.activeCount = 0;
      this.colliders = this.buildCollisionWorld();
      this.updateEnvironmentalHazards();
      this.updateEnvironmentalReadiness();
      this.updateSunlightHud();
      this.updateSharpnessHud();
      this.updateNodeAlignmentHud();
      this.updateGlyphPuzzleHud();
      this.updateSilhouetteChallengeHud();
      this.updateLastLightHud();
      this.updateWindHud();
      this.updateTideHud();
      this.ui.victoryAlignmentScore.textContent = "—";
      this.setState(targetState);
    }

    /** Transitions cleanly between MENU, PLAYING, PAUSED, VICTORY, and GAME-OVER. */
    setState(nextState) {
      if (!Object.values(GameState).includes(nextState)) {
        return;
      }

      const prevState = this.state;
      this.state = nextState;
      this.stateFlash = 1;
      if (prevState !== nextState && (nextState === GameState.PAUSED || nextState === GameState.VICTORY || nextState === GameState.GAME_OVER)) {
        this.sound.playStateCue(nextState);
      }
      if (nextState !== GameState.PLAYING) {
        this.keysDown.clear();
      } else if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }

      for (const [stateKey, overlayEl] of Object.entries(this.ui.overlays)) {
        const isActive = stateKey === nextState;
        overlayEl.classList.toggle("active", isActive);
        overlayEl.setAttribute("aria-hidden", String(!isActive));
      }

      const showHud = nextState === GameState.PLAYING || nextState === GameState.PAUSED;
      this.ui.hud.classList.toggle("hidden", !showHud);
      this.ui.phaseControls.classList.toggle("hidden", nextState !== GameState.PLAYING);
      this.ui.contextBanner.classList.toggle("hidden", nextState !== GameState.PLAYING);
      this.ui.glyphHud.classList.toggle("hidden", nextState !== GameState.PLAYING);
      this.ui.challengeHud.classList.toggle("hidden", !showHud);
      if (this.ui.lastLightBanner) {
        this.ui.lastLightBanner.classList.toggle("hidden", nextState !== GameState.PLAYING || !this.lastLight.active);
      }
      if (nextState === GameState.PLAYING) {
        this.updateContextualBanner();
        this.updateGlyphPuzzleHud();
        this.updateSilhouetteChallengeHud();
        this.updateLastLightHud();
      }

      this.ui.hudBadge.textContent = nextState;
      this.ui.hudBadge.classList.toggle("paused", nextState === GameState.PAUSED);
      if (this.ui.btnPauseHud) {
        this.ui.btnPauseHud.textContent = nextState === GameState.PAUSED ? "RESUME" : "PAUSE";
      }

      const formatted = formatTime(this.elapsedPlayTime);
      this.ui.hudTimer.textContent = formatted;
      this.ui.victoryTime.textContent = formatted;
      this.ui.gameoverTime.textContent = formatted;
      this.updateSunlightHud();
      this.updateSharpnessHud();
      this.updateNodeAlignmentHud();
      this.updateGlyphProgressHud();
      this.updateWindHud();
    }

    /** Loads persisted UI/audio settings from localStorage with safe defaults. */
    loadSettings() {
      const defaults = {
        soundEnabled: true,
        musicEnabled: true,
        ambienceEnabled: true,
        volume: 0.65,
        parallaxEnabled: true,
        reducedParticles: false,
      };
      try {
        const raw = window.localStorage.getItem("glyph_aperture_settings");
        if (!raw) {
          return defaults;
        }
        const parsed = JSON.parse(raw);
        return {
          soundEnabled: typeof parsed.soundEnabled === "boolean" ? parsed.soundEnabled : defaults.soundEnabled,
          musicEnabled: typeof parsed.musicEnabled === "boolean" ? parsed.musicEnabled : defaults.musicEnabled,
          ambienceEnabled: typeof parsed.ambienceEnabled === "boolean" ? parsed.ambienceEnabled : defaults.ambienceEnabled,
          volume: typeof parsed.volume === "number" ? clamp(parsed.volume, 0, 1) : defaults.volume,
          parallaxEnabled: typeof parsed.parallaxEnabled === "boolean" ? parsed.parallaxEnabled : defaults.parallaxEnabled,
          reducedParticles: typeof parsed.reducedParticles === "boolean" ? parsed.reducedParticles : defaults.reducedParticles,
        };
      } catch {
        return defaults;
      }
    }

    /** Persists settings to localStorage. */
    saveSettings() {
      try {
        window.localStorage.setItem("glyph_aperture_settings", JSON.stringify(this.settings));
      } catch {
        // Ignore storage quota / privacy mode errors
      }
    }

    /** Synchronizes settings controls and HUD sound button with current settings. */
    applySettingsToUi() {
      const soundOn = this.settings.soundEnabled && this.settings.volume > 0;
      if (this.ui.btnSoundHud) {
        this.ui.btnSoundHud.textContent = soundOn ? "🔊" : "🔇";
        this.ui.btnSoundHud.classList.toggle("muted", !soundOn);
        this.ui.btnSoundHud.setAttribute("aria-pressed", String(soundOn));
      }
      if (this.ui.settingSound) {
        this.ui.settingSound.checked = this.settings.soundEnabled;
      }
      if (this.ui.settingMusic) {
        this.ui.settingMusic.checked = this.settings.musicEnabled;
      }
      if (this.ui.settingAmbience) {
        this.ui.settingAmbience.checked = this.settings.ambienceEnabled;
      }
      if (this.ui.settingVolume) {
        this.ui.settingVolume.value = String(Math.round(this.settings.volume * 100));
      }
      if (this.ui.settingVolumeLabel) {
        this.ui.settingVolumeLabel.textContent = `${Math.round(this.settings.volume * 100)}%`;
      }
      if (this.ui.settingParallax) {
        this.ui.settingParallax.checked = this.settings.parallaxEnabled;
      }
      if (this.ui.settingReducedParticles) {
        this.ui.settingReducedParticles.checked = this.settings.reducedParticles;
      }
      if (this.ui.settingColliders) {
        this.ui.settingColliders.checked = this.debugColliders;
      }
    }

    /** Toggles master sound on/off from HUD button or M key. */
    toggleSound() {
      this.settings.soundEnabled = !this.settings.soundEnabled;
      this.saveSettings();
      this.applySettingsToUi();
      if (this.settings.soundEnabled) {
        this.sound.playDialClick();
      }
    }

    /** Opens the settings modal, pausing active gameplay if needed. */
    openSettings() {
      if (!this.ui.settingsOverlay) {
        return;
      }
      this.wasPlayingBeforeSettings = this.state === GameState.PLAYING;
      if (this.wasPlayingBeforeSettings) {
        this.setState(GameState.PAUSED);
      }
      this.settingsOpen = true;
      this.applySettingsToUi();
      this.ui.settingsOverlay.classList.add("active");
      this.ui.settingsOverlay.setAttribute("aria-hidden", "false");
    }

    /** Closes the settings modal and resumes gameplay if it auto-paused. */
    closeSettings() {
      if (!this.ui.settingsOverlay) {
        return;
      }
      this.settingsOpen = false;
      this.ui.settingsOverlay.classList.remove("active");
      this.ui.settingsOverlay.setAttribute("aria-hidden", "true");
      if (this.wasPlayingBeforeSettings && this.state === GameState.PAUSED) {
        this.setState(GameState.PLAYING);
      }
      this.wasPlayingBeforeSettings = false;
    }

    startLoop() {
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
      }
      this.lastTimestamp = performance.now();
      const tick = (now) => {
        const dt = Math.min((now - this.lastTimestamp) / 1000, 0.05);
        this.lastTimestamp = now;

        this.update(dt);
        this.render();

        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    }

    /** Advances ambient animations, camera parallax easing, and simulation timers. */
    update(dt) {
      this.stateFlash = Math.max(0, this.stateFlash - dt * 2.2);

      // Smoothly ease single-screen parallax even gently toward idle sway
      const idleX = Math.sin(this.ambientClock * 0.35) * 0.25;
      const idleY = Math.cos(this.ambientClock * 0.27) * 0.2;
      const goalX = this.settings.parallaxEnabled ? (this.pointerTarget.active ? this.pointerTarget.x : idleX) : 0;
      const goalY = this.settings.parallaxEnabled ? (this.pointerTarget.active ? this.pointerTarget.y : idleY) : 0;
      const damp = 1 - Math.exp(-5.5 * dt);
      this.parallax.x += (goalX - this.parallax.x) * damp;
      this.parallax.y += (goalY - this.parallax.y) * damp;

      if (this.state === GameState.PAUSED) {
        return;
      }

      this.ambientClock += dt;

      if (this.state === GameState.PLAYING) {
        this.elapsedPlayTime += dt;
        this.ui.hudTimer.textContent = formatTime(this.elapsedPlayTime);
        const sunRate = this.lastLight && this.lastLight.active ? 1.25 : 1;
        this.updateSunlight(dt * sunRate);
      } else {
        this.player.animTime += dt;
      }

      for (const ob of this.obelisks) {
        ob.pulseBoost = Math.max(0, ob.pulseBoost - dt * 1.4);
      }

      const bossActive = this.lastLight && this.lastLight.active && !this.lastLight.outcomePending;
      this.updateDesertWind(dt * (bossActive ? 1.65 : 1));
      this.updateErosion(dt);
      this.updateTide(dt * (bossActive ? 1.7 : 1));
      this.updateEnvironmentalHazards();
      this.updateEnvironmentalReadiness();

      if (this.state === GameState.PLAYING) {
        this.updatePlayer(dt);
        const activeObelisk = this.getInteractiveObeliskInRange();
        if (activeObelisk) {
          const closing = this.keysDown.has("q");
          const opening = this.keysDown.has("e");
          if (closing !== opening) {
            const dir = opening ? 1 : -1;
            this.adjustObeliskIris(activeObelisk, dir * 0.65 * dt, dir * 150 * dt);
          }
        }
      }

      for (const iob of this.interactiveObelisks) {
        iob.pulseBoost = Math.max(0, iob.pulseBoost - dt * 1.35);
        // Shortest-angle smooth interpolation for obelisk dial rotation
        const diff = ((iob.rotation - iob.displayRotation + 540) % 360) - 180;
        if (Math.abs(diff) < 0.25) {
          iob.displayRotation = iob.rotation;
        } else {
          iob.displayRotation = (iob.displayRotation + diff * (1 - Math.exp(-10 * dt)) + 360) % 360;
        }

        // Smooth iris shutter blade opening, focus & rotation interpolation
        const irisLerp = 1 - Math.exp(-12 * dt);
        iob.displayOpen += (iob.apertureOpen - iob.displayOpen) * irisLerp;
        if (Math.abs(iob.apertureOpen - iob.displayOpen) < 0.001) {
          iob.displayOpen = iob.apertureOpen;
        }
        iob.displayFocus = iob.displayOpen;
        iob.displayIrisRotation += (iob.irisRotation - iob.displayIrisRotation) * irisLerp;
        iob.openingPercent = this.calculateOpeningPercentage(iob);
        iob.focusPercent = iob.openingPercent;
        this.refreshObeliskStatus(iob);
      }

      this.updateLightNetwork(dt);
      this.updateNodeAlignmentHud();
      this.updateSilhouetteSystem(dt);

      if (this.state === GameState.PLAYING) {
        this.updateSilhouetteChallenge(dt);
        this.updateGlyphPuzzle(dt);
        this.updateLastLight(dt);
        this.updateContextualBanner();
      }

      this.updatePlayerParticles(dt);
      this.updateInteractPulses(dt);
      if (this.silhouette && this.silhouette.captureFlash > 0) {
        this.silhouette.captureFlash = Math.max(0, this.silhouette.captureFlash - dt * 1.15);
      }
      this.sound.updateAmbience({
        windIntensity: this.desertWind ? this.desertWind.effectiveIntensity : 0.3,
        gustFactor: this.desertWind ? this.desertWind.gustFactor : 0,
        tideLevel: this.tide ? this.tide.level : 0.2,
        active: this.state === GameState.PLAYING,
      });

      const bothActive = this.lightNetwork.projectionActive;
      const ringMultiplier =
        this.state === GameState.VICTORY
          ? 2.2
          : this.state === GameState.GAME_OVER
            ? 0.15
            : this.state === GameState.PLAYING
              ? bothActive
                ? 1.75
                : 1.0
              : 0.45;

      for (const ring of this.apertureRings) {
        ring.angle += ring.speed * ringMultiplier * dt;
      }

      for (const ribbon of this.windRibbons) {
        ribbon.x += (ribbon.speed + this.desertWind.dirX * 55 * this.desertWind.effectiveIntensity) * dt;
        if (ribbon.x > LOGICAL_WIDTH + 60) {
          ribbon.x = -ribbon.w - 60;
        } else if (ribbon.x < -ribbon.w - 60) {
          ribbon.x = LOGICAL_WIDTH + 60;
        }
      }

      for (const mote of this.dustMotes) {
        mote.x += mote.vx * dt;
        mote.y += mote.vy * dt + Math.sin(this.ambientClock * 1.4 + mote.twinkle) * 4 * dt;

        if (mote.x > LOGICAL_WIDTH + 12) {
          mote.x = -12;
        }
        if (mote.y < -12) {
          mote.y = LOGICAL_HEIGHT + 12;
        } else if (mote.y > LOGICAL_HEIGHT + 12) {
          mote.y = -12;
        }
      }
    }

    /** Shifts prevailing wind periodically, shapes gusts, and advances the pooled sand field. */
    updateDesertWind(dt) {
      const wind = this.desertWind;
      wind.shiftTimer -= dt;
      if (wind.shiftTimer <= 0) {
        const angles = [Math.PI / 4, (3 * Math.PI) / 4, (5 * Math.PI) / 4, (7 * Math.PI) / 4];
        const intensities = [0.52, 0.74, 0.38, 0.62];
        wind.shiftIndex = (wind.shiftIndex + 1) % angles.length;
        wind.targetAngle = angles[wind.shiftIndex];
        wind.targetIntensity = intensities[wind.shiftIndex];
        wind.shiftTimer += 12;
      }

      wind.gustTimer -= dt;
      if (wind.gustTimer <= 0) {
        wind.gustElapsed = 0;
        wind.gustDuration = 4.5;
        wind.gustTimer += 24;
      }
      if (wind.gustElapsed < wind.gustDuration) {
        wind.gustElapsed += dt;
        const progress = clamp(wind.gustElapsed / wind.gustDuration, 0, 1);
        wind.gustFactor = Math.sin(progress * Math.PI);
      } else {
        wind.gustFactor = 0;
      }

      const damp = 1 - Math.exp(-0.45 * dt);
      const angleDelta = ((wind.targetAngle - wind.angle + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
      wind.angle = (wind.angle + angleDelta * damp + Math.PI * 2) % (Math.PI * 2);
      wind.intensity += (wind.targetIntensity - wind.intensity) * (1 - Math.exp(-0.3 * dt));
      wind.dirX = Math.cos(wind.angle);
      wind.dirY = Math.sin(wind.angle);
      wind.effectiveIntensity = Math.min(1, wind.intensity + wind.gustFactor * 0.32);

      const pool = this.sandPool;
      const baseCount = Math.round(120 + wind.intensity * 170 + wind.gustFactor * 60);
      const targetCount = this.settings.reducedParticles ? Math.round(baseCount * 0.35) : baseCount;
      let activeCount = 0;
      for (const particle of pool.particles) {
        if (!particle.active) {
          continue;
        }
        particle.life += dt;
        if (particle.life >= particle.maxLife) {
          particle.active = false;
          continue;
        }

        const flutter = Math.sin(this.ambientClock * 2.1 + particle.x * 0.012) * 10;
        const depthSpeed = 0.45 + particle.depth * 0.85;
        particle.vx = (wind.dirX * particle.speed + -wind.dirY * flutter) * depthSpeed;
        particle.vy = (wind.dirY * particle.speed * 0.42 + wind.dirX * flutter) * depthSpeed;
        particle.x += particle.vx * dt;
        particle.y += particle.vy * dt;
        if (particle.x < -24 || particle.x > LOGICAL_WIDTH + 24 ||
            particle.y < -24 || particle.y > LOGICAL_HEIGHT + 24) {
          particle.active = false;
          continue;
        }
        activeCount += 1;
      }

      let spawnBudget = Math.min(pool.capacity, Math.ceil(dt * 150));
      while (activeCount < targetCount && spawnBudget > 0) {
        const particle = pool.particles[pool.cursor];
        pool.cursor = (pool.cursor + 1) % pool.capacity;
        spawnBudget -= 1;
        if (particle.active) {
          continue;
        }

        particle.active = true;
        particle.x = Math.random() * LOGICAL_WIDTH;
        particle.y = Math.random() * LOGICAL_HEIGHT;
        particle.depth = 0.2 + Math.random() * 0.8;
        particle.speed = 38 + Math.random() * 58 + wind.intensity * 55;
        particle.size = 0.7 + particle.depth * 1.7;
        particle.alpha = 0.12 + particle.depth * 0.3;
        particle.life = 0;
        particle.maxLife = 3 + Math.random() * 5;
        particle.streak = 3 + particle.depth * 7;
        particle.vx = wind.dirX * particle.speed;
        particle.vy = wind.dirY * particle.speed * 0.42;
        activeCount += 1;
      }
      wind.activeCount = activeCount;

      this.updateWindHud();
    }

    /** Synchronizes the wind direction, strength, and active gust in the HUD. */
    updateWindHud() {
      const el = this.ui.hudWind;
      if (!el || !this.desertWind) {
        return;
      }

      const wind = this.desertWind;
      const arrows = ["→", "↘", "↓", "↙", "←", "↖", "↑", "↗"];
      const direction = arrows[Math.round(wind.angle / (Math.PI / 4)) % arrows.length];
      const strength = wind.effectiveIntensity < 0.38 ? "CALM" : wind.effectiveIntensity < 0.7 ? "BREEZY" : "STRONG";
      const label = `${direction} ${wind.gustFactor > 0.35 ? "GUST" : strength}`;
      if (el.textContent !== label) {
        el.textContent = label;
      }
      el.classList.toggle("gust", wind.gustFactor > 0.35);
    }

    /** Advances the alternating tide, water current, sluice charge, and pooled ripples. */
    updateTide(dt) {
      const tide = this.tide;
      tide.timer -= dt;
      if (tide.timer <= 0) {
        tide.state = tide.state === "EBB" ? "FLOOD" : "EBB";
        tide.targetLevel = tide.state === "FLOOD" ? 0.92 : 0.14;
        tide.currentDirection = tide.state === "FLOOD" ? "INBOUND" : "OUTBOUND";
        tide.currentX = tide.state === "FLOOD" ? -0.8 : 0.8;
        tide.currentY = tide.state === "FLOOD" ? -0.28 : 0.28;
        tide.timer += tide.phaseDuration;
      }

      tide.level += (tide.targetLevel - tide.level) * (1 - Math.exp(-0.42 * dt));
      const floodStrength = tide.state === "FLOOD" ? clamp((tide.level - 0.4) / 0.45, 0, 1) : 0;
      for (const channel of tide.channels) {
        channel.charge += (floodStrength - channel.charge) * (1 - Math.exp(-2.2 * dt));
        channel.active = channel.charge >= 0.82;
      }

      let activeChannelParticles = 0;
      for (const particle of tide.channelParticles) {
        if (!particle.active) {
          continue;
        }
        if (tide.state !== "FLOOD") {
          particle.active = false;
          continue;
        }
        particle.progress += particle.speed * dt;
        if (particle.progress >= 1) {
          particle.progress -= 1;
        }
        activeChannelParticles += 1;
      }
      const targetChannelParticles = tide.state === "FLOOD" ? Math.round(tide.level * 22) : 0;
      let channelSpawnBudget = Math.ceil(dt * 20);
      while (activeChannelParticles < targetChannelParticles && channelSpawnBudget > 0) {
        const particle = tide.channelParticles[tide.channelParticleCursor];
        tide.channelParticleCursor = (tide.channelParticleCursor + 1) % tide.channelParticles.length;
        channelSpawnBudget -= 1;
        if (particle.active) {
          continue;
        }
        particle.active = true;
        particle.channelIndex = Math.floor(Math.random() * tide.channels.length);
        particle.progress = Math.random();
        particle.speed = 0.18 + Math.random() * 0.2;
        particle.size = 0.8 + Math.random() * 1.1;
        particle.phase = Math.random() * Math.PI * 2;
        activeChannelParticles += 1;
      }

      const particles = tide.particles;
      let activeCount = 0;
      for (const particle of particles) {
        if (!particle.active) {
          continue;
        }

        particle.life += dt;
        if (particle.life >= particle.maxLife) {
          particle.active = false;
          continue;
        }

        const basin = this.waterBasins[particle.basinIndex];
        const speed = 10 + tide.level * 18;
        particle.x += tide.currentX * speed * dt;
        particle.y += tide.currentY * speed * dt + Math.sin(this.ambientClock * 2 + particle.phase) * 2 * dt;
        const outside =
          basin.shape === "aabb"
            ? particle.x < basin.x + 5 ||
              particle.x > basin.x + basin.w - 5 ||
              particle.y < basin.y + basin.h * (1 - (0.18 + tide.level * 0.82)) ||
              particle.y > basin.y + basin.h - 4
            : Math.hypot(particle.x - basin.x, particle.y - basin.y) > basin.radius * (0.22 + 0.78 * tide.level);
        if (outside) {
          particle.active = false;
          continue;
        }
        activeCount += 1;
      }

      const targetParticles = Math.round(4 + tide.level * 24);
      let spawnBudget = Math.ceil(dt * 24);
      while (activeCount < targetParticles && spawnBudget > 0) {
        const particle = particles[tide.particleCursor];
        tide.particleCursor = (tide.particleCursor + 1) % particles.length;
        spawnBudget -= 1;
        if (particle.active) {
          continue;
        }

        const basinIndex = Math.floor(Math.random() * this.waterBasins.length);
        const basin = this.waterBasins[basinIndex];
        particle.basinIndex = basinIndex;
        if (basin.shape === "aabb") {
          const waterTop = basin.y + basin.h * (1 - (0.18 + tide.level * 0.82));
          particle.x = basin.x + 6 + Math.random() * (basin.w - 12);
          particle.y = waterTop + Math.random() * (basin.y + basin.h - waterTop - 4);
        } else {
          const angle = Math.random() * Math.PI * 2;
          const radius = Math.sqrt(Math.random()) * basin.radius * (0.22 + 0.78 * tide.level);
          particle.x = basin.x + Math.cos(angle) * radius;
          particle.y = basin.y + Math.sin(angle) * radius;
        }
        particle.active = true;
        particle.life = 0;
        particle.maxLife = 2.2 + Math.random() * 2.5;
        particle.size = 0.7 + Math.random() * 1.2;
        particle.phase = Math.random() * Math.PI * 2;
        activeCount += 1;
      }

      this.updateTideHud();
    }

    /** Keeps the direction, phase, level, and phase countdown visible in the HUD. */
    updateTideHud() {
      const el = this.ui.hudTide;
      if (!el || !this.tide) {
        return;
      }

      const tide = this.tide;
      const arrow = tide.state === "FLOOD" ? "↖" : "↘";
      const label = `${arrow} ${tide.state} ${Math.round(tide.level * 100)}% · ${Math.ceil(tide.timer)}s`;
      const synchronized = this.environment ? this.environment.ready : this.isTideSynchronized();
      if (el.textContent !== label) {
        el.textContent = label;
      }
      el.title = `${tide.currentDirection} current · ${tide.state.toLowerCase()} tide · ${Math.ceil(tide.timer)} seconds until change`;
      el.classList.toggle("flood", tide.state === "FLOOD");
      el.classList.toggle("synced", synchronized);
      el.classList.toggle("warning", tide.timer <= 5);
      el.setAttribute(
        "aria-label",
        `${tide.state} tide, level ${Math.round(tide.level * 100)} percent, ${tide.currentDirection} current, ${
          synchronized ? "environmental window synchronized" : "aperture waiting for environmental window"
        }, changes in ${Math.ceil(tide.timer)} seconds`
      );
    }

    isTideSynchronized() {
      return (
        this.tide.state === this.lightNetwork.requiredTide &&
        this.tide.level >= this.lightNetwork.requiredTideLevel
      );
    }

    updateEnvironmentalHazards() {
      const windDriftX = this.desertWind.dirX * this.desertWind.effectiveIntensity * 12;
      const windDriftY = this.desertWind.dirY * this.desertWind.effectiveIntensity * 8;
      for (let i = 0; i < this.environmentHazards.length; i += 1) {
        const hazard = this.environmentHazards[i];
        const angle = this.elapsedPlayTime * hazard.speed + hazard.phase;
        hazard.x = COURT_BOUNDS.centerX + Math.cos(angle) * hazard.orbitX + windDriftX;
        hazard.y = COURT_BOUNDS.centerY + Math.sin(angle) * hazard.orbitY + windDriftY;
        hazard.rotation = angle * 1.8;

        const collider = this.colliders && this.colliders.environmental[i];
        if (collider) {
          collider.x = hazard.x;
          collider.y = hazard.y;
        }
      }
    }

    updateEnvironmentalReadiness() {
      const windClarity = clamp(
        1 - this.desertWind.effectiveIntensity * 0.13 - this.desertWind.gustFactor * 0.22,
        0.45,
        1
      );
      const sandClarity = 1 - this.erosion.projectionCover * 0.28;
      this.environment.visibility = clamp(
        this.sunlight.brightness * windClarity * sandClarity,
        0,
        1
      );
      this.environment.sunlightReady = this.sunlight.brightness >= ENVIRONMENT_MIN_SUNLIGHT;
      this.environment.visibilityReady =
        this.environment.visibility >= ENVIRONMENT_MIN_VISIBILITY;
      this.environment.ready =
        this.isTideSynchronized() &&
        this.environment.sunlightReady &&
        this.environment.visibilityReady;

      this.updateTideHud();
      this.updateEnvironmentalHud();
    }

    updateEnvironmentalHud() {
      const el = this.ui.hudEnvironment;
      if (!el) {
        return;
      }

      const visibility = Math.round(this.environment.visibility * 100);
      const clear = this.environment.visibilityReady;
      const label = `VIS ${visibility}%`;
      if (el.textContent !== label) {
        el.textContent = label;
      }
      el.classList.toggle("clear", clear);
      el.classList.toggle("veiled", !clear);
      const forecast =
        `Wind shift in ${Math.ceil(this.desertWind.shiftTimer)}s; ` +
        (this.desertWind.gustFactor > 0.05
          ? `gust active for ${Math.ceil(this.desertWind.gustDuration - this.desertWind.gustElapsed)}s`
          : `next gust in ${Math.ceil(this.desertWind.gustTimer)}s`);
      el.title =
        `Visibility ${visibility}%. Relay requires flood ≥${Math.round(TIDE_SYNC_LEVEL * 100)}%, ` +
        `sunlight ≥${Math.round(ENVIRONMENT_MIN_SUNLIGHT * 100)}%, and visibility ≥${Math.round(
          ENVIRONMENT_MIN_VISIBILITY * 100
        )}%. ${forecast}.`;
      const ariaLabel = `Visibility ${visibility} percent, ${clear ? "clear" : "veiled"}. ${forecast}.`;
      if (el.getAttribute("aria-label") !== ariaLabel) {
        el.setAttribute("aria-label", ariaLabel);
      }
    }

    /** Moves surface grains and gradually wears stone while gusts briefly veil carvings. */
    updateErosion(dt) {
      const erosion = this.erosion;
      const wind = this.desertWind;
      const playing = this.state === GameState.PLAYING;

      if (playing) {
        erosion.wear = Math.min(1, erosion.wear + dt * (0.0007 + wind.effectiveIntensity * 0.0013));
      }

      for (const grain of erosion.grains) {
        const zone = erosion.surfaceZones[grain.zoneIndex];
        const speed = 12 + wind.effectiveIntensity * 32 + wind.gustFactor * 25;
        grain.x += wind.dirX * speed * dt;
        grain.y += wind.dirY * speed * 0.48 * dt;

        if (zone.innerRadius) {
          const dx = grain.x - zone.x;
          const dy = grain.y - zone.y;
          const radius = Math.hypot(dx, dy);
          if (radius < zone.innerRadius || radius > zone.outerRadius) {
            const clampedRadius = clamp(radius, zone.innerRadius, zone.outerRadius);
            const angle = Math.atan2(dy, dx);
            grain.x = zone.x + Math.cos(angle) * clampedRadius;
            grain.y = zone.y + Math.sin(angle) * clampedRadius;
          }
        } else {
          if (grain.x > zone.right) grain.x = zone.left;
          else if (grain.x < zone.left) grain.x = zone.right;
          if (grain.y > zone.bottom) grain.y = zone.top;
          else if (grain.y < zone.top) grain.y = zone.bottom;
        }
      }

      for (const drift of erosion.glyphDrifts) {
        const gustFlow = 0.5 + 0.5 * Math.sin(this.ambientClock * 1.6 + drift.phase + wind.angle);
        const depositRate = playing ? 0.015 + wind.gustFactor * 0.32 * gustFlow : 0;
        const clearRate = playing ? 0.075 + wind.effectiveIntensity * 0.045 : 0.24;
        drift.amount = clamp(drift.amount + (depositRate - clearRate) * dt, 0, 0.82);
      }

      const projectionDeposit = playing ? 0.01 + wind.gustFactor * 0.24 : 0;
      const projectionClear = playing ? 0.055 + wind.effectiveIntensity * 0.035 : 0.2;
      erosion.projectionCover = clamp(
        erosion.projectionCover + (projectionDeposit - projectionClear) * dt,
        0,
        0.78
      );
    }

    /** Advances moving sun position, brightness, sunset color transition, and countdown HUD. */
    updateSunlight(dt) {
      const s = this.sunlight;
      s.remaining = Math.max(0, s.remaining - dt);
      s.progress = clamp(1 - s.remaining / s.duration, 0, 1);

      const t = s.progress;
      // Move sun along a descending western arc toward the horizon dunes
      s.x = lerp(320, 102, t);
      s.y = lerp(44, 154, t * t * 0.4 + t * 0.6);
      s.brightness = lerp(1.0, 0.54, t);

      // Gradually transition sky, sun, and ray palette from golden daylight to orange sunset
      s.skyTop = lerpRgb([74, 100, 132], [26, 13, 18], t);
      s.skyMid = lerpRgb([184, 132, 74], [145, 50, 26], t);
      s.skyHorizon = lerpRgb([246, 214, 140], [240, 114, 42], t);
      s.sunCore = lerpRgb([255, 250, 218], [255, 166, 72], t);
      s.sunHalo = lerpRgb([255, 216, 118], [236, 78, 32], t);
      s.rayColor = lerpRgb([255, 232, 162], [255, 128, 52], t);

      this.lightNetwork.sunOrigin.x = s.x;
      this.lightNetwork.sunOrigin.y = s.y;

      this.updateSunlightHud();
      this.updateSharpnessHud();
      this.updateWindHud();
    }

    /** Updates the real-time sunlight countdown timer and progress bar in the HUD. */
    updateSunlightHud() {
      const s = this.sunlight;
      if (this.ui.hudSunlight) {
        this.ui.hudSunlight.textContent = s.remaining <= 0 ? "00:00 · SUNSET" : formatTime(s.remaining);
      }
      if (this.ui.hudSunBar) {
        const pct = clamp((s.remaining / s.duration) * 100, 0, 100);
        this.ui.hudSunBar.style.width = `${pct.toFixed(1)}%`;
        this.ui.hudSunBar.classList.toggle("urgent", s.remaining <= 20);
      }
    }

    /** Returns ground elevation height (px) for the stone platform under (x, y). */
    getGroundElevation(x, y) {
      let maxElev = 0;
      for (const p of this.stonePlatforms) {
        if (x >= p.x && x <= p.x + p.w && y >= p.y && y <= p.y + p.h) {
          if (p.id === "west-tier-2" || p.id === "east-tier-2") {
            maxElev = Math.max(maxElev, 18);
          } else {
            maxElev = Math.max(maxElev, p.elevation);
          }
        }
      }
      return maxElev;
    }

    /** Triggers an upward leap impulse when grounded on a court floor or platform. */
    tryPlayerLeap() {
      const p = this.player;
      if (p.z <= p.groundZ + 1.5) {
        p.vz = 370;
        p.landSquash = -0.18;
        this.spawnSandPuff(p.x, p.y - p.groundZ, 6);
      }
    }

    /** Returns the interactive sandstone obelisk if the player is inside its interactionRadius. */
    getInteractiveObeliskInRange() {
      const p = this.player;
      let closest = null;
      let closestDist = Infinity;
      for (const iob of this.interactiveObelisks) {
        const dist = Math.hypot(iob.x - p.x, iob.y - p.y);
        if (dist <= iob.interactionRadius + p.radius && dist < closestDist) {
          closest = iob;
          closestDist = dist;
        }
      }
      return closest;
    }

    /** Calculates the rounded iris aperture opening percentage (0..100) for an obelisk. */
    calculateOpeningPercentage(iob) {
      return Math.round(clamp(iob.displayOpen, 0, 1) * 100);
    }

    /** Calculates projected silhouette opening, light-direction offset, and sharpness %. */
    updateSilhouetteSystem(dt) {
      const [node1, node2] = this.interactiveObelisks;
      if (!node1 || !node2) {
        return;
      }

      const sil = this.silhouette;
      const angDiff1 = Math.abs(((node1.displayRotation - node1.targetRotation + 540) % 360) - 180) / 180;
      const angDiff2 = Math.abs(((node2.displayRotation - node2.targetRotation + 540) % 360) - 180) / 180;
      const align1 = clamp(1 - angDiff1 * 1.4, 0.15, 1);
      const align2 = clamp(1 - angDiff2 * 1.4, 0.15, 1);
      const alignmentFactor = align1 * (this.lightNetwork.relayActive ? align2 : 0.35);

      const avgOpen = (node1.displayOpen + node2.displayOpen) * 0.5;
      const goalRadius = sil.targetRadius * (0.18 + 0.82 * avgOpen) * (0.35 + 0.65 * alignmentFactor);

      // Light direction shifts silhouette off-center when sun dips or nodes are misaligned
      const sunDirX = clamp((this.sunlight.x - COURT_BOUNDS.centerX) / 500, -1, 1);
      const sunDirY = clamp((this.sunlight.y - 120) / 160, -1, 1);
      const misalignSkew = 1 - alignmentFactor;
      const windOffsetX = this.getWindProjectionOffset();
      const goalOffX =
        (sunDirX * 14 + (node2.displayRotation - node2.targetRotation) * 0.04) * misalignSkew +
        windOffsetX +
        this.silhouetteChallenge.windTrim;
      const goalOffY = (sunDirY * 10 + (node1.displayRotation - node1.targetRotation) * 0.03) * misalignSkew;

      const damp = 1 - Math.exp(-8 * dt);
      sil.projectedRadius = lerp(sil.projectedRadius, goalRadius, damp);
      sil.offsetX = lerp(sil.offsetX, goalOffX, damp);
      sil.offsetY = lerp(sil.offsetY, goalOffY, damp);

      const focusScore = clamp(((node1.displayFocus + node2.displayFocus) * 0.5) / 0.85, 0, 1);
      const sizeMatch = 1 - clamp(Math.abs(sil.projectedRadius - sil.targetRadius) / sil.targetRadius, 0, 1);
      const sunFactor = 0.75 + 0.25 * this.sunlight.brightness;
      const windClarity = 1 - this.desertWind.intensity * 0.07 - this.desertWind.gustFactor * 0.16;
      const sandClarity = 1 - this.erosion.projectionCover * 0.18;
      const rawSharpness =
        alignmentFactor * (0.45 * focusScore + 0.55 * sizeMatch) * sunFactor * windClarity * sandClarity;

      sil.sharpness = lerp(sil.sharpness, clamp(rawSharpness, 0, 1), damp);
      sil.sharpnessPercent = Math.round(sil.sharpness * 100);
      sil.penumbraWidth = lerp(20, 1.5, sil.sharpness);

      this.updateSharpnessHud();
    }

    /** Returns the lateral wind displacement applied to the projected silhouette. */
    getWindProjectionOffset() {
      return (
        this.desertWind.dirX * this.desertWind.effectiveIntensity * 10 +
        this.desertWind.dirY * this.desertWind.gustFactor * 3
      );
    }

    /** Advances or rewinds the ordered six-stage challenge as world conditions change. */
    updateSilhouetteChallenge(dt) {
      const challenge = this.silhouetteChallenge;
      challenge.feedbackTimer = Math.max(0, challenge.feedbackTimer - dt);
      challenge.windTrimTarget = clamp(Math.round(-this.getWindProjectionOffset()), -12, 12);

      if (challenge.completed) {
        this.updateSilhouetteChallengeHud();
        return;
      }

      const [node1, node2] = this.interactiveObelisks;
      const previousStage = challenge.stageIndex;
      if (challenge.stageIndex >= 1 && node1.rotation !== node1.targetRotation) {
        challenge.stageIndex = 0;
      } else if (challenge.stageIndex >= 2 && node1.focus < node1.requiredFocus) {
        challenge.stageIndex = 1;
      } else if (
        challenge.stageIndex >= 3 &&
        (node2.rotation !== node2.targetRotation || node2.focus < node2.requiredFocus)
      ) {
        challenge.stageIndex = 2;
      } else if (challenge.stageIndex >= 4 && !this.lightNetwork.projectionActive) {
        challenge.stageIndex = 3;
      } else if (
        challenge.stageIndex >= 5 &&
        Math.abs(challenge.windTrim - challenge.windTrimTarget) > WIND_TRIM_TOLERANCE
      ) {
        challenge.stageIndex = 4;
      }

      if (challenge.stageIndex < previousStage) {
        challenge.feedback =
          challenge.stageIndex === 3
            ? "The tide or relay shifted; wait for the flood window again."
            : "An alignment shifted; restore the earlier obelisk settings.";
        challenge.feedbackTimer = 2.4;
      }

      if (challenge.stageIndex === 3 && this.lightNetwork.projectionActive) {
        challenge.stageIndex = 4;
        challenge.feedback = "Flood relay synchronized. Compensate for the wind with Z/X.";
        challenge.feedbackTimer = 2.4;
      }

      if (
        challenge.stageIndex === 4 &&
        challenge.windTrimTouched &&
        Math.abs(challenge.windTrim - challenge.windTrimTarget) <= WIND_TRIM_TOLERANCE
      ) {
        challenge.stageIndex = 5;
        challenge.feedback = "Wind compensated. Match the silhouette, then capture with F.";
        challenge.feedbackTimer = 2.4;
      }

      this.updateSilhouetteChallengeHud();
    }

    /** Adjusts the lateral wind compensation used by the projected silhouette. */
    adjustWindTrim(delta) {
      const challenge = this.silhouetteChallenge;
      if (challenge.completed || (challenge.stageIndex !== 4 && challenge.stageIndex !== 5)) {
        return;
      }
      challenge.windTrim = clamp(challenge.windTrim + delta, -12, 12);
      challenge.windTrimTouched = true;
      challenge.feedbackTimer = 0;
      this.updateSilhouetteChallengeHud();
    }

    /** Validates the silhouette capture and records a reproducible 0–100 alignment score. */
    captureSilhouette() {
      const challenge = this.silhouetteChallenge;
      if (challenge.completed) {
        return true;
      }
      if (challenge.stageIndex !== 5) {
        challenge.feedback = "Complete the tide and wind stages before capturing.";
        challenge.feedbackTimer = 2.4;
        this.updateSilhouetteChallengeHud();
        return false;
      }

      const sil = this.silhouette;
      const radiusError = Math.abs(sil.projectedRadius - sil.targetRadius);
      const centerError = Math.hypot(sil.offsetX, sil.offsetY);
      const windError = Math.abs(challenge.windTrim - challenge.windTrimTarget);
      const issues = [];

      if (!this.environment.ready || !this.lightNetwork.projectionActive) {
        issues.push("restore the flood relay");
      }
      if (windError > WIND_TRIM_TOLERANCE) {
        issues.push("re-trim for the current wind");
      }
      if (radiusError > SILHOUETTE_RADIUS_TOLERANCE) {
        issues.push("match the dashed target size");
      }
      if (centerError > SILHOUETTE_CENTER_TOLERANCE) {
        issues.push("center the projection");
      }
      if (sil.sharpnessPercent < SILHOUETTE_MIN_SHARPNESS) {
        issues.push(`raise sharpness to ${SILHOUETTE_MIN_SHARPNESS}%`);
      }

      if (issues.length > 0) {
        challenge.feedback = `CAPTURE REJECTED · ${issues.join(" · ")}`;
        challenge.feedbackTimer = 3;
        this.sound.playGlyphError();
        this.updateSilhouetteChallengeHud();
        return false;
      }
      this.sound.playCaptureSuccess();
      sil.captureFlash = 1;

      const sizeAccuracy = clamp(1 - radiusError / (sil.targetRadius * 0.25), 0, 1);
      const centerAccuracy = clamp(1 - centerError / 20, 0, 1);
      const sharpnessAccuracy = clamp(sil.sharpnessPercent / 100, 0, 1);
      const windAccuracy = clamp(1 - windError / (WIND_TRIM_TOLERANCE + 1), 0, 1);
      challenge.captureScore = Math.round(
        (sizeAccuracy * 0.3 +
          centerAccuracy * 0.25 +
          sharpnessAccuracy * 0.25 +
          windAccuracy * 0.2) *
          100,
      );
      challenge.completed = true;
      challenge.stageIndex = 6;
      challenge.feedback = `CAPTURE VALIDATED · ALIGNMENT SCORE ${challenge.captureScore}/100`;
      challenge.feedbackTimer = 0;
      this.ui.victoryAlignmentScore.textContent = `${challenge.captureScore} / 100`;
      this.interactPulses.push({
        x: COURT_BOUNDS.centerX,
        y: 354,
        radius: 24,
        maxRadius: 100,
        life: 0,
        duration: 0.72,
        color: "#68ffe3",
      });
      this.updateSilhouetteChallengeHud();
      return true;
    }

    /** Refreshes the stage tracker, live validation metrics, and final score display. */
    updateSilhouetteChallengeHud() {
      const challenge = this.silhouetteChallenge;
      if (!challenge || !this.ui.challengeHud) {
        return;
      }

      const progressText = challenge.completed ? "6/6 · CAPTURED" : `${challenge.stageIndex + 1}/6`;
      if (this.ui.challengeProgress.textContent !== progressText) {
        this.ui.challengeProgress.textContent = progressText;
      }
      this.ui.challengeSteps.forEach((step, index) => {
        step.classList.toggle("complete", challenge.completed || index < challenge.stageIndex);
        step.classList.toggle("current", !challenge.completed && index === challenge.stageIndex);
      });

      let status = challenge.feedback;
      if (!challenge.completed && challenge.feedbackTimer <= 0) {
        const [node1, node2] = this.interactiveObelisks;
        const centerError = Math.hypot(this.silhouette.offsetX, this.silhouette.offsetY);
        if (challenge.stageIndex === 0) {
          status = "Activate the West obelisk with SPACE.";
        } else if (challenge.stageIndex === 1) {
          status = `Focus the West aperture to 75% · now ${Math.round(node1.focus * 100)}%.`;
        } else if (challenge.stageIndex === 2) {
          status = `Align East to ${node2.targetRotation}° and focus to 75% · ${Math.round(node2.focus * 100)}%.`;
        } else if (challenge.stageIndex === 3) {
          status = `Wait for FLOOD ≥72% · tide ${this.tide.state} ${Math.round(this.tide.level * 100)}%.`;
        } else if (challenge.stageIndex === 4) {
          status = `Wind trim ${challenge.windTrim}px · target ${challenge.windTrimTarget}px · Z/X.`;
        } else {
          status =
            `Radius ${Math.round(this.silhouette.projectedRadius)}/${this.silhouette.targetRadius} · ` +
            `center ${Math.round(centerError)}px · sharp ${this.silhouette.sharpnessPercent}% · press F.`;
        }
      }

      const scoreText =
        challenge.captureScore === null
          ? "ALIGNMENT SCORE —"
          : `ALIGNMENT SCORE ${challenge.captureScore} / 100`;
      if (this.ui.challengeStatus.textContent !== status) {
        this.ui.challengeStatus.textContent = status;
      }
      if (this.ui.challengeScore.textContent !== scoreText) {
        this.ui.challengeScore.textContent = scoreText;
      }
    }

    /** Checks fragment collection, error flash decay, and full puzzle/sunlight win-loss. */
    updateGlyphPuzzle(dt) {
      const gp = this.glyphPuzzle;
      const p = this.player;

      if (gp.errorFlash > 0) {
        gp.errorFlash = Math.max(0, gp.errorFlash - dt);
        if (gp.errorFlash === 0) {
          this.sound.playFragmentPickup();
          this.updateGlyphPuzzleHud();
        }
      }

      for (const frag of gp.fragments) {
        if (frag.collected) {
          continue;
        }
        const dist = Math.hypot(p.x - frag.x, p.y - frag.y);
        if (dist <= p.radius + 22) {
          frag.collected = true;
          this.interactPulses.push({
            x: frag.x,
            y: frag.y - 10,
            radius: 10,
            maxRadius: 56,
            life: 0,
            duration: 0.45,
            color: "#68ffe3",
          });
          for (let i = 0; i < 10; i += 1) {
            const a = (i / 10) * Math.PI * 2;
            p.particles.push({
              x: frag.x,
              y: frag.y - 10,
              vx: Math.cos(a) * 60,
              vy: Math.sin(a) * 45 - 15,
              life: 0,
              duration: 0.42,
              size: 2.5,
              color: "#68ffe3",
              isGlyph: true,
            });
          }
          this.sound.playFragmentPickup();
          this.updateGlyphPuzzleHud();
        }
      }

      // Sunset timeout triggers GAME-OVER (unless THE LAST LIGHT sequence is already resolving)
      if (this.sunlight.remaining <= 0 && !this.lastLight.active) {
        this.setState(GameState.GAME_OVER);
        return;
      }

      // Trigger Phase 19 Final Boss Challenge: THE LAST LIGHT once glyphs and initial capture complete
      if (
        gp.solved &&
        this.silhouetteChallenge.completed &&
        !this.lastLight.active &&
        !this.lastLight.completed
      ) {
        this.startLastLightChallenge();
      }
    }

    /** Creates the Phase 19 Final Boss Challenge ("THE LAST LIGHT") state. */
    createLastLightState() {
      return {
        active: false,
        completed: false,
        duration: 32,
        remaining: 32,
        holdProgress: 0,
        outcomePending: null,
        sequenceTimer: 0,
        requirements: {
          obelisks: false,
          focus: false,
          tide: false,
          silhouette: false,
          glyphs: false,
        },
      };
    }

    /** Begins THE LAST LIGHT final challenge with heightened wind, tide, sunlight & aperture demands. */
    startLastLightChallenge() {
      const ll = this.lastLight;
      ll.active = true;
      ll.remaining = ll.duration;
      ll.holdProgress = 0;
      ll.outcomePending = null;
      ll.sequenceTimer = 0;

      for (const iob of this.interactiveObelisks) {
        iob.requiredFocus = 0.85;
        iob.apertureOpen = 0.42;
        iob.focus = 0.42;
        iob.rotation = (iob.targetRotation + 90) % 360;
        this.refreshObeliskStatus(iob);
      }
      this.desertWind.gustTimer = 0.4;
      this.tide.timer = Math.min(this.tide.timer, 4.5);
      this.sound.playObeliskActivate();
      this.interactPulses.push({
        x: COURT_BOUNDS.centerX,
        y: COURT_BOUNDS.centerY,
        radius: 24,
        maxRadius: 220,
        life: 0,
        duration: 0.75,
        color: "#ff9b5e",
      });
      this.updateNodeAlignmentHud();
      this.updateLastLightHud();
    }

    /** Updates THE LAST LIGHT countdown, 5-part simultaneous requirements, and victory/game-over sequences. */
    updateLastLight(dt) {
      const ll = this.lastLight;
      if (!ll.active) {
        return;
      }

      if (ll.outcomePending === "VICTORY") {
        ll.sequenceTimer += dt;
        if (ll.sequenceTimer >= 1.35) {
          ll.active = false;
          ll.completed = true;
          this.setState(GameState.VICTORY);
        }
        return;
      }

      if (ll.outcomePending === "GAME_OVER") {
        ll.sequenceTimer += dt;
        if (ll.sequenceTimer >= 1.2) {
          ll.active = false;
          this.setState(GameState.GAME_OVER);
        }
        return;
      }

      ll.remaining = Math.max(0, ll.remaining - dt);
      const [node1, node2] = this.interactiveObelisks;
      const reqs = ll.requirements;
      reqs.obelisks = Boolean(node1 && node2 && node1.status === "ALIGNED" && node2.status === "ALIGNED");
      reqs.focus = Boolean(
        node1 &&
          node2 &&
          node1.focus >= node1.requiredFocus &&
          node2.focus >= node2.requiredFocus
      );
      reqs.tide = this.isTideSynchronized();
      reqs.silhouette = Boolean(
        this.lightNetwork.projectionActive && this.silhouette.sharpnessPercent >= SILHOUETTE_MIN_SHARPNESS
      );
      reqs.glyphs = Boolean(this.glyphPuzzle.solved);

      const allMet = reqs.obelisks && reqs.focus && reqs.tide && reqs.silhouette && reqs.glyphs;
      if (allMet) {
        ll.holdProgress = Math.min(1, ll.holdProgress + dt);
        if (ll.holdProgress >= 1) {
          ll.outcomePending = "VICTORY";
          ll.sequenceTimer = 0;
          this.silhouette.captureFlash = 1;
          this.sound.playCaptureSuccess();
          this.interactPulses.push({
            x: COURT_BOUNDS.centerX,
            y: COURT_BOUNDS.centerY,
            radius: 20,
            maxRadius: 280,
            life: 0,
            duration: 1.1,
            color: "#6fffe3",
          });
        }
      } else {
        ll.holdProgress = Math.max(0, ll.holdProgress - dt * 1.4);
      }

      if ((ll.remaining <= 0 || this.sunlight.remaining <= 0) && !ll.outcomePending) {
        ll.outcomePending = "GAME_OVER";
        ll.sequenceTimer = 0;
        this.sound.playGlyphError();
      }

      this.updateLastLightHud();
    }

    /** Synchronizes THE LAST LIGHT final countdown banner and requirement pills. */
    updateLastLightHud() {
      const ll = this.lastLight;
      if (!this.ui.lastLightBanner) {
        return;
      }
      const visible = this.state === GameState.PLAYING && ll.active;
      this.ui.lastLightBanner.classList.toggle("hidden", !visible);
      this.ui.lastLightBanner.classList.toggle("urgent", visible && ll.remaining <= 12);
      if (!visible) {
        return;
      }
      if (this.ui.lastLightTimer) {
        this.ui.lastLightTimer.textContent = ll.outcomePending === "VICTORY"
          ? "ALIGNED"
          : `${ll.remaining.toFixed(1)}s`;
      }
      for (const el of this.ui.lastLightReqs) {
        const key = el.dataset.req;
        el.classList.toggle("met", Boolean(ll.requirements[key]));
      }
    }

    /** Validates and activates a collected glyph symbol inside the HUD sequence panel. */
    activateGlyphInHud(glyphType) {
      const gp = this.glyphPuzzle;
      const frag = gp.fragments.find((f) => f.type === glyphType);
      if (!frag || !frag.collected || gp.solved) {
        return;
      }
      if (gp.activatedSequence.includes(glyphType)) {
        return;
      }

      const expected = gp.targetSequence[gp.activatedSequence.length];
      if (glyphType === expected) {
        gp.activatedSequence.push(glyphType);
        gp.errorFlash = 0;
        this.sound.playGlyphChime(gp.activatedSequence.length - 1);

        this.interactPulses.push({
          x: COURT_BOUNDS.centerX,
          y: COURT_BOUNDS.centerY,
          radius: 16,
          maxRadius: 112,
          life: 0,
          duration: 0.48,
          color: "#49e3c6",
        });

        if (gp.activatedSequence.length === gp.targetSequence.length) {
          gp.solved = true;
        }
      } else {
        // Incorrect order resets activated sequence while preserving collected fragments
        gp.activatedSequence = [];
        gp.errorFlash = 0.85;
        this.sound.playGlyphError();
      }

      this.updateGlyphPuzzleHud();
      if (document.activeElement instanceof HTMLElement && this.state === GameState.PLAYING) {
        document.activeElement.blur();
      }
    }

    /** Synchronizes the interactive Glyph Sequence HUD buttons, steps, and status text. */
    updateGlyphPuzzleHud() {
      const gp = this.glyphPuzzle;
      const collectedSet = new Set(gp.fragments.filter((f) => f.collected).map((f) => f.type));
      const collectedCount = collectedSet.size;

      for (const btn of this.ui.glyphButtons) {
        const g = btn.dataset.glyph;
        const isCollected = collectedSet.has(g);
        const isActivated = gp.activatedSequence.includes(g);
        btn.disabled = !isCollected || gp.solved || isActivated;
        btn.classList.toggle("locked", !isCollected);
        btn.classList.toggle("activated", isActivated);
      }

      this.ui.glyphSeqSteps.forEach((stepEl, idx) => {
        stepEl.classList.toggle("done", idx < gp.activatedSequence.length);
      });

      this.ui.glyphHud.classList.toggle("error", gp.errorFlash > 0);
      this.ui.glyphHud.classList.toggle("solved", gp.solved);
      this.ui.glyphHudStatus.classList.toggle("error", gp.errorFlash > 0);
      this.ui.glyphHudStatus.classList.toggle("solved", gp.solved);

      if (gp.errorFlash > 0) {
        this.ui.glyphHudStatus.textContent = "WRONG ORDER · RESET";
      } else if (gp.solved) {
        this.ui.glyphHudStatus.textContent = "SEQUENCE VALIDATED";
      } else if (collectedCount < gp.fragments.length) {
        this.ui.glyphHudStatus.textContent = `${collectedCount}/4 FOUND`;
      } else {
        this.ui.glyphHudStatus.textContent = `${gp.activatedSequence.length}/4 ACTIVE`;
      }
      this.updateGlyphProgressHud();
    }

    /** Updates the Phase 17 top-bar glyph activation progress readout. */
    updateGlyphProgressHud() {
      if (!this.ui.hudGlyphProgress || !this.glyphPuzzle) {
        return;
      }
      const gp = this.glyphPuzzle;
      const collectedCount = new Set(gp.fragments.filter((f) => f.collected).map((f) => f.type)).size;
      const activeCount = gp.activatedSequence.length;
      if (gp.solved) {
        this.ui.hudGlyphProgress.textContent = "4/4 VALIDATED";
      } else {
        this.ui.hudGlyphProgress.textContent = `${collectedCount}/4 FOUND · ${activeCount}/4`;
      }
      this.ui.hudGlyphProgress.classList.toggle("aligned", gp.solved);
      this.ui.hudGlyphProgress.classList.toggle("tuning", !gp.solved && collectedCount > 0);
    }

    /** Updates the Phase 17 Node 1 and Node 2 aperture alignment readouts in the HUD. */
    updateNodeAlignmentHud() {
      const [node1, node2] = this.interactiveObelisks || [];
      const formatNode = (el, node) => {
        if (!el || !node) {
          return;
        }
        const pct = typeof node.openingPercent === "number" ? node.openingPercent : this.calculateOpeningPercentage(node);
        el.textContent = `${Math.round(node.rotation)}°/${node.targetRotation}° · ${pct}% · ${node.status}`;
        const aligned = node.status === "ALIGNED";
        el.classList.toggle("aligned", aligned);
        el.classList.toggle("tuning", !aligned && node.status === "TUNING");
      };
      formatNode(this.ui.hudNode1, node1);
      formatNode(this.ui.hudNode2, node2);
    }

    /** Updates the real-time sharpness percentage readout in the HUD. */
    updateSharpnessHud() {
      if (!this.ui.hudSharpness) {
        return;
      }
      const pct = this.silhouette ? this.silhouette.sharpnessPercent : 0;
      this.ui.hudSharpness.textContent = `${pct}%`;
      this.ui.hudSharpness.classList.toggle("sharp", pct >= 80);
    }

    /** Updates the Two-Node Light Network: Sun -> Node 1 -> Node 2 -> Central Projection Screen. */
    updateLightNetwork(dt) {
      const [node1, node2] = this.interactiveObelisks;
      if (!node1 || !node2) {
        return;
      }

      node1.receivingLight = true;
      const node1Configured = node1.rotation === node1.targetRotation && node1.focus >= node1.requiredFocus;
      const node2Configured = node2.rotation === node2.targetRotation && node2.focus >= node2.requiredFocus;
      const tideSynchronized = this.isTideSynchronized();
      const environmentReady = this.environment.ready;
      const node1Aligned = node1Configured && environmentReady;
      node2.receivingLight = node1Aligned;
      const node2Aligned = node1Aligned && node2Configured;

      this.lightNetwork.node1Aligned = node1Aligned;
      this.lightNetwork.node2Aligned = node2Aligned;
      this.lightNetwork.node1Configured = node1Configured;
      this.lightNetwork.node2Configured = node2Configured;
      this.lightNetwork.tideSynchronized = tideSynchronized;
      this.lightNetwork.environmentReady = environmentReady;
      this.lightNetwork.relayActive = node1Aligned;
      this.lightNetwork.projectionActive = node1Aligned && node2Aligned;

      if (this.lightNetwork.projectionActive) {
        this.lightNetwork.chargeProgress = Math.min(1, this.lightNetwork.chargeProgress + dt * 1.4);
      } else {
        this.lightNetwork.chargeProgress = Math.max(0, this.lightNetwork.chargeProgress - dt * 1.8);
      }

      this.refreshObeliskStatus(node1);
      this.refreshObeliskStatus(node2);
    }

    /** Recomputes an obelisk's activation status and state from dial, focus, and incoming light. */
    refreshObeliskStatus(iob) {
      const dialAligned = iob.rotation === iob.targetRotation;
      const focused = iob.focus >= iob.requiredFocus;
      const tideSynchronized = this.isTideSynchronized();
      iob.tideReady = tideSynchronized;
      iob.environmentReady = this.environment.ready;
      iob.activated = Boolean(iob.receivingLight) && dialAligned && focused && iob.environmentReady;

      if (iob.activated) {
        iob.state = "ACTIVE";
      } else if (dialAligned && focused && !tideSynchronized) {
        iob.state = "WAITING TIDE";
      } else if (dialAligned && focused && !this.environment.ready) {
        iob.state = "WAITING ENVIRONMENT";
      } else if (dialAligned && focused && !iob.receivingLight) {
        iob.state = "WAITING";
      } else if (dialAligned) {
        iob.state = "ALIGNED";
      } else if (iob.rotation === 0 && iob.focus <= 0.02) {
        iob.state = "DORMANT";
      } else {
        iob.state = "TUNING";
      }
    }

    /** Rotates the iris shutter blades and adjusts independent focus via Q (close) and E (open). */
    adjustObeliskIris(iob, openDelta, rotDeltaDeg) {
      iob.apertureOpen = clamp(iob.apertureOpen + openDelta, 0, 1);
      iob.focus = iob.apertureOpen;
      iob.irisRotation += rotDeltaDeg;
      iob.pulseBoost = Math.max(iob.pulseBoost, 0.35);
      this.sound.playIrisTick();
      this.refreshObeliskStatus(iob);
      this.updateNodeAlignmentHud();
      const challenge = this.silhouetteChallenge;
      if (challenge.stageIndex === 1 && iob.nodeIndex === 1 && iob.focus >= iob.requiredFocus) {
        challenge.stageIndex = 2;
        challenge.feedback = "West aperture focused. Align and focus the East obelisk.";
        challenge.feedbackTimer = 2.4;
      } else if (
        challenge.stageIndex === 2 &&
        iob.nodeIndex === 2 &&
        iob.rotation === iob.targetRotation &&
        iob.focus >= iob.requiredFocus
      ) {
        challenge.stageIndex = 3;
        challenge.feedback = "Both obelisks aligned. Wait for the synchronized flood.";
        challenge.feedbackTimer = 2.4;
      }
      this.updateSilhouetteChallengeHud();

      const p = this.player;
      p.interactTimer = Math.max(p.interactTimer, 0.22);
      p.animState = "interaction";
      const dx = iob.x - p.x;
      const dy = iob.y - p.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 1) {
        p.facingX = dx / dist;
        p.facingY = dy / dist;
        if (Math.abs(p.facingX) > 0.15) {
          p.facingDir = p.facingX >= 0 ? 1 : -1;
        }
      }
    }

    /** Rotates an interactive obelisk mechanism (+90°), updating its state and activation status. */
    interactWithObelisk(iob) {
      iob.rotation = (iob.rotation + 90) % 360;
      this.sound.playDialClick();
      this.refreshObeliskStatus(iob);
      this.updateNodeAlignmentHud();
      iob.pulseBoost = 1.0;
      if (iob.rotation === iob.targetRotation) {
        this.sound.playObeliskActivate();
        this.interactPulses.push({
          x: iob.x,
          y: iob.y - 26,
          radius: 14,
          maxRadius: 96,
          life: 0,
          duration: 0.55,
          color: "#6fffe3",
        });
      }
      const challenge = this.silhouetteChallenge;
      if (
        challenge.stageIndex === 0 &&
        iob.nodeIndex === 1 &&
        iob.rotation === iob.targetRotation
      ) {
        challenge.stageIndex = 1;
        challenge.feedback = "West obelisk activated. Focus its aperture with E.";
        challenge.feedbackTimer = 2.4;
      } else if (
        challenge.stageIndex === 2 &&
        iob.nodeIndex === 2 &&
        iob.rotation === iob.targetRotation &&
        iob.focus >= iob.requiredFocus
      ) {
        challenge.stageIndex = 3;
        challenge.feedback = "Both obelisks aligned. Wait for the synchronized flood.";
        challenge.feedbackTimer = 2.4;
      }
      this.updateSilhouetteChallengeHud();

      const p = this.player;
      p.interactTimer = p.interactDuration;
      p.animState = "interaction";
      const dx = iob.x - p.x;
      const dy = iob.y - p.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 1) {
        p.facingX = dx / dist;
        p.facingY = dy / dist;
        if (Math.abs(p.facingX) > 0.15) {
          p.facingDir = p.facingX >= 0 ? 1 : -1;
        }
      }

      const pulseColor = iob.activated ? "#49e3c6" : "#f4c870";
      this.interactPulses.push({
        x: iob.x,
        y: iob.y - 12,
        radius: 26,
        maxRadius: iob.interactionRadius,
        life: 0,
        duration: 0.52,
        color: pulseColor,
      });

      for (let i = 0; i < 12; i += 1) {
        const a = (i / 12) * Math.PI * 2;
        const speed = 52 + (i % 3) * 24;
        p.particles.push({
          x: p.x + p.facingX * 10,
          y: p.y - p.z - 22,
          vx: Math.cos(a) * speed,
          vy: Math.sin(a) * speed * 0.7 - 16,
          life: 0,
          duration: 0.42,
          size: 2.5,
          color: pulseColor,
          isGlyph: true,
        });
      }

      this.updateContextualBanner();
    }

    /** Updates the top contextual instruction banner based on Two-Node Light Network status. */
    updateContextualBanner() {
      const iob = this.getInteractiveObeliskInRange();
      const {
        node1Aligned,
        node2Aligned,
        node1Configured,
        node2Configured,
        tideSynchronized,
        environmentReady,
        projectionActive,
        requiredTideLevel,
      } = this.lightNetwork;
      const alignedCount = (node1Aligned ? 1 : 0) + (node2Aligned ? 1 : 0);
      const eventWarnings = [];
      if (this.tide.timer <= 5) {
        eventWarnings.push(`TIDE SHIFT IN ${Math.ceil(this.tide.timer)}s`);
      }
      if (this.desertWind.shiftTimer <= 5) {
        eventWarnings.push(`WIND SHIFT IN ${Math.ceil(this.desertWind.shiftTimer)}s`);
      }
      if (this.desertWind.gustFactor <= 0.05 && this.desertWind.gustTimer <= 5) {
        eventWarnings.push(`GUST IN ${Math.ceil(this.desertWind.gustTimer)}s`);
      }
      const forecastWarning = eventWarnings.length
        ? ` <strong class="tide-warning">${eventWarnings.join(" · ")}</strong>`
        : "";
      const requirements =
        `FLOOD ≥${Math.round(requiredTideLevel * 100)}%, ` +
        `SUNLIGHT ≥${Math.round(ENVIRONMENT_MIN_SUNLIGHT * 100)}%, ` +
        `VISIBILITY ≥${Math.round(ENVIRONMENT_MIN_VISIBILITY * 100)}%`;
      const currentConditions =
        `${this.tide.state} ${Math.round(this.tide.level * 100)}%, ` +
        `sunlight ${Math.round(this.sunlight.brightness * 100)}%, ` +
        `visibility ${Math.round(this.environment.visibility * 100)}%`;

      if (iob) {
        this.ui.contextBanner.classList.add("in-range");
        this.ui.contextBadge.textContent = `NODE ${iob.nodeIndex} · ${iob.state}`;
        this.ui.contextBadge.classList.toggle("active", iob.activated);
        this.ui.contextBadge.classList.toggle("waiting-tide", iob.state === "WAITING TIDE");
        this.ui.contextBadge.classList.toggle(
          "waiting-environment",
          iob.state === "WAITING ENVIRONMENT"
        );

        let extraHint = "";
        if (!environmentReady) {
          extraHint =
            ` · Needs ${requirements} (now ${currentConditions})`;
        }
        if (iob.nodeIndex === 2 && !node1Configured) {
          extraHint += " · Align Node 1 to 90° first";
        }
        this.ui.contextText.innerHTML =
          `<strong>${iob.name}</strong> · Rot: ${iob.rotation}°/${iob.targetRotation}° · ` +
          `Focus: <strong>${iob.focusPercent}%</strong> (≥75%)${extraHint} · ` +
          `<kbd>SPACE</kbd> Rotate · <kbd>Q</kbd>/<kbd>E</kbd> Focus · <kbd>SHIFT</kbd> Leap${forecastWarning}`;
      } else {
        this.ui.contextBanner.classList.remove("in-range");
        this.ui.contextBadge.classList.remove("waiting-tide");
        this.ui.contextBadge.classList.remove("waiting-environment");
        this.ui.contextBadge.textContent = projectionActive
          ? "PROJECTION LOCKED"
          : `${alignedCount}/2 NODES LOCKED`;
        this.ui.contextBadge.classList.toggle("active", projectionActive);
        if (projectionActive) {
          this.ui.contextText.innerHTML =
            `Two-Node Light Network <strong>LOCKED</strong> — high flood, daylight, and visibility conditions are aligned.${forecastWarning}`;
        } else if (node1Configured && node2Configured && !environmentReady) {
          this.ui.contextText.innerHTML =
            `Both apertures are aligned. Projection window: <strong>${requirements}</strong>. Current: ${currentConditions}.${forecastWarning}`;
        } else if (node1Aligned) {
          this.ui.contextText.innerHTML =
            `<strong>Node 1</strong> relaying — align Node 2 to 270° (<kbd>SPACE</kbd>) & Focus ≥75% (<kbd>E</kbd>) during the environmental window.${forecastWarning}`;
        } else if (node1Configured && !environmentReady) {
          this.ui.contextText.innerHTML =
            `Node 1 is aligned. Wait for <strong>${requirements}</strong> (now ${currentConditions}), then align Node 2 to 270° and focus ≥75%.${forecastWarning}`;
        } else {
          this.ui.contextText.innerHTML =
            `Align Node 1 to 90° and Node 2 to 270° (both Focus ≥75%). Projection requires <strong>${requirements}</strong>; avoid moving sand rollers or leap with <kbd>SHIFT</kbd>.${forecastWarning}`;
        }
      }
    }

    /** Triggers the player's interaction/channeling animation and pulses nearby monuments. */
    triggerPlayerInteraction() {
      const iob = this.getInteractiveObeliskInRange();
      if (iob) {
        this.interactWithObelisk(iob);
        return;
      }

      const p = this.player;
      p.interactTimer = p.interactDuration;
      p.animState = "interaction";

      const target = this.findNearestInteractable();
      if (target) {
        const dx = target.x - p.x;
        const dy = target.y - p.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 1) {
          p.facingX = dx / dist;
          p.facingY = dy / dist;
          if (Math.abs(p.facingX) > 0.15) {
            p.facingDir = p.facingX >= 0 ? 1 : -1;
          }
        }
        if (target.ref) {
          target.ref.pulseBoost = 1.0;
        }
      }

      const palette = this.getGlyphPalette();
      this.interactPulses.push({
        x: p.x + p.facingX * 14,
        y: p.y - p.z - 22 + p.facingY * 8,
        radius: 10,
        maxRadius: 88,
        life: 0,
        duration: 0.48,
        color: palette.core,
      });

      for (let i = 0; i < 10; i += 1) {
        const a = (i / 10) * Math.PI * 2;
        const speed = 48 + (i % 3) * 26;
        p.particles.push({
          x: p.x + p.facingX * 10,
          y: p.y - p.z - 22,
          vx: Math.cos(a) * speed,
          vy: Math.sin(a) * speed * 0.7 - 14,
          life: 0,
          duration: 0.38 + (i % 2) * 0.12,
          size: 2.4,
          color: palette.core,
          isGlyph: true,
        });
      }
    }

    /** Toggles collision bounds, triggers, and contact normal visualization. */
    toggleColliderDebug() {
      this.debugColliders = !this.debugColliders;
      const btn = document.getElementById("btn-toggle-debug");
      if (btn) {
        btn.classList.toggle("active", this.debugColliders);
        btn.setAttribute("aria-pressed", String(this.debugColliders));
      }
      if (this.ui.settingColliders) {
        this.ui.settingColliders.checked = this.debugColliders;
      }
      if (document.activeElement instanceof HTMLElement && this.state === GameState.PLAYING) {
        document.activeElement.blur();
      }
    }

    /** Finds the closest overlapping circular interaction zone collider. */
    findNearestInteractable() {
      const p = this.player;
      let best = null;
      let bestDist = Infinity;

      for (const zone of this.colliders.interactions) {
        if (!testCircleVsCircle(p.x, p.y, p.radius, zone.x, zone.y, zone.radius)) {
          continue;
        }
        const d = Math.hypot(zone.x - p.x, zone.y - p.y);
        if (d < bestDist) {
          bestDist = d;
          best = {
            id: zone.label,
            zoneId: zone.id,
            x: zone.x,
            y: zone.y,
            promptY: zone.meta.promptY,
            ref: zone.meta.ref,
          };
        }
      }
      return best;
    }

    spawnSandPuff(x, y, count = 4) {
      for (let i = 0; i < count; i += 1) {
        const angle = Math.PI + (Math.random() - 0.5) * Math.PI;
        const speed = 18 + Math.random() * 34;
        this.player.particles.push({
          x: x + (Math.random() - 0.5) * 10,
          y: y + (Math.random() - 0.5) * 4,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed * 0.4 - 12,
          life: 0,
          duration: 0.34 + Math.random() * 0.16,
          size: 2 + Math.random() * 2.2,
          color: "rgba(235, 198, 138, 0.85)",
          isGlyph: false,
        });
      }
    }

    /** Updates player movement physics (acceleration, friction, gravity, boundaries, animation). */
    updatePlayer(dt) {
      const p = this.player;
      p.animTime += dt;
      if (p.landSquash > 0) {
        p.landSquash = Math.max(0, p.landSquash - dt * 1.8);
      } else if (p.landSquash < 0) {
        p.landSquash = Math.min(0, p.landSquash + dt * 1.4);
      }

      // 1. Read WASD + Arrow key directional input
      let inputX = 0;
      let inputY = 0;
      if (this.keysDown.has("a") || this.keysDown.has("arrowleft")) inputX -= 1;
      if (this.keysDown.has("d") || this.keysDown.has("arrowright")) inputX += 1;
      if (this.keysDown.has("w") || this.keysDown.has("arrowup")) inputY -= 1;
      if (this.keysDown.has("s") || this.keysDown.has("arrowdown")) inputY += 1;

      const inputMag = Math.hypot(inputX, inputY);
      if (inputMag > 0) {
        inputX /= inputMag;
        inputY /= inputMag;
        p.facingX = inputX;
        p.facingY = inputY;
        if (Math.abs(inputX) > 0.05) {
          p.facingDir = inputX > 0 ? 1 : -1;
        }
      }

      // 2. Acceleration, friction, and max-speed clamping
      const grounded = p.z <= p.groundZ + 0.5;
      const accel = grounded ? 1950 : 1150;
      const friction = grounded ? 10.5 : 2.6;
      const maxSpeed = 245;

      p.vx += inputX * accel * dt;
      p.vy += inputY * accel * dt;

      const damping = Math.exp(-friction * dt);
      if (inputX === 0) p.vx *= damping;
      if (inputY === 0) p.vy *= damping;

      const speed = Math.hypot(p.vx, p.vy);
      if (speed > maxSpeed) {
        const scale = maxSpeed / speed;
        p.vx *= scale;
        p.vy *= scale;
      } else if (inputMag === 0 && speed < 5) {
        p.vx = 0;
        p.vy = 0;
      }

      // 3. Integrate horizontal position & resolve court/screen boundaries + obstacles
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      this.resolvePlayerCollisions();

      // 4. Platform elevation & vertical gravity
      const prevGroundZ = p.groundZ;
      p.groundZ = this.getGroundElevation(p.x, p.y);
      if (p.groundZ > prevGroundZ && p.z >= prevGroundZ - 0.5 && p.groundZ - p.z <= 12) {
        // Smoothly step up low sandstone risers when walking onto platforms
        p.z = p.groundZ;
      }

      const GRAVITY = 1080;
      if (p.z > p.groundZ || p.vz > 0) {
        p.vz -= GRAVITY * dt;
        p.z += p.vz * dt;
        if (p.z <= p.groundZ) {
          if (p.vz < -140) {
            p.landSquash = 0.28;
            this.spawnSandPuff(p.x, p.y - p.groundZ, 5);
          }
          p.z = p.groundZ;
          p.vz = 0;
        }
      } else {
        p.z = p.groundZ;
      }

      // 5. Animation state machine (interaction > walking > idle)
      if (p.interactTimer > 0) {
        p.interactTimer = Math.max(0, p.interactTimer - dt);
      }

      const currentSpeed = Math.hypot(p.vx, p.vy);
      if (p.interactTimer > 0) {
        p.animState = "interaction";
      } else if (currentSpeed > 14) {
        p.animState = "walking";
        p.walkCycle += currentSpeed * dt * 0.068;
        if (grounded) {
          p.stepDustTimer += dt;
          if (p.stepDustTimer >= 0.22) {
            p.stepDustTimer = 0;
            this.spawnSandPuff(p.x, p.y - p.groundZ, 2);
          }
        }
      } else {
        p.animState = "idle";
        p.stepDustTimer = 0.14;
      }

      this.nearestInteractable = this.findNearestInteractable();

      this.overlappingZones.clear();
      for (const stair of this.colliders.stairs) {
        if (testCircleVsAABB(p.x, p.y, p.radius, stair)) {
          this.overlappingZones.add(stair.id);
        }
      }
      for (const zone of this.colliders.interactions) {
        if (testCircleVsCircle(p.x, p.y, p.radius, zone.x, zone.y, zone.radius)) {
          this.overlappingZones.add(zone.id);
        }
      }
    }

    /**
     * Resolves player collisions against stone walls, solid platform risers,
     * obelisks/stele/braziers, and water boundaries using AABB & Circle colliders.
     */
    resolvePlayerCollisions() {
      const p = this.player;
      this.activeCollisions = [];

      // Identify any platform accessible via its carved stone stairs
      const stairAccessPlatforms = new Set();
      for (const stair of this.colliders.stairs) {
        if (testCircleVsAABB(p.x, p.y, p.radius, stair)) {
          stairAccessPlatforms.add(stair.meta.platformId);
        }
      }

      const solidObstacles = [
        ...this.colliders.walls,
        ...this.colliders.obelisks,
        ...this.colliders.water,
        ...(p.z < p.groundZ + 22 ? this.colliders.environmental : []),
        ...this.colliders.platforms.filter(
          (plat) =>
            p.z < plat.meta.topZ - 6 && !stairAccessPlatforms.has(plat.meta.platformId)
        ),
      ];

      // Two solver passes ensure smooth corner sliding when wedged between two colliders
      for (let pass = 0; pass < 2; pass += 1) {
        for (const collider of solidObstacles) {
          const hit =
            collider.shape === "aabb"
              ? resolveCircleVsAABB(p.x, p.y, p.radius, collider)
              : resolveCircleVsCircle(p.x, p.y, p.radius, collider.x, collider.y, collider.radius);

          if (!hit) {
            continue;
          }

          p.x = hit.x;
          p.y = hit.y;

          // Slide smoothly along the collision surface by removing inward velocity
          const vn = p.vx * hit.nx + p.vy * hit.ny;
          if (vn < 0) {
            p.vx -= vn * hit.nx;
            p.vy -= vn * hit.ny;
          }

          if (pass === 0) {
            this.activeCollisions.push({
              id: collider.id,
              kind: collider.kind,
              nx: hit.nx,
              ny: hit.ny,
              x: p.x - hit.nx * p.radius,
              y: p.y - hit.ny * p.radius,
            });
          }
        }
      }
    }

    updatePlayerParticles(dt) {
      const next = [];
      for (const pt of this.player.particles) {
        pt.life += dt;
        if (pt.life < pt.duration) {
          pt.x += pt.vx * dt;
          pt.y += pt.vy * dt;
          pt.vx *= Math.exp(-3.5 * dt);
          pt.vy *= Math.exp(-3.5 * dt);
          next.push(pt);
        }
      }
      this.player.particles = next;
    }

    updateInteractPulses(dt) {
      const next = [];
      for (const pulse of this.interactPulses) {
        pulse.life += dt;
        if (pulse.life < pulse.duration) {
          next.push(pulse);
        }
      }
      this.interactPulses = next;
    }

    /** Returns glyph lighting palette tuned to the active game state. */
    getGlyphPalette() {
      switch (this.state) {
        case GameState.VICTORY:
          return { core: "#68ffe3", glow: "rgba(104, 255, 227, 0.65)", intensity: 1.0 };
        case GameState.GAME_OVER:
          return { core: "#e26541", glow: "rgba(226, 101, 65, 0.42)", intensity: 0.35 };
        case GameState.PAUSED:
          return { core: "#dfb87a", glow: "rgba(223, 184, 122, 0.32)", intensity: 0.5 };
        case GameState.PLAYING:
          return { core: "#49e3c6", glow: "rgba(73, 227, 198, 0.54)", intensity: 0.85 };
        case GameState.MENU:
        default:
          return { core: "#f0c87e", glow: "rgba(240, 200, 126, 0.4)", intensity: 0.6 };
      }
    }

    /** Renders the layered temple environment within a fixed single-screen camera. */
    render() {
      const ctx = this.ctx;
      ctx.setTransform(this.scaleX, 0, 0, this.scaleY, 0, 0);

      // Layers 0-3: Parallax desert sunset sky, distant dunes, and horizon temple ruins
      this.drawParallaxHorizon(ctx);

      // Layer 4: Static sandstone temple court, parapet, and stepped stone platforms
      ctx.drawImage(this.staticTempleCanvas, 0, 0);
      this.drawErosionMarks(ctx);

      const palette = this.getGlyphPalette();

      // Layer 5: Animated sacred water basins, carved glyphs, and ley lines
      this.drawWaterBasins(ctx, palette);
      this.drawTideChannels(ctx);
      this.drawCarvedGlyphsAndChannels(ctx, palette);

      // Layer 6: Central sunken aperture dais & collectible glyph fragments
      this.drawCentralApertureDais(ctx, palette);
      this.drawGlyphFragments(ctx, palette);

      // Layer 7: Depth-sorted monuments, braziers, player character, and sunlight beam network
      this.drawDepthSortedEntities(ctx, palette);
      this.drawSunlightBeamNetwork(ctx);
      this.drawInteractPulses(ctx, palette);
      this.drawInteractPrompt(ctx, palette);

      // Layer 8: Volumetric atmospheric lighting & drifting sand motes
      this.drawAtmosphericLighting(ctx, palette);

      // Layer 9 (Optional): Collision debugging visualization
      if (this.debugColliders) {
        this.drawCollisionDebug(ctx);
      }

      if (this.stateFlash > 0) {
        ctx.fillStyle = `rgba(255, 232, 189, ${this.stateFlash * 0.14})`;
        ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
      }

      // Phase 19: THE LAST LIGHT warning vignette & victory/game-over sequences
      if (this.lastLight && this.lastLight.active && this.state === GameState.PLAYING) {
        const ll = this.lastLight;
        const urgent = ll.remaining <= 12;
        const pulse = 0.5 + 0.5 * Math.sin(this.ambientClock * (urgent ? 7.5 : 3.2));
        const edgeAlpha = (urgent ? 0.26 : 0.12) + pulse * (urgent ? 0.18 : 0.08);
        const vig = ctx.createRadialGradient(
          LOGICAL_WIDTH / 2,
          LOGICAL_HEIGHT / 2,
          LOGICAL_HEIGHT * 0.34,
          LOGICAL_WIDTH / 2,
          LOGICAL_HEIGHT / 2,
          LOGICAL_WIDTH * 0.62
        );
        vig.addColorStop(0, "rgba(0, 0, 0, 0)");
        vig.addColorStop(1, urgent ? `rgba(210, 44, 28, ${edgeAlpha})` : `rgba(225, 112, 42, ${edgeAlpha})`);
        ctx.fillStyle = vig;
        ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

        if (ll.outcomePending === "VICTORY") {
          const t = clamp(ll.sequenceTimer / 1.35, 0, 1);
          ctx.fillStyle = `rgba(145, 255, 232, ${t * 0.42})`;
          ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
        } else if (ll.outcomePending === "GAME_OVER") {
          const t = clamp(ll.sequenceTimer / 1.2, 0, 1);
          ctx.fillStyle = `rgba(12, 6, 8, ${t * 0.78})`;
          ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
        }
      }
    }

    /** Reveals fixed sandstone wear lines gradually as the active wind erodes the court. */
    drawErosionMarks(ctx) {
      if (this.erosion.wear <= 0.015) {
        return;
      }

      ctx.save();
      ctx.strokeStyle = "#49321e";
      ctx.lineWidth = 0.8 + this.erosion.wear * 0.8;
      for (const mark of this.erosion.wearMarks) {
        const reveal = clamp((this.erosion.wear - mark.threshold) * 4, 0, 1);
        if (reveal <= 0) {
          continue;
        }

        const dx = Math.cos(mark.angle) * mark.length;
        const dy = Math.sin(mark.angle) * mark.length;
        ctx.globalAlpha = reveal * (0.18 + this.erosion.wear * 0.26);
        ctx.beginPath();
        ctx.moveTo(mark.x - dx * 0.5, mark.y - dy * 0.5);
        ctx.lineTo(mark.x + dx * 0.12, mark.y + dy * 0.12);
        ctx.lineTo(mark.x + dx * 0.5, mark.y + dy * 0.5);
        ctx.stroke();
      }
      ctx.restore();
    }

    /** Draws a short-lived windblown sand patch that partly covers a carved rune. */
    drawGlyphSandCover(ctx, x, y, size, drift) {
      if (!drift || drift.amount < 0.025) {
        return;
      }

      ctx.save();
      ctx.translate(x + this.desertWind.dirX * size * 0.18, y + this.desertWind.dirY * size * 0.18);
      ctx.rotate(this.desertWind.angle);
      ctx.fillStyle = `rgba(220, 174, 111, ${drift.amount * 0.58})`;
      ctx.beginPath();
      ctx.ellipse(size * 0.12, size * 0.22, size * (0.68 + drift.amount * 0.3), size * 0.34, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgba(246, 213, 160, ${drift.amount * 0.5})`;
      ctx.beginPath();
      ctx.ellipse(-size * 0.35, size * 0.12, size * 0.18, size * 0.1, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    /** Draws temporary windblown drifts along the raised rim of the projection dais. */
    drawProjectionSandCover(ctx) {
      const cover = this.erosion.projectionCover;
      if (cover < 0.025) {
        return;
      }

      ctx.save();
      ctx.rotate(this.desertWind.angle);
      for (let i = 0; i < 5; i += 1) {
        const angle = (i / 5) * Math.PI * 2 + 0.18;
        const x = Math.cos(angle) * 108;
        const y = Math.sin(angle) * 108;
        const patch = cover * (0.72 + 0.28 * Math.sin(this.ambientClock + i * 1.7));
        ctx.fillStyle = `rgba(220, 174, 111, ${patch * 0.68})`;
        ctx.beginPath();
        ctx.ellipse(x, y, 7 + patch * 9, 3.2 + patch * 2.4, angle, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    /** Draws dynamic daylight-to-sunset sky, moving sun, parallax dunes, and blowing sand mist. */
    drawParallaxHorizon(ctx) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, LOGICAL_WIDTH, 220);
      ctx.clip();

      this.drawDynamicSkyAndSun(ctx);

      for (const layer of this.bgLayers) {
        const dx = -PARALLAX_OVERSCAN - this.parallax.x * layer.shiftX;
        const dy = -12 - this.parallax.y * layer.shiftY;
        ctx.drawImage(layer.canvas, dx, dy);
      }

      // Drifting golden sand haze ribbons over distant dunes
      for (const ribbon of this.windRibbons) {
        const rx = ribbon.x - this.parallax.x * 26;
        const ry = ribbon.y - this.parallax.y * 8;
        const grad = ctx.createLinearGradient(rx, ry, rx + ribbon.w, ry);
        grad.addColorStop(0, "rgba(255, 212, 148, 0)");
        grad.addColorStop(0.5, `rgba(255, 212, 148, ${ribbon.alpha})`);
        grad.addColorStop(1, "rgba(255, 212, 148, 0)");
        ctx.fillStyle = grad;
        ctx.fillRect(rx, ry, ribbon.w, ribbon.h);
      }

      ctx.restore();
    }

    /** Renders the dynamic sky gradient and moving desert sun behind the dune silhouettes. */
    drawDynamicSkyAndSun(ctx) {
      const s = this.sunlight;
      const skyGrad = ctx.createLinearGradient(0, 0, 0, 220);
      skyGrad.addColorStop(0, rgbStr(s.skyTop));
      skyGrad.addColorStop(0.55, rgbStr(s.skyMid));
      skyGrad.addColorStop(1, rgbStr(s.skyHorizon));
      ctx.fillStyle = skyGrad;
      ctx.fillRect(0, 0, LOGICAL_WIDTH, 220);

      const sunX = s.x - this.parallax.x * 6;
      const sunY = s.y - this.parallax.y * 3;
      const haloRadius = 155 + (1 - s.progress) * 45;

      const corona = ctx.createRadialGradient(sunX, sunY, 8, sunX, sunY, haloRadius);
      corona.addColorStop(0, rgbStr(s.sunCore, 0.96 * s.brightness));
      corona.addColorStop(0.24, rgbStr(s.sunHalo, 0.58 * s.brightness));
      corona.addColorStop(0.65, rgbStr(s.sunHalo, 0.18 * s.brightness));
      corona.addColorStop(1, rgbStr(s.sunHalo, 0));
      ctx.fillStyle = corona;
      ctx.beginPath();
      ctx.arc(sunX, sunY, haloRadius, 0, Math.PI * 2);
      ctx.fill();

      const discRadius = 24 + s.progress * 6;
      ctx.fillStyle = rgbStr(s.sunCore);
      ctx.beginPath();
      ctx.arc(sunX, sunY, discRadius, 0, Math.PI * 2);
      ctx.fill();
    }

    /** Draws carved glyph symbols etched into stone surfaces and ley lines. */
    drawCarvedGlyphsAndChannels(ctx, palette) {
      ctx.save();
      const pulse = 0.58 + 0.42 * Math.sin(this.ambientClock * 2.2);

      // Energy channels linking obelisks and stele to the central aperture
      ctx.strokeStyle = palette.core;
      ctx.globalAlpha = 0.15 + palette.intensity * 0.16 * pulse;
      ctx.lineWidth = 2;

      for (const ob of this.obelisks) {
        ctx.beginPath();
        ctx.moveTo(ob.x, ob.y);
        ctx.lineTo(COURT_BOUNDS.centerX, COURT_BOUNDS.centerY);
        ctx.stroke();
      }

      // Interactive Obelisk interaction-radius rings + harmonic energy beams
      for (const iob of this.interactiveObelisks) {
        const inRange =
          this.state === GameState.PLAYING &&
          Math.hypot(iob.x - this.player.x, iob.y - this.player.y) <= iob.interactionRadius + this.player.radius;

        ctx.save();
        ctx.setLineDash(inRange ? [10, 6] : [5, 8]);
        ctx.lineDashOffset = inRange ? -this.ambientClock * 22 : 0;
        ctx.strokeStyle = iob.activated ? "#49e3c6" : inRange ? "#f2ce7e" : "rgba(223, 184, 122, 0.32)";
        ctx.globalAlpha = inRange ? 0.65 : iob.activated ? 0.42 : 0.25;
        ctx.lineWidth = inRange ? 2.2 : 1.4;
        ctx.beginPath();
        ctx.arc(iob.x, iob.y, iob.interactionRadius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();

        // Harmonic energy channel linking each interactive obelisk to the central aperture
        ctx.save();
        const isWarm = iob.state === "TUNING" || iob.state === "ALIGNED";
        ctx.strokeStyle = iob.activated ? "#49e3c6" : isWarm ? "#f0c87e" : palette.core;
        ctx.globalAlpha = iob.activated ? 0.65 + 0.25 * pulse : isWarm ? 0.28 + iob.displayOpen * 0.2 : 0.14;
        ctx.lineWidth = iob.activated ? 4 : 2;
        if (iob.activated) {
          ctx.shadowColor = "#49e3c6";
          ctx.shadowBlur = 12;
        }
        ctx.beginPath();
        ctx.moveTo(iob.x, iob.y);
        ctx.lineTo(COURT_BOUNDS.centerX, COURT_BOUNDS.centerY);
        ctx.stroke();
        ctx.restore();
      }

      // Carved floor glyph ring medallions
      for (let i = 0; i < this.carvedFloorGlyphs.length; i += 1) {
        const g = this.carvedFloorGlyphs[i];
        const localPulse = 0.65 + 0.35 * Math.sin(this.ambientClock * 2.4 + g.phase);
        this.drawCarvedGlyphSymbol(ctx, g.x, g.y, 11, g.type, palette, localPulse);
        this.drawGlyphSandCover(ctx, g.x, g.y, 11, this.erosion.glyphDrifts[i]);
      }

      // Carved glyph trim etched onto stone platforms
      let driftIndex = this.carvedFloorGlyphs.length;
      for (const p of this.stonePlatforms) {
        if (!p.glyphs || p.glyphs.length === 0) {
          continue;
        }
        const isWide = p.w >= p.h;
        p.glyphs.forEach((glyphType, idx) => {
          const t = (idx + 1) / (p.glyphs.length + 1);
          const gx = isWide ? p.x + p.w * t : p.x + p.w - 22;
          const gy = isWide ? p.y + p.h - 18 : p.y + p.h * t;
          const localPulse = 0.65 + 0.35 * Math.sin(this.ambientClock * 2.0 + idx);
          this.drawCarvedGlyphSymbol(ctx, gx, gy, 8, glyphType, palette, localPulse);
          this.drawGlyphSandCover(ctx, gx, gy, 8, this.erosion.glyphDrifts[driftIndex]);
          driftIndex += 1;
        });
      }

      ctx.restore();
    }

    /** Shared helper to draw recessed + illuminated carved sandstone glyph symbols. */
    drawCarvedGlyphSymbol(ctx, x, y, size, type, palette, pulse) {
      ctx.save();
      ctx.translate(x, y);

      // Dark stone chisel recess beneath the glowing rune
      ctx.strokeStyle = "rgba(42, 24, 10, 0.72)";
      ctx.lineWidth = 3.2;
      this.traceGlyphPath(ctx, size, type);
      ctx.stroke();

      // Resonant glyph light inside the carved groove
      ctx.strokeStyle = palette.core;
      ctx.shadowColor = palette.core;
      ctx.shadowBlur = 8 * palette.intensity * pulse;
      ctx.globalAlpha = (0.36 + 0.6 * palette.intensity * pulse) * (1 - this.erosion.wear * 0.32);
      ctx.lineWidth = 1.6;
      this.traceGlyphPath(ctx, size, type);
      ctx.stroke();

      ctx.restore();
    }

    traceGlyphPath(ctx, s, type) {
      ctx.beginPath();
      switch (type) {
        case "sun":
          ctx.arc(0, 0, s * 0.65, 0, Math.PI * 2);
          ctx.moveTo(0, -s);
          ctx.lineTo(0, -s * 0.75);
          ctx.moveTo(0, s * 0.75);
          ctx.lineTo(0, s);
          ctx.moveTo(-s, 0);
          ctx.lineTo(-s * 0.75, 0);
          ctx.moveTo(s * 0.75, 0);
          ctx.lineTo(s, 0);
          break;
        case "triad":
          ctx.moveTo(0, -s);
          ctx.lineTo(s * 0.88, s * 0.72);
          ctx.lineTo(-s * 0.88, s * 0.72);
          ctx.closePath();
          ctx.moveTo(0, -s * 0.35);
          ctx.lineTo(0, s * 0.45);
          break;
        case "diamond":
          ctx.moveTo(0, -s);
          ctx.lineTo(s * 0.78, 0);
          ctx.lineTo(0, s);
          ctx.lineTo(-s * 0.78, 0);
          ctx.closePath();
          ctx.moveTo(-s * 0.42, 0);
          ctx.lineTo(s * 0.42, 0);
          break;
        case "chevron":
          ctx.moveTo(-s * 0.75, -s * 0.25);
          ctx.lineTo(0, -s * 0.9);
          ctx.lineTo(s * 0.75, -s * 0.25);
          ctx.moveTo(-s * 0.75, s * 0.45);
          ctx.lineTo(0, -s * 0.2);
          ctx.lineTo(s * 0.75, s * 0.45);
          break;
        case "wave":
          ctx.moveTo(-s, 0);
          ctx.quadraticCurveTo(-s * 0.5, -s * 0.65, 0, 0);
          ctx.quadraticCurveTo(s * 0.5, s * 0.65, s, 0);
          break;
        case "eye":
        default:
          ctx.ellipse(0, 0, s, s * 0.58, 0, 0, Math.PI * 2);
          ctx.moveTo(s * 0.28, 0);
          ctx.arc(0, 0, s * 0.28, 0, Math.PI * 2);
          break;
      }
    }

    /** Renders the central sunken dais and counter-rotating glyph aperture seal. */
    drawCentralApertureDais(ctx, palette) {
      const cx = COURT_BOUNDS.centerX;
      const cy = COURT_BOUNDS.centerY;

      ctx.save();
      ctx.translate(cx, cy);

      // Cast drop shadow & stepped stone dais ring
      ctx.fillStyle = "rgba(24, 14, 6, 0.45)";
      ctx.beginPath();
      ctx.arc(5, 7, 124, 0, Math.PI * 2);
      ctx.fill();

      const daisGrad = ctx.createRadialGradient(-22, -22, 12, 0, 0, 122);
      daisGrad.addColorStop(0, "#dbaf74");
      daisGrad.addColorStop(0.65, "#9c6e3b");
      daisGrad.addColorStop(1, "#624120");
      ctx.fillStyle = daisGrad;
      ctx.beginPath();
      ctx.arc(0, 0, 122, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#3a2512";
      ctx.lineWidth = 3;
      ctx.stroke();

      // Inner recessed sandstone projection screen disc
      const pitGrad = ctx.createRadialGradient(0, 0, 8, 0, 0, 94);
      pitGrad.addColorStop(0, "#3d2a18");
      pitGrad.addColorStop(0.75, "#2b1c11");
      pitGrad.addColorStop(1, "#49311c");
      ctx.fillStyle = pitGrad;
      ctx.beginPath();
      ctx.arc(0, 0, 94, 0, Math.PI * 2);
      ctx.fill();

      // Rotating interlocking aperture rings
      for (const ring of this.apertureRings) {
        ctx.save();
        ctx.rotate(ring.angle);

        ctx.strokeStyle = "#bd8d52";
        ctx.lineWidth = 5.5;
        ctx.beginPath();
        ctx.arc(0, 0, ring.radius, 0, Math.PI * 2);
        ctx.stroke();

        const step = (Math.PI * 2) / ring.segments;
        for (let i = 0; i < ring.segments; i += 1) {
          const a = i * step;
          ctx.strokeStyle = i % 2 === 0 ? palette.core : "#49301a";
          ctx.globalAlpha = i % 2 === 0 ? 0.55 + palette.intensity * 0.35 : 0.85;
          ctx.lineWidth = 2.4;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * (ring.radius - 6), Math.sin(a) * (ring.radius - 6));
          ctx.lineTo(Math.cos(a) * (ring.radius + 6), Math.sin(a) * (ring.radius + 6));
          ctx.stroke();
        }
        ctx.restore();
      }

      // Phase 9: Dynamic Shadow & Silhouette Projection + Target Comparison + Sharpness Feedback
      this.drawCentralSilhouetteScreen(ctx, palette);
      this.drawProjectionSandCover(ctx);

      ctx.restore();
    }

    /**
     * Renders the shadow mask, dynamic projected silhouette opening, target comparison
     * stencil, and sharpness feedback on the central sandstone screen.
     */
    drawCentralSilhouetteScreen(ctx, palette) {
      const sil = this.silhouette;
      const proj = this.lightNetwork.chargeProgress;
      const sharp = sil.sharpness;
      const isCrisp = sil.sharpnessPercent >= 80;
      const screenRadius = 86;

      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, screenRadius, 0, Math.PI * 2);
      ctx.clip();

      // 1. Soft shadow mask covering the outer sandstone projection screen
      ctx.fillStyle = `rgba(12, 7, 4, ${0.72 - proj * 0.16})`;
      ctx.fillRect(-screenRadius, -screenRadius, screenRadius * 2, screenRadius * 2);

      // 2. Dynamic Projected Silhouette Opening (lit center + penumbra blur)
      const projR = Math.max(4, sil.projectedRadius);
      const px = sil.offsetX;
      const py = sil.offsetY;

      // Soft penumbra shadow/light falloff proportional to sharpness
      const penumbra = ctx.createRadialGradient(
        px,
        py,
        Math.max(1, projR - sil.penumbraWidth * 0.45),
        px,
        py,
        projR + sil.penumbraWidth
      );
      const litColor = isCrisp ? "132, 255, 229" : "245, 202, 118";
      penumbra.addColorStop(0, `rgba(${litColor}, ${0.35 + sharp * 0.55})`);
      penumbra.addColorStop(0.55, `rgba(${litColor}, ${0.14 + sharp * 0.25})`);
      penumbra.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = penumbra;
      ctx.beginPath();
      ctx.arc(px, py, projR + sil.penumbraWidth, 0, Math.PI * 2);
      ctx.fill();

      // Crisp octagonal projected silhouette aperture edge
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(this.apertureRings[2].angle * 0.35);
      ctx.strokeStyle = isCrisp ? "#8fffe9" : "#f2cb6e";
      ctx.shadowColor = isCrisp ? "#49e3c6" : "#f2cb6e";
      ctx.shadowBlur = isCrisp ? 14 : 4;
      ctx.globalAlpha = 0.35 + sharp * 0.65;
      ctx.lineWidth = isCrisp ? 2.4 : 1.5;
      ctx.beginPath();
      for (let i = 0; i < 8; i += 1) {
        const a = (i * Math.PI) / 4;
        const vx = Math.cos(a) * projR;
        const vy = Math.sin(a) * projR;
        if (i === 0) ctx.moveTo(vx, vy);
        else ctx.lineTo(vx, vy);
      }
      ctx.closePath();
      ctx.stroke();
      ctx.restore();

      // 3. Target Comparison Silhouette (carved reference octagon + dashed ring)
      ctx.save();
      ctx.setLineDash([6, 5]);
      ctx.strokeStyle = isCrisp ? "#49e3c6" : "rgba(244, 223, 186, 0.58)";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let i = 0; i < 8; i += 1) {
        const a = (i * Math.PI) / 4;
        const vx = Math.cos(a) * sil.targetRadius;
        const vy = Math.sin(a) * sil.targetRadius;
        if (i === 0) ctx.moveTo(vx, vy);
        else ctx.lineTo(vx, vy);
      }
      ctx.closePath();
      ctx.stroke();
      ctx.restore();

      // 4. Holographic star projection when network is locked
      if (proj > 0.04) {
        ctx.save();
        ctx.globalAlpha = proj * 0.85;
        ctx.strokeStyle = "#9effed";
        ctx.lineWidth = 1.6;
        ctx.rotate(-this.ambientClock * 0.45);
        ctx.beginPath();
        for (let i = 0; i < 6; i += 1) {
          const a = (i * Math.PI) / 3;
          const b = a + (Math.PI * 2) / 3;
          ctx.moveTo(Math.cos(a) * 50 * proj, Math.sin(a) * 50 * proj);
          ctx.lineTo(Math.cos(b) * 50 * proj, Math.sin(b) * 50 * proj);
        }
        ctx.stroke();
        ctx.restore();
      }

      // 5. Silhouette capture shockwave & harmonic rune flash
      if (sil.captureFlash > 0) {
        const t = 1 - sil.captureFlash;
        ctx.save();
        ctx.globalAlpha = sil.captureFlash * 0.85;
        ctx.strokeStyle = "#9effed";
        ctx.lineWidth = 2.8;
        ctx.beginPath();
        ctx.arc(0, 0, 18 + t * (screenRadius - 12), 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = `rgba(111, 255, 227, ${sil.captureFlash * 0.28})`;
        ctx.beginPath();
        ctx.arc(0, 0, screenRadius, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 6. Sharpness % visual feedback pill at bottom of the central screen
      ctx.fillStyle = "rgba(18, 11, 7, 0.84)";
      ctx.strokeStyle = isCrisp ? "#49e3c6" : "rgba(223, 184, 122, 0.5)";
      ctx.lineWidth = 1.2;
      drawRoundedRect(ctx, -44, 62, 88, 17, 4);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isCrisp ? "#8fffe9" : "#f4dfba";
      ctx.font = 'bold 9.5px "Segoe UI", monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(`SHARP ${sil.sharpnessPercent}%`, 0, 71);

      ctx.restore();
    }

    /** Renders uncollected floating ancient glyph fragments around the temple court. */
    drawGlyphFragments(ctx, palette) {
      for (const frag of this.glyphPuzzle.fragments) {
        if (frag.collected) {
          continue;
        }
        const bob = Math.sin(this.ambientClock * 3.1 + frag.phase) * 4;
        const glyphPulse = 0.72 + 0.28 * Math.sin(this.ambientClock * 3.6 + frag.phase);
        const fx = frag.x;
        const fy = frag.y - 12 + bob;

        ctx.save();

        // Ground shadow beneath floating fragment
        ctx.fillStyle = "rgba(18, 10, 4, 0.36)";
        ctx.beginPath();
        ctx.ellipse(frag.x, frag.y + 3, 12, 5.5, 0, 0, Math.PI * 2);
        ctx.fill();

        // Outer glowing pickup halo
        const haloRadius = 24 + glyphPulse * 5;
        const halo = ctx.createRadialGradient(fx, fy, 2, fx, fy, haloRadius);
        halo.addColorStop(0, `rgba(104, 255, 227, ${0.42 + glyphPulse * 0.24})`);
        halo.addColorStop(0.6, `rgba(242, 203, 110, ${0.16 + glyphPulse * 0.12})`);
        halo.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(fx, fy, haloRadius, 0, Math.PI * 2);
        ctx.fill();

        // Rotating arcane rune ring
        ctx.save();
        ctx.translate(fx, fy);
        ctx.rotate(this.ambientClock * 1.1 + frag.phase);
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = `rgba(104, 255, 227, ${0.35 + glyphPulse * 0.35})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(0, 0, 19, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();

        // Carved sandstone medallion backing
        ctx.fillStyle = "#3a2513";
        ctx.strokeStyle = "#68ffe3";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(fx, fy, 15, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Ancient glyph symbol etched on fragment
        this.drawCarvedGlyphSymbol(
          ctx,
          fx,
          fy,
          9.5,
          frag.type,
          { core: "#7efee6", glow: palette.glow, intensity: 1.0 },
          1.0
        );

        ctx.restore();
      }
    }

    /** Depth-sorts architectural obelisks, interactive obelisks, braziers, and player by Y. */
    drawDepthSortedEntities(ctx, palette) {
      const drawables = [
        ...this.interactiveObelisks.map((iob) => ({
          sortY: iob.y,
          draw: () => this.drawSingleInteractiveObelisk(ctx, iob, palette),
        })),
        ...this.obelisks.map((ob) => ({
          sortY: ob.y,
          draw: () => this.drawSingleObelisk(ctx, ob, palette),
        })),
        ...this.braziers.map((b) => ({
          sortY: b.y,
          draw: () => this.drawSingleBrazier(ctx, b),
        })),
        ...this.environmentHazards.map((hazard) => ({
          sortY: hazard.y,
          draw: () => this.drawEnvironmentalHazard(ctx, hazard),
        })),
        {
          sortY: this.player.y,
          draw: () => this.drawPlayer(ctx, palette),
        },
      ];

      drawables.sort((a, b) => a.sortY - b.sortY);
      for (const item of drawables) {
        item.draw();
      }
    }

    drawEnvironmentalHazard(ctx, hazard) {
      ctx.save();
      ctx.translate(hazard.x, hazard.y);

      ctx.fillStyle = "rgba(28, 17, 8, 0.42)";
      ctx.beginPath();
      ctx.ellipse(2, 9, hazard.radius * 1.25, hazard.radius * 0.62, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = 0.35 + this.desertWind.effectiveIntensity * 0.25;
      ctx.strokeStyle = "#d9ad70";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(
        -this.desertWind.dirX * 13,
        -this.desertWind.dirY * 7 + 4,
        hazard.radius * 1.55,
        hazard.radius * 0.58,
        this.desertWind.angle,
        Math.PI * 0.9,
        Math.PI * 1.92
      );
      ctx.stroke();
      ctx.globalAlpha = 1;

      const stone = ctx.createRadialGradient(-5, -7, 2, 0, 0, hazard.radius);
      stone.addColorStop(0, "#f1d094");
      stone.addColorStop(0.52, "#bd8950");
      stone.addColorStop(1, "#654021");
      ctx.fillStyle = stone;
      ctx.strokeStyle = "#472b14";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, hazard.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.rotate(hazard.rotation);
      ctx.strokeStyle = "rgba(74, 43, 19, 0.72)";
      ctx.lineWidth = 2;
      for (let i = -1; i <= 1; i += 1) {
        ctx.beginPath();
        ctx.ellipse(i * 7, 0, 4, hazard.radius * 0.82, 0.18 * i, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.restore();
    }

    /** Shared sandstone obelisk plinth, tapered shaft, and pyramidion renderer. */
    drawObeliskStructure(ctx, ob, capstoneTint, accentColor) {
      const baseY = ob.y;
      const topY = baseY - ob.height;
      const apexY = topY - 24;
      const halfB = ob.baseW / 2;
      const halfT = ob.topW / 2;

      // Long diagonal desert sunlight cast shadow
      ctx.fillStyle = "rgba(22, 12, 5, 0.38)";
      ctx.beginPath();
      ctx.moveTo(ob.x - halfB + 6, baseY + 4);
      ctx.lineTo(ob.x + halfB + 6, baseY + 4);
      ctx.lineTo(ob.x + halfB + 92, baseY + 44);
      ctx.lineTo(ob.x + halfB + 74, baseY + 54);
      ctx.closePath();
      ctx.fill();

      // Stepped sandstone pedestal plinth
      ctx.fillStyle = "#775029";
      ctx.strokeStyle = "#2d1a0b";
      ctx.lineWidth = 2;
      drawRoundedRect(ctx, ob.x - halfB - 10, baseY - 12, ob.baseW + 20, 22, 4);
      ctx.fill();
      ctx.stroke();

      // Obelisk left sunlit bevel face
      const litGrad = ctx.createLinearGradient(ob.x - halfB, topY, ob.x, baseY);
      litGrad.addColorStop(0, "#ecc58b");
      litGrad.addColorStop(0.55, "#c9985b");
      litGrad.addColorStop(1, "#9a6c3a");
      ctx.fillStyle = litGrad;
      ctx.beginPath();
      ctx.moveTo(ob.x - halfB, baseY - 10);
      ctx.lineTo(ob.x - halfT, topY);
      ctx.lineTo(ob.x + 2, topY);
      ctx.lineTo(ob.x + 4, baseY - 10);
      ctx.closePath();
      ctx.fill();

      // Obelisk right shadowed face
      const shadeGrad = ctx.createLinearGradient(ob.x, topY, ob.x + halfB, baseY);
      shadeGrad.addColorStop(0, "#a77740");
      shadeGrad.addColorStop(1, "#694420");
      ctx.fillStyle = shadeGrad;
      ctx.beginPath();
      ctx.moveTo(ob.x + 4, baseY - 10);
      ctx.lineTo(ob.x + 2, topY);
      ctx.lineTo(ob.x + halfT, topY);
      ctx.lineTo(ob.x + halfB, baseY - 10);
      ctx.closePath();
      ctx.fill();

      // Outer obelisk stone outline
      ctx.strokeStyle = "#2d1a0b";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(ob.x - halfB, baseY - 10);
      ctx.lineTo(ob.x - halfT, topY);
      ctx.lineTo(ob.x, apexY);
      ctx.lineTo(ob.x + halfT, topY);
      ctx.lineTo(ob.x + halfB, baseY - 10);
      ctx.closePath();
      ctx.stroke();

      // Pyramidion capstone
      ctx.fillStyle = capstoneTint || "#f2ce88";
      ctx.beginPath();
      ctx.moveTo(ob.x - halfT, topY);
      ctx.lineTo(ob.x, apexY);
      ctx.lineTo(ob.x + 2, topY);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = accentColor || "#a77a3f";
      ctx.beginPath();
      ctx.moveTo(ob.x + 2, topY);
      ctx.lineTo(ob.x, apexY);
      ctx.lineTo(ob.x + halfT, topY);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = "#3a2410";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(ob.x - halfT, topY);
      ctx.lineTo(ob.x + halfT, topY);
      ctx.moveTo(ob.x, apexY);
      ctx.lineTo(ob.x + 4, baseY - 10);
      ctx.stroke();
    }

    /** Renders one of the two large interactive sandstone obelisks with dial + iris blades. */
    drawSingleInteractiveObelisk(ctx, ob, palette) {
      const topY = ob.y - ob.height;
      const apexY = topY - 24;
      const isWarm = ob.state === "TUNING" || ob.state === "ALIGNED";
      const waitingTide = ob.state === "WAITING TIDE";
      const waitingEnvironment = ob.state === "WAITING ENVIRONMENT";
      const stateColor = ob.activated
        ? "#49e3c6"
        : waitingTide
          ? "#65d5e5"
          : waitingEnvironment
            ? "#ffd27c"
            : isWarm
              ? "#f2cb6e"
              : "#c89454";
      const statePalette = {
        core: stateColor,
        glow: ob.activated
          ? "rgba(73, 227, 198, 0.58)"
          : waitingTide
            ? "rgba(101, 213, 229, 0.48)"
            : waitingEnvironment
              ? "rgba(255, 190, 91, 0.48)"
              : "rgba(242, 203, 110, 0.4)",
        intensity: ob.activated ? 1.0 : isWarm || waitingTide || waitingEnvironment ? 0.78 : 0.42,
      };

      ctx.save();

      // Rotating bronze & carved stone alignment dial collar around base
      ctx.save();
      ctx.translate(ob.x, ob.y + 4);
      ctx.scale(1, 0.52);

      ctx.strokeStyle = "#4d3119";
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.arc(0, 0, 50, 0, Math.PI * 2);
      ctx.stroke();

      // Target alignment notch marker (0° = North -> -90° in canvas radians)
      const targetRad = ((ob.targetRotation - 90) * Math.PI) / 180;
      ctx.fillStyle = ob.activated ? "#49e3c6" : "#f5d78e";
      ctx.beginPath();
      ctx.arc(Math.cos(targetRad) * 50, Math.sin(targetRad) * 50, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#241509";
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // Smoothly rotating dial pointer reflecting ob.displayRotation
      const dispRad = ((ob.displayRotation - 90) * Math.PI) / 180;
      ctx.strokeStyle = stateColor;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(dispRad) * 46, Math.sin(dispRad) * 46);
      ctx.stroke();

      ctx.fillStyle = stateColor;
      ctx.beginPath();
      ctx.arc(Math.cos(dispRad) * 46, Math.sin(dispRad) * 46, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Obelisk body & pyramidion
      const capLeft = ob.activated ? "#7cfbe3" : waitingTide ? "#a3eaf0" : isWarm ? "#f9dc8e" : "#eac488";
      const capRight = ob.activated ? "#2ea892" : waitingTide ? "#4c9fae" : isWarm ? "#b98d3c" : "#8d6334";
      this.drawObeliskStructure(ctx, ob, capLeft, capRight);

      // Activation crown aura at apex when ACTIVE or pulsing
      if (ob.activated || ob.pulseBoost > 0.05) {
        const auraR = 28 + ob.pulseBoost * 16;
        const aura = ctx.createRadialGradient(ob.x, apexY, 2, ob.x, apexY, auraR);
        aura.addColorStop(0, stateColor);
        aura.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.globalAlpha = ob.activated ? 0.65 : ob.pulseBoost * 0.65;
        ctx.fillStyle = aura;
        ctx.beginPath();
        ctx.arc(ob.x, apexY, auraR, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }

      // Carved primary glyph above the iris aperture housing
      const pulse = 0.68 + 0.32 * Math.sin(this.ambientClock * 2.5 + ob.phase) + ob.pulseBoost * 0.65;
      this.drawCarvedGlyphSymbol(ctx, ob.x - 3, topY + 32, 9.5, ob.glyphType, statePalette, pulse);

      // Rotating Iris Shutter Blade Mechanism embedded inside the obelisk shaft
      this.drawIrisAperture(ctx, ob.x - 2, topY + 80, 21.5, ob, stateColor);

      // Live opening percentage readout pill below the iris housing
      ctx.save();
      ctx.fillStyle = "rgba(22, 14, 8, 0.85)";
      ctx.strokeStyle = stateColor;
      ctx.lineWidth = 1.2;
      drawRoundedRect(ctx, ob.x - 20, topY + 107, 36, 15, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#f4dfba";
      ctx.font = 'bold 9.5px "Segoe UI", monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(`${ob.openingPercent}%`, ob.x - 2, topY + 115);
      ctx.restore();

      // Rotating dial medallion inlaid on lower obelisk face
      ctx.save();
      ctx.translate(ob.x - 2, topY + 144);
      ctx.strokeStyle = "#3a220e";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, 11, 0, Math.PI * 2);
      ctx.stroke();

      ctx.rotate((ob.displayRotation * Math.PI) / 180);
      ctx.strokeStyle = stateColor;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(0, 5);
      ctx.lineTo(0, -9);
      ctx.moveTo(-4, -4);
      ctx.lineTo(0, -9);
      ctx.lineTo(4, -4);
      ctx.stroke();
      ctx.restore();

      ctx.restore();
    }

    /**
     * Renders 8 independently articulated procedural iris shutter blades inside an obelisk,
     * smoothly rotating and opening/closing according to displayOpen and displayIrisRotation.
     */
    drawIrisAperture(ctx, cx, cy, housingRadius, ob, stateColor) {
      const openness = clamp(ob.displayOpen, 0, 1);
      const bladeCount = 8;
      const pivotRadius = housingRadius - 2;
      const housingSpinRad = (ob.displayIrisRotation * Math.PI) / 180;

      ctx.save();
      ctx.translate(cx, cy);

      // Recessed dark aperture pit
      const pitGrad = ctx.createRadialGradient(0, 0, 2, 0, 0, housingRadius);
      pitGrad.addColorStop(0, "#120c07");
      pitGrad.addColorStop(1, "#2a1b0e");
      ctx.fillStyle = pitGrad;
      ctx.beginPath();
      ctx.arc(0, 0, housingRadius, 0, Math.PI * 2);
      ctx.fill();

      // Radiant energy core revealed proportionally as the iris blades open
      const coreRadius = 3 + openness * (housingRadius - 4);
      const coreGlow = ctx.createRadialGradient(0, 0, 1, 0, 0, coreRadius + 4);
      coreGlow.addColorStop(0, "#ffffff");
      coreGlow.addColorStop(0.35, stateColor);
      coreGlow.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.globalAlpha = 0.12 + openness * 0.88;
      ctx.fillStyle = coreGlow;
      ctx.beginPath();
      ctx.arc(0, 0, coreRadius + 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;

      // Clip articulated blades cleanly within the circular iris bezel
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, housingRadius - 1, 0, Math.PI * 2);
      ctx.clip();

      // Each blade pivots independently around its rim pin as openness changes (0..1)
      const bladeSwing = 0.04 + openness * 1.1;

      for (let i = 0; i < bladeCount; i += 1) {
        const pinAngle = housingSpinRad + (i * Math.PI * 2) / bladeCount;

        ctx.save();
        ctx.rotate(pinAngle);
        ctx.translate(pivotRadius, 0);
        ctx.rotate(bladeSwing);

        // Procedural curved metallic-bronze shutter blade
        const bladeGrad = ctx.createLinearGradient(2, -10, -22, 4);
        bladeGrad.addColorStop(0, "#9c703d");
        bladeGrad.addColorStop(0.55, "#6b4722");
        bladeGrad.addColorStop(1, "#3b2511");
        ctx.fillStyle = bladeGrad;
        ctx.strokeStyle = "#1c1006";
        ctx.lineWidth = 1.25;

        ctx.beginPath();
        ctx.moveTo(2, -4.5);
        ctx.quadraticCurveTo(-10, -12.5, -22.5, -0.8);
        ctx.lineTo(-20.5, 3.6);
        ctx.quadraticCurveTo(-8.5, 2.2, 2, 4.5);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // Sunlit/glowing inner leading edge on each shutter blade with subtle shimmer
        const bladeShimmer = 0.85 + 0.15 * Math.sin(this.ambientClock * 4.2 + i * 0.8);
        ctx.strokeStyle = openness > 0.15 ? stateColor : "rgba(244, 212, 156, 0.45)";
        ctx.globalAlpha = (0.45 + openness * 0.4) * bladeShimmer;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(-20.5, 3.2);
        ctx.quadraticCurveTo(-8.5, 1.8, 0, 3.8);
        ctx.stroke();
        ctx.globalAlpha = 1;

        // Mechanical pivot rivet pin
        ctx.fillStyle = "#e7c17a";
        ctx.beginPath();
        ctx.arc(0, 0, 1.6, 0, Math.PI * 2);
        ctx.fill();

        ctx.restore();
      }
      ctx.restore();

      // Engraved bronze outer iris bezel ring with 8 rotating notches
      ctx.strokeStyle = "#b58549";
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.arc(0, 0, housingRadius, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = "#2b1909";
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.arc(0, 0, housingRadius + 1.6, 0, Math.PI * 2);
      ctx.stroke();

      ctx.save();
      ctx.rotate(housingSpinRad);
      ctx.strokeStyle = stateColor;
      ctx.lineWidth = 1.5;
      for (let i = 0; i < bladeCount; i += 1) {
        const a = (i * Math.PI * 2) / bladeCount;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * (housingRadius - 2), Math.sin(a) * (housingRadius - 2));
        ctx.lineTo(Math.cos(a) * (housingRadius + 2), Math.sin(a) * (housingRadius + 2));
        ctx.stroke();
      }
      ctx.restore();

      ctx.restore();
    }

    /** Renders a single corner architectural sandstone obelisk with carved glyph column. */
    drawSingleObelisk(ctx, ob, palette) {
      const topY = ob.y - ob.height;
      ctx.save();
      this.drawObeliskStructure(ctx, ob, "#f2ce88", "#a77a3f");

      ob.glyphs.forEach((glyphType, idx) => {
        const gy = topY + 28 + idx * 34;
        const pulse =
          0.65 + 0.35 * Math.sin(this.ambientClock * 2.3 + ob.phase + idx * 0.7) + ob.pulseBoost * 0.65;
        this.drawCarvedGlyphSymbol(ctx, ob.x - 5, gy, 8.5, glyphType, palette, pulse);
      });

      ctx.restore();
    }

    /** Renders a single corner stone brazier with flickering firelight pool. */
    drawSingleBrazier(ctx, b) {
      const flicker = 0.85 + 0.15 * Math.sin(this.ambientClock * 8.5 + b.phase);
      const radius = 104 * flicker;

      ctx.save();

      const light = ctx.createRadialGradient(b.x, b.y, 4, b.x, b.y, radius);
      light.addColorStop(0, "rgba(255, 188, 82, 0.38)");
      light.addColorStop(0.48, "rgba(232, 122, 42, 0.16)");
      light.addColorStop(1, "rgba(232, 122, 42, 0)");
      ctx.fillStyle = light;
      ctx.beginPath();
      ctx.arc(b.x, b.y, radius, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = "#593b20";
      ctx.strokeStyle = "#2b1a0c";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(b.x, b.y, 15, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      const windLean = this.desertWind.dirX * this.desertWind.effectiveIntensity * 7;
      const sway = Math.sin(this.ambientClock * 11 + b.phase) * 2.5 + windLean;
      ctx.fillStyle = "#ff8c2b";
      ctx.beginPath();
      ctx.moveTo(b.x - 8 + windLean * 0.2, b.y + 2);
      ctx.quadraticCurveTo(b.x + sway, b.y - 21 * flicker, b.x + 8 + windLean * 0.2, b.y + 2);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = "#ffe58f";
      ctx.beginPath();
      ctx.arc(b.x + sway * 0.3, b.y - 3, 4.5 * flicker, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }

    /** Renders the controllable Sanctum Adept sprite with idle, walking, and interaction animations. */
    drawPlayer(ctx, palette) {
      const p = this.player;
      const heightAboveGround = Math.max(0, p.z - p.groundZ);
      const drawY = p.y - p.z;

      ctx.save();

      // Footstep sand puffs & interaction glyph sparks
      for (const pt of p.particles) {
        const t = pt.life / pt.duration;
        ctx.globalAlpha = (1 - t) * (pt.isGlyph ? 0.9 : 0.6);
        ctx.fillStyle = pt.color;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pt.size * (1 - t * 0.35), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // Ground contact shadow shrinking subtly as player jumps
      const shadowScale = Math.max(0.55, 1 - heightAboveGround / 130);
      ctx.fillStyle = `rgba(20, 11, 4, ${0.46 * shadowScale})`;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y - p.groundZ + 2, 16 * shadowScale, 7.5 * shadowScale, 0, 0, Math.PI * 2);
      ctx.fill();

      // Compute animation parameters for idle, walking, and interaction
      const isWalking = p.animState === "walking";
      const isInteracting = p.animState === "interaction";
      const interactProgress = isInteracting ? 1 - p.interactTimer / p.interactDuration : 0;
      const interactLift = isInteracting ? Math.sin(interactProgress * Math.PI) : 0;

      const idleBreath = Math.sin(p.animTime * 2.8) * 1.4;
      const walkBob = isWalking ? Math.abs(Math.sin(p.walkCycle)) * 3.5 : 0;
      const bodyOffsetY = (isWalking ? -walkBob : idleBreath) - interactLift * 3;
      const stride = isWalking ? Math.sin(p.walkCycle) : 0;
      const lean = clamp(p.vx * 0.0006, -0.14, 0.14) + p.facingDir * interactLift * 0.1;

      ctx.translate(p.x, drawY);
      const sx = 1 + p.landSquash * 0.65;
      const sy = 1 - p.landSquash * 0.55;
      ctx.scale(sx, sy);

      // Flowing desert scarf / cape behind torso
      const scarfWave = Math.sin(p.animTime * (isWalking ? 9.5 : 3.2)) * (isWalking ? 4 : 2);
      ctx.fillStyle = "#335861";
      ctx.strokeStyle = "#19262b";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(-p.facingDir * 4, -28 + bodyOffsetY);
      ctx.quadraticCurveTo(
        -p.facingDir * 18,
        -18 + bodyOffsetY + scarfWave * 0.4,
        -p.facingDir * (16 + Math.abs(stride) * 4),
        -7 + bodyOffsetY + scarfWave
      );
      ctx.lineTo(-p.facingDir * 6, -9 + bodyOffsetY);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Boots / stride feet animation
      const leftFootX = -5 + stride * 6 * p.facingDir;
      const rightFootX = 5 - stride * 6 * p.facingDir;
      const leftFootY = -2 - Math.max(0, stride) * 3.5;
      const rightFootY = -2 - Math.max(0, -stride) * 3.5;

      ctx.fillStyle = "#3a2515";
      ctx.strokeStyle = "#1c1008";
      ctx.lineWidth = 1.4;
      for (const [fx, fy] of [
        [leftFootX, leftFootY],
        [rightFootX, rightFootY],
      ]) {
        ctx.beginPath();
        ctx.ellipse(fx, fy, 4.5, 3, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

      // Main torso & layered robe with subtle lean
      ctx.save();
      ctx.translate(0, bodyOffsetY);
      ctx.rotate(lean);

      // Lower sandstone robe skirt
      const robeGrad = ctx.createLinearGradient(-11, -28, 11, -3);
      robeGrad.addColorStop(0, "#d6a468");
      robeGrad.addColorStop(0.55, "#9c6d3b");
      robeGrad.addColorStop(1, "#5c3b1d");
      ctx.fillStyle = robeGrad;
      ctx.strokeStyle = "#2b190b";
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(-8, -28);
      ctx.lineTo(8, -28);
      ctx.lineTo(12 + interactLift * 2, -4);
      ctx.lineTo(-12 - interactLift * 2, -4);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Glowing turquoise glyph sash down center of robe
      ctx.fillStyle = palette.core;
      ctx.globalAlpha = 0.72 + interactLift * 0.28;
      ctx.fillRect(-2, -25, 4, 17);
      ctx.globalAlpha = 1;

      // Bronze shoulder mantle
      ctx.fillStyle = "#b8874c";
      ctx.strokeStyle = "#331e0d";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(0, -28, 11.5, 5.2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Trailing/swinging off-hand arm
      const offArmSwing = isWalking ? -stride * 5 : Math.sin(p.animTime * 2.4) * 1.2;
      ctx.strokeStyle = "#4d311a";
      ctx.lineWidth = 3.5;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(-p.facingDir * 9, -26);
      ctx.lineTo(-p.facingDir * 12, -16 + offArmSwing);
      ctx.stroke();

      // Channeling arm + Glyph Staff (raised smoothly during interaction)
      const castReachX = p.facingDir * (11 + interactLift * 7);
      const castReachY = -17 - interactLift * 14 + (isWalking ? stride * 4 : 0);
      ctx.strokeStyle = "#5b3b20";
      ctx.lineWidth = 3.6;
      ctx.beginPath();
      ctx.moveTo(p.facingDir * 8, -26);
      ctx.lineTo(castReachX, castReachY);
      ctx.stroke();

      // Arcane sandstone staff + glowing aperture crystal
      const staffTipX = castReachX + p.facingDir * 3;
      const staffTipY = castReachY - 12 - interactLift * 6;
      ctx.strokeStyle = "#7a522c";
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(castReachX - p.facingDir * 2, castReachY + 11);
      ctx.lineTo(staffTipX, staffTipY);
      ctx.stroke();

      ctx.save();
      ctx.fillStyle = palette.core;
      ctx.shadowColor = palette.core;
      ctx.shadowBlur = 8 + interactLift * 14;
      ctx.beginPath();
      ctx.arc(staffTipX, staffTipY - 2, 3.6 + interactLift * 2.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Hooded Head & Visor
      ctx.fillStyle = "#5c3f26";
      ctx.strokeStyle = "#26160a";
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(0, -37, 9.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Pointed desert hood peak
      ctx.beginPath();
      ctx.moveTo(-8.5, -39);
      ctx.lineTo(0, -49);
      ctx.lineTo(8.5, -39);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Dark face shadow + glowing eyes angled toward facing direction
      const faceShiftX = p.facingX * 2.5;
      const faceShiftY = p.facingY * 1.2;
      ctx.fillStyle = "#191009";
      ctx.beginPath();
      ctx.ellipse(faceShiftX, -36 + faceShiftY, 5.8, 4.4, 0, 0, Math.PI * 2);
      ctx.fill();

      if (p.facingY <= 0.65) {
        ctx.fillStyle = palette.core;
        ctx.fillRect(faceShiftX - 3, -37 + faceShiftY, 2, 2);
        ctx.fillRect(faceShiftX + 1.2, -37 + faceShiftY, 2, 2);
      }

      ctx.restore();
      ctx.restore();
    }

    /** Renders the Two-Node Sunlight Beam Network: Sun -> Node 1 -> Node 2 -> Central Screen. */
    drawSunlightBeamNetwork(ctx) {
      const [node1, node2] = this.interactiveObelisks;
      if (!node1 || !node2) {
        return;
      }

      const n1x = node1.x - 2;
      const n1y = node1.y - node1.height + 80;
      const n2x = node2.x - 2;
      const n2y = node2.y - node2.height + 80;

      // 1. Incoming desert sunlight beam from moving sky sun into Node 1
      const sunX = this.sunlight.x - this.parallax.x * 6;
      const sunY = this.sunlight.y - this.parallax.y * 3;
      this.drawLightBeam(ctx, sunX, sunY, n1x, n1y, {
        color: rgbStr(this.sunlight.sunHalo),
        coreColor: rgbStr(this.sunlight.sunCore),
        width: 14,
        alpha: 0.24 + 0.24 * this.sunlight.brightness,
        focused: true,
        particleSpeed: 0.45,
      });

      // 2. Node 1 outgoing beam (aimed along Node 1's displayRotation; locks onto Node 2 at 90°)
      const n1Focused = node1.displayFocus >= node1.requiredFocus;
      const n1LockedToNode2 = node1.rotation === node1.targetRotation && Math.abs(node1.displayRotation - 90) < 4;
      const n1Rad = ((node1.displayRotation - 90) * Math.PI) / 180;
      const n1EndX = n1LockedToNode2 ? n2x : n1x + Math.cos(n1Rad) * 235;
      const n1EndY = n1LockedToNode2 ? n2y : n1y + Math.sin(n1Rad) * 235;

      if (this.lightNetwork.relayActive && node1.displayFocus > 0.04) {
        this.drawLightBeam(ctx, n1x, n1y, n1EndX, n1EndY, {
          color: n1Focused && n1LockedToNode2 ? "#6fffe3" : "#ffd270",
          coreColor: "#ffffff",
          width: 4 + (1 - node1.displayFocus) * 14,
          alpha: 0.2 + node1.displayFocus * 0.62,
          focused: n1Focused,
          particleSpeed: n1Focused ? 0.75 : 0.35,
        });
      }

      // 3. Node 2 redirected beam (active only while Node 1 relays sunlight to Node 2)
      if (this.lightNetwork.relayActive && node2.displayFocus > 0.04) {
        const n2Focused = node2.displayFocus >= node2.requiredFocus;
        const n2LockedToScreen =
          node2.rotation === node2.targetRotation && Math.abs(node2.displayRotation - 270) < 4;
        const n2Rad = ((node2.displayRotation - 90) * Math.PI) / 180;
        const n2EndX = n2LockedToScreen ? COURT_BOUNDS.centerX : n2x + Math.cos(n2Rad) * 235;
        const n2EndY = n2LockedToScreen ? COURT_BOUNDS.centerY : n2y + Math.sin(n2Rad) * 235;

        this.drawLightBeam(ctx, n2x, n2y, n2EndX, n2EndY, {
          color: n2Focused && n2LockedToScreen ? "#49e3c6" : "#f5cb6e",
          coreColor: "#ffffff",
          width: 4.5 + (1 - node2.displayFocus) * 14,
          alpha: 0.25 + node2.displayFocus * 0.68,
          focused: n2Focused,
          particleSpeed: n2Focused ? 0.9 : 0.4,
        });
      }
    }

    /** Shared helper to draw a glowing sunlight beam with core and traveling light motes. */
    drawLightBeam(ctx, x1, y1, x2, y2, opts) {
      ctx.save();
      ctx.lineCap = "round";

      // Outer atmospheric beam glow with subtle breathing
      const beamBreath = 0.94 + 0.06 * Math.sin(this.ambientClock * 3.2);
      ctx.strokeStyle = opts.color;
      ctx.globalAlpha = opts.alpha * 0.42 * beamBreath;
      ctx.lineWidth = opts.width * (2.15 + 0.12 * beamBreath);
      ctx.shadowColor = opts.color;
      ctx.shadowBlur = opts.focused ? 16 : 8;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      // Inner focused beam core
      ctx.strokeStyle = opts.focused ? opts.coreColor : opts.color;
      ctx.globalAlpha = opts.alpha;
      ctx.lineWidth = Math.max(2, opts.width * 0.48);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      // Traveling solar energy motes along the beam
      if (opts.alpha > 0.22) {
        const moteCount = 4;
        for (let i = 0; i < moteCount; i += 1) {
          const t = ((this.ambientClock * opts.particleSpeed + i / moteCount) % 1);
          const mx = x1 + (x2 - x1) * t;
          const my = y1 + (y2 - y1) * t;
          ctx.fillStyle = opts.coreColor;
          ctx.globalAlpha = opts.alpha * 0.9;
          ctx.beginPath();
          ctx.arc(mx, my, opts.focused ? 3.2 : 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      ctx.restore();
    }

    /** Renders expanding arcane rings triggered during player interaction. */
    drawInteractPulses(ctx, palette) {
      if (this.interactPulses.length === 0) {
        return;
      }
      ctx.save();
      for (const pulse of this.interactPulses) {
        const t = pulse.life / pulse.duration;
        const r = pulse.radius + (pulse.maxRadius - pulse.radius) * t;
        ctx.strokeStyle = pulse.color || palette.core;
        ctx.globalAlpha = (1 - t) * 0.78;
        ctx.lineWidth = 2.6 * (1 - t * 0.5);
        ctx.beginPath();
        ctx.arc(pulse.x, pulse.y, r, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    /** Draws contextual interaction instructions above the approached obelisk or monument. */
    drawInteractPrompt(ctx, palette) {
      if (this.state !== GameState.PLAYING) {
        return;
      }

      const activeOb = this.getInteractiveObeliskInRange();
      const bob = Math.sin(this.ambientClock * 4.2) * 3;

      if (activeOb) {
        const px = clamp(activeOb.x, 154, LOGICAL_WIDTH - 154);
        const py = Math.max(104, activeOb.y - activeOb.height - 62 + bob);
        const accent = activeOb.activated
          ? "#49e3c6"
          : activeOb.state === "WAITING TIDE"
            ? "#65d5e5"
            : activeOb.state === "WAITING ENVIRONMENT"
              ? "#ffd27c"
              : activeOb.state === "ALIGNED" || activeOb.state === "TUNING"
                ? "#f2cb6e"
                : "#dfb87a";

        ctx.save();
        ctx.fillStyle = "rgba(18, 12, 8, 0.92)";
        ctx.strokeStyle = accent;
        ctx.lineWidth = 1.8;
        drawRoundedRect(ctx, px - 126, py - 30, 252, 60, 7);
        ctx.fill();
        ctx.stroke();

        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = accent;
        if (activeOb.state === "WAITING TIDE") {
          ctx.font = 'bold 10px "Segoe UI", sans-serif';
          ctx.fillText(`NODE ${activeOb.nodeIndex} · WAITING FOR FLOOD`, px, py - 14);
          ctx.fillStyle = "#f4dfba";
          ctx.font = 'bold 9.5px "Segoe UI", sans-serif';
          ctx.fillText(
            `LEVEL ${Math.round(this.tide.level * 100)}% / ${Math.round(this.lightNetwork.requiredTideLevel * 100)}% · ${Math.ceil(this.tide.timer)}s`,
            px,
            py + 7
          );
        } else if (activeOb.state === "WAITING ENVIRONMENT") {
          ctx.font = 'bold 10px "Segoe UI", sans-serif';
          ctx.fillText(`NODE ${activeOb.nodeIndex} · WAITING FOR CLEAR WINDOW`, px, py - 14);
          ctx.fillStyle = "#f4dfba";
          ctx.font = 'bold 9px "Segoe UI", sans-serif';
          ctx.fillText(
            `SUN ${Math.round(this.sunlight.brightness * 100)}% / 62% · VIS ${Math.round(this.environment.visibility * 100)}% / 42%`,
            px,
            py + 5
          );
          ctx.fillText(
            `${this.desertWind.gustFactor > 0.05 ? "GUSTING" : "GUST IN"} ${
              Math.ceil(
                this.desertWind.gustFactor > 0.05
                  ? this.desertWind.gustDuration - this.desertWind.gustElapsed
                  : this.desertWind.gustTimer
              )
            }s · SHIFT ${Math.ceil(this.desertWind.shiftTimer)}s`,
            px,
            py + 18
          );
        } else {
          ctx.font = 'bold 10.5px "Segoe UI", sans-serif';
          ctx.fillText(
            `NODE ${activeOb.nodeIndex} · ${activeOb.state} · ROT ${activeOb.rotation}°/${activeOb.targetRotation}° · FOCUS ${activeOb.focusPercent}%`,
            px,
            py - 14
          );
          ctx.fillStyle = "#f4dfba";
          ctx.font = 'bold 11px "Segoe UI", sans-serif';
          ctx.fillText("[Q]/[E] Focus (≥75%) · [SPACE] Rotate Dial", px, py + 7);
        }
        ctx.restore();
        return;
      }

      if (!this.nearestInteractable) {
        return;
      }

      const target = this.nearestInteractable;
      const px = target.x;
      const py = target.promptY + bob;

      ctx.save();
      ctx.fillStyle = "rgba(24, 15, 9, 0.86)";
      ctx.strokeStyle = palette.core;
      ctx.lineWidth = 1.6;
      drawRoundedRect(ctx, px - 14, py - 12, 28, 22, 5);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#f4dfba";
      ctx.font = 'bold 12px "Segoe UI", sans-serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("E", px, py - 1);
      ctx.restore();
    }

    /** Renders dynamic light rays from moving sun, sunset glaze, dust motes, and vignette. */
    drawAtmosphericLighting(ctx, palette) {
      const s = this.sunlight;
      ctx.save();

      // Dynamic volumetric light rays radiating from the moving sun position
      const sunX = s.x - this.parallax.x * 6;
      const sunY = s.y - this.parallax.y * 3;
      const rayConfigs = [
        { targetX: 280, spread: 190, alpha: 0.085 },
        { targetX: 620, spread: 260, alpha: 0.075 },
        { targetX: 980, spread: 230, alpha: 0.055 },
      ];

      for (const rc of rayConfigs) {
        const endX = rc.targetX - this.parallax.x * 16;
        const grad = ctx.createLinearGradient(sunX, sunY, endX, LOGICAL_HEIGHT);
        const rayAlpha = rc.alpha * (0.65 + 0.45 * s.brightness);
        grad.addColorStop(0, rgbStr(s.rayColor, rayAlpha));
        grad.addColorStop(0.55, rgbStr(s.rayColor, rayAlpha * 0.42));
        grad.addColorStop(1, rgbStr(s.rayColor, 0));

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(sunX - 18, sunY);
        ctx.lineTo(sunX + 28, sunY);
        ctx.lineTo(endX + rc.spread, LOGICAL_HEIGHT);
        ctx.lineTo(endX - rc.spread * 0.35, LOGICAL_HEIGHT);
        ctx.closePath();
        ctx.fill();
      }

      // Gradual environmental color transition from golden daylight to deep orange sunset
      if (s.progress > 0.01) {
        ctx.fillStyle = `rgba(228, 92, 28, ${s.progress * 0.16})`;
        ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
      }

      // Soft ambient glyph bounce bloom over the central aperture
      const centerBloom = ctx.createRadialGradient(
        COURT_BOUNDS.centerX,
        COURT_BOUNDS.centerY,
        24,
        COURT_BOUNDS.centerX,
        COURT_BOUNDS.centerY,
        250
      );
      centerBloom.addColorStop(0, palette.glow);
      centerBloom.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.globalAlpha = 0.22 * palette.intensity;
      ctx.fillStyle = centerBloom;
      ctx.beginPath();
      ctx.arc(COURT_BOUNDS.centerX, COURT_BOUNDS.centerY, 250, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;

      // Multi-depth drifting sand & sunlit dust motes with parallax offset
      for (const mote of this.dustMotes) {
        const px = mote.x - this.parallax.x * (mote.depth * 28);
        const py = mote.y - this.parallax.y * (mote.depth * 14);
        const twinkle = 0.55 + 0.45 * Math.sin(this.ambientClock * 2.5 + mote.twinkle);
        ctx.fillStyle = `rgba(252, 226, 176, ${mote.alpha * twinkle})`;
        ctx.beginPath();
        ctx.arc(px, py, mote.size, 0, Math.PI * 2);
        ctx.fill();
      }

      const wind = this.desertWind;
      if (wind.gustFactor > 0.02) {
        const centerX = LOGICAL_WIDTH / 2;
        const centerY = LOGICAL_HEIGHT / 2;
        const spanX = wind.dirX * LOGICAL_WIDTH * 0.55;
        const spanY = wind.dirY * LOGICAL_HEIGHT * 0.55;
        const haze = ctx.createLinearGradient(
          centerX - spanX,
          centerY - spanY,
          centerX + spanX,
          centerY + spanY
        );
        const hazeAlpha = 0.025 + wind.gustFactor * 0.09;
        haze.addColorStop(0, "rgba(224, 177, 115, 0)");
        haze.addColorStop(0.5, `rgba(224, 177, 115, ${hazeAlpha})`);
        haze.addColorStop(1, "rgba(224, 177, 115, 0)");
        ctx.fillStyle = haze;
        ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
      }

      for (const particle of this.sandPool.particles) {
        if (!particle.active) {
          continue;
        }
        const directionLength = Math.hypot(particle.vx, particle.vy) || 1;
        const streakLength = particle.streak * (1 + wind.gustFactor * 1.8);
        const lifeRatio = clamp(particle.life / Math.max(0.01, particle.maxLife), 0, 1);
        const lifeFade = Math.sin(lifeRatio * Math.PI);
        ctx.globalAlpha = particle.alpha * (0.72 + wind.gustFactor * 0.75) * (0.35 + 0.65 * lifeFade);
        ctx.strokeStyle = particle.depth > 0.7 ? "#ffe0aa" : "#c99a60";
        ctx.lineWidth = particle.size;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(particle.x, particle.y);
        ctx.lineTo(
          particle.x - (particle.vx / directionLength) * streakLength,
          particle.y - (particle.vy / directionLength) * streakLength
        );
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      const surfaceOpacity = 0.1 + wind.effectiveIntensity * 0.14;
      ctx.fillStyle = "#f2cd96";
      for (const grain of this.erosion.grains) {
        ctx.globalAlpha = surfaceOpacity * (0.78 + 0.22 * Math.sin(this.ambientClock * 2 + grain.phase));
        ctx.beginPath();
        ctx.arc(grain.x, grain.y, grain.size, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      const visibilityVeil = 1 - this.environment.visibility;
      if (visibilityVeil > 0.04) {
        const veil = ctx.createLinearGradient(
          LOGICAL_WIDTH * (0.5 - wind.dirX * 0.45),
          LOGICAL_HEIGHT * (0.5 - wind.dirY * 0.45),
          LOGICAL_WIDTH * (0.5 + wind.dirX * 0.45),
          LOGICAL_HEIGHT * (0.5 + wind.dirY * 0.45)
        );
        veil.addColorStop(0, "rgba(201, 153, 93, 0)");
        veil.addColorStop(0.5, `rgba(201, 153, 93, ${visibilityVeil * 0.14})`);
        veil.addColorStop(1, "rgba(201, 153, 93, 0)");
        ctx.fillStyle = veil;
        ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
      }

      // Subtle atmospheric framing vignette
      const vignette = ctx.createRadialGradient(
        COURT_BOUNDS.centerX,
        COURT_BOUNDS.centerY - 24,
        360,
        COURT_BOUNDS.centerX,
        COURT_BOUNDS.centerY,
        800
      );
      vignette.addColorStop(0, "rgba(0, 0, 0, 0)");
      vignette.addColorStop(1, "rgba(10, 5, 2, 0.5)");
      ctx.fillStyle = vignette;
      ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

      ctx.restore();
    }

    /** Draws carved sandstone basin curbs into the static court buffer. */
    drawWaterBasinRim(ctx, basin) {
      ctx.save();
      ctx.fillStyle = "#6c4824";
      ctx.strokeStyle = "#2b1909";
      ctx.lineWidth = 2.2;

      if (basin.shape === "aabb") {
        drawRoundedRect(ctx, basin.x - 6, basin.y - 6, basin.w + 12, basin.h + 12, 8);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = "#162d32";
        drawRoundedRect(ctx, basin.x, basin.y, basin.w, basin.h, 5);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(basin.x, basin.y, basin.radius + 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = "#162d32";
        ctx.beginPath();
        ctx.arc(basin.x, basin.y, basin.radius, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    /** Renders animated turquoise-amber reflection water and ripples inside temple basins. */
    drawWaterBasins(ctx, palette) {
      const tide = this.tide;
      ctx.save();
      for (let basinIndex = 0; basinIndex < this.waterBasins.length; basinIndex += 1) {
        const b = this.waterBasins[basinIndex];
        ctx.save();
        if (b.shape === "aabb") {
          drawRoundedRect(ctx, b.x, b.y, b.w, b.h, 5);
          ctx.clip();

          const fillRatio = 0.18 + tide.level * 0.82;
          const waterTop = b.y + b.h * (1 - fillRatio);
          const fillHeight = b.y + b.h - waterTop;
          const grad = ctx.createLinearGradient(b.x, waterTop, b.x, b.y + b.h);
          grad.addColorStop(0, "#1c4a52");
          grad.addColorStop(0.55, "#25666e");
          grad.addColorStop(1, "#163b42");
          ctx.fillStyle = grad;
          ctx.fillRect(b.x, waterTop, b.w, fillHeight);

          // Tide transition shoreline foam & animated sunlight water reflections
          const foamAlpha = 0.25 + 0.2 * Math.sin(this.ambientClock * 2.6 + b.phase);
          ctx.strokeStyle = `rgba(218, 255, 245, ${foamAlpha})`;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(b.x + 6, waterTop + 1);
          ctx.lineTo(b.x + b.w - 6, waterTop + 1);
          ctx.stroke();

          const sunShimmerX = b.x + b.w * (0.28 + 0.44 * (0.5 + 0.5 * Math.sin(this.ambientClock * 0.9 + b.phase)));
          const reflGrad = ctx.createLinearGradient(sunShimmerX - 18, waterTop, sunShimmerX + 18, b.y + b.h);
          reflGrad.addColorStop(0, "rgba(255, 224, 155, 0.22)");
          reflGrad.addColorStop(0.5, "rgba(130, 248, 226, 0.12)");
          reflGrad.addColorStop(1, "rgba(255, 224, 155, 0)");
          ctx.fillStyle = reflGrad;
          ctx.fillRect(b.x, waterTop, b.w, fillHeight);

          // Moving surface waves and reflected light follow the rising water line.
          for (let i = 0; i < 3; i += 1) {
            const ry = waterTop + 3 + i * Math.max(3, fillHeight * 0.23);
            const waveShift = Math.sin(this.ambientClock * 1.9 + b.phase + i) * 6 + tide.currentX * 2;
            ctx.strokeStyle = `rgba(154, 240, 224, ${0.14 + tide.level * 0.2})`;
            ctx.lineWidth = i === 0 ? 1.8 : 1.2;
            ctx.beginPath();
            ctx.moveTo(b.x + 12 + waveShift, ry);
            ctx.quadraticCurveTo(
              b.x + b.w * 0.5,
              ry + Math.sin(this.ambientClock * 1.4 + i) * 3,
              b.x + b.w - 12 + waveShift,
              ry
            );
            ctx.stroke();
          }

          // Inner recess edge shadow
          ctx.strokeStyle = "rgba(10, 24, 28, 0.55)";
          ctx.lineWidth = 3;
          drawRoundedRect(ctx, b.x + 1, b.y + 1, b.w - 2, b.h - 2, 4);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.arc(b.x, b.y, b.radius, 0, Math.PI * 2);
          ctx.clip();

          const waterRadius = b.radius * (0.22 + 0.78 * tide.level);
          const grad = ctx.createRadialGradient(b.x - 8, b.y - 8, 2, b.x, b.y, waterRadius);
          grad.addColorStop(0, "#318087");
          grad.addColorStop(0.65, "#1f5961");
          grad.addColorStop(1, "#13353b");
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(b.x, b.y, waterRadius, 0, Math.PI * 2);
          ctx.fill();

          // Concentric gentle oasis water ripples
          const ripple = ((this.ambientClock * 0.5 + b.phase) % 1) * Math.max(1, waterRadius - 4);
          ctx.strokeStyle = `rgba(162, 245, 228, ${0.34 * (1 - ripple / Math.max(1, waterRadius))})`;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(b.x, b.y, 4 + ripple, 0, Math.PI * 2);
          ctx.stroke();

          ctx.fillStyle = palette.core;
          ctx.globalAlpha = 0.12 * palette.intensity;
          ctx.beginPath();
          ctx.arc(b.x, b.y, b.radius * 0.45, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.globalAlpha = 1;
        for (const particle of tide.particles) {
          if (!particle.active || particle.basinIndex !== basinIndex) {
            continue;
          }
          const twinkle = 0.55 + 0.45 * Math.sin(this.ambientClock * 4 + particle.phase);
          ctx.globalAlpha = (0.16 + tide.level * 0.28) * twinkle;
          ctx.fillStyle = "#d4fff2";
          ctx.beginPath();
          ctx.ellipse(particle.x, particle.y, particle.size * 1.8, particle.size * 0.65, tide.currentX * 0.2, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
      ctx.restore();
    }

    /** Reveals dry glyph routes at ebb and fills/activates their sluices during flood. */
    drawTideChannels(ctx) {
      const tide = this.tide;
      const exposure = clamp((0.66 - tide.level) / 0.48, 0, 1);
      for (const channel of tide.channels) {
        ctx.save();
        if (exposure > 0.015) {
          this.traceTideChannel(ctx, channel);
          ctx.globalAlpha = exposure * 0.2;
          ctx.strokeStyle = "#392818";
          ctx.lineWidth = 5;
          ctx.stroke();

          ctx.setLineDash([2, 8]);
          ctx.lineDashOffset = this.ambientClock * 8;
          ctx.globalAlpha = exposure * 0.68;
          ctx.strokeStyle = "#8ee4d1";
          ctx.lineWidth = 1.5;
          ctx.shadowColor = "#58cab6";
          ctx.shadowBlur = 5;
          this.traceTideChannel(ctx, channel);
          ctx.stroke();

          ctx.save();
          ctx.translate(channel.gateX, channel.gateY);
          ctx.setLineDash([]);
          ctx.globalAlpha = exposure * 0.78;
          ctx.strokeStyle = "#a9f3dc";
          ctx.lineWidth = 1.3;
          this.traceGlyphPath(ctx, 7, channel.glyph);
          ctx.stroke();
          ctx.restore();
        }

        if (channel.charge > 0.015) {
          this.traceTideChannel(ctx, channel);
          ctx.setLineDash([]);
          ctx.globalAlpha = channel.charge * 0.52;
          ctx.strokeStyle = "#40bfc4";
          ctx.lineWidth = 3 + channel.charge * 3;
          ctx.shadowColor = "#50f4e0";
          ctx.shadowBlur = 9;
          ctx.stroke();

          ctx.setLineDash([10, 12]);
          ctx.lineDashOffset = -this.ambientClock * 24;
          ctx.globalAlpha = channel.charge * 0.82;
          ctx.strokeStyle = "#b9fff0";
          ctx.lineWidth = 1.5;
          ctx.shadowBlur = 4;
          this.traceTideChannel(ctx, channel);
          ctx.stroke();
        }
        ctx.restore();

        if (channel.charge > 0.04) {
          ctx.save();
          ctx.translate(channel.gateX, channel.gateY);
          ctx.globalAlpha = 0.3 + channel.charge * 0.7;
          ctx.fillStyle = channel.active ? "rgba(70, 224, 204, 0.38)" : "rgba(27, 105, 110, 0.32)";
          ctx.strokeStyle = channel.active ? "#8fffea" : "#62c6bd";
          ctx.shadowColor = "#49e3c6";
          ctx.shadowBlur = channel.active ? 10 : 4;
          ctx.lineWidth = channel.active ? 2 : 1.2;
          ctx.beginPath();
          ctx.arc(0, 0, 10 + channel.charge * 2, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.beginPath();
          this.traceGlyphPath(ctx, 5.5, channel.glyph);
          ctx.stroke();
          ctx.restore();
        }
      }

      for (const particle of tide.channelParticles) {
        if (!particle.active) {
          continue;
        }
        const points = tide.channels[particle.channelIndex].points;
        const inverse = 1 - particle.progress;
        const x =
          inverse * inverse * inverse * points[0].x +
          3 * inverse * inverse * particle.progress * points[1].x +
          3 * inverse * particle.progress * particle.progress * points[2].x +
          particle.progress * particle.progress * particle.progress * points[3].x;
        const y =
          inverse * inverse * inverse * points[0].y +
          3 * inverse * inverse * particle.progress * points[1].y +
          3 * inverse * particle.progress * particle.progress * points[2].y +
          particle.progress * particle.progress * particle.progress * points[3].y;
        ctx.save();
        ctx.globalAlpha = 0.48 + 0.42 * Math.sin(this.ambientClock * 5 + particle.phase);
        ctx.fillStyle = "#d5fff2";
        ctx.shadowColor = "#6ef4df";
        ctx.shadowBlur = 6;
        ctx.beginPath();
        ctx.ellipse(x, y, particle.size * 2.2, particle.size * 0.8, tide.currentX * 0.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    traceTideChannel(ctx, channel) {
      const points = channel.points;
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      ctx.bezierCurveTo(
        points[1].x,
        points[1].y,
        points[2].x,
        points[2].y,
        points[3].x,
        points[3].y
      );
    }

    /** Renders color-coded AABB & Circular colliders, zones, contact normals, and telemetry. */
    drawCollisionDebug(ctx) {
      const p = this.player;
      ctx.save();

      const drawCollider = (c, style) => {
        ctx.save();
        ctx.strokeStyle = style.stroke;
        ctx.fillStyle = style.fill;
        ctx.lineWidth = style.lineWidth || 1.8;
        if (style.dashed) {
          ctx.setLineDash([6, 4]);
        }

        if (c.shape === "aabb") {
          ctx.fillRect(c.x, c.y, c.w, c.h);
          ctx.strokeRect(c.x, c.y, c.w, c.h);
        } else {
          ctx.beginPath();
          ctx.arc(c.x, c.y, c.radius, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }

        if (style.label) {
          ctx.setLineDash([]);
          ctx.font = 'bold 9.5px "Segoe UI", monospace';
          ctx.fillStyle = style.stroke;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          const lx = c.shape === "aabb" ? c.cx : c.x;
          const ly = c.shape === "aabb" ? c.cy : c.y - c.radius + 10;
          ctx.fillText(style.label, lx, ly);
        }
        ctx.restore();
      };

      // 1. Stone Walls (AABB)
      for (const wall of this.colliders.walls) {
        drawCollider(wall, {
          stroke: "#ff7f50",
          fill: "rgba(255, 127, 80, 0.14)",
          label: wall.id,
        });
      }

      // 2. Platforms (AABB - solid when below ledge, dashed when walkable above)
      for (const plat of this.colliders.platforms) {
        const isSolid = p.z < plat.meta.topZ - 6;
        drawCollider(plat, {
          stroke: "#ffb84d",
          fill: isSolid ? "rgba(255, 184, 77, 0.2)" : "rgba(255, 184, 77, 0.06)",
          dashed: !isSolid,
          label: `${plat.label} (Z:${plat.meta.topZ})`,
        });
      }

      // 3. Stair Access Zones (AABB)
      for (const stair of this.colliders.stairs) {
        const active = this.overlappingZones.has(stair.id);
        drawCollider(stair, {
          stroke: "#7bed9f",
          fill: active ? "rgba(123, 237, 159, 0.34)" : "rgba(123, 237, 159, 0.14)",
          dashed: true,
          label: "STAIR",
        });
      }

      // 4. Water Boundaries (AABB & Circle)
      for (const water of this.colliders.water) {
        drawCollider(water, {
          stroke: "#38bdf8",
          fill: "rgba(56, 189, 248, 0.2)",
          label: water.id,
        });
      }

      // 5. Obelisks, Stele, and Braziers (AABB & Circle)
      for (const obj of this.colliders.obelisks) {
        drawCollider(obj, {
          stroke: "#ff4757",
          fill: "rgba(255, 71, 87, 0.22)",
          label: obj.id,
        });
      }

      // 6. Moving environmental obstacles (Circle)
      for (const hazard of this.colliders.environmental) {
        drawCollider(hazard, {
          stroke: "#ff9f43",
          fill: "rgba(255, 159, 67, 0.24)",
          label: hazard.id,
        });
      }

      // 7. Interaction Trigger Zones (Circle)
      for (const zone of this.colliders.interactions) {
        const overlapping = this.overlappingZones.has(zone.id);
        drawCollider(zone, {
          stroke: overlapping ? "#5effa3" : "rgba(46, 213, 115, 0.72)",
          fill: overlapping ? "rgba(46, 213, 115, 0.18)" : "rgba(46, 213, 115, 0.05)",
          dashed: !overlapping,
          lineWidth: overlapping ? 2.2 : 1.4,
        });
      }

      // 8. Player Circular Footprint Collider & Velocity Vector
      ctx.strokeStyle = "#ffffff";
      ctx.fillStyle = "rgba(255, 255, 255, 0.2)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      if (Math.hypot(p.vx, p.vy) > 4) {
        ctx.strokeStyle = "#a3ff66";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x + p.vx * 0.18, p.y + p.vy * 0.18);
        ctx.stroke();
      }

      // 8. Active Collision Contact Points & Normals
      for (const col of this.activeCollisions) {
        ctx.fillStyle = "#ffdd59";
        ctx.beginPath();
        ctx.arc(col.x, col.y, 4, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = "#ffdd59";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(col.x, col.y);
        ctx.lineTo(col.x + col.nx * 22, col.y + col.ny * 22);
        ctx.stroke();
      }

      // 9. Compact Debug Telemetry Panel (bottom-left inside court)
      const panelX = 20;
      const panelY = LOGICAL_HEIGHT - 126;
      ctx.fillStyle = "rgba(14, 10, 7, 0.84)";
      ctx.strokeStyle = "rgba(223, 184, 122, 0.45)";
      ctx.lineWidth = 1.2;
      drawRoundedRect(ctx, panelX, panelY, 276, 104, 6);
      ctx.fill();
      ctx.stroke();

      ctx.font = 'bold 11px "Segoe UI", monospace';
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillStyle = "#f4dfba";
      ctx.fillText("COLLISION DEBUG [C]", panelX + 10, panelY + 8);

      ctx.font = '10.5px "Segoe UI", monospace';
      ctx.fillStyle = "#ff7f50";
      ctx.fillText("■ Walls", panelX + 10, panelY + 28);
      ctx.fillStyle = "#ffb84d";
      ctx.fillText("■ Platforms", panelX + 74, panelY + 28);
      ctx.fillStyle = "#7bed9f";
      ctx.fillText("■ Stairs", panelX + 154, panelY + 28);
      ctx.fillStyle = "#ff4757";
      ctx.fillText("■ Obelisks", panelX + 10, panelY + 46);
      ctx.fillStyle = "#38bdf8";
      ctx.fillText("■ Water", panelX + 86, panelY + 46);
      ctx.fillStyle = "#2ed573";
      ctx.fillText("◯ Interact", panelX + 154, panelY + 46);

      ctx.fillStyle = "#d8c3a2";
      const hitNames =
        this.activeCollisions.length > 0
          ? this.activeCollisions.map((c) => c.id).join(", ")
          : "none";
      const zoneName = this.nearestInteractable ? this.nearestInteractable.id : "none";
      ctx.fillText(`Pos: (${Math.round(p.x)}, ${Math.round(p.y)}) Z:${Math.round(p.z)} (G:${p.groundZ})`, panelX + 10, panelY + 66);
      ctx.fillText(`Hits: ${hitNames} | Zone: ${zoneName}`, panelX + 10, panelY + 83);

      ctx.restore();
    }
  }

  window.addEventListener("DOMContentLoaded", () => {
    window.__glyphApertureGame = new GlyphApertureGame();
  });
})();
