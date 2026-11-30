// ---------------------------------------------------------------------------
// Screen-space post effects: film grain, TV static, scanlines, vignette and
// rolling interference bars. Textures are generated once and reused.
// ---------------------------------------------------------------------------
import { VIEW_W, VIEW_H } from '../config.js';
import { makeCanvas, noiseCanvas } from './painter.js';

export class Effects {
  constructor() {
    this.noise = [1, 2, 3, 4, 5, 6].map((seed) => noiseCanvas(320, 180, { seed: seed * 977 }));
    this.scan = makeCanvas(VIEW_W, VIEW_H);
    const s = this.scan.getContext('2d');
    for (let y = 0; y < VIEW_H; y += 3) {
      s.fillStyle = 'rgba(0,0,0,0.38)';
      s.fillRect(0, y, VIEW_W, 1);
    }
    this.vig = makeCanvas(VIEW_W, VIEW_H);
    const v = this.vig.getContext('2d');
    const g = v.createRadialGradient(VIEW_W / 2, VIEW_H / 2, VIEW_H * 0.35, VIEW_W / 2, VIEW_H / 2, VIEW_W * 0.68);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,1)');
    v.fillStyle = g;
    v.fillRect(0, 0, VIEW_W, VIEW_H);
    this.level = 'full';
    this.heavy = true; // cleared by the adaptive-quality check in main.js
    // bloom mip chain (downscaling with smoothing = a cheap, portable blur)
    this.mips = [[320, 180], [160, 90], [80, 45]].map(([w, h]) => makeCanvas(w, h));
    this.tmp = makeCanvas(VIEW_W, VIEW_H);
    // rounded, slightly darkened lens corners for the CCTV feed
    this.lens = makeCanvas(VIEW_W, VIEW_H);
    const l = this.lens.getContext('2d');
    l.fillStyle = '#000';
    l.fillRect(0, 0, VIEW_W, VIEW_H);
    l.globalCompositeOperation = 'destination-out';
    l.shadowColor = '#000';
    l.shadowBlur = 60;
    l.beginPath();
    l.roundRect(36, 30, VIEW_W - 72, VIEW_H - 60, 90);
    l.fill();
  }

  /**
   * Bloom: bright parts of the frame bleed soft light into their surroundings.
   * Highlights are isolated by multiplying the downscaled frame with itself
   * (v^4), blurred by stepping down a mip chain, then screened back on top.
   */
  bloom(ctx, strength = 0.5, tint = null) {
    if (this.level === 'off' || !this.heavy) return;
    const k = strength * (this.level === 'reduced' ? 0.6 : 1);
    const [a, b, c] = this.mips;
    const ac = a.getContext('2d');
    ac.globalCompositeOperation = 'copy';
    ac.drawImage(ctx.canvas, 0, 0, a.width, a.height);
    ac.globalCompositeOperation = 'multiply';
    ac.drawImage(a, 0, 0);
    ac.drawImage(a, 0, 0);
    ac.drawImage(a, 0, 0); // v^8: only real highlights survive
    if (tint) {
      ac.fillStyle = tint;
      ac.fillRect(0, 0, a.width, a.height);
    }
    const bc = b.getContext('2d');
    bc.globalCompositeOperation = 'copy';
    bc.drawImage(a, 0, 0, b.width, b.height);
    const cc = c.getContext('2d');
    cc.globalCompositeOperation = 'copy';
    cc.drawImage(b, 0, 0, c.width, c.height);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = Math.min(1, k * 0.9);
    ctx.drawImage(b, 0, 0, VIEW_W, VIEW_H);
    ctx.globalAlpha = Math.min(1, k * 1.4);
    ctx.drawImage(c, 0, 0, VIEW_W, VIEW_H);
    ctx.restore();
  }

  /**
   * Chromatic aberration: the red channel is scaled out from the centre and
   * the blue channel in, so colour fringes grow toward the edges of the lens.
   */
  chroma(ctx, amount = 0.006) {
    if (this.level !== 'full' || !this.heavy || amount <= 0) return;
    this.tmp2 ??= makeCanvas(VIEW_W, VIEW_H);
    const src = this.tmp, ch = this.tmp2.getContext('2d');
    src.getContext('2d').globalCompositeOperation = 'copy';
    src.getContext('2d').drawImage(ctx.canvas, 0, 0);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = '#00ff00';
    ctx.fillRect(0, 0, VIEW_W, VIEW_H); // keep only green where it was
    ctx.globalCompositeOperation = 'lighter';
    for (const [col, s] of [['#ff0000', 1 + amount], ['#0000ff', 1 - amount * 0.7]]) {
      ch.globalCompositeOperation = 'copy';
      ch.drawImage(src, 0, 0);
      ch.globalCompositeOperation = 'multiply';
      ch.fillStyle = col;
      ch.fillRect(0, 0, VIEW_W, VIEW_H);
      const w = VIEW_W * s, h = VIEW_H * s;
      ctx.drawImage(this.tmp2, (VIEW_W - w) / 2, (VIEW_H - h) / 2, w, h);
    }
    ctx.restore();
  }

  /** Overlay the rounded lens mask (camera feeds) */
  lensMask(ctx, alpha = 1) {
    if (this.level === 'off') return;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.drawImage(this.lens, 0, 0);
    ctx.restore();
  }

  setLevel(level) {
    this.level = level;
  }

  get grainMult() {
    return this.level === 'full' ? 1 : this.level === 'reduced' ? 0.5 : 0.15;
  }

  noiseFrame(t) {
    return this.noise[Math.floor(t * 30) % this.noise.length];
  }

  /** Fine film grain over the whole frame */
  grain(ctx, t, alpha = 0.07) {
    const a = alpha * this.grainMult;
    if (a <= 0.003) return;
    ctx.save();
    ctx.globalAlpha = a;
    ctx.globalCompositeOperation = 'overlay';
    const n = this.noiseFrame(t);
    const ox = Math.random() * 60, oy = Math.random() * 40;
    ctx.drawImage(n, -ox, -oy, VIEW_W + 80, VIEW_H + 60);
    ctx.restore();
  }

  /** Heavy TV static (always shown, even with effects off: it is gameplay feedback) */
  static(ctx, t, alpha) {
    if (alpha <= 0) return;
    ctx.save();
    ctx.globalAlpha = Math.min(1, alpha);
    const n = this.noiseFrame(t + 0.37);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(n, 0, 0, VIEW_W, VIEW_H);
    ctx.restore();
  }

  scanlines(ctx, alpha = 0.5) {
    if (this.level === 'off') return;
    ctx.save();
    ctx.globalAlpha = alpha * (this.level === 'reduced' ? 0.6 : 1);
    ctx.drawImage(this.scan, 0, 0);
    ctx.restore();
  }

  vignette(ctx, alpha = 0.85) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.drawImage(this.vig, 0, 0);
    ctx.restore();
  }

  /** Slow rolling interference bar typical of cheap CCTV */
  rollingBar(ctx, t, alpha = 0.06) {
    if (this.level !== 'full') return;
    const y = ((t * 90) % (VIEW_H + 200)) - 100;
    const g = ctx.createLinearGradient(0, y - 60, 0, y + 60);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.5, `rgba(220,255,230,${alpha})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, y - 60, VIEW_W, 120);
  }

  /** Horizontal tearing: shifts random strips of what's already drawn. */
  tear(ctx, canvas, strength = 1) {
    if (this.level === 'off') return;
    const strips = 2 + Math.floor(Math.random() * 4 * strength);
    for (let i = 0; i < strips; i++) {
      const y = Math.random() * VIEW_H;
      const h = 4 + Math.random() * 30;
      const dx = (Math.random() - 0.5) * 60 * strength;
      ctx.drawImage(canvas, 0, y, VIEW_W, h, dx, y, VIEW_W, h);
    }
  }
}
