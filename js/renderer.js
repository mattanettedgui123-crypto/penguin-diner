/**
 * js/renderer.js
 * Zero-asset procedural Canvas 2D engine — cozy 2.5D storybook diner:
 * wooden diner frame, frosty windows with snowfall, string lights & pendant lamps,
 * serving-window kitchen with an animated Chef Penguin, carpeted entrance lobby,
 * layered expressive penguins, perspective café tables, appetizing dishes, and juicy particles.
 *
 * Static scenery is painted once into off-screen layers (background + foreground) and
 * composited every frame; only animated elements are drawn live.
 */
(function (root) {
  'use strict';

  const PD = root.PD = root.PD || {};

  // ---------------------------------------------------------------- helpers
  const _hexCache = new Map();
  function parseHex(hex) {
    let v = _hexCache.get(hex);
    if (v) return v;
    let h = String(hex).replace('#', '');
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    const n = parseInt(h, 16);
    v = Number.isNaN(n) ? [128, 128, 128] : [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    _hexCache.set(hex, v);
    return v;
  }

  /** f > 0 lightens toward white, f < 0 darkens toward black. */
  function shade(hex, f) {
    const [r, g, b] = parseHex(hex);
    const t = f < 0 ? 0 : 255;
    const p = Math.abs(f);
    return `rgb(${Math.round(r + (t - r) * p)},${Math.round(g + (t - g) * p)},${Math.round(b + (t - b) * p)})`;
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  const FONT = '"Segoe UI", Tahoma, sans-serif';

  // Window layout on the top wall (x, width) — glass area y 14..60
  const WINDOWS = [
    { x: 166, w: 72 }, { x: 288, w: 72 },
    { x: 932, w: 72 }, { x: 1056, w: 72 }, { x: 1172, w: 72 }
  ];
  const WIN_Y = 14;
  const WIN_H = 46;
  const PENDANTS = [263, 1030, 1150];
  const KITCHEN_WIN = { x: 372, y: 16, w: 536, h: 58 };
  const COUNTER = { x: 352, y: 72, w: 576, h: 50 };

  class Renderer {
    constructor(canvas, layout = PD.RINK_LAYOUT) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.layout = layout;
      this.dpr = 1;
      this.scale = 1;
      this.time = 0;

      // FX / animation state
      this.fx = [];
      this.bellTimer = 0;
      this._prevSlotStatus = [];
      this._waiterLean = 0;
      this._turnRate = 0;
      this._prevHeading = null;
      this._sprayCd = 0;

      this._bgLayer = null;
      this._fgLayer = null;
      this._layerW = 0;
      this._layerH = 0;
      this._layersFailed = false;
      this._segs = null;

      const rng = mulberry32(777);
      this._flakes = [];
      for (let i = 0; i < 26; i++) {
        this._flakes.push({
          x: rng(), y: rng(), r: 0.8 + rng() * 1.5, sp: 0.05 + rng() * 0.09,
          ph: rng() * 6.28, sway: 0.01 + rng() * 0.03
        });
      }

      this.resize();
    }

    resize() {
      if (!this.canvas) return;
      const rect = this.canvas.getBoundingClientRect();
      const cssW = Math.max(320, rect.width || this.layout.width);
      const cssH = Math.max(180, rect.height || this.layout.height);
      this.dpr = Math.min(2.5, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);

      const targetW = Math.round(cssW * this.dpr);
      const targetH = Math.round(cssH * this.dpr);
      if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
        this.canvas.width = targetW;
        this.canvas.height = targetH;
      }
      this.scale = targetW / this.layout.width;
    }

    /**
     * Converts client (mouse/touch) coordinates into virtual 1280x720 coordinates.
     */
    clientToVirtual(clientX, clientY) {
      const rect = this.canvas.getBoundingClientRect();
      const vx = ((clientX - rect.left) / Math.max(1, rect.width)) * this.layout.width;
      const vy = ((clientY - rect.top) / Math.max(1, rect.height)) * this.layout.height;
      return { x: vx, y: vy };
    }

    // ------------------------------------------------------------ FX API
    spawnCoinBurst(x, y, count = 10) {
      for (let i = 0; i < count; i++) {
        const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.1;
        const sp = 140 + Math.random() * 190;
        this.fx.push({
          type: 'coin', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
          life: 0.85 + Math.random() * 0.35, max: 1.2, size: 5 + Math.random() * 2.5,
          rot: Math.random() * 6, spin: 8 + Math.random() * 8
        });
      }
      this.fx.push({ type: 'ring', x, y, vx: 0, vy: 0, life: 0.4, max: 0.4, size: 10 });
    }

    spawnHeartBurst(x, y, count = 4) {
      for (let i = 0; i < count; i++) {
        this.fx.push({
          type: 'heart', x: x + (Math.random() - 0.5) * 22, y: y + (Math.random() - 0.5) * 8,
          vx: (Math.random() - 0.5) * 24, vy: -(34 + Math.random() * 34),
          life: 1.1 + Math.random() * 0.5, max: 1.6, size: 6 + Math.random() * 4,
          rot: Math.random() * 6
        });
      }
    }

    spawnIceSpray(x, y, dirX, dirY, count = 5) {
      for (let i = 0; i < count; i++) {
        const sp = 70 + Math.random() * 130;
        const jitter = (Math.random() - 0.5) * 0.9;
        const cs = Math.cos(jitter);
        const sn = Math.sin(jitter);
        const dx = dirX * cs - dirY * sn;
        const dy = dirX * sn + dirY * cs;
        this.fx.push({
          type: 'ice', x, y, z: 2, vx: dx * sp, vy: dy * sp * 0.55, vz: 40 + Math.random() * 70,
          life: 0.35 + Math.random() * 0.25, max: 0.6, size: 1.4 + Math.random() * 2.1,
          rot: Math.random() * 6
        });
      }
    }

    _updateFx(dt, gameState) {
      const waiter = gameState.waiter;

      // Kitchen bell: detect slots that just became READY
      const slots = (gameState.kitchen && gameState.kitchen.slots) || [];
      for (let i = 0; i < slots.length; i++) {
        if (slots[i].status === 'READY' && this._prevSlotStatus[i] && this._prevSlotStatus[i] !== 'READY') {
          this.bellTimer = 1.1;
        }
        this._prevSlotStatus[i] = slots[i].status;
      }
      if (this.bellTimer > 0) this.bellTimer = Math.max(0, this.bellTimer - dt);

      // Waiter lean & sharp-turn ice spray
      this._sprayCd = Math.max(0, this._sprayCd - dt);
      if (waiter) {
        const sp = Math.hypot(waiter.vx, waiter.vy);
        let targetLean = clamp(waiter.vx * 0.0006, -0.17, 0.17);
        if (sp > 70) {
          const h = Math.atan2(waiter.vy, waiter.vx);
          if (this._prevHeading !== null) {
            let d = h - this._prevHeading;
            while (d > Math.PI) d -= Math.PI * 2;
            while (d < -Math.PI) d += Math.PI * 2;
            const rate = d / Math.max(dt, 0.004);
            this._turnRate += (rate - this._turnRate) * 0.3;
            if (sp > 110 && Math.abs(this._turnRate) > 3.0 && this._sprayCd <= 0) {
              const side = this._turnRate > 0 ? 1 : -1;
              const dirX = side * Math.sin(h) - Math.cos(h) * 0.35;
              const dirY = -side * Math.cos(h) - Math.sin(h) * 0.35;
              this.spawnIceSpray(waiter.x, waiter.y + 17, dirX, dirY, 5);
              this._sprayCd = 0.05;
            }
          }
          this._prevHeading = h;
          targetLean += clamp(-this._turnRate * 0.03, -0.14, 0.14) * Math.min(1, sp / 200);
        } else {
          this._prevHeading = null;
          this._turnRate *= 0.8;
        }
        this._waiterLean += (targetLean - this._waiterLean) * Math.min(1, dt * 10);
      }

      for (let i = this.fx.length - 1; i >= 0; i--) {
        const p = this.fx[i];
        p.life -= dt;
        if (p.life <= 0) {
          this.fx.splice(i, 1);
          continue;
        }
        if (p.type === 'coin') {
          p.vy += 620 * dt;
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.rot += p.spin * dt;
        } else if (p.type === 'heart') {
          p.x += (p.vx + Math.sin(this.time * 4 + p.rot) * 16) * dt;
          p.y += p.vy * dt;
        } else if (p.type === 'ice') {
          p.vz -= 260 * dt;
          p.z = Math.max(0, p.z + p.vz * dt);
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.vx *= 0.97;
          p.vy *= 0.97;
        }
      }
      if (this.fx.length > 260) this.fx.splice(0, this.fx.length - 260);
    }

    // ---------------------------------------------------------- main render
    render(gameState, dt = 0.016) {
      this.time += dt;
      const ctx = this.ctx;
      if (!ctx) return;

      this._updateFx(dt, gameState);
      const haveLayers = this._ensureLayers();

      ctx.save();
      const scaleX = this.canvas.width / this.layout.width;
      const scaleY = this.canvas.height / this.layout.height;
      ctx.scale(scaleX, scaleY);

      // 1. Static scenery (ice, wood frame, wall, lobby floor, kitchen backdrop)
      if (haveLayers) {
        this._blit(ctx, this._bgLayer);
      } else {
        this._paintBackground(ctx);
      }

      // 2. Critic room-wide golden shimmer aura
      if (gameState.criticAuraTimer > 0) {
        const pulse = 0.09 + Math.sin(this.time * 5) * 0.03;
        ctx.fillStyle = `rgba(251, 191, 36, ${pulse})`;
        ctx.fillRect(152, 132, this.layout.width - 184, this.layout.height - 164);
      }

      // 3. Animated snowfall outside the windows + the chef inside the serving window
      this._drawWindowSnow(ctx);
      this._drawChef(ctx, gameState);

      // 4. Static foreground (window frames, awning, counter, lamp fixtures, wires)
      if (haveLayers) {
        this._blit(ctx, this._fgLayer);
      } else {
        this._paintForeground(ctx);
      }

      // 5. Animated lights, lobby & kitchen details
      this._drawLightsDynamic(ctx);
      this._drawWaitingArea(ctx, gameState);
      this._drawKitchenAndTrash(ctx, gameState);

      // 6. Queued action path & numbered rings
      this._drawActionQueueMarkers(ctx, gameState);

      // 7. Skate trail particles
      this._drawSkateParticles(ctx, gameState.waiter);

      // 8. Depth-sorted entities (Tables, Customers, Waiter)
      this._drawDepthSortedEntities(ctx, gameState);

      // 9. Juicy particles + floating popups
      this._drawFx(ctx);
      this._drawFloatingPopups(ctx, gameState.popups);

      ctx.restore();
    }

    _blit(ctx, layer) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(layer, 0, 0);
      ctx.restore();
    }

    _ensureLayers() {
      if (this._layersFailed) return false;
      const w = this.canvas.width;
      const h = this.canvas.height;
      if (this._bgLayer && this._layerW === w && this._layerH === h) return true;
      if (typeof document === 'undefined' || !document.createElement) {
        this._layersFailed = true;
        return false;
      }
      try {
        const bg = this._buildLayer(w, h, (c) => this._paintBackground(c));
        const fg = this._buildLayer(w, h, (c) => this._paintForeground(c));
        if (!bg || !fg) throw new Error('layer');
        this._bgLayer = bg;
        this._fgLayer = fg;
        this._layerW = w;
        this._layerH = h;
        return true;
      } catch (_) {
        this._layersFailed = true;
        return false;
      }
    }

    _buildLayer(w, h, paint) {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const x = c.getContext('2d');
      if (!x) return null;
      x.scale(w / this.layout.width, h / this.layout.height);
      paint(x);
      return c;
    }

    // ===================================================== STATIC BACKGROUND
    _paintBackground(ctx) {
      this._paintIce(ctx);
      this._paintLobbyFloor(ctx);
      this._paintWall(ctx);
      this._paintKitchenBackdrop(ctx);
      this._paintWoodFrame(ctx);
      this._paintLobbyProps(ctx);
    }

    _woodGrain(ctx, x, y, w, h, seed, alpha = 0.1, horizontal = true) {
      const rng = mulberry32(seed);
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.clip();
      ctx.strokeStyle = `rgba(60, 30, 8, ${alpha})`;
      ctx.lineWidth = 1;
      const n = Math.floor((horizontal ? h : w) / 5);
      for (let i = 0; i < n; i++) {
        const o = rng() * (horizontal ? h : w);
        ctx.beginPath();
        if (horizontal) {
          const a = x + rng() * w * 0.4;
          ctx.moveTo(a, y + o);
          ctx.bezierCurveTo(a + w * 0.25, y + o - 2, a + w * 0.5, y + o + 2, x + w, y + o + (rng() - 0.5) * 3);
        } else {
          const a = y + rng() * h * 0.4;
          ctx.moveTo(x + o, a);
          ctx.bezierCurveTo(x + o - 2, a + h * 0.25, x + o + 2, a + h * 0.5, x + o + (rng() - 0.5) * 3, y + h);
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    _paintIce(ctx) {
      const RX = 152;
      const RY = 78;
      const RW = 1096;
      const RH = 610;

      // Base cold gradient
      const base = ctx.createLinearGradient(0, RY, 0, RY + RH);
      base.addColorStop(0, '#cfeaff');
      base.addColorStop(0.5, '#def3ff');
      base.addColorStop(1, '#c2e2f7');
      ctx.fillStyle = base;
      ctx.fillRect(RX, RY, RW, RH);

      ctx.save();
      ctx.beginPath();
      ctx.rect(RX, RY, RW, RH);
      ctx.clip();

      // Layered radial sheen
      const sheen = ctx.createRadialGradient(700, 400, 20, 700, 400, 620);
      sheen.addColorStop(0, 'rgba(255,255,255,0.75)');
      sheen.addColorStop(0.45, 'rgba(255,255,255,0.28)');
      sheen.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = sheen;
      ctx.fillRect(RX, RY, RW, RH);

      const sheen2 = ctx.createRadialGradient(430, 250, 10, 430, 250, 330);
      sheen2.addColorStop(0, 'rgba(255,255,255,0.45)');
      sheen2.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = sheen2;
      ctx.fillRect(RX, RY, RW, RH);

      const sheen3 = ctx.createRadialGradient(1020, 520, 10, 1020, 520, 280);
      sheen3.addColorStop(0, 'rgba(235,250,255,0.5)');
      sheen3.addColorStop(1, 'rgba(235,250,255,0)');
      ctx.fillStyle = sheen3;
      ctx.fillRect(RX, RY, RW, RH);

      // Deep-blue edge vignette gives the rink depth
      const vig = ctx.createRadialGradient(700, 383, 280, 700, 383, 760);
      vig.addColorStop(0, 'rgba(70,130,180,0)');
      vig.addColorStop(1, 'rgba(70,130,180,0.34)');
      ctx.fillStyle = vig;
      ctx.fillRect(RX, RY, RW, RH);

      // Warm golden light pools from pendant lamps & kitchen heat lamps
      const pools = [[263, 120, 150], [1030, 120, 150], [1150, 120, 130], [640, 150, 260]];
      for (const [px, py, pr] of pools) {
        const g = ctx.createRadialGradient(px, py, 4, px, py, pr);
        g.addColorStop(0, 'rgba(255, 205, 120, 0.30)');
        g.addColorStop(0.6, 'rgba(255, 205, 120, 0.1)');
        g.addColorStop(1, 'rgba(255, 205, 120, 0)');
        ctx.fillStyle = g;
        ctx.fillRect(px - pr, py - pr, pr * 2, pr * 2);
      }

      // Soft ambient floor reflections: wood wall + window light slanting onto the ice
      const refl = ctx.createLinearGradient(0, RY, 0, RY + 120);
      refl.addColorStop(0, 'rgba(150, 90, 40, 0.30)');
      refl.addColorStop(1, 'rgba(150, 90, 40, 0)');
      ctx.fillStyle = refl;
      ctx.fillRect(RX, RY, RW, 120);

      for (const win of WINDOWS) {
        const lg = ctx.createLinearGradient(win.x, 90, win.x - 60, 250);
        lg.addColorStop(0, 'rgba(255,255,255,0.32)');
        lg.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = lg;
        ctx.beginPath();
        ctx.moveTo(win.x + 4, 90);
        ctx.lineTo(win.x + win.w - 4, 90);
        ctx.lineTo(win.x + win.w - 64, 250);
        ctx.lineTo(win.x - 56, 250);
        ctx.closePath();
        ctx.fill();
      }

      // Rink center ice markings
      ctx.strokeStyle = 'rgba(56, 160, 220, 0.22)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(700, 400, 145, 0, Math.PI * 2);
      ctx.stroke();
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(700, 400, 100, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(700, 400, 16, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(56, 160, 220, 0.2)';
      ctx.fill();

      // Curved skate-blade scratch marks
      const rng = mulberry32(1337);
      for (let i = 0; i < 54; i++) {
        const x = 170 + rng() * 1060;
        const y = 110 + rng() * 560;
        const len = 70 + rng() * 190;
        const ang = (rng() - 0.5) * 1.6 + (rng() < 0.5 ? 0 : Math.PI);
        const x2 = x + Math.cos(ang) * len;
        const y2 = y + Math.sin(ang) * len * 0.5;
        const bend = (rng() - 0.5) * 70;
        const cx = (x + x2) / 2 + bend * 0.4;
        const cy = (y + y2) / 2 + bend;
        ctx.strokeStyle = 'rgba(110, 160, 200, 0.2)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(cx, cy, x2, y2);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(x, y + 1.5);
        ctx.quadraticCurveTo(cx, cy + 1.5, x2, y2 + 1.5);
        ctx.stroke();
      }

      // Crisp diagonal specular glints
      const streaks = [[260, 130, 110], [470, 120, 150], [840, 130, 120], [1110, 150, 100], [650, 300, 90]];
      for (const [sx, sy, len] of streaks) {
        const g = ctx.createLinearGradient(sx, sy, sx - len * 0.6, sy + len);
        g.addColorStop(0, 'rgba(255,255,255,0)');
        g.addColorStop(0.5, 'rgba(255,255,255,0.9)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.strokeStyle = g;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx - len * 0.6, sy + len);
        ctx.stroke();
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(sx + 14, sy + 6);
        ctx.lineTo(sx + 14 - len * 0.45, sy + 6 + len * 0.75);
        ctx.stroke();
      }

      // 4-point sparkle glints
      const sp = mulberry32(99);
      for (let i = 0; i < 16; i++) {
        const gx = 190 + sp() * 1020;
        const gy = 130 + sp() * 520;
        const gs = 4 + sp() * 5;
        ctx.fillStyle = 'rgba(255,255,255,0.9)';
        ctx.beginPath();
        ctx.moveTo(gx, gy - gs);
        ctx.quadraticCurveTo(gx, gy, gx + gs, gy);
        ctx.quadraticCurveTo(gx, gy, gx, gy + gs);
        ctx.quadraticCurveTo(gx, gy, gx - gs, gy);
        ctx.quadraticCurveTo(gx, gy, gx, gy - gs);
        ctx.fill();
      }
      ctx.restore();
    }

    _paintLobbyFloor(ctx) {
      // Warm wooden plank floor, x 0..150, y 78..720
      const base = ctx.createLinearGradient(0, 78, 150, 78);
      base.addColorStop(0, '#9c6a3a');
      base.addColorStop(1, '#b98652');
      ctx.fillStyle = base;
      ctx.fillRect(0, 78, 152, this.layout.height - 78);

      const rng = mulberry32(42);
      for (let y = 78, i = 0; y < this.layout.height; y += 24, i++) {
        ctx.fillStyle = `rgba(${i % 2 ? '255,220,160' : '60,30,10'}, ${i % 2 ? 0.06 : 0.07})`;
        ctx.fillRect(0, y, 152, 24);
        ctx.fillStyle = 'rgba(50, 25, 8, 0.38)';
        ctx.fillRect(0, y, 152, 1.5);
        const sx = rng() * 140;
        ctx.fillRect(sx, y, 1.5, 24);
      }
      this._woodGrain(ctx, 0, 78, 152, this.layout.height - 78, 9, 0.08, true);

      const topSh = ctx.createLinearGradient(0, 78, 0, 112);
      topSh.addColorStop(0, 'rgba(40, 20, 5, 0.45)');
      topSh.addColorStop(1, 'rgba(40, 20, 5, 0)');
      ctx.fillStyle = topSh;
      ctx.fillRect(0, 78, 152, 34);
    }

    _paintWall(ctx) {
      const W = this.layout.width;

      // Warm striped wallpaper
      const wall = ctx.createLinearGradient(0, 0, 0, 78);
      wall.addColorStop(0, '#f3dfb8');
      wall.addColorStop(1, '#dcc08c');
      ctx.fillStyle = wall;
      ctx.fillRect(0, 0, W, 78);
      ctx.fillStyle = 'rgba(150, 100, 55, 0.10)';
      for (let x = 0; x < W; x += 28) ctx.fillRect(x, 0, 14, 60);

      // Wainscoting panels
      const wain = ctx.createLinearGradient(0, 58, 0, 78);
      wain.addColorStop(0, '#9a6232');
      wain.addColorStop(1, '#6e4120');
      ctx.fillStyle = wain;
      ctx.fillRect(0, 58, W, 20);
      for (let x = 6; x < W; x += 56) {
        ctx.strokeStyle = 'rgba(255, 215, 160, 0.35)';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x, 63, 44, 11);
        ctx.strokeStyle = 'rgba(40, 18, 4, 0.4)';
        ctx.strokeRect(x + 1.5, 64.5, 44, 11);
      }
      // chair rail + crown molding + baseboard
      ctx.fillStyle = '#b8803f';
      ctx.fillRect(0, 55, W, 5);
      ctx.fillStyle = 'rgba(255, 230, 180, 0.55)';
      ctx.fillRect(0, 55, W, 1.5);
      const crown = ctx.createLinearGradient(0, 0, 0, 7);
      crown.addColorStop(0, '#6a4020');
      crown.addColorStop(1, '#3f240f');
      ctx.fillStyle = crown;
      ctx.fillRect(0, 0, W, 7);
      ctx.fillStyle = '#4a2b12';
      ctx.fillRect(0, 74, W, 4);

      // Window recesses with a dusky arctic sky, distant pines & snow
      for (const win of WINDOWS) this._paintWindowSky(ctx, win);
    }

    _paintWindowSky(ctx, win) {
      const { x, w } = win;
      const sky = ctx.createLinearGradient(0, WIN_Y, 0, WIN_Y + WIN_H);
      sky.addColorStop(0, '#2b4a7a');
      sky.addColorStop(0.65, '#6f9fd0');
      sky.addColorStop(1, '#cfe6f7');
      ctx.fillStyle = sky;
      ctx.fillRect(x, WIN_Y, w, WIN_H);

      ctx.fillStyle = 'rgba(255, 250, 220, 0.9)';
      ctx.beginPath();
      ctx.arc(x + w * 0.78, WIN_Y + 10, 4.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#1f4a45';
      for (const px of [0.18, 0.45, 0.7]) {
        const tx = x + w * px;
        const base = WIN_Y + WIN_H - 8;
        ctx.beginPath();
        ctx.moveTo(tx, base - 20);
        ctx.lineTo(tx + 8, base);
        ctx.lineTo(tx - 8, base);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(tx, base - 27);
        ctx.lineTo(tx + 6, base - 11);
        ctx.lineTo(tx - 6, base - 11);
        ctx.closePath();
        ctx.fill();
      }
      ctx.fillStyle = '#f2f9ff';
      ctx.beginPath();
      ctx.moveTo(x, WIN_Y + WIN_H);
      ctx.lineTo(x, WIN_Y + WIN_H - 8);
      ctx.quadraticCurveTo(x + w * 0.3, WIN_Y + WIN_H - 13, x + w * 0.6, WIN_Y + WIN_H - 8);
      ctx.quadraticCurveTo(x + w * 0.85, WIN_Y + WIN_H - 5, x + w, WIN_Y + WIN_H - 9);
      ctx.lineTo(x + w, WIN_Y + WIN_H);
      ctx.closePath();
      ctx.fill();
    }

    _paintKitchenBackdrop(ctx) {
      const k = KITCHEN_WIN;
      const glow = ctx.createLinearGradient(0, k.y, 0, k.y + k.h);
      glow.addColorStop(0, '#fdeccd');
      glow.addColorStop(1, '#f6d9a8');
      ctx.fillStyle = glow;
      ctx.fillRect(k.x, k.y, k.w, k.h);

      // Tiled backsplash (white subway tiles with teal accent band)
      for (let ty = k.y + 2, row = 0; ty < k.y + k.h; ty += 10, row++) {
        for (let tx = k.x - (row % 2 ? 11 : 0); tx < k.x + k.w; tx += 22) {
          const x0 = Math.max(k.x, tx);
          const x1 = Math.min(k.x + k.w, tx + 21);
          if (x1 <= x0) continue;
          const accent = row === 2;
          ctx.fillStyle = accent ? '#4fb3b8' : '#fffaf0';
          ctx.fillRect(x0, ty, x1 - x0, 9);
          ctx.fillStyle = accent ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.9)';
          ctx.fillRect(x0, ty, x1 - x0, 2);
          ctx.fillStyle = 'rgba(140, 110, 70, 0.22)';
          ctx.fillRect(x0, ty + 8.2, x1 - x0, 0.9);
          ctx.fillRect(x1 - 0.5, ty, 0.9, 9);
        }
      }

      // Shelves with jars
      for (const sx of [392, 800]) {
        ctx.fillStyle = '#7a4a22';
        ctx.fillRect(sx, 41, 104, 4);
        ctx.fillStyle = 'rgba(0,0,0,0.18)';
        ctx.fillRect(sx, 45, 104, 2);
        const jars = ['#f59e0b', '#ef4444', '#84cc16', '#f8fafc'];
        jars.forEach((c, i) => {
          const jx = sx + 8 + i * 24;
          ctx.fillStyle = 'rgba(255,255,255,0.55)';
          this._roundRect(ctx, jx, 29, 16, 12, 3);
          ctx.fill();
          ctx.fillStyle = c;
          this._roundRect(ctx, jx + 1.5, 32, 13, 8.5, 2);
          ctx.fill();
          ctx.fillStyle = '#6b4423';
          ctx.fillRect(jx + 2, 27, 12, 3);
        });
      }
      // hanging pans
      for (const px of [530, 750]) {
        ctx.strokeStyle = '#475569';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(px, 18);
        ctx.lineTo(px, 28);
        ctx.stroke();
        ctx.fillStyle = '#64748b';
        ctx.beginPath();
        ctx.arc(px, 38, 9, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#94a3b8';
        ctx.beginPath();
        ctx.arc(px - 2, 36, 4, 0, Math.PI * 2);
        ctx.fill();
      }

      // inner shadow to give the opening depth
      const sh = ctx.createLinearGradient(k.x, 0, k.x + 24, 0);
      sh.addColorStop(0, 'rgba(60,30,10,0.35)');
      sh.addColorStop(1, 'rgba(60,30,10,0)');
      ctx.fillStyle = sh;
      ctx.fillRect(k.x, k.y, 24, k.h);
      const sh2 = ctx.createLinearGradient(k.x + k.w, 0, k.x + k.w - 24, 0);
      sh2.addColorStop(0, 'rgba(60,30,10,0.35)');
      sh2.addColorStop(1, 'rgba(60,30,10,0)');
      ctx.fillStyle = sh2;
      ctx.fillRect(k.x + k.w - 24, k.y, 24, k.h);
    }

    _paintWoodFrame(ctx) {
      const W = this.layout.width;
      const H = this.layout.height;

      // Right wooden border strip
      const rg = ctx.createLinearGradient(1248, 0, W, 0);
      rg.addColorStop(0, '#7a4a22');
      rg.addColorStop(0.5, '#a56c35');
      rg.addColorStop(1, '#6d4120');
      ctx.fillStyle = rg;
      ctx.fillRect(1248, 78, W - 1248, H - 78);
      this._woodGrain(ctx, 1248, 78, W - 1248, H - 78, 21, 0.14, false);
      ctx.fillStyle = 'rgba(255, 225, 170, 0.35)';
      ctx.fillRect(1248, 78, 2, H - 78);

      // Bottom wooden border strip (kick-board / baseboard)
      const bg = ctx.createLinearGradient(0, 688, 0, H);
      bg.addColorStop(0, '#b27a3e');
      bg.addColorStop(0.5, '#8d5a2b');
      bg.addColorStop(1, '#63391a');
      ctx.fillStyle = bg;
      ctx.fillRect(152, 688, W - 152, H - 688);
      this._woodGrain(ctx, 152, 688, W - 152, H - 688, 33, 0.16, true);
      ctx.fillStyle = 'rgba(255, 225, 170, 0.45)';
      ctx.fillRect(152, 688, W - 152, 2);
      for (let x = 190; x < W; x += 210) {
        ctx.fillStyle = 'rgba(40, 20, 5, 0.35)';
        ctx.fillRect(x, 690, 2, H - 690);
      }

      // Inner rail bevel + cast shadow onto the ice
      ctx.save();
      ctx.beginPath();
      ctx.rect(152, 78, 1096, 610);
      ctx.clip();
      const lt = ctx.createLinearGradient(0, 78, 0, 118);
      lt.addColorStop(0, 'rgba(70, 38, 12, 0.42)');
      lt.addColorStop(1, 'rgba(70, 38, 12, 0)');
      ctx.fillStyle = lt;
      ctx.fillRect(152, 78, 1096, 40);
      const rt = ctx.createLinearGradient(1248, 0, 1214, 0);
      rt.addColorStop(0, 'rgba(70, 38, 12, 0.35)');
      rt.addColorStop(1, 'rgba(70, 38, 12, 0)');
      ctx.fillStyle = rt;
      ctx.fillRect(1214, 78, 34, 610);
      const bt = ctx.createLinearGradient(0, 688, 0, 662);
      bt.addColorStop(0, 'rgba(70, 38, 12, 0.35)');
      bt.addColorStop(1, 'rgba(70, 38, 12, 0)');
      ctx.fillStyle = bt;
      ctx.fillRect(152, 662, 1096, 26);
      ctx.restore();

      // Left threshold rail between lobby and rink
      const th = ctx.createLinearGradient(146, 0, 156, 0);
      th.addColorStop(0, '#6d4120');
      th.addColorStop(0.5, '#b8803f');
      th.addColorStop(1, '#6d4120');
      ctx.fillStyle = th;
      ctx.fillRect(146, 78, 8, 610);
    }

    _paintLobbyProps(ctx) {
      // Red carpet runner with gold border and diamond pattern
      const cx = 58;
      const cy = 205;
      const cw = 86;
      const ch = 340;
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.3)';
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 3;
      this._roundRect(ctx, cx, cy, cw, ch, 10);
      const cg = ctx.createLinearGradient(cx, 0, cx + cw, 0);
      cg.addColorStop(0, '#8f1233');
      cg.addColorStop(0.5, '#b3203f');
      cg.addColorStop(1, '#8f1233');
      ctx.fillStyle = cg;
      ctx.fill();
      ctx.restore();
      ctx.strokeStyle = '#f5c04a';
      ctx.lineWidth = 3;
      this._roundRect(ctx, cx + 5, cy + 5, cw - 10, ch - 10, 7);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255, 240, 200, 0.6)';
      ctx.lineWidth = 1;
      this._roundRect(ctx, cx + 10, cy + 10, cw - 20, ch - 20, 5);
      ctx.stroke();
      ctx.fillStyle = 'rgba(245, 192, 74, 0.28)';
      for (let y = cy + 24; y < cy + ch - 20; y += 34) {
        ctx.beginPath();
        ctx.moveTo(cx + cw / 2, y - 9);
        ctx.lineTo(cx + cw / 2 + 9, y);
        ctx.lineTo(cx + cw / 2, y + 9);
        ctx.lineTo(cx + cw / 2 - 9, y);
        ctx.closePath();
        ctx.fill();
      }
      ctx.strokeStyle = '#f5c04a';
      ctx.lineWidth = 1.2;
      for (let i = 0; i < 12; i++) {
        const fx = cx + 5 + i * 7;
        ctx.beginPath();
        ctx.moveTo(fx, cy + ch);
        ctx.lineTo(fx, cy + ch + 5);
        ctx.stroke();
      }

      // Queue spot footprints
      for (const spot of this.layout.queueSpots) {
        ctx.beginPath();
        ctx.ellipse(spot.x, spot.y + 19, 25, 10, 0, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 235, 200, 0.22)';
        ctx.fill();
      }

      // Wooden welcome mat
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.3)';
      ctx.shadowBlur = 5;
      ctx.shadowOffsetY = 2;
      this._roundRect(ctx, 26, 552, 88, 34, 6);
      ctx.fillStyle = '#6b4423';
      ctx.fill();
      ctx.restore();
      for (let i = 0; i < 8; i++) {
        const sx = 29 + i * 10.6;
        this._roundRect(ctx, sx, 555, 9.5, 28, 2);
        ctx.fillStyle = i % 2 ? '#c08a4f' : '#d19a5e';
        ctx.fill();
      }
      this._roundRect(ctx, 36, 562, 68, 12, 5);
      ctx.fillStyle = 'rgba(60, 30, 8, 0.78)';
      ctx.fill();
      ctx.fillStyle = '#fde9c0';
      ctx.font = `bold 9px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('ברוכים הבאים', 70, 568.5);

      // Snow-dusted entrance door
      this._paintDoor(ctx);

      // Velvet rope posts & ropes along x = 148
      const posts = [195, 310, 430, 550];
      for (let i = 0; i < posts.length - 1; i++) {
        const y1 = posts[i] - 20;
        const y2 = posts[i + 1] - 20;
        ctx.strokeStyle = '#7f0f2c';
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.moveTo(147, y1);
        ctx.quadraticCurveTo(133, (y1 + y2) / 2 + 12, 147, y2);
        ctx.stroke();
        ctx.strokeStyle = '#e11d48';
        ctx.lineWidth = 3.5;
        ctx.stroke();
        ctx.strokeStyle = 'rgba(255, 200, 210, 0.6)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      for (const py of posts) {
        ctx.beginPath();
        ctx.ellipse(147, py + 6, 11, 5, 0, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(0,0,0,0.3)';
        ctx.fill();
        const pg = ctx.createLinearGradient(142, 0, 152, 0);
        pg.addColorStop(0, '#8a5a12');
        pg.addColorStop(0.45, '#fde68a');
        pg.addColorStop(1, '#a16207');
        ctx.fillStyle = pg;
        ctx.fillRect(144.5, py - 20, 5, 26);
        ctx.beginPath();
        ctx.ellipse(147, py + 5, 9, 4, 0, 0, Math.PI * 2);
        ctx.fillStyle = pg;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(147, py - 21, 5.2, 0, Math.PI * 2);
        const bg = ctx.createRadialGradient(145.5, py - 23, 0.5, 147, py - 21, 6);
        bg.addColorStop(0, '#fffbe0');
        bg.addColorStop(1, '#d99a10');
        ctx.fillStyle = bg;
        ctx.fill();
      }
    }

    _paintDoor(ctx) {
      const fx = 14;
      const fw = 112;
      const top = 610;
      const bottom = 720;

      const path = (inset) => {
        ctx.beginPath();
        ctx.moveTo(fx + inset, bottom);
        ctx.lineTo(fx + inset, top + 24);
        ctx.quadraticCurveTo(fx + inset, top + inset, fx + 28, top + inset);
        ctx.lineTo(fx + fw - 28, top + inset);
        ctx.quadraticCurveTo(fx + fw - inset, top + inset, fx + fw - inset, top + 24);
        ctx.lineTo(fx + fw - inset, bottom);
        ctx.closePath();
      };
      path(0);
      ctx.fillStyle = '#5b3a1e';
      ctx.fill();
      path(7);
      const dg = ctx.createLinearGradient(0, top, 0, bottom);
      dg.addColorStop(0, '#9c6a38');
      dg.addColorStop(1, '#7a4a22');
      ctx.fillStyle = dg;
      ctx.fill();

      // Frosted glass pane
      ctx.save();
      path(7);
      ctx.clip();
      const gl = ctx.createLinearGradient(0, top + 12, 0, top + 62);
      gl.addColorStop(0, '#9fd2f5');
      gl.addColorStop(1, '#e4f5ff');
      ctx.fillStyle = gl;
      this._roundRect(ctx, fx + 22, top + 14, fw - 44, 46, 14);
      ctx.fill();
      ctx.strokeStyle = '#5b3a1e';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(fx + fw / 2, top + 14);
      ctx.lineTo(fx + fw / 2, top + 60);
      ctx.moveTo(fx + 22, top + 37);
      ctx.lineTo(fx + fw - 22, top + 37);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(40, 20, 5, 0.45)';
      ctx.lineWidth = 2;
      ctx.strokeRect(fx + 22, top + 70, fw - 44, 34);
      ctx.restore();

      // brass handle
      ctx.beginPath();
      ctx.arc(fx + fw - 22, top + 70, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#f5c04a';
      ctx.fill();
      ctx.strokeStyle = '#8a5a12';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Snow cap on frame
      const caps = [[28, 5], [44, 8], [62, 9], [80, 8], [98, 6]];
      ctx.fillStyle = 'rgba(120, 160, 200, 0.4)';
      for (const [ox, r] of caps) {
        ctx.beginPath();
        ctx.arc(fx + ox, top + 6 + Math.abs(ox - 56) * 0.18, r + 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#ffffff';
      for (const [ox, r] of caps) {
        ctx.beginPath();
        ctx.arc(fx + ox, top + 3 + Math.abs(ox - 56) * 0.18, r, 0, Math.PI * 2);
        ctx.fill();
      }
      // icicles
      ctx.fillStyle = 'rgba(210, 238, 255, 0.95)';
      for (const ox of [22, 38, 88, 102]) {
        ctx.beginPath();
        ctx.moveTo(fx + ox - 3, top + 14);
        ctx.lineTo(fx + ox + 3, top + 14);
        ctx.lineTo(fx + ox, top + 24 + (ox % 5));
        ctx.closePath();
        ctx.fill();
      }
      // snow drift at the foot
      ctx.fillStyle = '#f4faff';
      ctx.beginPath();
      ctx.moveTo(fx - 8, bottom);
      ctx.quadraticCurveTo(fx + 6, bottom - 14, fx + 28, bottom - 5);
      ctx.quadraticCurveTo(fx + 56, bottom - 2, fx + 86, bottom - 6);
      ctx.quadraticCurveTo(fx + 108, bottom - 14, fx + fw + 8, bottom);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = 'rgba(130, 175, 215, 0.35)';
      ctx.beginPath();
      ctx.moveTo(fx + 8, bottom);
      ctx.quadraticCurveTo(fx + 30, bottom - 8, fx + 60, bottom);
      ctx.closePath();
      ctx.fill();
    }

    // ===================================================== STATIC FOREGROUND
    _paintForeground(ctx) {
      this._paintWindowFrames(ctx);
      this._paintKitchenFrameAndAwning(ctx);
      this._paintHeatLamps(ctx);
      this._paintLightFixtures(ctx);
      this._paintCounter(ctx);
    }

    _paintWindowFrames(ctx) {
      for (const win of WINDOWS) {
        const { x, w } = win;
        const fg = ctx.createLinearGradient(x, WIN_Y, x + w, WIN_Y + WIN_H);
        fg.addColorStop(0, 'rgba(255,255,255,0.32)');
        fg.addColorStop(0.45, 'rgba(255,255,255,0.05)');
        fg.addColorStop(1, 'rgba(255,255,255,0.18)');
        ctx.fillStyle = fg;
        ctx.fillRect(x, WIN_Y, w, WIN_H);

        // frost in the corners
        ctx.fillStyle = 'rgba(255,255,255,0.75)';
        const corners = [[x, WIN_Y, 1, 1], [x + w, WIN_Y, -1, 1], [x, WIN_Y + WIN_H, 1, -1], [x + w, WIN_Y + WIN_H, -1, -1]];
        for (const [cx, cy, sx, sy] of corners) {
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + sx * 16, cy);
          ctx.quadraticCurveTo(cx + sx * 7, cy + sy * 5, cx + sx * 4, cy + sy * 14);
          ctx.lineTo(cx, cy + sy * 16);
          ctx.closePath();
          ctx.fill();
        }

        // mullions
        ctx.strokeStyle = '#6a4020';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(x + w / 2, WIN_Y);
        ctx.lineTo(x + w / 2, WIN_Y + WIN_H);
        ctx.moveTo(x, WIN_Y + WIN_H / 2);
        ctx.lineTo(x + w, WIN_Y + WIN_H / 2);
        ctx.stroke();

        // wooden frame
        ctx.strokeStyle = '#7a4a22';
        ctx.lineWidth = 6;
        ctx.strokeRect(x - 1, WIN_Y - 1, w + 2, WIN_H + 2);
        ctx.strokeStyle = 'rgba(255, 220, 160, 0.5)';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(x - 3.5, WIN_Y - 3.5, w + 7, WIN_H + 7);

        // sill + snow on sill
        ctx.fillStyle = '#9a6232';
        ctx.fillRect(x - 5, WIN_Y + WIN_H + 2, w + 10, 5);
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.moveTo(x - 4, WIN_Y + WIN_H + 2);
        ctx.quadraticCurveTo(x + w * 0.3, WIN_Y + WIN_H - 3, x + w * 0.55, WIN_Y + WIN_H + 1);
        ctx.quadraticCurveTo(x + w * 0.8, WIN_Y + WIN_H - 2, x + w + 4, WIN_Y + WIN_H + 2);
        ctx.closePath();
        ctx.fill();
      }
    }

    _paintKitchenFrameAndAwning(ctx) {
      const k = KITCHEN_WIN;
      const fr = ctx.createLinearGradient(0, k.y - 8, 0, k.y);
      fr.addColorStop(0, '#8b5a2b');
      fr.addColorStop(1, '#5e3a1b');
      ctx.fillStyle = fr;
      ctx.fillRect(k.x - 14, k.y - 4, k.w + 28, 6);
      ctx.fillStyle = '#6a4020';
      ctx.fillRect(k.x - 14, k.y, 14, k.h + 2);
      ctx.fillRect(k.x + k.w, k.y, 14, k.h + 2);
      ctx.fillStyle = 'rgba(255, 225, 170, 0.35)';
      ctx.fillRect(k.x - 14, k.y, 2, k.h + 2);
      ctx.fillRect(k.x + k.w + 12, k.y, 2, k.h + 2);

      // striped scalloped awning (red & cream)
      const aw0 = k.x - 18;
      const aw1 = k.x + k.w + 18;
      const stripeW = 28;
      for (let sx = aw0, i = 0; sx < aw1; sx += stripeW, i++) {
        const wdt = Math.min(stripeW, aw1 - sx);
        ctx.fillStyle = i % 2 ? '#fff4dc' : '#c8352f';
        ctx.fillRect(sx, 0, wdt, 12);
        ctx.beginPath();
        ctx.moveTo(sx, 12);
        ctx.quadraticCurveTo(sx + wdt / 2, 22, sx + wdt, 12);
        ctx.closePath();
        ctx.fill();
      }
      const awShade = ctx.createLinearGradient(0, 0, 0, 20);
      awShade.addColorStop(0, 'rgba(0,0,0,0.25)');
      awShade.addColorStop(0.55, 'rgba(0,0,0,0)');
      ctx.fillStyle = awShade;
      ctx.fillRect(aw0, 0, aw1 - aw0, 20);

      // brass plaque for the kitchen title
      ctx.save();
      this._roundRect(ctx, 574, 2, 132, 15, 6);
      const pl = ctx.createLinearGradient(0, 2, 0, 17);
      pl.addColorStop(0, '#fde9a0');
      pl.addColorStop(1, '#c58a1a');
      ctx.fillStyle = pl;
      ctx.fill();
      ctx.strokeStyle = '#7a4d0a';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();
    }

    _paintHeatLamps(ctx) {
      for (const slot of this.layout.kitchenSlots) {
        const x = slot.x;
        const cone = ctx.createLinearGradient(0, 44, 0, 120);
        cone.addColorStop(0, 'rgba(255, 190, 90, 0.34)');
        cone.addColorStop(1, 'rgba(255, 190, 90, 0)');
        ctx.fillStyle = cone;
        ctx.beginPath();
        ctx.moveTo(x - 12, 44);
        ctx.lineTo(x + 12, 44);
        ctx.lineTo(x + 36, 120);
        ctx.lineTo(x - 36, 120);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = '#3b3b3b';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x, 14);
        ctx.lineTo(x, 32);
        ctx.stroke();
        const sg = ctx.createLinearGradient(x - 14, 0, x + 14, 0);
        sg.addColorStop(0, '#8f98a3');
        sg.addColorStop(0.4, '#f1f5f9');
        sg.addColorStop(1, '#64748b');
        ctx.fillStyle = sg;
        ctx.beginPath();
        ctx.moveTo(x - 15, 46);
        ctx.quadraticCurveTo(x - 14, 30, x, 29);
        ctx.quadraticCurveTo(x + 14, 30, x + 15, 46);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#ffd37a';
        ctx.beginPath();
        ctx.ellipse(x, 46, 12, 3, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    _paintLightFixtures(ctx) {
      // String-light wires (left & right wall segments)
      ctx.strokeStyle = '#2f2418';
      ctx.lineWidth = 1.5;
      for (const seg of this._stringSegments()) {
        ctx.beginPath();
        ctx.moveTo(seg.x0, seg.y0);
        ctx.quadraticCurveTo((seg.x0 + seg.x1) / 2, seg.y0 + seg.sag * 2, seg.x1, seg.y1);
        ctx.stroke();
      }
      // Pendant lamp cords & shades
      for (const px of PENDANTS) {
        ctx.strokeStyle = '#2f2418';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(px, 7);
        ctx.lineTo(px, 38);
        ctx.stroke();
        const g = ctx.createLinearGradient(px - 14, 0, px + 14, 0);
        g.addColorStop(0, '#9a3412');
        g.addColorStop(0.45, '#f97316');
        g.addColorStop(1, '#7c2d12');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(px - 15, 56);
        ctx.quadraticCurveTo(px - 13, 36, px, 35);
        ctx.quadraticCurveTo(px + 13, 36, px + 15, 56);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#ffe08a';
        ctx.beginPath();
        ctx.ellipse(px, 56, 12, 3.4, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.35)';
        ctx.beginPath();
        ctx.ellipse(px - 5, 44, 2.5, 6, -0.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    _stringSegments() {
      if (this._segs) return this._segs;
      const segs = [];
      const spans = [[160, 352, 3], [928, 1244, 4]];
      for (const [a, b, n] of spans) {
        const step = (b - a) / n;
        for (let i = 0; i < n; i++) {
          segs.push({ x0: a + i * step, y0: 69, x1: a + (i + 1) * step, y1: 69, sag: 7 });
        }
      }
      this._segs = segs;
      return segs;
    }

    _paintCounter(ctx) {
      const c = COUNTER;
      const sh = ctx.createLinearGradient(0, c.y + c.h + 8, 0, c.y + c.h + 36);
      sh.addColorStop(0, 'rgba(60, 30, 8, 0.32)');
      sh.addColorStop(1, 'rgba(60, 30, 8, 0)');
      ctx.fillStyle = sh;
      ctx.fillRect(c.x + 6, c.y + c.h + 8, c.w - 12, 28);

      // Counter top slab (light polished wood)
      const topG = ctx.createLinearGradient(0, c.y, 0, c.y + 44);
      topG.addColorStop(0, '#e2b06c');
      topG.addColorStop(1, '#c58c4a');
      ctx.fillStyle = topG;
      this._roundRect(ctx, c.x, c.y, c.w, 46, 8);
      ctx.fill();
      this._woodGrain(ctx, c.x, c.y, c.w, 46, 57, 0.13, true);
      ctx.strokeStyle = 'rgba(255, 235, 190, 0.7)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(c.x + 8, c.y + 1.5);
      ctx.lineTo(c.x + c.w - 8, c.y + 1.5);
      ctx.stroke();

      // Front face with raised panels
      const frontG = ctx.createLinearGradient(0, c.y + 44, 0, c.y + c.h + 6);
      frontG.addColorStop(0, '#8a5427');
      frontG.addColorStop(1, '#5a3517');
      ctx.fillStyle = frontG;
      this._roundRect(ctx, c.x + 2, c.y + 44, c.w - 4, c.h - 38, 4);
      ctx.fill();
      ctx.fillStyle = '#6a3f1b';
      ctx.fillRect(c.x, c.y + 40, c.w, 6);
      ctx.fillStyle = 'rgba(255, 220, 160, 0.4)';
      ctx.fillRect(c.x, c.y + 40, c.w, 1.5);

      for (let px = c.x + 14; px < c.x + c.w - 40; px += 72) {
        ctx.strokeStyle = 'rgba(255, 215, 150, 0.35)';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(px, c.y + 49, 60, 10);
        ctx.strokeStyle = 'rgba(30, 14, 2, 0.4)';
        ctx.strokeRect(px + 1, c.y + 50, 60, 10);
      }
    }

    // ================================================== DYNAMIC: SKY & LIGHTS
    _drawWindowSnow(ctx) {
      const t = this.time;
      ctx.save();
      for (const win of WINDOWS) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(win.x, WIN_Y, win.w, WIN_H - 8);
        ctx.clip();
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        for (const f of this._flakes) {
          const fy = ((f.y + t * f.sp * 2.2) % 1);
          const fx = (((f.x + Math.sin(t * 1.4 + f.ph) * f.sway) % 1) + 1) % 1;
          ctx.beginPath();
          ctx.arc(win.x + fx * win.w, WIN_Y + fy * WIN_H, f.r * 0.9, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
      ctx.restore();
    }

    _drawLightsDynamic(ctx) {
      const t = this.time;
      const colors = ['#ffd166', '#ff9f43', '#fff1b8', '#ff7a59'];
      ctx.save();
      for (const seg of this._stringSegments()) {
        const n = 5;
        for (let i = 0; i <= n; i++) {
          const u = i / n;
          const bx = seg.x0 + (seg.x1 - seg.x0) * u;
          const by = seg.y0 + seg.sag * 4 * u * (1 - u) * 0.5 * 2 + 4;
          const idx = Math.round(seg.x0 / 7 + i);
          const tw = 0.65 + 0.35 * Math.sin(t * 2.6 + idx * 1.7);
          const col = colors[Math.abs(idx) % colors.length];
          ctx.globalAlpha = 0.18 * tw;
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.arc(bx, by, 9, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 0.28 * tw;
          ctx.beginPath();
          ctx.arc(bx, by, 5.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.ellipse(bx, by, 2.1, 3, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,0.8)';
          ctx.beginPath();
          ctx.arc(bx - 0.6, by - 0.8, 0.8, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
      for (const px of PENDANTS) {
        const pulse = 0.9 + Math.sin(t * 1.8 + px) * 0.1;
        const g = ctx.createRadialGradient(px, 58, 2, px, 58, 56 * pulse);
        g.addColorStop(0, 'rgba(255, 220, 130, 0.55)');
        g.addColorStop(1, 'rgba(255, 220, 130, 0)');
        ctx.fillStyle = g;
        ctx.fillRect(px - 60, 40, 120, 80);
      }
      ctx.restore();
    }

    // ===================================================== CHEF PENGUIN
    _drawChef(ctx, gameState) {
      const slots = (gameState.kitchen && gameState.kitchen.slots) || [];
      const cooking = slots.some((s) => s.status === 'COOKING');
      const t = this.time;
      const ringing = this.bellTimer > 0;
      const stir = cooking ? t * 7.5 : 0;

      // Simmering pot to the chef's right (partly hidden behind the counter)
      const potX = 678;
      const potY = 71;
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(potX, potY + 1, 15, 4, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0,0,0,0.2)';
      ctx.fill();
      const pg = ctx.createLinearGradient(potX - 15, 0, potX + 15, 0);
      pg.addColorStop(0, '#6b7280');
      pg.addColorStop(0.4, '#e5e7eb');
      pg.addColorStop(1, '#4b5563');
      ctx.fillStyle = pg;
      this._roundRect(ctx, potX - 14, potY - 12, 28, 14, 4);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(potX, potY - 12, 14, 3.6, 0, 0, Math.PI * 2);
      ctx.fillStyle = cooking ? '#f59e0b' : '#3f3f46';
      ctx.fill();
      ctx.fillStyle = '#374151';
      ctx.fillRect(potX - 19, potY - 9, 5, 3);
      ctx.fillRect(potX + 14, potY - 9, 5, 3);
      if (cooking) {
        ctx.fillStyle = '#ffffff';
        for (let i = 0; i < 3; i++) {
          const ph = (t * 1.6 + i * 0.33) % 1;
          ctx.globalAlpha = (1 - ph) * 0.65;
          ctx.beginPath();
          ctx.arc(potX - 6 + i * 6 + Math.sin(t * 3 + i) * 2, potY - 15 - ph * 20, 2.5 + ph * 3, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
      ctx.restore();

      const bob = Math.sin(t * (cooking ? 9 : 2.2)) * (cooking ? 1.6 : 0.7) - (ringing ? Math.abs(Math.sin(t * 18)) * 3 : 0);
      const flapR = ringing ? 2.4 + Math.sin(t * 26) * 0.3 : cooking ? 1.15 + Math.sin(stir) * 0.2 : 0.14;
      const flapL = ringing ? 2.3 - Math.sin(t * 26) * 0.3 : cooking ? 0.2 : 0.14;

      ctx.save();
      ctx.translate(640, 76 + bob);
      ctx.scale(0.98, 0.98);
      this._drawPenguin(ctx, {
        body: '#1e293b', belly: '#f8fafc', look: { x: 0, y: 0.5 },
        mood: 0, flapL, flapR, walk: 0, noFeet: true, phase: 3,
        onBody: (c) => {
          // White double-breasted chef coat
          c.beginPath();
          c.moveTo(-13, -5);
          c.quadraticCurveTo(-16, 8, -12, 18);
          c.lineTo(12, 18);
          c.quadraticCurveTo(16, 8, 13, -5);
          c.closePath();
          const cg = c.createLinearGradient(-14, 0, 14, 0);
          cg.addColorStop(0, '#e2e8f0');
          cg.addColorStop(0.5, '#ffffff');
          cg.addColorStop(1, '#cbd5e1');
          c.fillStyle = cg;
          c.fill();
          c.strokeStyle = 'rgba(100,116,139,0.55)';
          c.lineWidth = 0.9;
          c.stroke();
          c.beginPath();
          c.moveTo(0, -4);
          c.lineTo(0, 18);
          c.stroke();
          c.fillStyle = '#94a3b8';
          for (const by of [1, 7, 13]) {
            c.beginPath();
            c.arc(-4, by, 1.2, 0, Math.PI * 2);
            c.arc(4, by, 1.2, 0, Math.PI * 2);
            c.fill();
          }
          // red neckerchief
          c.fillStyle = '#dc2626';
          c.beginPath();
          c.moveTo(-7, -6);
          c.lineTo(7, -6);
          c.lineTo(0, 2);
          c.closePath();
          c.fill();
        },
        onHead: (c) => {
          // Tall white toque
          c.fillStyle = '#e5e7eb';
          this._roundRect(c, -10.5, -35, 21, 8, 2);
          c.fill();
          const tg = c.createRadialGradient(-3, -45, 2, 0, -42, 18);
          tg.addColorStop(0, '#ffffff');
          tg.addColorStop(1, '#dbe2ea');
          c.fillStyle = tg;
          for (const [cx, cy, r] of [[-7, -41, 7], [7, -41, 7], [0, -47, 8.5], [-2, -38, 8], [3, -39, 8]]) {
            c.beginPath();
            c.arc(cx, cy, r, 0, Math.PI * 2);
            c.fill();
          }
          c.strokeStyle = 'rgba(148,163,184,0.7)';
          c.lineWidth = 0.9;
          c.beginPath();
          c.moveTo(-5, -36);
          c.lineTo(-5, -28);
          c.moveTo(0, -37);
          c.lineTo(0, -28);
          c.moveTo(5, -36);
          c.lineTo(5, -28);
          c.stroke();
        },
        onFront: (c) => {
          if (cooking) {
            // Wooden spoon stirring toward the pot
            const a = flapR;
            const tipX = 15.5 + 11 * Math.sin(a);
            const tipY = -5 + 11 * Math.cos(a);
            const sx = Math.sin(stir) * 3.5;
            const sy = Math.cos(stir) * 1.6;
            c.strokeStyle = '#b07a3e';
            c.lineWidth = 2.4;
            c.lineCap = 'round';
            c.beginPath();
            c.moveTo(tipX, tipY);
            c.lineTo(tipX + 11 + sx, tipY + 2 + sy);
            c.stroke();
            c.fillStyle = '#b07a3e';
            c.beginPath();
            c.ellipse(tipX + 12 + sx, tipY + 3 + sy, 3, 1.8, 0.4, 0, Math.PI * 2);
            c.fill();
            c.lineCap = 'butt';
          }
        }
      });
      ctx.restore();
    }

    // ============================================================= LOBBY
    _drawWaitingArea(ctx, gameState) {
      const closed = gameState.entranceClosed;

      // Hanging OPEN/CLOSED plaque above the door
      ctx.save();
      ctx.strokeStyle = '#3b2a18';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(34, 590);
      ctx.lineTo(40, 598);
      ctx.moveTo(106, 590);
      ctx.lineTo(100, 598);
      ctx.stroke();
      this._roundRect(ctx, 22, 592, 96, 22, 7);
      const pg = ctx.createLinearGradient(0, 592, 0, 614);
      pg.addColorStop(0, closed ? '#a62929' : '#2c8a63');
      pg.addColorStop(1, closed ? '#6e1414' : '#14573b');
      ctx.fillStyle = pg;
      ctx.fill();
      ctx.strokeStyle = closed ? '#fca5a5' : '#86efac';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.font = `bold 12px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(closed ? 'סגור לכניסה' : 'כניסה פתוחה', 70, 603.5);
      ctx.restore();

      // Wall-mounted retro TV (when the TV upgrade is owned)
      const tvLevel = (gameState.upgrades && gameState.upgrades.tv) || 0;
      if (tvLevel > 0) this._drawTV(ctx, tvLevel);
    }

    _drawTV(ctx, level) {
      const x = 22;
      const y = 96;
      ctx.save();
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.beginPath();
      ctx.ellipse(x + 52, y + 80, 48, 6, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#4b5563';
      ctx.fillRect(x + 38, y + 62, 28, 8);
      ctx.fillRect(x + 28, y + 68, 48, 4);
      // antenna
      ctx.strokeStyle = '#d1d5db';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x + 52, y + 2);
      ctx.lineTo(x + 32, y - 14);
      ctx.moveTo(x + 52, y + 2);
      ctx.lineTo(x + 74, y - 12);
      ctx.stroke();
      ctx.fillStyle = '#d1d5db';
      ctx.beginPath();
      ctx.arc(x + 32, y - 14, 2, 0, Math.PI * 2);
      ctx.arc(x + 74, y - 12, 2, 0, Math.PI * 2);
      ctx.fill();
      // wooden cabinet
      const cab = ctx.createLinearGradient(0, y, 0, y + 64);
      cab.addColorStop(0, '#a66a35');
      cab.addColorStop(1, '#6f4220');
      this._roundRect(ctx, x, y, 104, 64, 11);
      ctx.fillStyle = cab;
      ctx.fill();
      ctx.strokeStyle = level >= 2 ? '#fbbf24' : '#3f2410';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      // CRT screen
      this._roundRect(ctx, x + 8, y + 8, 68, 48, 14);
      const sg = ctx.createRadialGradient(x + 38, y + 28, 4, x + 42, y + 32, 44);
      sg.addColorStop(0, '#7dd3fc');
      sg.addColorStop(0.7, '#0ea5e9');
      sg.addColorStop(1, '#0369a1');
      ctx.fillStyle = sg;
      ctx.fill();
      ctx.save();
      this._roundRect(ctx, x + 8, y + 8, 68, 48, 14);
      ctx.clip();
      ctx.fillStyle = 'rgba(0, 20, 50, 0.12)';
      for (let ly = y + 10; ly < y + 56; ly += 4) ctx.fillRect(x + 8, ly, 68, 1.6);
      const bob = Math.sin(this.time * 4.5) * 3;
      ctx.fillStyle = '#fef9c3';
      ctx.font = `bold 20px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(level >= 2 ? '🎵🎶' : '🎵', x + 42, y + 32 + bob);
      ctx.restore();
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.beginPath();
      ctx.ellipse(x + 26, y + 18, 11, 4, -0.5, 0, Math.PI * 2);
      ctx.fill();
      for (const [kx, ky] of [[x + 90, y + 18], [x + 90, y + 34]]) {
        ctx.beginPath();
        ctx.arc(kx, ky, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#e5c07b';
        ctx.fill();
        ctx.strokeStyle = '#3f2410';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      ctx.restore();
    }

    // =========================================================== KITCHEN
    _drawKitchenAndTrash(ctx, gameState) {
      const stoveLvl = (gameState.upgrades && gameState.upgrades.stove) || 0;

      // Title on the brass plaque
      ctx.save();
      ctx.fillStyle = '#5a3405';
      ctx.font = `bold 11px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('מטבח השף ' + (stoveLvl > 0 ? '🔥'.repeat(stoveLvl) : ''), 640, 10);
      ctx.restore();

      // Pending FIFO orders
      const pendingCount = gameState.kitchen.pendingOrders.length;
      if (pendingCount > 0) {
        this._roundRect(ctx, 358, 80, 62, 18, 8);
        ctx.fillStyle = '#f59e0b';
        ctx.fill();
        ctx.strokeStyle = '#92400e';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = '#3b1d04';
        ctx.font = `bold 11px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`+${pendingCount} בתור`, 389, 89.5);
      }

      // Brass service bell
      this._drawBell(ctx, 640, 90);

      // 4 Serving slots (Q, W, E, R)
      for (let i = 0; i < this.layout.kitchenSlots.length; i++) {
        const slotLayout = this.layout.kitchenSlots[i];
        const slotState = gameState.kitchen.slots[i];
        const ready = slotState.status === 'READY';

        this._roundRect(ctx, slotLayout.x - 28, slotLayout.y - 22, 56, 38, 12);
        ctx.fillStyle = ready ? 'rgba(52, 211, 153, 0.35)' : 'rgba(90, 50, 15, 0.28)';
        ctx.fill();
        ctx.strokeStyle = ready ? '#34d399' : 'rgba(255, 230, 180, 0.55)';
        ctx.lineWidth = ready ? 2.5 : 1.5;
        ctx.stroke();
        if (ready) {
          ctx.save();
          ctx.globalAlpha = 0.4 + Math.sin(this.time * 6 + i) * 0.2;
          ctx.strokeStyle = '#a7f3d0';
          ctx.lineWidth = 5;
          this._roundRect(ctx, slotLayout.x - 31, slotLayout.y - 25, 62, 44, 14);
          ctx.stroke();
          ctx.restore();
        }

        if (slotState.status === 'COOKING') {
          this.drawDishIcon(ctx, slotState.dishId, slotLayout.x, slotLayout.y - 4, 0.8, 0.45);
          const ratio = Math.max(0, Math.min(1, slotState.elapsed / Math.max(0.1, slotState.duration)));
          this._roundRect(ctx, slotLayout.x - 25, slotLayout.y - 33, 50, 9, 4.5);
          ctx.fillStyle = 'rgba(40, 20, 5, 0.85)';
          ctx.fill();
          this._roundRect(ctx, slotLayout.x - 24, slotLayout.y - 32, Math.max(5, 48 * ratio), 7, 3.5);
          const bg = ctx.createLinearGradient(slotLayout.x - 24, 0, slotLayout.x + 24, 0);
          bg.addColorStop(0, '#f59e0b');
          bg.addColorStop(1, '#fde047');
          ctx.fillStyle = bg;
          ctx.fill();
        } else if (ready) {
          const bob = Math.sin(this.time * 5 + i) * 2;
          this.drawDishIcon(ctx, slotState.dishId, slotLayout.x, slotLayout.y - 6 + bob, 1.05, 1.0);
          this._drawSteam(ctx, slotLayout.x, slotLayout.y - 24, i);

          if (slotState.tableId) {
            this._roundRect(ctx, slotLayout.x + 10, slotLayout.y - 36, 26, 18, 6);
            ctx.fillStyle = '#2a1608';
            ctx.fill();
            ctx.strokeStyle = '#34d399';
            ctx.lineWidth = 1.6;
            ctx.stroke();
            ctx.fillStyle = '#6ee7b7';
            ctx.font = `bold 11px ${FONT}`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('#' + slotState.tableId, slotLayout.x + 23, slotLayout.y - 26.5);
          }
        }

        if (gameState.showKeycaps) {
          this._drawKeycap(ctx, slotLayout.keyLabel, slotLayout.x, slotLayout.y + 33);
        }
      }

      // Trash bin
      const tb = this.layout.trashBin;
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(tb.x, tb.y + 17, 24, 8, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(40, 25, 10, 0.3)';
      ctx.fill();
      const bg = ctx.createLinearGradient(tb.x - 19, 0, tb.x + 19, 0);
      bg.addColorStop(0, '#4b5563');
      bg.addColorStop(0.4, '#9ca3af');
      bg.addColorStop(1, '#374151');
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.moveTo(tb.x - 19, tb.y - 14);
      ctx.lineTo(tb.x + 19, tb.y - 14);
      ctx.lineTo(tb.x + 15, tb.y + 16);
      ctx.lineTo(tb.x - 15, tb.y + 16);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = 1.5;
      for (const ox of [-9, 0, 9]) {
        ctx.beginPath();
        ctx.moveTo(tb.x + ox, tb.y - 9);
        ctx.lineTo(tb.x + ox * 0.82, tb.y + 11);
        ctx.stroke();
      }
      const lg = ctx.createLinearGradient(tb.x - 22, 0, tb.x + 22, 0);
      lg.addColorStop(0, '#6b7280');
      lg.addColorStop(0.45, '#e5e7eb');
      lg.addColorStop(1, '#4b5563');
      this._roundRect(ctx, tb.x - 22, tb.y - 22, 44, 9, 4.5);
      ctx.fillStyle = lg;
      ctx.fill();
      this._roundRect(ctx, tb.x - 5, tb.y - 26, 10, 5, 2.5);
      ctx.fill();
      if (gameState.showKeycaps) {
        this._drawKeycap(ctx, tb.keyLabel, tb.x, tb.y + 33);
      }
      ctx.restore();
    }

    _drawBell(ctx, x, y) {
      const ring = this.bellTimer > 0 ? Math.sin(this.time * 44) * 0.28 * Math.min(1, this.bellTimer * 2) : 0;
      ctx.save();
      ctx.translate(x, y);
      ctx.beginPath();
      ctx.ellipse(0, 6, 12, 4, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(40,20,5,0.3)';
      ctx.fill();
      const bp = ctx.createLinearGradient(-12, 0, 12, 0);
      bp.addColorStop(0, '#a8741a');
      bp.addColorStop(0.5, '#fde68a');
      bp.addColorStop(1, '#a8741a');
      ctx.fillStyle = bp;
      ctx.beginPath();
      ctx.ellipse(0, 4, 11, 3.6, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.rotate(ring);
      const dg = ctx.createRadialGradient(-3, -4, 1, 0, 0, 13);
      dg.addColorStop(0, '#fff3b0');
      dg.addColorStop(0.6, '#f0b429');
      dg.addColorStop(1, '#9a6a10');
      ctx.fillStyle = dg;
      ctx.beginPath();
      ctx.moveTo(-10, 3);
      ctx.quadraticCurveTo(-10, -9, 0, -9);
      ctx.quadraticCurveTo(10, -9, 10, 3);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#7a4d0a';
      ctx.beginPath();
      ctx.arc(0, -10.5, 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      if (this.bellTimer > 0) {
        ctx.save();
        ctx.strokeStyle = '#fde047';
        ctx.lineWidth = 2;
        ctx.globalAlpha = Math.min(1, this.bellTimer * 2);
        for (let i = 0; i < 2; i++) {
          ctx.beginPath();
          ctx.arc(x + 14 + i * 6, y - 4, 5 + i * 3, -0.9, 0.9);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(x - 14 - i * 6, y - 4, 5 + i * 3, Math.PI - 0.9, Math.PI + 0.9);
          ctx.stroke();
        }
        ctx.fillStyle = '#fff7c2';
        ctx.strokeStyle = 'rgba(90, 50, 5, 0.8)';
        ctx.lineWidth = 3;
        ctx.font = `bold 12px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.strokeText('דינג!', x, y - 22 - (1.1 - this.bellTimer) * 8);
        ctx.fillText('דינג!', x, y - 22 - (1.1 - this.bellTimer) * 8);
        ctx.restore();
      }
    }

    _drawSteam(ctx, x, y, seed = 0) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.8)';
      ctx.lineWidth = 2;
      for (let s = -1; s <= 1; s++) {
        const phase = (this.time * 2.4 + seed + s * 0.6) % 1;
        const sy = y - phase * 16;
        const sx = x + s * 7 + Math.sin(this.time * 4 + s) * 2.5;
        ctx.globalAlpha = (1 - phase) * 0.75;
        ctx.beginPath();
        ctx.moveTo(sx, sy + 6);
        ctx.quadraticCurveTo(sx + 3, sy + 2, sx - 1, sy - 3);
        ctx.stroke();
      }
      ctx.restore();
    }

    // ===================================================== QUEUE MARKERS
    _drawActionQueueMarkers(ctx, gameState) {
      const waiter = gameState.waiter;
      if (!waiter || waiter.actionQueue.length === 0) return;

      ctx.save();
      ctx.strokeStyle = 'rgba(14, 165, 233, 0.42)';
      ctx.lineWidth = 3;
      ctx.setLineDash([7, 6]);
      ctx.beginPath();
      ctx.moveTo(waiter.x, waiter.y + 12);
      for (const item of waiter.actionQueue) {
        ctx.lineTo(item.markerX, item.markerY);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      for (let i = 0; i < waiter.actionQueue.length; i++) {
        const item = waiter.actionQueue[i];
        const pulse = 1 + Math.sin(this.time * 6 - i) * 0.08;
        ctx.beginPath();
        ctx.ellipse(item.markerX, item.markerY, 20 * pulse, 12 * pulse, 0, 0, Math.PI * 2);
        ctx.fillStyle = i === 0 ? 'rgba(14, 165, 233, 0.26)' : 'rgba(56, 189, 248, 0.16)';
        ctx.fill();
        ctx.strokeStyle = i === 0 ? '#0284c7' : '#38bdf8';
        ctx.lineWidth = 2.2;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(item.markerX + 16, item.markerY - 10, 10, 0, Math.PI * 2);
        ctx.fillStyle = i === 0 ? '#0284c7' : '#0f172a';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.8;
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.font = `bold 11px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(i + 1), item.markerX + 16, item.markerY - 10);
      }
      ctx.restore();
    }

    _drawSkateParticles(ctx, waiter) {
      if (!waiter || !waiter.skateParticles.length) return;
      ctx.save();
      for (const p of waiter.skateParticles) {
        const alpha = Math.max(0, p.life / p.maxLife) * 0.75;
        ctx.fillStyle = `rgba(255, 255, 255, ${alpha})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // ============================================================ ENTITIES
    _drawDepthSortedEntities(ctx, gameState) {
      const renderables = [];
      const waiter = gameState.waiter;

      for (const table of gameState.tables) {
        renderables.push({
          y: table.layout.y,
          draw: () => this._drawTable(ctx, table, gameState)
        });
      }

      for (const cust of gameState.waitingQueue) {
        const isSelected = gameState.selectedQueueCustomerId === cust.id;
        renderables.push({
          y: cust.y,
          draw: () => this._drawCustomer(ctx, cust, isSelected, null, waiter)
        });
      }

      for (const table of gameState.tables) {
        if (table.customer) {
          const c = table.customer;
          renderables.push({
            y: c.y + 2,
            draw: () => this._drawCustomer(ctx, c, false, table, waiter)
          });
        }
      }

      for (const cust of gameState.departingCustomers) {
        renderables.push({
          y: cust.y,
          draw: () => this._drawCustomer(ctx, cust, false, null, waiter)
        });
      }

      if (waiter) {
        renderables.push({
          y: waiter.y,
          draw: () => this._drawWaiter(ctx, waiter, gameState)
        });
      }

      renderables.sort((a, b) => a.y - b.y);
      for (const item of renderables) {
        item.draw();
      }
    }

    // ------------------------------------------------------------- TABLES
    _drawChair(ctx, cx, cy, level, flip) {
      // Cushioned wooden chair seen in 2.5D: backrest, seat cushion, legs
      const cushion = level >= 2 ? '#d6336c' : level === 1 ? '#2b8fd0' : '#b9532f';
      const trim = level >= 3 ? '#fbbf24' : shade(cushion, 0.35);
      ctx.save();
      ctx.translate(cx, cy);
      if (flip) ctx.scale(-1, 1);

      ctx.beginPath();
      ctx.ellipse(0, 14, 25, 8, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(40, 25, 10, 0.2)';
      ctx.fill();

      ctx.strokeStyle = '#6b4423';
      ctx.lineWidth = 3.4;
      ctx.lineCap = 'round';
      for (const [lx, ly] of [[-16, 8], [14, 8], [-12, 13], [10, 13]]) {
        ctx.beginPath();
        ctx.moveTo(lx, 2);
        ctx.lineTo(lx, ly + 2);
        ctx.stroke();
      }
      ctx.lineCap = 'butt';

      // backrest (left side)
      const bh = level >= 2 ? 40 : 32;
      const bg = ctx.createLinearGradient(-30, 0, -16, 0);
      bg.addColorStop(0, '#8a5a2b');
      bg.addColorStop(1, '#b57a3d');
      this._roundRect(ctx, -30, -bh + 6, 12, bh, 6);
      ctx.fillStyle = bg;
      ctx.fill();
      this._roundRect(ctx, -28.5, -bh + 10, 9, bh - 10, 4);
      ctx.fillStyle = cushion;
      ctx.fill();
      if (level >= 2) {
        ctx.fillStyle = trim;
        for (const by of [-bh + 16, -bh + 24]) {
          ctx.beginPath();
          ctx.arc(-24, by, 1.4, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // seat cushion (thicker with upgrades)
      const thick = 4 + Math.min(level, 3) * 1.6;
      ctx.fillStyle = shade(cushion, -0.35);
      ctx.fillRect(-24, 4, 48, thick);
      ctx.beginPath();
      ctx.ellipse(0, 4 + thick, 24, 10.5, 0, 0, Math.PI);
      ctx.fillStyle = shade(cushion, -0.25);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(0, 4, 24, 10.5, 0, 0, Math.PI * 2);
      const cg = ctx.createRadialGradient(-6, 0, 2, 0, 4, 26);
      cg.addColorStop(0, shade(cushion, 0.3));
      cg.addColorStop(1, cushion);
      ctx.fillStyle = cg;
      ctx.fill();
      ctx.strokeStyle = trim;
      ctx.lineWidth = level >= 3 ? 2 : 1.2;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 4, 1.6, 0, Math.PI * 2);
      ctx.fillStyle = shade(cushion, -0.4);
      ctx.fill();
      ctx.restore();
    }

    _drawTable(ctx, table, gameState) {
      const { x, y, number } = table.layout;
      const chairsLevel = (gameState.upgrades && gameState.upgrades.chairs) || 0;

      ctx.save();

      // Floor shadow
      ctx.beginPath();
      ctx.ellipse(x + 2, y + 24, 56, 20, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(60, 40, 20, 0.18)';
      ctx.fill();

      // Chairs flanking the table
      this._drawChair(ctx, table.layout.seatX - 2, table.layout.seatY + 8, chairsLevel, false);
      this._drawChair(ctx, x + 62, y + 8, chairsLevel, true);

      // Pedestal & base
      const pg = ctx.createLinearGradient(x - 7, 0, x + 7, 0);
      pg.addColorStop(0, '#5a3517');
      pg.addColorStop(0.45, '#a66d35');
      pg.addColorStop(1, '#5a3517');
      ctx.fillStyle = pg;
      ctx.fillRect(x - 6, y + 4, 12, 22);
      ctx.beginPath();
      ctx.ellipse(x, y + 27, 22, 7, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#4a2c12';
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(x, y + 25, 22, 7, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#7a4a22';
      ctx.fill();

      // Wood rim: edge thickness then top
      ctx.beginPath();
      ctx.ellipse(x, y - 1, 42, 27, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#5a3517';
      ctx.fill();
      const rim = ctx.createLinearGradient(0, y - 28, 0, y + 22);
      rim.addColorStop(0, '#c58b4c');
      rim.addColorStop(1, '#8a5527');
      ctx.beginPath();
      ctx.ellipse(x, y - 6, 42, 27, 0, 0, Math.PI * 2);
      ctx.fillStyle = rim;
      ctx.fill();
      ctx.strokeStyle = table.needsCleaning ? '#34d399' : 'rgba(255, 225, 170, 0.55)';
      ctx.lineWidth = table.needsCleaning ? 3 : 1.5;
      ctx.stroke();

      // Checkered cream tablecloth
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(x, y - 6, 35, 21.5, 0, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = '#fff6e2';
      ctx.fillRect(x - 40, y - 30, 80, 48);
      const sq = 8;
      ctx.fillStyle = 'rgba(214, 60, 60, 0.42)';
      for (let gx = -5; gx < 5; gx++) {
        for (let gy = -4; gy < 4; gy++) {
          if ((gx + gy) & 1) continue;
          ctx.fillRect(x + gx * sq, y - 6 + gy * (sq * 0.62), sq, sq * 0.62);
        }
      }
      const cs = ctx.createRadialGradient(x - 12, y - 16, 2, x, y - 6, 40);
      cs.addColorStop(0, 'rgba(255,255,255,0.5)');
      cs.addColorStop(0.6, 'rgba(255,255,255,0)');
      cs.addColorStop(1, 'rgba(120, 70, 30, 0.28)');
      ctx.fillStyle = cs;
      ctx.fillRect(x - 40, y - 30, 80, 48);
      ctx.restore();
      ctx.strokeStyle = 'rgba(190, 150, 100, 0.6)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(x, y - 6, 35, 21.5, 0, 0, Math.PI * 2);
      ctx.stroke();

      // Table contents
      const cust = table.customer;
      if (cust && cust.state === PD.CustomerState.EATING) {
        this.drawDishIcon(ctx, cust.desiredDish, x - 2, y - 11, 1.0, 1);
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(x - 25, y - 6);
        ctx.lineTo(x - 25, y + 3);
        ctx.moveTo(x + 22, y - 6);
        ctx.lineTo(x + 22, y + 3);
        ctx.stroke();
      } else if (table.needsCleaning) {
        // Empty plate
        ctx.beginPath();
        ctx.ellipse(x - 13, y - 9, 15, 8.5, 0, 0, Math.PI * 2);
        const pl = ctx.createLinearGradient(0, y - 18, 0, y);
        pl.addColorStop(0, '#ffffff');
        pl.addColorStop(1, '#d6dee8');
        ctx.fillStyle = pl;
        ctx.fill();
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 1.3;
        ctx.stroke();
        ctx.beginPath();
        ctx.ellipse(x - 13, y - 9, 8.5, 4.6, 0, 0, Math.PI * 2);
        ctx.strokeStyle = '#e2e8f0';
        ctx.stroke();

        // Golden coin stack + tip pill
        const bounce = Math.sin(this.time * 6 + number) * 3;
        for (let i = 0; i < 3; i++) {
          const coinY = y - 13 + bounce - i * 3.2;
          ctx.beginPath();
          ctx.ellipse(x + 12, coinY + 2, 8, 3.6, 0, 0, Math.PI * 2);
          ctx.fillStyle = '#b8791a';
          ctx.fill();
          ctx.beginPath();
          ctx.ellipse(x + 12, coinY, 8, 3.6, 0, 0, Math.PI * 2);
          ctx.fillStyle = i === 2 ? '#fde047' : '#fbbf24';
          ctx.fill();
          ctx.strokeStyle = '#a16207';
          ctx.lineWidth = 0.9;
          ctx.stroke();
        }
        this._roundRect(ctx, x + 1, y - 38 + bounce, 30, 15, 7.5);
        ctx.fillStyle = '#16a34a';
        ctx.fill();
        ctx.strokeStyle = '#064e3b';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = '#ecfdf5';
        ctx.font = `bold 11px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('$' + table.tipAmount, x + 16, y - 30.5 + bounce);
      } else if (!cust && gameState.waitingQueue.length > 0) {
        const alpha = 0.3 + Math.sin(this.time * 4) * 0.14;
        ctx.beginPath();
        ctx.ellipse(x, y - 6, 47, 31, 0, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(16, 185, 129, ${alpha})`;
        ctx.lineWidth = 3;
        ctx.stroke();
      } else {
        // decorative candle when idle
        ctx.fillStyle = '#fef3c7';
        ctx.beginPath();
        ctx.ellipse(x + 14, y - 8, 4.5, 2.4, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#f8fafc';
        ctx.fillRect(x + 12.5, y - 15, 3, 7);
        const flick = 1 + Math.sin(this.time * 9 + number) * 0.15;
        ctx.fillStyle = 'rgba(255, 190, 70, 0.9)';
        ctx.beginPath();
        ctx.ellipse(x + 14, y - 17, 1.8, 3 * flick, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      // ONE clean integrated number badge: brass plaque on the front rim
      this._drawTableBadge(ctx, x, y + 21, number, gameState.showKeycaps);

      ctx.restore();
    }

    _drawTableBadge(ctx, x, y, number, keycapStyle) {
      ctx.save();
      if (keycapStyle) {
        this._roundRect(ctx, x - 12, y - 10, 24, 20, 6);
        const g = ctx.createLinearGradient(0, y - 10, 0, y + 10);
        g.addColorStop(0, '#fff3c4');
        g.addColorStop(1, '#d99a1a');
        ctx.fillStyle = g;
        ctx.fill();
        ctx.strokeStyle = '#6f4a08';
        ctx.lineWidth = 2;
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(x, y, 10.5, 0, Math.PI * 2);
        const g = ctx.createRadialGradient(x - 3, y - 4, 1, x, y, 12);
        g.addColorStop(0, '#fff3c4');
        g.addColorStop(1, '#c98a14');
        ctx.fillStyle = g;
        ctx.fill();
        ctx.strokeStyle = '#6f4a08';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.fillStyle = '#4a2a05';
      ctx.font = `bold 13px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(number), x, y + 0.7);
      ctx.restore();
    }

    // ------------------------------------------------------------ PENGUIN
    /**
     * Shared layered penguin renderer (local origin = body centre, feet at y ≈ +17).
     * o: { body, belly, look{x,y}, mood 0..3, flapL, flapR (outward radians), walk,
     *      onBody, onHead, onFront, noFeet, phase }
     * Draw order: feet → body → belly → onBody → head → face → onHead → flippers → onFront
     */
    _drawPenguin(ctx, o) {
      const look = o.look || { x: 0, y: 0 };
      const mood = o.mood || 0;
      const t = this.time;

      // Feet
      if (!o.noFeet) {
        const step = Math.sin(o.walk || 0) * 2.2;
        for (const side of [-1, 1]) {
          const fy = 16.5 + (side > 0 ? step : -step) * 0.5;
          const fg = ctx.createLinearGradient(0, fy - 3, 0, fy + 4);
          fg.addColorStop(0, '#fdba74');
          fg.addColorStop(1, '#ea580c');
          ctx.fillStyle = fg;
          ctx.beginPath();
          ctx.ellipse(side * 7.5, fy, 7, 3.7, side * 0.15, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = 'rgba(154, 52, 18, 0.6)';
          ctx.lineWidth = 0.9;
          for (const tx of [-2.4, 0.4, 3]) {
            ctx.beginPath();
            ctx.moveTo(side * 7.5 + tx, fy + 0.2);
            ctx.lineTo(side * 7.5 + tx + 0.4, fy + 3.2);
            ctx.stroke();
          }
        }
      }

      // Body: navy-slate gradient back
      const bg = ctx.createRadialGradient(-6, -12, 2, 0, -2, 26);
      bg.addColorStop(0, shade(o.body, 0.28));
      bg.addColorStop(0.55, o.body);
      bg.addColorStop(1, shade(o.body, -0.4));
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.ellipse(0, -1, 16.5, 19.5, 0, 0, Math.PI * 2);
      ctx.fill();

      // Plump cream belly with shading
      const bl = ctx.createRadialGradient(-3, -2, 2, 0, 3, 17);
      bl.addColorStop(0, shade(o.belly, 0.4));
      bl.addColorStop(0.65, o.belly);
      bl.addColorStop(1, shade(o.belly, -0.16));
      ctx.fillStyle = bl;
      ctx.beginPath();
      ctx.ellipse(0, 3, 11.8, 15.2, 0, 0, Math.PI * 2);
      ctx.fill();

      if (o.onBody) {
        ctx.save();
        o.onBody(ctx);
        ctx.restore();
      }

      // Head (distinct silhouette)
      const hg = ctx.createRadialGradient(-4, -23, 1, 0, -18, 15);
      hg.addColorStop(0, shade(o.body, 0.3));
      hg.addColorStop(0.6, o.body);
      hg.addColorStop(1, shade(o.body, -0.35));
      ctx.fillStyle = hg;
      ctx.beginPath();
      ctx.arc(0, -18, 12.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.1)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(0, -18, 12, 0.3, Math.PI - 0.3);
      ctx.stroke();

      // Face group turns slightly toward the look direction
      ctx.save();
      ctx.translate(clamp(look.x, -1, 1) * 1.8, clamp(look.y, -1, 1) * 0.9);
      this._drawFace(ctx, look, mood, o.phase || 0, t);
      ctx.restore();

      if (o.onHead) {
        ctx.save();
        o.onHead(ctx);
        ctx.restore();
      }

      // Front flippers
      const flap = (side, outward) => {
        ctx.save();
        ctx.translate(side * 15.5, -5);
        ctx.rotate(side * outward);
        const fg = ctx.createLinearGradient(-4, 0, 4, 0);
        fg.addColorStop(0, shade(o.body, 0.15));
        fg.addColorStop(1, shade(o.body, -0.3));
        ctx.fillStyle = fg;
        ctx.beginPath();
        ctx.ellipse(side * 1.2, 5.6, 4.6, 11.2, side * -0.12, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      };
      flap(-1, o.flapL === undefined ? 0.14 : o.flapL);
      flap(1, o.flapR === undefined ? 0.14 : o.flapR);

      if (o.onFront) {
        ctx.save();
        o.onFront(ctx);
        ctx.restore();
      }
    }

    _drawFace(ctx, look, mood, phase, t) {
      // Rosy / blushing cheeks
      const blush = mood >= 3 ? 'rgba(239, 68, 68, 0.9)' : mood === 2 ? 'rgba(244, 114, 130, 0.78)' : mood === 1 ? 'rgba(244, 114, 182, 0.55)' : 'rgba(251, 146, 190, 0.6)';
      ctx.fillStyle = blush;
      const cr = mood >= 3 ? 3.8 : 3.2;
      ctx.beginPath();
      ctx.ellipse(-9.2, -12.6, cr, cr * 0.75, 0, 0, Math.PI * 2);
      ctx.ellipse(9.2, -12.6, cr, cr * 0.75, 0, 0, Math.PI * 2);
      ctx.fill();

      // Eyes: glossy with pupils tracking `look`
      const blink = ((t + phase * 1.7) % 4.2) < 0.12;
      const px = clamp(look.x, -1, 1) * 1.35;
      const py = clamp(look.y, -1, 1) * 1.0;
      for (const ex of [-5.2, 5.2]) {
        if (blink) {
          ctx.strokeStyle = '#f1f5f9';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(ex - 3, -18);
          ctx.quadraticCurveTo(ex, -16.6, ex + 3, -18);
          ctx.stroke();
          continue;
        }
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.ellipse(ex, -18, 3.9, mood >= 3 ? 3.3 : 4.2, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#0b1220';
        ctx.beginPath();
        ctx.arc(ex + px, -18 + py, mood >= 2 ? 1.9 : 2.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(ex + px - 0.8, -18.9 + py, 0.85, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.7)';
        ctx.beginPath();
        ctx.arc(ex + px + 0.9, -17 + py, 0.45, 0, Math.PI * 2);
        ctx.fill();
      }

      // Brows
      if (mood === 2) {
        ctx.strokeStyle = '#f8fafc';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(-9, -24);
        ctx.lineTo(-2.8, -22);
        ctx.moveTo(9, -24);
        ctx.lineTo(2.8, -22);
        ctx.stroke();
      } else if (mood >= 3) {
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(-9.5, -25);
        ctx.lineTo(-2.2, -21.4);
        ctx.moveTo(9.5, -25);
        ctx.lineTo(2.2, -21.4);
        ctx.stroke();
      }

      // Beak (layered)
      const bgk = ctx.createLinearGradient(0, -16, 0, -8);
      bgk.addColorStop(0, '#fdba74');
      bgk.addColorStop(1, '#f97316');
      ctx.fillStyle = '#c2410c';
      ctx.beginPath();
      ctx.ellipse(0, -9.4, 2.9, 1.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = bgk;
      ctx.beginPath();
      ctx.moveTo(-4.6, -14.4);
      ctx.quadraticCurveTo(0, -17, 4.6, -14.4);
      ctx.quadraticCurveTo(3.8, -10.2, 0, -9);
      ctx.quadraticCurveTo(-3.8, -10.2, -4.6, -14.4);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.45)';
      ctx.beginPath();
      ctx.ellipse(-1.2, -14, 1.5, 0.8, -0.2, 0, Math.PI * 2);
      ctx.fill();

      // Mouth
      ctx.strokeStyle = '#fde68a';
      ctx.lineWidth = 1.3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      if (mood === 0) {
        ctx.moveTo(-4, -8.4);
        ctx.quadraticCurveTo(0, -5.6, 4, -8.4);
      } else if (mood === 1) {
        ctx.moveTo(-3, -7);
        ctx.lineTo(3, -7);
      } else {
        ctx.moveTo(-3.6, -6.2);
        ctx.quadraticCurveTo(0, -9, 3.6, -6.2);
      }
      ctx.stroke();
      ctx.lineCap = 'butt';
    }

    _customerMood(c) {
      const S = PD.CustomerState;
      if (c.state === S.ANGRY_EXIT) return 3;
      if (!c.isDrainingPatience()) return 0;
      const r = c.patienceRatio;
      if (r > 0.6) return 0;
      if (r > 0.4) return 1;
      if (r > 0.25) return 2;
      return 3;
    }

    _drawCustomer(ctx, customer, isSelected = false, table = null, waiter = null) {
      const S = PD.CustomerState;
      const { x, y, archetype, state } = customer;
      const SCALE = 1.35;
      const isMoving =
        state === S.WALKING_TO_TABLE ||
        state === S.LEAVING_TIP ||
        state === S.ANGRY_EXIT;
      const tilt = isMoving ? Math.sin(customer.waddlePhase) * 0.14 : 0;
      const mood = this._customerMood(customer);

      // Where is the penguin looking?
      let tx = x;
      let ty = y;
      if (isMoving) {
        tx = customer.targetX;
        ty = customer.targetY;
      } else if (table) {
        tx = table.layout.x;
        ty = table.layout.y - 6;
        if (state === S.WAITING_FOR_FOOD) { tx = 640; ty = 60; }
        else if (state === S.EATING) { tx = table.layout.x - 2; ty = table.layout.y + 30; }
      } else if (waiter) {
        tx = waiter.x;
        ty = waiter.y;
      }
      let lx = tx - x;
      let ly = ty - y;
      const ll = Math.hypot(lx, ly);
      if (ll > 1) { lx /= ll; ly /= ll; } else { lx = 0.4; ly = 0.2; }
      const look = { x: lx, y: ly };

      ctx.save();
      ctx.translate(x, y);

      // Selection ring in waiting queue
      if (isSelected) {
        ctx.beginPath();
        ctx.ellipse(0, 20, 31, 13, 0, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(251, 191, 36, 0.18)';
        ctx.fill();
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 3.5;
        ctx.stroke();
      }

      // Soft elliptical drop shadow
      this._drawPenguinShadow(ctx, 0, 21, 24, 8.5, 0.26);

      ctx.save();
      ctx.rotate(tilt);
      ctx.scale(SCALE, SCALE);

      const walkFlap = isMoving ? Math.sin(customer.waddlePhase) * 0.45 : 0;
      let flapL = 0.16 + walkFlap;
      let flapR = 0.16 - walkFlap;
      if (state === S.READY_TO_ORDER) flapR = 1.9 + Math.sin(this.time * 10) * 0.4; // waving for the waiter
      if (state === S.EATING) { flapR = 0.7 + Math.sin(this.time * 8) * 0.12; }
      if (mood >= 3 && state !== S.READY_TO_ORDER) {
        flapL = 0.55 + Math.sin(this.time * 14) * 0.15;
        flapR = 0.55 - Math.sin(this.time * 14) * 0.15;
      }

      const aid = archetype.id;
      this._drawPenguin(ctx, {
        body: archetype.bodyColor,
        belly: archetype.bellyColor,
        look, mood, flapL, flapR,
        walk: customer.waddlePhase,
        phase: customer.id,
        onBody: (c) => this._customerBodyCostume(c, aid),
        onHead: (c) => this._customerHeadCostume(c, aid),
        onFront: (c) => this._customerFront(c, aid, state)
      });
      ctx.restore(); // end waddle tilt + scale

      // Anger steam puffs when patience is very low
      if (mood >= 3) this._drawAngerSteam(ctx, customer.id);

      // Patience bar & speech bubbles above the (taller) head/hat
      const topY = aid === 'VIP' ? -74 : -64;
      if (customer.isDrainingPatience()) {
        this._drawPatienceBar(ctx, 0, topY, customer.patienceRatio, aid === 'CRITIC');
      }

      if (state === S.READY_TO_ORDER) {
        this._drawSpeechBubble(ctx, 0, topY - 34, (bx, by) => {
          ctx.fillStyle = '#0369a1';
          ctx.font = `bold 15px ${FONT}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('✋ הזמנה', bx, by);
        }, 76, 30);
      } else if (state === S.WAITING_FOR_FOOD) {
        this._drawSpeechBubble(ctx, 0, topY - 40, (bx, by) => {
          this.drawDishIcon(ctx, customer.desiredDish, bx, by - 1, 1.02, 1);
        }, 62, 46);
      } else if (state === S.ANGRY_EXIT) {
        this._drawSpeechBubble(ctx, 0, topY - 30, (bx, by) => {
          ctx.fillStyle = '#dc2626';
          ctx.font = `bold 16px ${FONT}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('💢 אוף!', bx, by);
        }, 72, 28);
      }

      ctx.restore();
    }

    _drawPenguinShadow(ctx, x, y, rx, ry, a) {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(1, ry / rx);
      const g = ctx.createRadialGradient(0, 0, 1, 0, 0, rx);
      g.addColorStop(0, `rgba(40, 70, 110, ${a})`);
      g.addColorStop(0.7, `rgba(40, 70, 110, ${a * 0.55})`);
      g.addColorStop(1, 'rgba(40, 70, 110, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    _drawAngerSteam(ctx, seed) {
      ctx.save();
      for (const side of [-1, 1]) {
        for (let i = 0; i < 3; i++) {
          const ph = (this.time * 1.5 + i / 3 + seed * 0.13 + (side > 0 ? 0.5 : 0)) % 1;
          ctx.globalAlpha = (1 - ph) * 0.85;
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.8)';
          ctx.lineWidth = 1;
          const px = side * (20 + ph * 9);
          const py = -36 - ph * 24;
          const r = 3.2 + ph * 5;
          ctx.beginPath();
          ctx.arc(px, py, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    _customerBodyCostume(c, aid) {
      if (aid === 'VIP') {
        this._drawBowTie(c, 0, -5, '#fbbf24', 1.15);
        c.fillStyle = '#fbbf24';
        for (const by of [3, 9]) {
          c.beginPath();
          c.arc(0, by, 1.3, 0, Math.PI * 2);
          c.fill();
        }
      } else if (aid === 'RELAXED') {
        // Knitted striped scarf with a dangling tail
        const colors = ['#e11d48', '#fff7ed'];
        c.save();
        c.beginPath();
        c.ellipse(0, -6, 13.4, 4.4, 0, 0, Math.PI * 2);
        c.clip();
        for (let i = -7; i < 7; i++) {
          c.fillStyle = colors[(i + 7) % 2];
          c.fillRect(i * 2.1, -12, 2.1, 12);
        }
        c.restore();
        c.strokeStyle = 'rgba(120, 20, 40, 0.5)';
        c.lineWidth = 0.8;
        c.beginPath();
        c.ellipse(0, -6, 13.4, 4.4, 0, 0, Math.PI * 2);
        c.stroke();
        c.save();
        c.translate(6, -4);
        c.rotate(0.1);
        for (let i = 0; i < 5; i++) {
          c.fillStyle = colors[i % 2];
          c.fillRect(0, i * 2.6, 5, 2.6);
        }
        c.fillStyle = '#fde68a';
        for (let i = 0; i < 4; i++) c.fillRect(0.4 + i * 1.3, 13, 0.8, 2.4);
        c.restore();
      } else if (aid === 'CRITIC') {
        this._drawBowTie(c, 0, -5, '#be123c', 1.0);
      }
    }

    _customerHeadCostume(c, aid) {
      if (aid === 'VIP') {
        // Black top hat with gold band
        c.fillStyle = 'rgba(0,0,0,0.25)';
        c.beginPath();
        c.ellipse(0, -28.5, 14, 3.4, 0, 0, Math.PI * 2);
        c.fill();
        const hg = c.createLinearGradient(-9, 0, 9, 0);
        hg.addColorStop(0, '#0f0f14');
        hg.addColorStop(0.35, '#3a3a48');
        hg.addColorStop(1, '#0a0a0e');
        c.fillStyle = hg;
        this._roundRect(c, -8.5, -43, 17, 15, 2);
        c.fill();
        c.beginPath();
        c.ellipse(0, -28.5, 14, 3.4, 0, 0, Math.PI * 2);
        c.fill();
        c.beginPath();
        c.ellipse(0, -43, 8.5, 2.2, 0, 0, Math.PI * 2);
        c.fillStyle = '#1f1f29';
        c.fill();
        c.fillStyle = '#fbbf24';
        c.fillRect(-8.5, -33, 17, 3.6);
        c.fillStyle = '#fde68a';
        c.fillRect(-2.5, -33, 5, 3.6);
        // gold monocle on the right eye with chain
        c.strokeStyle = '#fbbf24';
        c.lineWidth = 1.5;
        c.beginPath();
        c.arc(5.4, -18, 5.4, 0, Math.PI * 2);
        c.stroke();
        c.strokeStyle = 'rgba(255,255,255,0.7)';
        c.lineWidth = 0.8;
        c.beginPath();
        c.arc(5.4, -18, 3.7, -2.6, -1.2);
        c.stroke();
        c.strokeStyle = '#fbbf24';
        c.lineWidth = 0.9;
        c.beginPath();
        c.moveTo(10.2, -15.5);
        c.quadraticCurveTo(15, -9, 10, 0);
        c.stroke();
        // twinkling sparkles
        for (let i = 0; i < 3; i++) {
          const tw = (Math.sin(this.time * 3.2 + i * 2.1) + 1) / 2;
          const sx = [-15, 15, 0][i];
          const sy = [-34, -26, -50][i];
          c.save();
          c.globalAlpha = 0.35 + tw * 0.65;
          c.fillStyle = '#fde047';
          const s = 2 + tw * 2.6;
          c.beginPath();
          c.moveTo(sx, sy - s);
          c.quadraticCurveTo(sx, sy, sx + s, sy);
          c.quadraticCurveTo(sx, sy, sx, sy + s);
          c.quadraticCurveTo(sx, sy, sx - s, sy);
          c.quadraticCurveTo(sx, sy, sx, sy - s);
          c.fill();
          c.restore();
        }
      } else if (aid === 'RELAXED') {
        // Knitted beanie with pom-pom
        const bg = c.createLinearGradient(0, -36, 0, -26);
        bg.addColorStop(0, '#fb7185');
        bg.addColorStop(1, '#e11d48');
        c.fillStyle = bg;
        c.beginPath();
        c.moveTo(-12.4, -24);
        c.quadraticCurveTo(-13, -38, 0, -38);
        c.quadraticCurveTo(13, -38, 12.4, -24);
        c.closePath();
        c.fill();
        c.fillStyle = '#fff7ed';
        this._roundRect(c, -13.2, -26.6, 26.4, 5.4, 2.7);
        c.fill();
        c.strokeStyle = 'rgba(190, 30, 60, 0.5)';
        c.lineWidth = 0.9;
        for (let i = -5; i <= 5; i++) {
          c.beginPath();
          c.moveTo(i * 2.4, -26.2);
          c.lineTo(i * 2.4 + 0.5, -21.6);
          c.stroke();
        }
        c.fillStyle = '#fff7ed';
        c.beginPath();
        c.arc(0, -40, 3.6, 0, Math.PI * 2);
        c.fill();
        c.fillStyle = 'rgba(0,0,0,0.12)';
        c.beginPath();
        c.arc(1, -39, 2.4, 0, Math.PI * 2);
        c.fill();
      } else if (aid === 'CRITIC') {
        // Tilted burgundy beret
        c.save();
        c.rotate(-0.14);
        const bg = c.createRadialGradient(-3, -34, 1, 0, -30, 15);
        bg.addColorStop(0, '#e11d48');
        bg.addColorStop(1, '#7f1034');
        c.fillStyle = bg;
        c.beginPath();
        c.ellipse(0, -30, 14.5, 6.6, 0, 0, Math.PI * 2);
        c.fill();
        c.fillStyle = '#6a0d2b';
        c.beginPath();
        c.ellipse(0, -26, 11.6, 2.4, 0, 0, Math.PI * 2);
        c.fill();
        c.fillStyle = '#4a0820';
        c.fillRect(-0.9, -37.6, 1.8, 3);
        c.restore();
        // round glasses
        c.strokeStyle = '#1f2937';
        c.lineWidth = 1.5;
        c.beginPath();
        c.arc(-5.2, -18, 5.2, 0, Math.PI * 2);
        c.moveTo(10.4, -18);
        c.arc(5.2, -18, 5.2, 0, Math.PI * 2);
        c.stroke();
        c.beginPath();
        c.moveTo(-0.2, -18.6);
        c.quadraticCurveTo(0, -20, 0.2, -18.6);
        c.stroke();
        c.fillStyle = 'rgba(186, 230, 253, 0.28)';
        c.beginPath();
        c.arc(-5.2, -18, 5, 0, Math.PI * 2);
        c.arc(5.2, -18, 5, 0, Math.PI * 2);
        c.fill();
      }
    }

    _customerFront(c, aid, state) {
      const S = PD.CustomerState;
      if (state === S.READING_MENU) {
        // Open menu card held in front
        c.fillStyle = '#7a1f2b';
        this._roundRect(c, -10.5, -1, 21, 15, 2);
        c.fill();
        c.fillStyle = '#fff6e0';
        this._roundRect(c, -9, 0.5, 8.2, 12, 1);
        c.fill();
        this._roundRect(c, 0.8, 0.5, 8.2, 12, 1);
        c.fill();
        c.strokeStyle = '#b79a6a';
        c.lineWidth = 0.7;
        for (const ly of [3.5, 6, 8.5]) {
          c.beginPath();
          c.moveTo(-7.8, ly);
          c.lineTo(-2.5, ly);
          c.moveTo(2, ly);
          c.lineTo(7.4, ly);
          c.stroke();
        }
      } else if (aid === 'CRITIC') {
        // Notepad & pencil in the left flipper
        c.save();
        c.translate(-19, 6);
        c.rotate(-0.18);
        c.fillStyle = '#fde68a';
        this._roundRect(c, -5, -7, 10, 14, 1.5);
        c.fill();
        c.strokeStyle = '#a16207';
        c.lineWidth = 0.8;
        c.stroke();
        c.strokeStyle = '#d6b25a';
        for (const ly of [-3, -0.5, 2, 4.5]) {
          c.beginPath();
          c.moveTo(-3.5, ly);
          c.lineTo(3.5, ly);
          c.stroke();
        }
        c.fillStyle = '#dc2626';
        c.fillRect(-4.5, -8.2, 9, 2);
        c.strokeStyle = '#f59e0b';
        c.lineWidth = 1.6;
        c.beginPath();
        c.moveTo(4, 1);
        c.lineTo(8, -6);
        c.stroke();
        c.restore();
      }
    }

    // -------------------------------------------------------------- WAITER
    _drawWaiter(ctx, waiter, gameState) {
      const speed = Math.hypot(waiter.vx, waiter.vy);
      const moving = Math.min(1, speed / 220);
      const skateLvl = (gameState.upgrades && gameState.upgrades.skates) || 0;
      const SCALE = 1.35;

      const cyc = waiter.skateCycle || 0;
      const squash = 1 + Math.sin(cyc * 2.0) * 0.05 * moving;
      const bob = -Math.abs(Math.sin(cyc)) * 2.4 * moving + Math.sin(this.time * 2.4) * 0.5;

      // Look toward motion, else toward the next queued target
      let lx = 0;
      let ly = 0.35;
      if (speed > 25) {
        lx = waiter.vx / speed;
        ly = waiter.vy / speed;
      } else if (waiter.actionQueue && waiter.actionQueue.length) {
        const it = waiter.actionQueue[0];
        const dx = it.markerX - waiter.x;
        const dy = it.markerY - waiter.y;
        const dl = Math.hypot(dx, dy) || 1;
        lx = dx / dl;
        ly = dy / dl;
      }

      ctx.save();
      ctx.translate(waiter.x, waiter.y);

      // Soft elliptical shadow on the ice (stays on the floor)
      this._drawPenguinShadow(ctx, 0, 22, 27 - moving * 2, 9, 0.3);

      // Lean pivots at the skates
      ctx.translate(0, 20);
      ctx.rotate(this._waiterLean);
      ctx.translate(0, -20 + bob);
      ctx.scale(SCALE / Math.sqrt(squash), SCALE * squash);

      // Ice skates
      const skateOffset = speed > 15 ? Math.sin(cyc) * 4 : 0;
      const bladeColor = skateLvl >= 3 ? '#fbbf24' : skateLvl >= 1 ? '#38bdf8' : '#e2e8f0';
      for (const side of [-1, 1]) {
        const sy = 19.5 + side * skateOffset * 0.35;
        ctx.fillStyle = '#f97316';
        ctx.beginPath();
        ctx.ellipse(side * 7.5, sy - 2.2, 7, 3.6, side * 0.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = bladeColor;
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(side * 7.5 - 8, sy + 2);
        ctx.quadraticCurveTo(side * 7.5 - 9.5, sy + 0.5, side * 7.5 - 8, sy - 0.5);
        ctx.moveTo(side * 7.5 - 8, sy + 2);
        ctx.lineTo(side * 7.5 + 8, sy + 2);
        ctx.stroke();
        ctx.lineCap = 'butt';
        ctx.strokeStyle = 'rgba(255,255,255,0.6)';
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.moveTo(side * 7.5 - 6, sy + 1.2);
        ctx.lineTo(side * 7.5 + 6, sy + 1.2);
        ctx.stroke();
      }

      const trayN = waiter.tray.length;
      this._drawPenguin(ctx, {
        body: '#1c2a44', belly: '#ffffff',
        look: { x: lx, y: ly }, mood: 0,
        flapL: 0.35 + Math.sin(cyc) * 0.25 * moving,
        flapR: 0.95, // holding the tray out
        walk: cyc, noFeet: true, phase: 1,
        onBody: (c) => {
          // Crisp white apron with pocket
          c.beginPath();
          c.moveTo(-8, -4);
          c.lineTo(8, -4);
          c.lineTo(11.2, 17.5);
          c.lineTo(-11.2, 17.5);
          c.closePath();
          const ag = c.createLinearGradient(-11, 0, 11, 0);
          ag.addColorStop(0, '#e8eef6');
          ag.addColorStop(0.5, '#ffffff');
          ag.addColorStop(1, '#dbe4ef');
          c.fillStyle = ag;
          c.fill();
          c.strokeStyle = 'rgba(148, 163, 184, 0.8)';
          c.lineWidth = 0.9;
          c.stroke();
          this._roundRect(c, -5.5, 6.5, 11, 6.5, 1.8);
          c.strokeStyle = 'rgba(148, 163, 184, 0.9)';
          c.stroke();
          c.setLineDash([1.4, 1.2]);
          c.strokeStyle = 'rgba(100,116,139,0.55)';
          c.stroke();
          c.setLineDash([]);
          // neck strap
          c.strokeStyle = '#e2e8f0';
          c.lineWidth = 1.4;
          c.beginPath();
          c.moveTo(-5.5, -4);
          c.lineTo(-3, -8);
          c.moveTo(5.5, -4);
          c.lineTo(3, -8);
          c.stroke();
          // red bow tie
          this._drawBowTie(c, 0, -5.4, '#dc2626', 1.1);
        },
        onFront: (c) => {
          // Metallic serving tray held out on the right with real dishes balanced on top
          const rx = 12 + 7 * Math.max(2, trayN);
          const tx = 15.5 + 11 * Math.sin(0.95) + 3;
          const ty = -5 + 11 * Math.cos(0.95) + 0.5;
          const wob = Math.sin(this.time * 7 + cyc) * 0.6 * moving;
          c.save();
          c.translate(tx, ty);
          c.rotate(-this._waiterLean * 0.8 + wob * 0.03);
          c.beginPath();
          c.ellipse(0, 3.5, rx, 5.4, 0, 0, Math.PI * 2);
          c.fillStyle = 'rgba(30, 41, 59, 0.28)';
          c.fill();
          const tg = c.createLinearGradient(-rx, 0, rx, 0);
          tg.addColorStop(0, '#94a3b8');
          tg.addColorStop(0.35, '#f1f5f9');
          tg.addColorStop(0.7, '#cbd5e1');
          tg.addColorStop(1, '#64748b');
          c.beginPath();
          c.ellipse(0, 1.8, rx, 5.3, 0, 0, Math.PI * 2);
          c.fillStyle = '#64748b';
          c.fill();
          c.beginPath();
          c.ellipse(0, 0.6, rx, 5.3, 0, 0, Math.PI * 2);
          c.fillStyle = tg;
          c.fill();
          c.strokeStyle = '#f8fafc';
          c.lineWidth = 1;
          c.stroke();
          c.beginPath();
          c.ellipse(0, 0.6, rx - 4, 3.2, 0, 0, Math.PI * 2);
          c.strokeStyle = 'rgba(100,116,139,0.55)';
          c.stroke();

          const offs = trayN === 1 ? [0] : trayN === 2 ? [-10, 10] : [-16, 0, 16];
          for (let i = 0; i < trayN; i++) {
            this.drawDishIcon(c, waiter.tray[i], offs[i], -3.5 + Math.sin(this.time * 6 + i) * 0.4 * moving, 0.5, 1);
          }
          c.restore();
        }
      });

      ctx.restore();
    }

    // ---------------------------------------------------------------- DISHES
    /**
     * Draws one of the 4 distinct, shaded and appetizing dishes:
     * 'fish' (golden grilled fish + lemon), 'sushi' (maki + salmon nigiri),
     * 'soup' (steaming ramen bowl), 'cake' (frosted fish-cake).
     */
    drawDishIcon(ctx, dishId, x, y, scale = 1, alpha = 1) {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(scale, scale);
      ctx.globalAlpha = alpha;

      // Porcelain plate with soft shadow & rim shading
      ctx.beginPath();
      ctx.ellipse(1, 6.5, 18, 9.6, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(40, 30, 20, 0.22)';
      ctx.fill();
      const rimG = ctx.createLinearGradient(0, -6, 0, 13);
      rimG.addColorStop(0, '#ffffff');
      rimG.addColorStop(1, '#c9d3df');
      ctx.beginPath();
      ctx.ellipse(0, 3.5, 17.5, 10, 0, 0, Math.PI * 2);
      ctx.fillStyle = rimG;
      ctx.fill();
      ctx.strokeStyle = '#9aa7b8';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(0, 3, 12.8, 7, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#f6f8fb';
      ctx.fill();
      ctx.strokeStyle = '#dbe3ec';
      ctx.lineWidth = 1;
      ctx.stroke();

      if (dishId === 'fish') {
        const fishPath = () => {
          ctx.beginPath();
          ctx.moveTo(-13, 1.5);
          ctx.quadraticCurveTo(-8, -6.5, 1, -5.5);
          ctx.quadraticCurveTo(7, -5, 8, 1.5);
          ctx.quadraticCurveTo(5, 7, -2, 7);
          ctx.quadraticCurveTo(-9, 6.5, -13, 1.5);
          ctx.closePath();
        };
        const fg = ctx.createLinearGradient(0, -6, 0, 7);
        fg.addColorStop(0, '#fde047');
        fg.addColorStop(0.45, '#f59e0b');
        fg.addColorStop(1, '#b45309');
        // tail
        ctx.fillStyle = '#d97706';
        ctx.beginPath();
        ctx.moveTo(7, 1.5);
        ctx.quadraticCurveTo(11, -4, 14.5, -5);
        ctx.quadraticCurveTo(13, 1, 14.5, 7);
        ctx.quadraticCurveTo(11, 6, 7, 2);
        ctx.closePath();
        ctx.fill();
        // body
        ctx.fillStyle = fg;
        fishPath();
        ctx.fill();
        ctx.fillStyle = 'rgba(255, 245, 190, 0.7)';
        ctx.beginPath();
        ctx.ellipse(-2, -3, 7, 1.6, -0.1, 0, Math.PI * 2);
        ctx.fill();
        // grill marks
        ctx.save();
        fishPath();
        ctx.clip();
        ctx.strokeStyle = 'rgba(100, 45, 8, 0.75)';
        ctx.lineWidth = 1.5;
        for (const gx of [-6, -2, 2, 6]) {
          ctx.beginPath();
          ctx.moveTo(gx, -6);
          ctx.lineTo(gx - 3, 8);
          ctx.stroke();
        }
        ctx.restore();
        // eye
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(-9, 0, 1.7, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#111827';
        ctx.beginPath();
        ctx.arc(-9.2, 0, 0.9, 0, Math.PI * 2);
        ctx.fill();
        // lemon slice
        ctx.fillStyle = '#fffbe6';
        ctx.beginPath();
        ctx.arc(10, 6.5, 5.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#facc15';
        ctx.beginPath();
        ctx.arc(10, 6.5, 4.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#fef9c3';
        ctx.lineWidth = 0.8;
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2;
          ctx.beginPath();
          ctx.moveTo(10, 6.5);
          ctx.lineTo(10 + Math.cos(a) * 4.2, 6.5 + Math.sin(a) * 4.2);
          ctx.stroke();
        }
        // parsley
        ctx.fillStyle = '#16a34a';
        ctx.beginPath();
        ctx.arc(-11, 7, 1.6, 0, Math.PI * 2);
        ctx.arc(-9, 8, 1.4, 0, Math.PI * 2);
        ctx.fill();
      } else if (dishId === 'sushi') {
        const maki = (mx, my) => {
          ctx.fillStyle = 'rgba(0,0,0,0.18)';
          ctx.beginPath();
          ctx.ellipse(mx, my + 2.2, 6.6, 3.6, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#0d1f1a';
          ctx.beginPath();
          ctx.ellipse(mx, my, 6.6, 5.6, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#fbfdff';
          ctx.beginPath();
          ctx.ellipse(mx, my - 0.2, 5.1, 4.2, 0, 0, Math.PI * 2);
          ctx.fill();
          const sg = ctx.createRadialGradient(mx - 0.8, my - 1, 0.3, mx, my, 2.8);
          sg.addColorStop(0, '#fdba74');
          sg.addColorStop(1, '#f2603a');
          ctx.fillStyle = sg;
          ctx.beginPath();
          ctx.ellipse(mx, my - 0.2, 2.9, 2.4, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#65a30d';
          ctx.beginPath();
          ctx.arc(mx + 2.5, my + 1.3, 0.9, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = 'rgba(255,255,255,0.7)';
          ctx.lineWidth = 0.7;
          ctx.beginPath();
          ctx.arc(mx, my - 0.2, 5.2, 3.4, 4.5);
          ctx.stroke();
        };
        maki(-8, 4.5);
        maki(7, 5.2);
        // Salmon nigiri
        ctx.fillStyle = '#f8fafc';
        this._roundRect(ctx, -6.5, -4.6, 13, 6.4, 3);
        ctx.fill();
        ctx.strokeStyle = '#d5dde8';
        ctx.lineWidth = 0.7;
        ctx.stroke();
        const salm = ctx.createLinearGradient(0, -8.5, 0, -2);
        salm.addColorStop(0, '#fb923c');
        salm.addColorStop(1, '#ef4444');
        ctx.fillStyle = salm;
        ctx.beginPath();
        ctx.moveTo(-8, -2.2);
        ctx.quadraticCurveTo(-4, -9, 3, -8);
        ctx.quadraticCurveTo(8, -7, 8.5, -2.5);
        ctx.quadraticCurveTo(0, -0.6, -8, -2.2);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 237, 213, 0.9)';
        ctx.lineWidth = 0.9;
        for (const sx of [-4, 0, 4]) {
          ctx.beginPath();
          ctx.moveTo(sx, -7.2);
          ctx.lineTo(sx + 2, -2.2);
          ctx.stroke();
        }
        ctx.fillStyle = '#84cc16';
        ctx.beginPath();
        ctx.ellipse(13, 1, 2.4, 1.7, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (dishId === 'soup') {
        const bg = ctx.createLinearGradient(-13, 0, 13, 0);
        bg.addColorStop(0, '#1d4ed8');
        bg.addColorStop(0.4, '#60a5fa');
        bg.addColorStop(1, '#1e3a8a');
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.moveTo(-13, -1.5);
        ctx.quadraticCurveTo(-12, 10, 0, 10.5);
        ctx.quadraticCurveTo(12, 10, 13, -1.5);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.75)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(-12, 3);
        ctx.quadraticCurveTo(0, 8.6, 12, 3);
        ctx.stroke();
        ctx.beginPath();
        ctx.ellipse(0, -1.5, 13.5, 5.6, 0, 0, Math.PI * 2);
        ctx.fillStyle = '#f8fafc';
        ctx.fill();
        const brg = ctx.createRadialGradient(-2, -2.5, 1, 0, -1.5, 12);
        brg.addColorStop(0, '#fbbf24');
        brg.addColorStop(1, '#ea7a12');
        ctx.beginPath();
        ctx.ellipse(0, -1.5, 11.6, 4.5, 0, 0, Math.PI * 2);
        ctx.fillStyle = brg;
        ctx.fill();
        ctx.strokeStyle = '#fff1c2';
        ctx.lineWidth = 1;
        for (let i = 0; i < 3; i++) {
          ctx.beginPath();
          ctx.moveTo(-8 + i * 2, -2.5);
          ctx.bezierCurveTo(-4 + i, -5, 0 + i, 0, 6 - i, -2.5);
          ctx.stroke();
        }
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.ellipse(-5, -2, 3, 2, 0.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#f59e0b';
        ctx.beginPath();
        ctx.arc(-5, -2, 1.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fdf2f8';
        ctx.beginPath();
        ctx.arc(4, -2.2, 2.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ec4899';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.arc(4, -2.2, 1.2, 0.5, 4.5);
        ctx.stroke();
        ctx.fillStyle = '#22c55e';
        for (const [gx, gy] of [[0, -3.5], [8, -1.5], [-9, -1], [1, 0.4]]) {
          ctx.beginPath();
          ctx.arc(gx, gy, 0.9, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = '#10241f';
        ctx.fillRect(8.5, -9, 2.2, 7);
        // animated steam curls
        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.lineWidth = 1.6;
        for (let i = -1; i <= 1; i++) {
          const ph = (this.time * 1.1 + i * 0.4) % 1;
          ctx.globalAlpha = alpha * (1 - ph) * 0.8;
          const sx = i * 5 + Math.sin(this.time * 3 + i) * 1.5;
          const sy = -7 - ph * 7;
          ctx.beginPath();
          ctx.moveTo(sx, sy + 4);
          ctx.quadraticCurveTo(sx + 3, sy + 1, sx - 1, sy - 2);
          ctx.stroke();
        }
        ctx.globalAlpha = alpha;
      } else if (dishId === 'cake') {
        const layer = (ly, h, c1, c2) => {
          const g = ctx.createLinearGradient(-11, 0, 11, 0);
          g.addColorStop(0, c1);
          g.addColorStop(0.5, c2);
          g.addColorStop(1, c1);
          ctx.fillStyle = g;
          ctx.fillRect(-11, ly, 22, h);
          ctx.beginPath();
          ctx.ellipse(0, ly + h, 11, 4, 0, 0, Math.PI);
          ctx.fill();
        };
        layer(1.5, 7, '#7c3aed', '#a78bfa');
        layer(-4.5, 6, '#9d6bff', '#c4b5fd');
        ctx.fillStyle = '#fff1f2';
        ctx.fillRect(-11, -0.3, 22, 1.8);
        ctx.beginPath();
        ctx.ellipse(0, -4.5, 11, 4, 0, 0, Math.PI * 2);
        ctx.fillStyle = '#fff7fb';
        ctx.fill();
        ctx.fillStyle = '#fff7fb';
        for (const dx of [-8, -3, 3, 8]) {
          const dy = -0.5 + (Math.abs(dx) % 3);
          ctx.beginPath();
          ctx.moveTo(dx - 2, -4);
          ctx.quadraticCurveTo(dx - 2, dy, dx, dy);
          ctx.quadraticCurveTo(dx + 2, dy, dx + 2, -4);
          ctx.closePath();
          ctx.fill();
        }
        ctx.strokeStyle = '#f9a8d4';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.ellipse(0, -4.8, 7.5, 2.6, 0, 0, Math.PI * 2);
        ctx.stroke();
        // fish-shaped candy
        ctx.fillStyle = '#38bdf8';
        ctx.beginPath();
        ctx.ellipse(-3, 4.6, 3.2, 1.8, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(0, 4.6);
        ctx.lineTo(2.8, 2.8);
        ctx.lineTo(2.8, 6.4);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(-4.4, 4.2, 0.55, 0, Math.PI * 2);
        ctx.fill();
        // cherry
        const cg = ctx.createRadialGradient(-1, -10.5, 0.5, 0, -9, 4);
        cg.addColorStop(0, '#fca5a5');
        cg.addColorStop(0.4, '#ef4444');
        cg.addColorStop(1, '#991b1b');
        ctx.fillStyle = cg;
        ctx.beginPath();
        ctx.arc(0, -8.8, 3.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#166534';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0.5, -11.8);
        ctx.quadraticCurveTo(3, -15, 5, -14);
        ctx.stroke();
      }

      ctx.restore();
    }

    _drawBowTie(ctx, x, y, color, s = 1) {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(s, s);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(-4, -5, -7, -3.6);
      ctx.quadraticCurveTo(-5, 0, -7, 3.6);
      ctx.quadraticCurveTo(-4, 5, 0, 0);
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(4, -5, 7, -3.6);
      ctx.quadraticCurveTo(5, 0, 7, 3.6);
      ctx.quadraticCurveTo(4, 5, 0, 0);
      ctx.fill();
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      ctx.beginPath();
      ctx.arc(0, 0, 1.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.beginPath();
      ctx.ellipse(-4.2, -1.6, 1.8, 0.8, -0.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    _drawPatienceBar(ctx, x, y, ratio, isCritic = false) {
      const w = 44;
      const h = 8;
      ctx.save();
      this._roundRect(ctx, x - w / 2 - 1, y - 1, w + 2, h + 2, 5);
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.fill();
      this._roundRect(ctx, x - w / 2, y, w, h, 4);
      ctx.fillStyle = 'rgba(40, 24, 10, 0.85)';
      ctx.fill();

      let c1 = '#4ade80';
      let c2 = '#16a34a';
      if (ratio < 0.3) { c1 = '#f87171'; c2 = '#dc2626'; }
      else if (ratio < 0.6) { c1 = '#fbbf24'; c2 = '#d97706'; }

      const fw = Math.max(4, (w - 2) * ratio);
      this._roundRect(ctx, x - w / 2 + 1, y + 1, fw, h - 2, 3);
      const g = ctx.createLinearGradient(0, y, 0, y + h);
      g.addColorStop(0, c1);
      g.addColorStop(1, c2);
      ctx.fillStyle = g;
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.4)';
      ctx.fillRect(x - w / 2 + 3, y + 1.6, Math.max(0, fw - 4), 1.4);

      if (isCritic) {
        ctx.fillStyle = '#fbbf24';
        ctx.strokeStyle = '#78350f';
        ctx.lineWidth = 2;
        ctx.font = `bold 12px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        ctx.strokeText('★', x - w / 2 - 9, y + 8);
        ctx.fillText('★', x - w / 2 - 9, y + 8);
      }
      ctx.restore();
    }

    _drawSpeechBubble(ctx, x, y, contentFn, w = 52, h = 30) {
      const floatY = y + Math.sin(this.time * 4.5) * 2;
      ctx.save();
      ctx.shadowColor = 'rgba(40, 25, 10, 0.25)';
      ctx.shadowBlur = 6;
      ctx.shadowOffsetY = 2;
      this._roundRect(ctx, x - w / 2, floatY - h / 2, w, h, 12);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.98)';
      ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.strokeStyle = '#d97706';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(x - 6, floatY + h / 2 - 1);
      ctx.lineTo(x + 6, floatY + h / 2 - 1);
      ctx.lineTo(x, floatY + h / 2 + 7);
      ctx.closePath();
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x - 4.5, floatY + h / 2 - 1.5);
      ctx.lineTo(x + 4.5, floatY + h / 2 - 1.5);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 3;
      ctx.stroke();

      contentFn(x, floatY);
      ctx.restore();
    }

    _drawKeycap(ctx, label, x, y) {
      ctx.save();
      const w = 22;
      const h = 19;
      this._roundRect(ctx, x - w / 2, y - h / 2 + 2, w, h, 5);
      ctx.fillStyle = 'rgba(20, 10, 2, 0.55)';
      ctx.fill();
      this._roundRect(ctx, x - w / 2, y - h / 2, w, h, 5);
      const g = ctx.createLinearGradient(0, y - h / 2, 0, y + h / 2);
      g.addColorStop(0, 'rgba(60, 38, 18, 0.95)');
      g.addColorStop(1, 'rgba(30, 18, 8, 0.95)');
      ctx.fillStyle = g;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 220, 160, 0.8)';
      ctx.lineWidth = 1.4;
      ctx.stroke();

      ctx.fillStyle = '#fff3d6';
      ctx.font = 'bold 11px "Segoe UI", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x, y + 0.5);
      ctx.restore();
    }

    // ================================================================== FX
    _drawFx(ctx) {
      if (!this.fx.length) return;
      ctx.save();
      for (const p of this.fx) {
        const k = Math.max(0, p.life / p.max);
        if (p.type === 'coin') {
          const sx = Math.abs(Math.cos(p.rot));
          ctx.save();
          ctx.globalAlpha = Math.min(1, k * 2.2);
          ctx.translate(p.x, p.y);
          ctx.scale(Math.max(0.15, sx), 1);
          const g = ctx.createRadialGradient(-1.5, -1.5, 0.5, 0, 0, p.size);
          g.addColorStop(0, '#fff7b0');
          g.addColorStop(0.6, '#fbbf24');
          g.addColorStop(1, '#b45309');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(0, 0, p.size, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#92400e';
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.strokeStyle = 'rgba(146, 64, 14, 0.7)';
          ctx.beginPath();
          ctx.arc(0, 0, p.size * 0.6, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        } else if (p.type === 'ring') {
          ctx.save();
          ctx.globalAlpha = k;
          ctx.strokeStyle = '#fde047';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(p.x, p.y, 8 + (1 - k) * 34, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        } else if (p.type === 'heart') {
          ctx.save();
          ctx.globalAlpha = Math.min(1, k * 1.8);
          ctx.translate(p.x, p.y);
          const s = p.size / 8;
          ctx.scale(s, s);
          ctx.fillStyle = '#fb5b8a';
          ctx.strokeStyle = '#be123c';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(0, 6);
          ctx.bezierCurveTo(-11, -1, -6, -9, 0, -3);
          ctx.bezierCurveTo(6, -9, 11, -1, 0, 6);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = 'rgba(255,255,255,0.6)';
          ctx.beginPath();
          ctx.ellipse(-3.2, -3, 1.6, 1, -0.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        } else if (p.type === 'ice') {
          ctx.save();
          ctx.globalAlpha = Math.min(1, k * 2);
          ctx.translate(p.x, p.y - p.z);
          ctx.rotate(p.rot + this.time * 6);
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = 'rgba(100, 180, 230, 0.9)';
          ctx.lineWidth = 0.7;
          ctx.beginPath();
          ctx.moveTo(0, -p.size * 1.3);
          ctx.lineTo(p.size, 0);
          ctx.lineTo(0, p.size * 1.3);
          ctx.lineTo(-p.size * 0.7, 0);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
      }
      ctx.restore();
    }

    _drawFloatingPopups(ctx, popups) {
      if (!popups || !popups.length) return;
      ctx.save();
      for (const p of popups) {
        const progress = 1 - p.life / p.maxLife;
        const alpha = Math.max(0, Math.min(1, p.life / (p.maxLife * 0.45)));
        const py = p.y - progress * 34;

        ctx.globalAlpha = alpha;
        ctx.font = `bold ${p.size || 18}px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        ctx.lineJoin = 'round';
        ctx.lineWidth = 4.5;
        ctx.strokeStyle = 'rgba(40, 20, 6, 0.9)';
        ctx.strokeText(p.text, p.x, py);

        ctx.fillStyle = p.color || '#fef08a';
        ctx.fillText(p.text, p.x, py);
      }
      ctx.restore();
    }

    _roundRect(ctx, x, y, w, h, r) {
      const radius = Math.max(0, Math.min(r, w / 2, h / 2));
      ctx.beginPath();
      ctx.moveTo(x + radius, y);
      ctx.arcTo(x + w, y, x + w, y + h, radius);
      ctx.arcTo(x + w, y + h, x, y + h, radius);
      ctx.arcTo(x, y + h, x, y, radius);
      ctx.arcTo(x, y, x + w, y, radius);
      ctx.closePath();
    }
  }

  PD.Renderer = Renderer;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { Renderer };
  }
})(typeof window !== 'undefined' ? window : globalThis);
