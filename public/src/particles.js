// 花びら canvas 粒子システム（SPEC §4.3）
//
// 鐘の中心から花びらを生成し、下方向へゆらぎながら落下させる。
// 粒子0になったら requestAnimationFrame ループを停止する。
// prefers-reduced-motion 時は spawn しても何も生成しない。

const PALETTE = ['#d4af37', '#f5f2ea', '#e8b4b8']; // 金・白・薄紅
const MIN_PETALS = 8;
const MAX_PETALS = 15;
const MIN_LIFE_MS = 3000;
const MAX_LIFE_MS = 5000;
const GRAVITY = 30; // px/s^2
// 同時生存粒子の上限。108連打で花びらが画面を覆い完走カードを隠すのを防ぐ
const MAX_PARTICLES = 260;

/**
 * @param {HTMLCanvasElement} canvas
 * @param {{ reducedMotion?: boolean }} options
 * @returns {{ spawn: (x: number, y: number) => void }}
 */
export function createPetalField(canvas, { reducedMotion = false } = {}) {
  const ctx = canvas.getContext('2d');
  let particles = [];
  let rafId = null;
  let lastTime = 0;
  let dpr = 1;

  function resize() {
    dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(window.innerWidth * dpr);
    canvas.height = Math.round(window.innerHeight * dpr);
  }

  function spawn(x, y) {
    if (reducedMotion) return;
    const room = MAX_PARTICLES - particles.length;
    if (room <= 0) return;
    const count = Math.min(
      MIN_PETALS + Math.floor(Math.random() * (MAX_PETALS - MIN_PETALS + 1)),
      room,
    );
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 40 + Math.random() * 80;
      particles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 60, // 上方向への偏向
        rotation: Math.random() * Math.PI * 2,
        rotationSpeed: (Math.random() - 0.5) * 4,
        size: 4 + Math.random() * 5,
        color: PALETTE[Math.floor(Math.random() * PALETTE.length)],
        life: 0,
        maxLife: MIN_LIFE_MS + Math.random() * (MAX_LIFE_MS - MIN_LIFE_MS),
        wobblePhase: Math.random() * Math.PI * 2,
        wobbleSpeed: 2 + Math.random() * 3,
      });
    }
    start();
  }

  function step(time) {
    const dt = Math.min((time - lastTime) / 1000, 0.05);
    lastTime = time;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.scale(dpr, dpr);

    const next = [];
    for (const p of particles) {
      p.life += dt * 1000;
      if (p.life >= p.maxLife) continue;

      p.vy += GRAVITY * dt;
      const wobble =
        Math.sin(p.wobblePhase + (p.life / 1000) * p.wobbleSpeed) * 20;
      p.x += (p.vx + wobble) * dt;
      p.y += p.vy * dt;
      p.rotation += p.rotationSpeed * dt;

      const alpha = 1 - p.life / p.maxLife;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rotation);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.ellipse(0, 0, p.size, p.size * 0.6, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      next.push(p);
    }
    particles = next;
    ctx.restore();

    if (particles.length > 0) {
      rafId = requestAnimationFrame(step);
    } else {
      rafId = null;
    }
  }

  function start() {
    if (rafId === null && particles.length > 0) {
      lastTime = performance.now();
      rafId = requestAnimationFrame(step);
    }
  }

  resize();
  window.addEventListener('resize', resize);

  return { spawn };
}