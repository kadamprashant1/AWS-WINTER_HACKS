import { useEffect, useRef } from 'react';

type SurfaceRect = {
  el: Element;
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
};

type Flake = {
  baseX: number;
  x: number;
  y: number;
  prevY: number;
  r: number;
  speed: number;
  amp: number;
  freq: number;
  phase: number;
  alpha: number;
  stick: number;
  crystal: boolean;
  vx: number;
  grace: number;
};

type Landed = {
  el: Element;
  dx: number;
  dy: number;
  r: number;
  alpha: number;
  seed: number;
  vx: number;
  vy: number;
  lastPoke: number;
};

const SURFACE_SELECTOR = [
  '.glass-nav',
  '.glass-panel',
  '.glass-soft',
  '.card-mockup',
  '.card-dark-panel',
  '.card-feature',
  '.card-cream',
  '.card',
  '.card-inset',
  '.glass-inset',
  '.glass-footer',
  '.btn',
  '.pill',
  '.input',
  'button',
  'select',
  'figure',
].join(',');

const MAX_LANDED = 300;
const MAX_PILE = 18;
const PUSH_RADIUS = 58;
const FLAKE_PUSH_RADIUS = 76;

function makeSnowSprite(): HTMLCanvasElement {
  const sprite = document.createElement('canvas');
  sprite.width = 64;
  sprite.height = 64;
  const c = sprite.getContext('2d')!;
  // soft cool shadow so snow reads on the near-white glass cards
  const shadow = c.createRadialGradient(32, 33, 2, 32, 33, 25);
  shadow.addColorStop(0, 'rgba(13, 37, 61, 0.22)');
  shadow.addColorStop(0.7, 'rgba(13, 37, 61, 0.08)');
  shadow.addColorStop(1, 'rgba(13, 37, 61, 0)');
  c.fillStyle = shadow;
  c.beginPath();
  c.arc(32, 33, 25, 0, Math.PI * 2);
  c.fill();

  const body = c.createRadialGradient(27, 25, 2, 32, 32, 22);
  body.addColorStop(0, 'rgba(255, 255, 255, 1)');
  body.addColorStop(0.55, 'rgba(255, 255, 255, 0.96)');
  body.addColorStop(0.86, 'rgba(232, 241, 255, 0.75)');
  body.addColorStop(1, 'rgba(232, 241, 255, 0)');
  c.fillStyle = body;
  c.beginPath();
  c.arc(32, 32, 22, 0, Math.PI * 2);
  c.fill();
  return sprite;
}

function makeCrystalSprite(): HTMLCanvasElement {
  const sprite = document.createElement('canvas');
  sprite.width = 64;
  sprite.height = 64;
  const c = sprite.getContext('2d')!;
  c.translate(32, 32);
  c.lineCap = 'round';
  // soft cool halo so crystals stay readable on light glass
  c.strokeStyle = 'rgba(13, 37, 61, 0.16)';
  c.lineWidth = 7;
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i;
    c.beginPath();
    c.moveTo(0, 0);
    c.lineTo(Math.cos(a) * 23, Math.sin(a) * 23);
    c.stroke();
  }
  c.strokeStyle = 'rgba(255, 255, 255, 0.98)';
  c.lineWidth = 2.6;
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    c.beginPath();
    c.moveTo(0, 0);
    c.lineTo(ca * 24, sa * 24);
    c.stroke();
    for (const k of [0.55, 0.78]) {
      const bx = ca * 24 * k;
      const by = sa * 24 * k;
      const branch = 6 * (1 - k) + 2.2;
      for (const s of [-1, 1]) {
        const ba = a + s * (Math.PI / 4);
        c.beginPath();
        c.moveTo(bx, by);
        c.lineTo(bx + Math.cos(ba) * branch, by + Math.sin(ba) * branch);
        c.stroke();
      }
    }
  }
  return sprite;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export default function Snowfall() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const canvasEl = canvasRef.current;
    if (!canvasEl) return;
    const context = canvasEl.getContext('2d');
    if (!context) return;
    const cvs: HTMLCanvasElement = canvasEl;
    const g: CanvasRenderingContext2D = context;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let raf = 0;
    let last = performance.now();
    let lastRefresh = -1e9;
    let running = true;

    const sprite = makeSnowSprite();
    const crystalSprite = makeCrystalSprite();
    const flakes: Flake[] = [];
    const landed: Landed[] = [];
    const rectCache = new Map<Element, SurfaceRect>();
    let surfaces: SurfaceRect[] = [];

    const pointer = { x: -9999, y: -9999, until: 0, lastT: 0, vx: 0, vy: 0 };

    function resize() {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      cvs.width = Math.round(width * dpr);
      cvs.height = Math.round(height * dpr);
      cvs.style.width = `${width}px`;
      cvs.style.height = `${height}px`;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      lastRefresh = -1e9;
      ensureCount();
    }

    function targetCount(): number {
      return clamp(Math.round((width * height) / 12000), 36, 150);
    }

    function newFlake(seedTop = false): Flake {
      const r = 1 + Math.random() * 2.2 + (Math.random() < 0.08 ? 0.9 : 0);
      return {
        baseX: Math.random() * (width + 80) - 40,
        x: 0,
        y: seedTop ? -10 - Math.random() * height * 0.65 : -10 - Math.random() * 120,
        prevY: -10,
        r,
        speed: 48 + r * 14 + Math.random() * 55,
        amp: 8 + Math.random() * 22,
        freq: 0.35 + Math.random() * 0.8,
        phase: Math.random() * Math.PI * 2,
        alpha: 0.55 + Math.random() * 0.4,
        // Some flakes stick to the first surface they cross, others drift past it
        // and settle lower so snow gathers across the whole page, not just the nav.
        stick: 0.18 + Math.random() * 0.16,
        crystal: r > 1.9 && Math.random() < 0.5,
        vx: 0,
        grace: 0,
      };
    }

    function ensureCount() {
      const want = targetCount();
      while (flakes.length < want) flakes.push(newFlake(true));
      while (flakes.length > want) flakes.pop();
    }

    function refreshSurfaces() {
      rectCache.clear();
      const next: SurfaceRect[] = [];
      const nodes = document.querySelectorAll(SURFACE_SELECTOR);
      nodes.forEach((el) => {
        const rect = el.getBoundingClientRect();
        if (rect.width < 18 || rect.height < 8) return;
        if (rect.bottom < -4 || rect.top > height + 4) return;
        const style = window.getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return;
        const entry: SurfaceRect = {
          el,
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
        };
        rectCache.set(el, entry);
        next.push(entry);
      });
      next.sort((a, b) => a.top - b.top || a.left - b.left);
      surfaces = next;
    }

    function settle(p: Flake, surface: SurfaceRect) {
      if (landed.length >= MAX_LANDED) return;
      let dx = clamp(p.x - surface.left, 7, Math.max(7, surface.width - 7));
      let dy = 0;
      let nearest: Landed | null = null;
      let nearestDist = Infinity;
      for (const l of landed) {
        if (l.el !== surface.el) continue;
        const dist = Math.abs(l.dx - dx);
        if (dist < (p.r + l.r) * 2.3 && dist < nearestDist) {
          nearest = l;
          nearestDist = dist;
        }
      }
      if (nearest) {
        dy = Math.min(MAX_PILE, nearest.dy + nearest.r * 1.35);
        const side = dx >= nearest.dx ? 1 : -1;
        dx = clamp(nearest.dx + side * (p.r * 0.95), 6, Math.max(6, surface.width - 6));
      }
      landed.push({
        el: surface.el,
        dx,
        dy,
        r: p.r,
        alpha: p.alpha,
        seed: Math.random() * Math.PI * 2,
        vx: 0,
        vy: 0,
        lastPoke: 0,
      });
    }

    function pushAt(x: number, y: number, now: number) {
      const pSpeed = Math.hypot(pointer.vx, pointer.vy);
      const swipeAmt = clamp(pSpeed / 480, 0, 1.4);
      const swipeX = pSpeed > 70 ? pointer.vx / pSpeed : 0;
      for (const l of landed) {
        if (!l.el.isConnected) continue;
        if (now - l.lastPoke < 32) continue;
        const rect = rectCache.get(l.el);
        if (!rect) continue;
        const sx = rect.left + l.dx;
        const sy = rect.top - 1 - l.dy * 0.82;
        const dx = sx - x;
        const dy = sy - y;
        const d2 = dx * dx + dy * dy;
        if (d2 > PUSH_RADIUS * PUSH_RADIUS) continue;
        const d = Math.sqrt(d2) || 0.01;
        const fall = 1 - d / PUSH_RADIUS;
        let dirX = dx / d;
        if (Math.abs(dirX) < 0.25) dirX = l.seed < Math.PI ? -0.7 : 0.7;
        const boost = 0.55 + 0.45 * fall;
        // shove sideways with the cursor's swipe, plus some radial scatter, then pop up
        l.vx = clamp(l.vx + (dirX * 90 + swipeX * 270 * swipeAmt) * boost, -680, 680);
        l.vy = clamp(l.vy + 62 + 95 * fall, 0, 300);
        l.dy += 1.2 + 2.2 * fall;
        l.dx += (dirX * (1.5 + 2 * fall) + swipeX * 3.5 * swipeAmt) * 1;
        l.lastPoke = now;
      }
    }

    function onPointerMove(e: PointerEvent) {
      const now = performance.now();
      if (pointer.lastT > 0) {
        const dtP = Math.max(8, now - pointer.lastT);
        const nvx = clamp(((e.clientX - pointer.x) / dtP) * 1000, -1200, 1200);
        const nvy = clamp(((e.clientY - pointer.y) / dtP) * 1000, -1200, 1200);
        pointer.vx = pointer.vx * 0.45 + nvx * 0.55;
        pointer.vy = pointer.vy * 0.45 + nvy * 0.55;
      } else {
        pointer.vx = 0;
        pointer.vy = 0;
      }
      pointer.lastT = now;
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.until = now + 140;
      pushAt(e.clientX, e.clientY, now);
    }

    function onPointerLeave() {
      pointer.until = 0;
    }

    function onScrollOrResize() {
      lastRefresh = -1e9;
    }
    function frame(now: number) {
      if (!running) return;
      const dt = Math.min(0.034, Math.max(0.001, (now - last) / 1000));
      last = now;

      if (now - lastRefresh > 220) {
        refreshSurfaces();
        lastRefresh = now;
      }

      // advance falling snow; land on the first surface top edge crossed
      const pointerActive = now < pointer.until;
      for (let i = 0; i < flakes.length; i++) {
        const p = flakes[i]!;
        p.prevY = p.y;
        p.y += p.speed * dt;
        p.baseX += p.vx * dt;
        p.vx *= Math.exp(-2.1 * dt);
        if (Math.abs(p.vx) < 0.5) p.vx = 0;
        if (p.grace > 0) p.grace = Math.max(0, p.grace - dt);
        const t = now * 0.001;
        p.x = p.baseX + Math.sin(t * p.freq + p.phase) * p.amp;

        // cursor brushes passing flakes aside instead of removing them
        if (pointerActive) {
          const pdX = p.x - pointer.x;
          const pdY = p.y - pointer.y;
          const pd2 = pdX * pdX + pdY * pdY;
          if (pd2 < FLAKE_PUSH_RADIUS * FLAKE_PUSH_RADIUS && pd2 > 0.01) {
            const pd = Math.sqrt(pd2);
            const f = (1 - pd / FLAKE_PUSH_RADIUS) * 420 * dt;
            p.baseX += (pdX / pd) * f;
            p.y += (pdY / pd) * f * 0.45;
          }
        }

        let landedOn: SurfaceRect | null = null;
        if (p.grace <= 0) {
          for (const s of surfaces) {
            if (s.top > p.y + 2) break;
            const hitLine = s.top - p.r * 0.25;
            if (p.prevY > hitLine || p.y < hitLine) continue;
            if (p.x < s.left - 1 || p.x > s.right + 1) continue;
            if (Math.random() > p.stick) continue;
            landedOn = s;
            break;
          }
        }

        if (landedOn) {
          settle(p, landedOn);
          flakes[i] = newFlake(false);
          continue;
        }

        if (p.y - p.r > height + 16 || p.baseX < -140 || p.baseX > width + 140) {
          flakes[i] = newFlake(false);
        }
      }

      // slide pushed snow along top edges; once it passes an edge it falls off
      for (let i = landed.length - 1; i >= 0; i--) {
        const l = landed[i]!;
        if (!l.el.isConnected) continue;
        const rect = rectCache.get(l.el);
        if (!rect) continue;
        if (l.vx !== 0) {
          l.dx += l.vx * dt;
          l.vx *= Math.exp(-4.6 * dt);
          if (Math.abs(l.vx) < 2) l.vx = 0;
        }
        if (l.dy > 0 || l.vy !== 0) {
          l.vy -= 640 * dt;
          l.dy += l.vy * dt;
          if (l.dy <= 0) {
            l.dy = 0;
            l.vy = 0;
          }
        }
        if (l.dy > MAX_PILE + 18) {
          l.dy = MAX_PILE + 18;
          if (l.vy > 0) l.vy = 0;
        }

        // no invisible side walls: snow pushed past either end drops off
        const edgePad = Math.min(22, rect.width * 0.1);
        const spillingOff =
          l.dx <= 1 ||
          l.dx >= rect.width - 1 ||
          (l.dx <= edgePad && l.vx < -30) ||
          (l.dx >= rect.width - edgePad && l.vx > 30);
        if (spillingOff) {
          const sx = rect.left + l.dx;
          const sy = rect.top - 1 - l.dy * 0.82;
          flakes.push({
            baseX: sx,
            x: sx,
            y: sy,
            prevY: sy - 1,
            r: l.r,
            speed: 52 + Math.random() * 38,
            amp: 3 + Math.random() * 5,
            freq: 0.5 + Math.random() * 0.5,
            phase: Math.random() * Math.PI * 2,
            alpha: l.alpha,
            stick: 0.5 + Math.random() * 0.14,
            crystal: l.r > 1.9 && Math.random() < 0.5,
            vx: l.vx,
            grace: 0.28,
          });
          landed.splice(i, 1);
          continue;
        }
      }

      // keep the falling pool bounded when lots of snow gets knocked loose
      const flakeCap = Math.round(targetCount() * 1.7);
      if (flakes.length > flakeCap) {
        flakes.splice(0, flakes.length - flakeCap);
      }

      g.clearRect(0, 0, width, height);

      // settled snow first, a soft fluffy mound sitting on element top edges
      for (const l of landed) {
        const rect = rectCache.get(l.el);
        if (!rect) continue;
        const sx = rect.left + l.dx;
        const sy = rect.top - 1 - l.dy * 0.82;
        if (sy < -40 || sy > height + 40) continue;
        const puff = l.r * 4.6;
        g.globalAlpha = l.alpha * 0.6;
        g.drawImage(sprite, sx - puff / 2, sy - puff / 2 - 0.5, puff, puff);
        const size = l.r * 2.7;
        g.globalAlpha = l.alpha;
        g.drawImage(sprite, sx - size / 2, sy - size / 2, size, size);
      }

      // falling flakes: soft dots and six-point crystals
      for (const p of flakes) {
        if (p.y < -20 || p.y > height + 20) continue;
        g.globalAlpha = p.alpha;
        if (p.crystal) {
          const size = p.r * 5.2;
          g.drawImage(crystalSprite, p.x - size / 2, p.y - size / 2, size, size);
        } else {
          const size = p.r * 2.9;
          g.drawImage(sprite, p.x - size / 2, p.y - size / 2, size, size);
        }
      }
      g.globalAlpha = 1;

      raf = requestAnimationFrame(frame);
    }

    resize();
    refreshSurfaces();
    last = performance.now();
    window.addEventListener('resize', resize);
    window.addEventListener('scroll', onScrollOrResize, { passive: true, capture: true });
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerMove, { passive: true });
    document.documentElement.addEventListener('pointerleave', onPointerLeave);
    window.addEventListener('blur', onPointerLeave);
    raf = requestAnimationFrame(frame);

    return () => {
      running = false;
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerMove);
      document.documentElement.removeEventListener('pointerleave', onPointerLeave);
      window.removeEventListener('blur', onPointerLeave);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-snowfall="true"
      style={{
        position: 'fixed',
        inset: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        zIndex: 60,
      }}
    />
  );
}
