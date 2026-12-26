export const CONFETTI_COUNT = 140;
export const CONFETTI_MS = 2400;
const COLORS = ['#d8ff75', '#ffd863', '#ff7a59', '#6ec6ff', '#ffffff'];
const GOLD_COLORS = [...COLORS, '#ecad28', '#fbc74c', '#ffe184', '#ffe8b5', '#fff3d8', '#fff8e9'];
const SHOWER_DELAY = 420;

export interface Particle { x: number; y: number; vx: number; vy: number; size: number; spin: number; angle: number; color: string }

interface FestiveParticle extends Particle {
  delay: number;
  flip: number;
  flipSpeed: number;
  shape: 'ribbon' | 'rect' | 'diamond';
}

/** Burst from the top centre; positions in 0..1 of the canvas, velocities in canvas-widths per second. */
export function createParticles(count: number, random: () => number = Math.random): Particle[] {
  return Array.from({ length: count }, () => ({
    x: 0.5 + (random() - 0.5) * 0.3, y: -0.05, vx: (random() - 0.5) * 0.9, vy: 0.2 + random() * 0.5,
    size: 6 + random() * 6, spin: (random() - 0.5) * 12, angle: random() * Math.PI * 2,
    color: COLORS[Math.floor(random() * COLORS.length)]!,
  }));
}

export function stepParticles(particles: Particle[], dt: number): void {
  for (const p of particles) {
    p.vy += 0.9 * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.angle += p.spin * dt;
  }
}

/** 2D canvas overlay inside `host`; returns a cancel function. Decorative only. */
export function startConfetti(host: HTMLElement, options?: { gold?: boolean }): () => void {
  if (typeof document === 'undefined' || typeof requestAnimationFrame !== 'function') return () => undefined;
  const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  if (motion?.matches) return () => undefined;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) return () => undefined;
  canvas.className = 'confetti-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.width = Math.max(1, host.clientWidth || window.innerWidth);
  canvas.height = Math.max(1, host.clientHeight || window.innerHeight);
  host.append(canvas);
  const palette = options?.gold ? GOLD_COLORS : COLORS;
  const cannonCount = Math.floor(CONFETTI_COUNT / 2);
  const particles = createParticles(CONFETTI_COUNT).map<FestiveParticle>((p, i) => {
    const cannon = i < cannonCount;
    const side = i % 2 === 0 ? 1 : -1;
    const shape = Math.random();
    return {
      ...p,
      x: cannon ? 0.5 - side * (0.42 + Math.random() * 0.05) : p.x,
      y: cannon ? 0.92 + Math.random() * 0.08 : p.y,
      vx: cannon ? side * (0.17 + Math.random() * 0.32) : p.vx * 0.65,
      vy: cannon ? -1.11 - Math.random() * 0.35 : p.vy * 0.55,
      delay: cannon ? 0 : SHOWER_DELAY + Math.random() * 330,
      flip: Math.random() * Math.PI * 2,
      flipSpeed: 4 + Math.random() * 7,
      shape: shape < 0.33 ? 'ribbon' : shape < 0.66 ? 'rect' : 'diamond',
      color: palette[Math.floor(Math.random() * palette.length)]!,
    };
  });
  let start = -1, last = 0, frame = 0, done = false;
  const onMotionChange = (event: MediaQueryListEvent): void => { if (event.matches) finish(); };
  const finish = (): void => {
    if (done) return;
    done = true;
    cancelAnimationFrame(frame);
    motion?.removeEventListener?.('change', onMotionChange);
    canvas.remove();
  };
  const tick = (now: number): void => {
    if (done) return;
    if (start < 0) { start = now; last = now; }
    const elapsed = now - start;
    if (elapsed >= CONFETTI_MS) return finish();
    const lastElapsed = last - start;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.globalAlpha = Math.min(1, (CONFETTI_MS - elapsed) / 600);
    for (const p of particles) {
      if (elapsed < p.delay) continue;
      const dt = Math.min(0.05, (elapsed - Math.max(lastElapsed, p.delay)) / 1000);
      p.vy += 0.9 * dt;
      p.flip += p.flipSpeed * dt;
      p.x += (p.vx + Math.sin(p.flip) * 0.07) * dt;
      p.y += p.vy * dt;
      p.angle += p.spin * dt;
      if (p.x < -0.04 || p.x > 1.04 || p.y < -0.05 || p.y > 1.05) continue;
      context.save();
      context.translate(p.x * canvas.width, p.y * canvas.height);
      context.rotate(p.angle + (p.shape === 'diamond' ? Math.PI / 4 : 0));
      context.scale(Math.cos(p.flip), 1);
      context.fillStyle = p.color;
      const height = p.size * (p.shape === 'ribbon' ? 1.7 : 0.56);
      const width = p.shape === 'diamond' ? height : p.size;
      context.fillRect(-width / 2, -height / 2, width, height);
      context.restore();
    }
    last = now;
    frame = requestAnimationFrame(tick);
  };
  motion?.addEventListener?.('change', onMotionChange);
  frame = requestAnimationFrame(tick);
  return finish;
}
