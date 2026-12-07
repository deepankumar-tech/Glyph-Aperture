(() => {
  "use strict";

  /** Logical 16:9 single-screen camera resolution. */
  const LOGICAL_WIDTH = 1280;
  const LOGICAL_HEIGHT = 720;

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
        hudTimer: document.getElementById("hud-timer"),
        phaseControls: document.getElementById("phase-controls"),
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
      this.platformStele = this.createPlatformStele();
      this.braziers = this.createBraziers();
      this.carvedFloorGlyphs = this.createCarvedFloorGlyphs();
      this.dustMotes = this.createDustMotes(64);
      this.windRibbons = this.createWindRibbons(6);

      // Offscreen cached background & static masonry buffers
      this.bgLayers = this.buildParallaxBackgroundLayers();
      this.staticTempleCanvas = createLayerCanvas(LOGICAL_WIDTH, LOGICAL_HEIGHT);
      this.buildStaticTempleCourt();

      this.bindEvents();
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

    /** Defines four towering tapered ancient obelisks framing the temple court. */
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
        },
      ];
    }

    /** Defines carved glyph stele atop the West and East stone platforms. */
    createPlatformStele() {
      return [
        { id: "W-STELE", x: 194, y: 436, w: 46, h: 74, glyphType: "eye", phase: 2.0 },
        { id: "E-STELE", x: 1086, y: 436, w: 46, h: 74, glyphType: "eye", phase: 3.6 },
      ];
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

    /** Pre-renders layered sky, distant desert dunes, and temple horizon silhouettes. */
    buildParallaxBackgroundLayers() {
      const w = LOGICAL_WIDTH + PARALLAX_OVERSCAN * 2;
      const h = 290;

      // Layer 0: Desert Sunset Sky & Low Solar Corona
      const sky = createLayerCanvas(w, h);
      this.paintSkyAndSun(sky.getContext("2d"), w, h);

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
        { canvas: sky, shiftX: 6, shiftY: 3 },
        { canvas: farDunes, shiftX: 14, shiftY: 5 },
        { canvas: midRuins, shiftX: 24, shiftY: 8 },
        { canvas: nearDunes, shiftX: 34, shiftY: 10 },
      ];
    }

    paintSkyAndSun(ctx, w, h) {
      const skyGrad = ctx.createLinearGradient(0, 0, 0, h);
      skyGrad.addColorStop(0, "#1d1213");
      skyGrad.addColorStop(0.28, "#4c281e");
      skyGrad.addColorStop(0.62, "#9a5429");
      skyGrad.addColorStop(0.88, "#da8d47");
      skyGrad.addColorStop(1, "#f0b96a");
      ctx.fillStyle = skyGrad;
      ctx.fillRect(0, 0, w, h);

      // Radiant low desert sun off-center left to justify directional court shadows
      const sunX = w * 0.28;
      const sunY = 122;

      const corona = ctx.createRadialGradient(sunX, sunY, 12, sunX, sunY, 210);
      corona.addColorStop(0, "rgba(255, 244, 206, 0.95)");
      corona.addColorStop(0.18, "rgba(255, 208, 128, 0.65)");
      corona.addColorStop(0.5, "rgba(235, 134, 62, 0.24)");
      corona.addColorStop(1, "rgba(235, 134, 62, 0)");
      ctx.fillStyle = corona;
      ctx.beginPath();
      ctx.arc(sunX, sunY, 210, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = "#fff3cf";
      ctx.beginPath();
      ctx.arc(sunX, sunY, 28, 0, Math.PI * 2);
      ctx.fill();

      // Subtle high desert cloud streaks catching sunset light
      ctx.fillStyle = "rgba(255, 212, 148, 0.14)";
      for (const [cx, cy, cw, ch] of [
        [w * 0.18, 48, 220, 10],
        [w * 0.56, 66, 260, 12],
        [w * 0.78, 42, 190, 9],
      ]) {
        drawRoundedRect(ctx, cx, cy, cw, ch, 5);
        ctx.fill();
      }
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

      window.addEventListener("keydown", (event) => {
        const key = event.key.toLowerCase();

        if (this.state === GameState.MENU && (key === "enter" || key === " ")) {
          event.preventDefault();
          this.initGame(GameState.PLAYING);
          return;
        }

        if (key === "p" || key === "escape") {
          if (this.state === GameState.PLAYING) {
            event.preventDefault();
            this.setState(GameState.PAUSED);
          } else if (this.state === GameState.PAUSED) {
            event.preventDefault();
            this.setState(GameState.PLAYING);
          }
          return;
        }

        if (this.state === GameState.PLAYING) {
          if (key === "v") {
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
            event.preventDefault();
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

    /** Resets court simulation state and transitions into the target game state. */
    initGame(targetState = GameState.PLAYING) {
      this.elapsedPlayTime = 0;
      this.apertureRings[0].angle = 0;
      this.apertureRings[1].angle = 0.4;
      this.apertureRings[2].angle = 0.9;
      this.setState(targetState);
    }

    /** Transitions cleanly between MENU, PLAYING, PAUSED, VICTORY, and GAME-OVER. */
    setState(nextState) {
      if (!Object.values(GameState).includes(nextState)) {
        return;
      }

      this.state = nextState;
      this.stateFlash = 1;

      for (const [stateKey, overlayEl] of Object.entries(this.ui.overlays)) {
        const isActive = stateKey === nextState;
        overlayEl.classList.toggle("active", isActive);
        overlayEl.setAttribute("aria-hidden", String(!isActive));
      }

      const showHud = nextState === GameState.PLAYING || nextState === GameState.PAUSED;
      this.ui.hud.classList.toggle("hidden", !showHud);
      this.ui.phaseControls.classList.toggle("hidden", nextState !== GameState.PLAYING);

      this.ui.hudBadge.textContent = nextState;
      this.ui.hudBadge.classList.toggle("paused", nextState === GameState.PAUSED);

      const formatted = formatTime(this.elapsedPlayTime);
      this.ui.hudTimer.textContent = formatted;
      this.ui.victoryTime.textContent = formatted;
      this.ui.gameoverTime.textContent = formatted;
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
      const goalX = this.pointerTarget.active ? this.pointerTarget.x : idleX;
      const goalY = this.pointerTarget.active ? this.pointerTarget.y : idleY;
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
      }

      const ringMultiplier =
        this.state === GameState.VICTORY
          ? 2.2
          : this.state === GameState.GAME_OVER
            ? 0.15
            : this.state === GameState.PLAYING
              ? 1.0
              : 0.45;

      for (const ring of this.apertureRings) {
        ring.angle += ring.speed * ringMultiplier * dt;
      }

      for (const ribbon of this.windRibbons) {
        ribbon.x += ribbon.speed * dt;
        if (ribbon.x > LOGICAL_WIDTH + 60) {
          ribbon.x = -ribbon.w - 60;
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

      const palette = this.getGlyphPalette();

      // Layer 5: Carved glowing glyphs on platforms, floor rings, and ley lines
      this.drawCarvedGlyphsAndChannels(ctx, palette);

      // Layer 6: Central sunken aperture dais & counter-rotating seal rings
      this.drawCentralApertureDais(ctx, palette);

      // Layer 7: Platform monolith stele & towering ancient sandstone obelisks (depth sorted)
      this.drawPlatformStele(ctx, palette);
      this.drawObelisks(ctx, palette);

      // Layer 8: Corner braziers & volumetric atmospheric lighting
      this.drawBraziers(ctx);
      this.drawAtmosphericLighting(ctx, palette);

      if (this.stateFlash > 0) {
        ctx.fillStyle = `rgba(255, 232, 189, ${this.stateFlash * 0.14})`;
        ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
      }
    }

    /** Draws multi-layer parallax desert dunes, sky, and blowing sand mist. */
    drawParallaxHorizon(ctx) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, LOGICAL_WIDTH, 220);
      ctx.clip();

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
      for (const st of this.platformStele) {
        ctx.beginPath();
        ctx.moveTo(st.x, st.y);
        ctx.lineTo(COURT_BOUNDS.centerX, COURT_BOUNDS.centerY);
        ctx.stroke();
      }

      // Carved floor glyph ring medallions
      for (const g of this.carvedFloorGlyphs) {
        const localPulse = 0.65 + 0.35 * Math.sin(this.ambientClock * 2.4 + g.phase);
        this.drawCarvedGlyphSymbol(ctx, g.x, g.y, 11, g.type, palette, localPulse);
      }

      // Carved glyph trim etched onto stone platforms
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
      ctx.globalAlpha = 0.36 + 0.6 * palette.intensity * pulse;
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

      // Inner recessed aperture pit
      const pitGrad = ctx.createRadialGradient(0, 0, 8, 0, 0, 94);
      pitGrad.addColorStop(0, "#191009");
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

      // Central solar-glyph aperture core glow
      const corePulse = 0.78 + 0.22 * Math.sin(this.ambientClock * 2.8);
      const coreGlow = ctx.createRadialGradient(0, 0, 2, 0, 0, 42);
      coreGlow.addColorStop(0, palette.core);
      coreGlow.addColorStop(0.35, palette.glow);
      coreGlow.addColorStop(1, "rgba(0, 0, 0, 0)");

      ctx.globalAlpha = palette.intensity * corePulse;
      ctx.fillStyle = coreGlow;
      ctx.beginPath();
      ctx.arc(0, 0, 42, 0, Math.PI * 2);
      ctx.fill();

      // Octagonal engraved core glyph
      ctx.globalAlpha = 0.88;
      ctx.strokeStyle = palette.core;
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let i = 0; i < 8; i += 1) {
        const a = (i * Math.PI) / 4 + this.apertureRings[2].angle * 0.5;
        const r = i % 2 === 0 ? 20 : 11;
        const px = Math.cos(a) * r;
        const py = Math.sin(a) * r;
        if (i === 0) {
          ctx.moveTo(px, py);
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.closePath();
      ctx.stroke();

      ctx.restore();
    }

    /** Renders carved stone stele standing atop the East and West platforms. */
    drawPlatformStele(ctx, palette) {
      for (const m of this.platformStele) {
        const left = m.x - m.w / 2;
        const top = m.y - m.h / 2;

        ctx.save();

        // Angled shadow cast across the elevated platform
        ctx.fillStyle = "rgba(22, 12, 5, 0.42)";
        ctx.beginPath();
        ctx.moveTo(left + m.w, top + 10);
        ctx.lineTo(left + m.w + 22, top + 28);
        ctx.lineTo(left + m.w + 22, top + m.h + 10);
        ctx.lineTo(left + 12, top + m.h + 10);
        ctx.lineTo(left, top + m.h);
        ctx.closePath();
        ctx.fill();

        // Stele plinth
        ctx.fillStyle = "#6e4b28";
        ctx.strokeStyle = "#311e0e";
        ctx.lineWidth = 2;
        drawRoundedRect(ctx, left - 5, top + m.h - 14, m.w + 10, 18, 4);
        ctx.fill();
        ctx.stroke();

        // Stele sandstone body
        const bodyGrad = ctx.createLinearGradient(left, top, left + m.w, top + m.h);
        bodyGrad.addColorStop(0, "#ddb277");
        bodyGrad.addColorStop(0.55, "#b38249");
        bodyGrad.addColorStop(1, "#7c542b");
        ctx.fillStyle = bodyGrad;
        drawRoundedRect(ctx, left, top, m.w, m.h - 4, 5);
        ctx.fill();
        ctx.stroke();

        const pulse = 0.68 + 0.32 * Math.sin(this.ambientClock * 2.4 + m.phase);
        this.drawCarvedGlyphSymbol(ctx, m.x, m.y - 4, 12, m.glyphType, palette, pulse);

        ctx.restore();
      }
    }

    /** Renders the four towering tapered ancient sandstone obelisks with carved glyph columns. */
    drawObelisks(ctx, palette) {
      // Depth sort top-to-bottom so southern obelisks overlap naturally
      const sorted = [...this.obelisks].sort((a, b) => a.y - b.y);

      for (const ob of sorted) {
        const baseY = ob.y;
        const topY = baseY - ob.height;
        const apexY = topY - 22;
        const halfB = ob.baseW / 2;
        const halfT = ob.topW / 2;

        ctx.save();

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

        // Pyramidion capstone (gilded sunlit left side, weathered bronze right side)
        ctx.fillStyle = "#f2ce88";
        ctx.beginPath();
        ctx.moveTo(ob.x - halfT, topY);
        ctx.lineTo(ob.x, apexY);
        ctx.lineTo(ob.x + 2, topY);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = "#a77a3f";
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

        // Carved vertical glyph column down the obelisk shaft
        ob.glyphs.forEach((glyphType, idx) => {
          const gy = topY + 28 + idx * 34;
          const pulse = 0.65 + 0.35 * Math.sin(this.ambientClock * 2.3 + ob.phase + idx * 0.7);
          this.drawCarvedGlyphSymbol(ctx, ob.x - 5, gy, 8.5, glyphType, palette, pulse);
        });

        ctx.restore();
      }
    }

    /** Renders the four corner stone braziers with flickering firelight pools. */
    drawBraziers(ctx) {
      for (const b of this.braziers) {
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

        const sway = Math.sin(this.ambientClock * 11 + b.phase) * 2.5;
        ctx.fillStyle = "#ff8c2b";
        ctx.beginPath();
        ctx.moveTo(b.x - 8, b.y + 2);
        ctx.quadraticCurveTo(b.x + sway, b.y - 21 * flicker, b.x + 8, b.y + 2);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = "#ffe58f";
        ctx.beginPath();
        ctx.arc(b.x + sway * 0.3, b.y - 3, 4.5 * flicker, 0, Math.PI * 2);
        ctx.fill();

        ctx.restore();
      }
    }

    /** Renders volumetric god-rays, parallax dust motes, warm sunlight glaze, and vignette. */
    drawAtmosphericLighting(ctx, palette) {
      ctx.save();

      // Volumetric angled desert god-rays streaming from the horizon sun
      const rayShift = -this.parallax.x * 16;
      const rays = [
        { x1: 120, w1: 180, x2: 470, w2: 290, alpha: 0.085 },
        { x1: 350, w1: 140, x2: 760, w2: 250, alpha: 0.07 },
        { x1: 640, w1: 120, x2: 1080, w2: 220, alpha: 0.05 },
      ];

      for (const ray of rays) {
        const grad = ctx.createLinearGradient(ray.x1 + rayShift, 0, ray.x2 + rayShift, LOGICAL_HEIGHT);
        grad.addColorStop(0, `rgba(255, 224, 158, ${ray.alpha})`);
        grad.addColorStop(0.55, `rgba(255, 206, 134, ${ray.alpha * 0.45})`);
        grad.addColorStop(1, "rgba(255, 206, 134, 0)");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(ray.x1 + rayShift, 0);
        ctx.lineTo(ray.x1 + ray.w1 + rayShift, 0);
        ctx.lineTo(ray.x2 + ray.w2 + rayShift, LOGICAL_HEIGHT);
        ctx.lineTo(ray.x2 + rayShift, LOGICAL_HEIGHT);
        ctx.closePath();
        ctx.fill();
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
  }

  window.addEventListener("DOMContentLoaded", () => {
    window.__glyphApertureGame = new GlyphApertureGame();
  });
})();
