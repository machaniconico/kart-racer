const LINE_COUNT = 32;
const colors = { normal: '#ffffff', boost: '#ffda79', auto: '#64f7ff', slipstream: '#c7eaff' };

/** clamp((speed-30)/14, 0, 1) x (boosting ? 1 : 0.5); hidden under reduced motion. */
export function speedLineOpacity(speed: number, boostTime: number, reducedMotion: boolean): number {
  if (reducedMotion) return 0;
  return Math.min(1, Math.max(0, (speed - 30) / 14)) * (boostTime > 0 ? 1 : 0.5);
}

/** 2D canvas overlay (sibling of the WebGL canvas); adds no WebGL program. Inert when there is no DOM parent. */
export class SpeedLines {
  private readonly overlay: HTMLCanvasElement | null = null;
  private readonly ctx: CanvasRenderingContext2D | null = null;
  private time = 0;
  private drawn = false;

  constructor(canvas: HTMLCanvasElement) {
    const parent = canvas.parentElement;
    if (!parent || typeof document === 'undefined') return;
    const overlay = document.createElement('canvas');
    overlay.setAttribute('aria-hidden', 'true');
    overlay.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;display:block';
    canvas.after(overlay);
    this.overlay = overlay;
    this.ctx = overlay.getContext('2d');
  }

  resize(width: number, height: number): void {
    if (!this.overlay) return;
    this.overlay.width = Math.max(1, Math.round(width));
    this.overlay.height = Math.max(1, Math.round(height));
    this.drawn = false;
  }

  update(opacity: number, mode: keyof typeof colors = 'normal', dt = 1 / 60): void {
    const { overlay, ctx } = this;
    if (!overlay || !ctx) return;
    if (opacity <= 0) {
      if (this.drawn) ctx.clearRect(0, 0, overlay.width, overlay.height);
      this.drawn = false;
      return;
    }
    const w = overlay.width, h = overlay.height;
    ctx.clearRect(0, 0, w, h);
    this.time += dt;
    ctx.save();
    ctx.translate(w / 2, h / 2);
    const radius = Math.hypot(w, h) / 2;
    const shade = ctx.createRadialGradient(0, 0, radius * 0.42, 0, 0, radius);
    shade.addColorStop(0, 'transparent');
    shade.addColorStop(1, '#06122c');
    ctx.globalAlpha = opacity * 0.27;
    ctx.fillStyle = shade;
    ctx.fillRect(-w / 2, -h / 2, w, h);
    ctx.fillStyle = colors[mode];
    for (let i = 0; i < LINE_COUNT; i++) {
      const angle = i * 2.399963;
      const t = (i * 0.75488 + this.time * (1.65 + i % 5 * 0.19)) % 1;
      const x = Math.cos(angle) * w * 0.5, y = Math.sin(angle) * h * 0.5;
      const start = 0.56 + t * 0.63, end = start + 0.17 + i % 4 * 0.065;
      const width = (1.5 + t * 3) / w;
      ctx.globalAlpha = opacity * Math.sin(Math.PI * t) * 0.79;
      ctx.beginPath();
      ctx.moveTo(x * start, y * start);
      ctx.lineTo(x * end - y * width, y * end + x * width);
      ctx.lineTo(x * end + y * width, y * end - x * width);
      ctx.fill();
    }
    ctx.restore();
    this.drawn = true;
  }

  dispose(): void {
    this.overlay?.remove();
  }
}
