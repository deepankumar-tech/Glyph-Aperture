(() => {
  "use strict";

  /** Logical 16:9 court resolution. All canvas drawing uses these coordinates. */
  const LOGICAL_WIDTH = 1280;
  const LOGICAL_HEIGHT = 720;

  /** Canonical Phase 1 game states. */
  const GameState = Object.freeze({
    MENU: "MENU",
    PLAYING: "PLAYING",
    PAUSED: "PAUSED",
    VICTORY: "VICTORY",
    GAME_OVER: "GAME-OVER",
  });

  const COURT_BOUNDS = Object.freeze({
    left: 112,
    top: 84,
    right: LOGICAL_WIDTH - 112,
    bottom: LOGICAL_HEIGHT - 84,
    width: LOGICAL_WIDTH - 224,
    height: LOGICAL_HEIGHT - 168,
    centerX: LOGICAL_WIDTH / 2,
    centerY: LOGICAL_HEIGHT / 2,
  });

  /** Deterministic PRNG (Mulberry32) so stone textures stay consistent across resizes. */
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

  /**
   * Manages the single-screen 2D canvas, responsive scaling, animation loop,
   * state machine, and ancient sandstone monolith court environment.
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

      this.apertureRings = [
        { radius: 112, angle: 0, speed: 0.14, segments: 12 },
        { radius: 84, angle: 0.4, speed: -0.22, segments: 8 },
        { radius: 56, angle: 0.9, speed: 0.34, segments: 6 },
      ];

      this.monoliths = this.createMonoliths();
      this.braziers = this.createBraziers();
      this.dustMotes = this.createDustMotes(48);

      this.staticCourtCanvas = document.createElement("canvas");
      this.staticCourtCanvas.width = LOGICAL_WIDTH;
      this.staticCourtCanvas.height = LOGICAL_HEIGHT;
      this.buildStaticCourtBuffer();

      this.bindEvents();
      this.resizeCanvas();
      this.initGame(GameState.MENU);
      this.startLoop();
    }

    /** Creates the symmetric arrangement of ancient carved sandstone monoliths. */
    createMonoliths() {
      return [
        { id: "NW", x: 255, y: 175, w: 66, h: 96, glyphType: "triad", phase: 0.0 },
        { id: "NE", x: 1025, y: 175, w: 66, h: 96, glyphType: "diamond", phase: 1.1 },
        { id: "W", x: 185, y: 360, w: 60, h: 92, glyphType: "eye", phase: 2.2 },
        { id: "E", x: 1095, y: 360, w: 60, h: 92, glyphType: "eye", phase: 3.3 },
        { id: "SW", x: 255, y: 545, w: 66, h: 96, glyphType: "diamond", phase: 4.4 },
        { id: "SE", x: 1025, y: 545, w: 66, h: 96, glyphType: "triad", phase: 5.5 },
      ];
    }

    /** Creates the four corner sandstone fire braziers. */
    createBraziers() {
      return [
        { x: 146, y: 118, phase: 0.3 },
        { x: 1134, y: 118, phase: 1.7 },
        { x: 146, y: 602, phase: 3.1 },
        { x: 1134, y: 602, phase: 4.8 },
      ];
    }

    /** Creates drifting desert sand and sunlit dust particles. */
    createDustMotes(count) {
      const rng = createRng(90210);
      const motes = [];
      for (let i = 0; i < count; i += 1) {
        motes.push({
          x: rng() * LOGICAL_WIDTH,
          y: rng() * LOGICAL_HEIGHT,
          vx: 8 + rng() * 18,
          vy: -3 + rng() * 6,
          size: 1 + rng() * 2.2,
          alpha: 0.16 + rng() * 0.42,
          twinkle: rng() * Math.PI * 2,
        });
      }
      return motes;
    }

    /** Pre-renders static sandstone court masonry, sand drifts, and perimeter walls. */
    buildStaticCourtBuffer() {
      const ctx = this.staticCourtCanvas.getContext("2d");
      const rng = createRng(4242);

      // 1. Deep surrounding desert void / outer stone terrace
      const outerGrad = ctx.createRadialGradient(
        COURT_BOUNDS.centerX,
        COURT_BOUNDS.centerY,
        140,
        COURT_BOUNDS.centerX,
        COURT_BOUNDS.centerY,
        780
      );
      outerGrad.addColorStop(0, "#5c3f24");
      outerGrad.addColorStop(0.68, "#2b1c10");
      outerGrad.addColorStop(1, "#140c06");
      ctx.fillStyle = outerGrad;
      ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

      // Subtle outer sandstone terrace slabs
      ctx.strokeStyle = "rgba(18, 10, 5, 0.45)";
      ctx.lineWidth = 2;
      for (let x = 0; x < LOGICAL_WIDTH; x += 80) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, LOGICAL_HEIGHT);
        ctx.stroke();
      }
      for (let y = 0; y < LOGICAL_HEIGHT; y += 72) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(LOGICAL_WIDTH, y);
        ctx.stroke();
      }

      // 2. Stepped Sandstone Perimeter Wall
      const wallPad = 24;
      drawRoundedRect(
        ctx,
        COURT_BOUNDS.left - wallPad,
        COURT_BOUNDS.top - wallPad,
        COURT_BOUNDS.width + wallPad * 2,
        COURT_BOUNDS.height + wallPad * 2,
        16
      );
      const wallGrad = ctx.createLinearGradient(0, COURT_BOUNDS.top - wallPad, 0, COURT_BOUNDS.bottom + wallPad);
      wallGrad.addColorStop(0, "#9e7343");
      wallGrad.addColorStop(0.5, "#7e5730");
      wallGrad.addColorStop(1, "#5c3d1e");
      ctx.fillStyle = wallGrad;
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = "#332010";
      ctx.stroke();

      // Inner sunken court drop shadow & sandstone floor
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
        590
      );
      floorBase.addColorStop(0, "#d7ad74");
      floorBase.addColorStop(0.55, "#be9057");
      floorBase.addColorStop(1, "#976b39");
      ctx.fillStyle = floorBase;
      ctx.fillRect(COURT_BOUNDS.left, COURT_BOUNDS.top, COURT_BOUNDS.width, COURT_BOUNDS.height);

      // Flagstone masonry grid with weathered variations
      const tileW = 64;
      const tileH = 44;
      const sandPalette = ["#cfa36b", "#c3955c", "#d8ae77", "#b7874e", "#c99a60"];
      for (let row = 0; row * tileH < COURT_BOUNDS.height + tileH; row += 1) {
        const y = COURT_BOUNDS.top + row * tileH;
        const offsetX = (row % 2) * (tileW * 0.5);
        for (let col = -1; col * tileW < COURT_BOUNDS.width + tileW; col += 1) {
          const x = COURT_BOUNDS.left + col * tileW + offsetX;
          const color = sandPalette[Math.floor(rng() * sandPalette.length)];
          ctx.fillStyle = color;
          ctx.globalAlpha = 0.34 + rng() * 0.25;
          ctx.fillRect(x + 1.5, y + 1.5, tileW - 3, tileH - 3);

          // Highlight top/left bevel and shadow bottom/right seam
          ctx.globalAlpha = 0.22;
          ctx.strokeStyle = "#f2d6a6";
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

      // Stone pitting & grain speckles
      for (let i = 0; i < 1600; i += 1) {
        const px = COURT_BOUNDS.left + rng() * COURT_BOUNDS.width;
        const py = COURT_BOUNDS.top + rng() * COURT_BOUNDS.height;
        const size = 1 + rng() * 1.8;
        ctx.fillStyle = rng() > 0.45 ? "rgba(74, 47, 22, 0.2)" : "rgba(250, 226, 184, 0.16)";
        ctx.fillRect(px, py, size, size);
      }

      // Wind-swept sand drifts in court corners
      const cornerDrifts = [
        [COURT_BOUNDS.left, COURT_BOUNDS.top],
        [COURT_BOUNDS.right, COURT_BOUNDS.top],
        [COURT_BOUNDS.left, COURT_BOUNDS.bottom],
        [COURT_BOUNDS.right, COURT_BOUNDS.bottom],
      ];
      for (const [cx, cy] of cornerDrifts) {
        const drift = ctx.createRadialGradient(cx, cy, 8, cx, cy, 175);
        drift.addColorStop(0, "rgba(235, 198, 138, 0.44)");
        drift.addColorStop(0.55, "rgba(216, 175, 114, 0.16)");
        drift.addColorStop(1, "rgba(216, 175, 114, 0)");
        ctx.fillStyle = drift;
        ctx.beginPath();
        ctx.arc(cx, cy, 175, 0, Math.PI * 2);
        ctx.fill();
      }

      // Carved concentric floor channels & cardinal ley lines converging on center
      ctx.strokeStyle = "rgba(86, 54, 24, 0.55)";
      ctx.lineWidth = 3;
      for (const r of [148, 212, 290]) {
        ctx.beginPath();
        ctx.arc(COURT_BOUNDS.centerX, COURT_BOUNDS.centerY, r, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Inner sunlit rim inside carved circles
      ctx.strokeStyle = "rgba(246, 217, 168, 0.22)";
      ctx.lineWidth = 1.5;
      for (const r of [150, 214, 292]) {
        ctx.beginPath();
        ctx.arc(COURT_BOUNDS.centerX, COURT_BOUNDS.centerY, r, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Cardinal inlaid stone channels
      ctx.strokeStyle = "rgba(74, 46, 20, 0.45)";
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(COURT_BOUNDS.left, COURT_BOUNDS.centerY);
      ctx.lineTo(COURT_BOUNDS.right, COURT_BOUNDS.centerY);
      ctx.moveTo(COURT_BOUNDS.centerX, COURT_BOUNDS.top);
      ctx.lineTo(COURT_BOUNDS.centerX, COURT_BOUNDS.bottom);
      ctx.stroke();

      // Recessed inner wall shadow
      const innerShadow = ctx.createLinearGradient(0, COURT_BOUNDS.top, 0, COURT_BOUNDS.top + 24);
      innerShadow.addColorStop(0, "rgba(24, 14, 6, 0.62)");
      innerShadow.addColorStop(1, "rgba(24, 14, 6, 0)");
      ctx.fillStyle = innerShadow;
      ctx.fillRect(COURT_BOUNDS.left, COURT_BOUNDS.top, COURT_BOUNDS.width, 24);

      const leftShadow = ctx.createLinearGradient(COURT_BOUNDS.left, 0, COURT_BOUNDS.left + 22, 0);
      leftShadow.addColorStop(0, "rgba(24, 14, 6, 0.55)");
      leftShadow.addColorStop(1, "rgba(24, 14, 6, 0)");
      ctx.fillStyle = leftShadow;
      ctx.fillRect(COURT_BOUNDS.left, COURT_BOUNDS.top, 22, COURT_BOUNDS.height);

      ctx.restore();

      // Perimeter wall coping blocks & carved border line
      ctx.strokeStyle = "#e2bc82";
      ctx.globalAlpha = 0.28;
      ctx.lineWidth = 2;
      drawRoundedRect(
        ctx,
        COURT_BOUNDS.left - 2,
        COURT_BOUNDS.top - 2,
        COURT_BOUNDS.width + 4,
        COURT_BOUNDS.height + 4,
        11
      );
      ctx.stroke();
      ctx.globalAlpha = 1;

      // Wall buttress blocks along perimeter
      this.drawPerimeterButtresses(ctx);
    }

    /** Draws carved sandstone coping buttresses around the outer court wall. */
    drawPerimeterButtresses(ctx) {
      const topPositions = [220, 430, 640, 850, 1060];
      const sidePositions = [210, 360, 510];

      ctx.fillStyle = "#8d6438";
      ctx.strokeStyle = "#3a2512";
      ctx.lineWidth = 2;

      for (const x of topPositions) {
        this.drawStoneBlock(ctx, x - 28, COURT_BOUNDS.top - 26, 56, 22);
        this.drawStoneBlock(ctx, x - 28, COURT_BOUNDS.bottom + 4, 56, 22);
      }

      for (const y of sidePositions) {
        this.drawStoneBlock(ctx, COURT_BOUNDS.left - 26, y - 24, 22, 48);
        this.drawStoneBlock(ctx, COURT_BOUNDS.right + 4, y - 24, 22, 48);
      }
    }

    drawStoneBlock(ctx, x, y, w, h) {
      drawRoundedRect(ctx, x, y, w, h, 4);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "rgba(245, 215, 165, 0.2)";
      ctx.fillRect(x + 3, y + 2, w - 6, 3);
      ctx.fillStyle = "#8d6438";
    }

    /** Binds window resize, keyboard shortcuts, and UI button handlers. */
    bindEvents() {
      window.addEventListener("resize", () => this.resizeCanvas());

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

    /** Responsively sizes the 16:9 canvas stage to fit the viewport with HiDPI clarity. */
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

    /** Resets court simulation state and transitions into the initial or target state. */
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

    /** Advances court ambiance, aperture rings, and state-driven animations. */
    update(dt) {
      this.stateFlash = Math.max(0, this.stateFlash - dt * 2.2);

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

      for (const mote of this.dustMotes) {
        mote.x += mote.vx * dt;
        mote.y += mote.vy * dt + Math.sin(this.ambientClock * 1.4 + mote.twinkle) * 4 * dt;

        if (mote.x > LOGICAL_WIDTH + 8) {
          mote.x = -8;
        }
        if (mote.y < -8) {
          mote.y = LOGICAL_HEIGHT + 8;
        } else if (mote.y > LOGICAL_HEIGHT + 8) {
          mote.y = -8;
        }
      }
    }

    /** Returns color palette & intensity tuned to the current game state. */
    getGlyphPalette() {
      switch (this.state) {
        case GameState.VICTORY:
          return { core: "#68ffe3", glow: "rgba(104, 255, 227, 0.65)", intensity: 1.0 };
        case GameState.GAME_OVER:
          return { core: "#e26541", glow: "rgba(226, 101, 65, 0.42)", intensity: 0.35 };
        case GameState.PAUSED:
          return { core: "#dfb87a", glow: "rgba(223, 184, 122, 0.32)", intensity: 0.5 };
        case GameState.PLAYING:
          return { core: "#49e3c6", glow: "rgba(73, 227, 198, 0.52)", intensity: 0.85 };
        case GameState.MENU:
        default:
          return { core: "#f0c87e", glow: "rgba(240, 200, 126, 0.38)", intensity: 0.58 };
      }
    }

    /** Renders the entire single-screen sandstone monolith court scene. */
    render() {
      const ctx = this.ctx;
      ctx.setTransform(this.scaleX, 0, 0, this.scaleY, 0, 0);

      // Static court flagstones, walls, sand drifts, and inlaid channels
      ctx.drawImage(this.staticCourtCanvas, 0, 0);

      const palette = this.getGlyphPalette();

      this.drawEnergyChannels(ctx, palette);
      this.drawCentralApertureDais(ctx, palette);
      this.drawMonoliths(ctx, palette);
      this.drawBraziers(ctx);
      this.drawAtmosphericLight(ctx);

      if (this.stateFlash > 0) {
        ctx.fillStyle = `rgba(255, 232, 189, ${this.stateFlash * 0.14})`;
        ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
      }
    }

    /** Renders subtle inlaid energy lines connecting monoliths to the central aperture. */
    drawEnergyChannels(ctx, palette) {
      ctx.save();
      const pulse = 0.55 + 0.45 * Math.sin(this.ambientClock * 2.2);
      ctx.strokeStyle = palette.core;
      ctx.globalAlpha = 0.14 + palette.intensity * 0.16 * pulse;
      ctx.lineWidth = 2;

      for (const m of this.monoliths) {
        ctx.beginPath();
        ctx.moveTo(m.x, m.y + m.h * 0.22);
        ctx.lineTo(COURT_BOUNDS.centerX, COURT_BOUNDS.centerY);
        ctx.stroke();
      }
      ctx.restore();
    }

    /** Renders the sunken central sandstone dais and rotating glyph aperture rings. */
    drawCentralApertureDais(ctx, palette) {
      const cx = COURT_BOUNDS.centerX;
      const cy = COURT_BOUNDS.centerY;

      ctx.save();
      ctx.translate(cx, cy);

      // Ground drop shadow & outer dais stone ring
      ctx.fillStyle = "rgba(24, 14, 6, 0.45)";
      ctx.beginPath();
      ctx.arc(4, 6, 134, 0, Math.PI * 2);
      ctx.fill();

      const daisGrad = ctx.createRadialGradient(-24, -24, 14, 0, 0, 134);
      daisGrad.addColorStop(0, "#d7ab71");
      daisGrad.addColorStop(0.65, "#9c6e3b");
      daisGrad.addColorStop(1, "#624120");
      ctx.fillStyle = daisGrad;
      ctx.beginPath();
      ctx.arc(0, 0, 132, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = "#3a2512";
      ctx.lineWidth = 3;
      ctx.stroke();

      // Inner recessed aperture pit
      const pitGrad = ctx.createRadialGradient(0, 0, 8, 0, 0, 102);
      pitGrad.addColorStop(0, "#1d140d");
      pitGrad.addColorStop(0.75, "#2d1e12");
      pitGrad.addColorStop(1, "#4a321d");
      ctx.fillStyle = pitGrad;
      ctx.beginPath();
      ctx.arc(0, 0, 102, 0, Math.PI * 2);
      ctx.fill();

      // Rotating interlocking bronze/sandstone aperture rings
      for (const ring of this.apertureRings) {
        ctx.save();
        ctx.rotate(ring.angle);

        ctx.strokeStyle = "#b88a50";
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.arc(0, 0, ring.radius, 0, Math.PI * 2);
        ctx.stroke();

        // Segmented notch teeth on each ring
        const step = (Math.PI * 2) / ring.segments;
        for (let i = 0; i < ring.segments; i += 1) {
          const a = i * step;
          const x1 = Math.cos(a) * (ring.radius - 7);
          const y1 = Math.sin(a) * (ring.radius - 7);
          const x2 = Math.cos(a) * (ring.radius + 7);
          const y2 = Math.sin(a) * (ring.radius + 7);

          ctx.strokeStyle = i % 2 === 0 ? palette.core : "#49301a";
          ctx.globalAlpha = i % 2 === 0 ? 0.55 + palette.intensity * 0.35 : 0.85;
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Central solar-glyph aperture core glow
      const corePulse = 0.78 + 0.22 * Math.sin(this.ambientClock * 2.8);
      const coreGlow = ctx.createRadialGradient(0, 0, 2, 0, 0, 44);
      coreGlow.addColorStop(0, palette.core);
      coreGlow.addColorStop(0.35, palette.glow);
      coreGlow.addColorStop(1, "rgba(0, 0, 0, 0)");

      ctx.globalAlpha = palette.intensity * corePulse;
      ctx.fillStyle = coreGlow;
      ctx.beginPath();
      ctx.arc(0, 0, 44, 0, Math.PI * 2);
      ctx.fill();

      // Engraved octagonal glyph seal at the center
      ctx.globalAlpha = 0.85;
      ctx.strokeStyle = palette.core;
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let i = 0; i < 8; i += 1) {
        const a = (i * Math.PI) / 4 + this.apertureRings[2].angle * 0.5;
        const r = i % 2 === 0 ? 22 : 12;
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

    /** Renders the six weathered sandstone monolith pillars and carved glowing sigils. */
    drawMonoliths(ctx, palette) {
      for (const m of this.monoliths) {
        const left = m.x - m.w / 2;
        const top = m.y - m.h / 2;

        ctx.save();

        // Angled desert sunlight drop shadow
        ctx.fillStyle = "rgba(22, 12, 5, 0.44)";
        ctx.beginPath();
        ctx.moveTo(left + m.w, top + 14);
        ctx.lineTo(left + m.w + 26, top + 34);
        ctx.lineTo(left + m.w + 26, top + m.h + 14);
        ctx.lineTo(left + 14, top + m.h + 14);
        ctx.lineTo(left, top + m.h);
        ctx.closePath();
        ctx.fill();

        // Stone base plinth
        ctx.fillStyle = "#6e4b28";
        ctx.strokeStyle = "#311e0e";
        ctx.lineWidth = 2;
        drawRoundedRect(ctx, left - 6, top + m.h - 16, m.w + 12, 22, 4);
        ctx.fill();
        ctx.stroke();

        // Main monolith sandstone slab body
        const bodyGrad = ctx.createLinearGradient(left, top, left + m.w, top + m.h);
        bodyGrad.addColorStop(0, "#d7ab70");
        bodyGrad.addColorStop(0.55, "#b38249");
        bodyGrad.addColorStop(1, "#7c542b");
        ctx.fillStyle = bodyGrad;
        drawRoundedRect(ctx, left, top, m.w, m.h - 6, 6);
        ctx.fill();
        ctx.stroke();

        // Sunlit top/left bevel
        ctx.strokeStyle = "rgba(255, 232, 190, 0.35)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(left + 4, top + m.h - 12);
        ctx.lineTo(left + 4, top + 4);
        ctx.lineTo(left + m.w - 4, top + 4);
        ctx.stroke();

        // Weathering fracture lines
        ctx.strokeStyle = "rgba(56, 34, 16, 0.55)";
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(left + 12, top + 14);
        ctx.lineTo(left + 20, top + 24);
        ctx.lineTo(left + 16, top + 36);
        ctx.moveTo(left + m.w - 10, top + m.h - 36);
        ctx.lineTo(left + m.w - 18, top + m.h - 24);
        ctx.stroke();

        // Carved glowing glyph sigil
        const glowPulse = 0.68 + 0.32 * Math.sin(this.ambientClock * 2.4 + m.phase);
        ctx.strokeStyle = palette.core;
        ctx.shadowColor = palette.core;
        ctx.shadowBlur = 10 * palette.intensity * glowPulse;
        ctx.globalAlpha = 0.45 + 0.55 * palette.intensity * glowPulse;
        ctx.lineWidth = 2.2;

        const gx = m.x;
        const gy = m.y - 4;
        ctx.beginPath();
        if (m.glyphType === "triad") {
          ctx.moveTo(gx, gy - 16);
          ctx.lineTo(gx + 14, gy + 12);
          ctx.lineTo(gx - 14, gy + 12);
          ctx.closePath();
          ctx.moveTo(gx, gy - 6);
          ctx.lineTo(gx, gy + 8);
        } else if (m.glyphType === "diamond") {
          ctx.moveTo(gx, gy - 17);
          ctx.lineTo(gx + 13, gy);
          ctx.lineTo(gx, gy + 17);
          ctx.lineTo(gx - 13, gy);
          ctx.closePath();
          ctx.moveTo(gx - 7, gy);
          ctx.lineTo(gx + 7, gy);
        } else {
          ctx.ellipse(gx, gy, 14, 9, 0, 0, Math.PI * 2);
          ctx.moveTo(gx + 4, gy);
          ctx.arc(gx, gy, 4, 0, Math.PI * 2);
        }
        ctx.stroke();

        ctx.restore();
      }
    }

    /** Renders the four corner sandstone braziers with animated warm firelight. */
    drawBraziers(ctx) {
      for (const b of this.braziers) {
        const flicker = 0.85 + 0.15 * Math.sin(this.ambientClock * 8.5 + b.phase);
        const radius = 92 * flicker;

        ctx.save();

        // Warm firelight pool on sandstone floor
        const light = ctx.createRadialGradient(b.x, b.y, 4, b.x, b.y, radius);
        light.addColorStop(0, "rgba(255, 184, 77, 0.36)");
        light.addColorStop(0.5, "rgba(229, 120, 42, 0.14)");
        light.addColorStop(1, "rgba(229, 120, 42, 0)");
        ctx.fillStyle = light;
        ctx.beginPath();
        ctx.arc(b.x, b.y, radius, 0, Math.PI * 2);
        ctx.fill();

        // Stone brazier bowl
        ctx.fillStyle = "#593b20";
        ctx.strokeStyle = "#2b1a0c";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(b.x, b.y, 16, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Ember core + flame tongue
        const sway = Math.sin(this.ambientClock * 11 + b.phase) * 2.5;
        ctx.fillStyle = "#ff8c2b";
        ctx.beginPath();
        ctx.moveTo(b.x - 8, b.y + 2);
        ctx.quadraticCurveTo(b.x + sway, b.y - 20 * flicker, b.x + 8, b.y + 2);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = "#ffe58f";
        ctx.beginPath();
        ctx.arc(b.x + sway * 0.3, b.y - 3, 4.5 * flicker, 0, Math.PI * 2);
        ctx.fill();

        ctx.restore();
      }
    }

    /** Renders angled desert sunbeams, drifting dust motes, and edge vignette. */
    drawAtmosphericLight(ctx) {
      ctx.save();

      // Soft angled sunbeams across the court
      const beamGrad = ctx.createLinearGradient(0, 0, LOGICAL_WIDTH * 0.7, LOGICAL_HEIGHT);
      beamGrad.addColorStop(0, "rgba(255, 224, 166, 0.08)");
      beamGrad.addColorStop(0.5, "rgba(255, 212, 145, 0.03)");
      beamGrad.addColorStop(1, "rgba(255, 212, 145, 0)");
      ctx.fillStyle = beamGrad;
      ctx.beginPath();
      ctx.moveTo(140, 0);
      ctx.lineTo(440, 0);
      ctx.lineTo(980, LOGICAL_HEIGHT);
      ctx.lineTo(620, LOGICAL_HEIGHT);
      ctx.closePath();
      ctx.fill();

      // Drifting sunlit sand motes
      for (const mote of this.dustMotes) {
        const twinkle = 0.55 + 0.45 * Math.sin(this.ambientClock * 2.5 + mote.twinkle);
        ctx.fillStyle = `rgba(250, 224, 173, ${mote.alpha * twinkle})`;
        ctx.beginPath();
        ctx.arc(mote.x, mote.y, mote.size, 0, Math.PI * 2);
        ctx.fill();
      }

      // Subtle atmospheric vignette
      const vignette = ctx.createRadialGradient(
        COURT_BOUNDS.centerX,
        COURT_BOUNDS.centerY,
        340,
        COURT_BOUNDS.centerX,
        COURT_BOUNDS.centerY,
        780
      );
      vignette.addColorStop(0, "rgba(0, 0, 0, 0)");
      vignette.addColorStop(1, "rgba(8, 4, 2, 0.48)");
      ctx.fillStyle = vignette;
      ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

      ctx.restore();
    }
  }

  window.addEventListener("DOMContentLoaded", () => {
    window.__glyphApertureGame = new GlyphApertureGame();
  });
})();
