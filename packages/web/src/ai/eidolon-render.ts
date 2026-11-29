// Eidolon'un çizimi: Nularche madalyonundan doğan, ışıktan bir kâhin maskesi. Logodaki madalyon yüzün etrafında
// hâle olur; iki yarısı logodaki gibi serin ve sıcak tonlardadır, perçinleri hâlenin üzerinde dönen ışık noktalarıdır.
// Alında "sıfır noktası" (Null) halkası durur. Hepsi tuvalde, çizgi ve ışıma ile çizilir; dış görsel kullanılmaz.
// Durumlar: boşta nefes alır, dinlerken hâle sesle dalgalanır, düşünürken gözler yana kayar ve hâle döner,
// konuşurken ağız sesin şiddetiyle açılır; bağlantı yoksa soluk ve renksizdir.

export type EidolonState = "idle" | "listening" | "thinking" | "speaking" | "offline";

export interface EidolonLook {
  /** Ana renk (#rrggbb): maskenin ve hâlenin serin yarısı. */
  color: string;
  /** Hareketi azalt: titreşim, parçacık ve döngü yok; tek kare çizilir. */
  still?: boolean;
}

interface Rgb {
  r: number;
  g: number;
  b: number;
}

function hexRgb(hex: string): Rgb {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  const n = parseInt(m ? m[1] : "4fd1c5", 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

const rgba = (c: Rgb, a: number) => `rgba(${c.r},${c.g},${c.b},${Math.max(0, Math.min(1, a))})`;
const mix = (a: Rgb, b: Rgb, t: number): Rgb => ({ r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t });
/** Logonun bronz yarısı. */
const BRONZE: Rgb = { r: 214, g: 158, b: 92 };
const GREY: Rgb = { r: 150, g: 160, b: 170 };

/** Kırpışma: her ~4,5 saniyede bir, kısa ve yumuşak. */
function blink(t: number): number {
  const phase = (t % 4.6) / 4.6;
  const d = Math.abs(phase - 0.97);
  return d < 0.02 ? d / 0.02 : 1;
}

/**
 * Bir kare çizer. `size`: CSS pikseli (tuval cihaz pikseline göre ölçeklenmiş olmalı); `t`: saniye; `level`: 0–1 ses
 * şiddeti (dinlerken mikrofonun, konuşurken asistanın).
 */
export function drawEidolon(ctx: CanvasRenderingContext2D, size: number, t: number, state: EidolonState, level: number, look: EidolonLook): void {
  const still = !!look.still;
  const time = still ? 0 : t;
  const base = hexRgb(look.color);
  const offline = state === "offline";
  const cool = offline ? GREY : base;
  const warm = offline ? GREY : mix(BRONZE, base, 0.15);
  const c = size / 2;
  const R = size * 0.46;
  const breath = still ? 0.5 : 0.5 + 0.5 * Math.sin(time * 1.3);
  const lv = Math.max(0, Math.min(1, level));
  const glow = (offline ? 0.35 : 0.75) + breath * 0.15 + (state === "speaking" || state === "listening" ? lv * 0.35 : 0);

  ctx.clearRect(0, 0, size, size);
  ctx.save();
  // Koyu cam disk: hologram açık temada da parlak görünsün.
  const glass = ctx.createRadialGradient(c, c * 0.85, R * 0.1, c, c, R * 1.02);
  glass.addColorStop(0, "rgba(14,22,30,0.92)");
  glass.addColorStop(1, "rgba(6,10,15,0.96)");
  ctx.fillStyle = glass;
  ctx.beginPath();
  ctx.arc(c, c, R * 1.0, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalCompositeOperation = "lighter";
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // Arka ışıma
  const aura = ctx.createRadialGradient(c, c, R * 0.2, c, c, R * 1.05);
  aura.addColorStop(0, rgba(cool, 0.16 * glow));
  aura.addColorStop(0.7, rgba(cool, 0.06 * glow));
  aura.addColorStop(1, rgba(cool, 0));
  ctx.fillStyle = aura;
  ctx.beginPath();
  ctx.arc(c, c, R * 1.05, 0, Math.PI * 2);
  ctx.fill();

  // Hâle: madalyonun iki yarısı (sol serin, sağ sıcak); dinlerken sesle dalgalanır, düşünürken döner.
  const wobble = state === "listening" ? lv * size * 0.014 : 0;
  const spin = state === "thinking" ? time * 2.2 : time * 0.15;
  ctx.lineWidth = Math.max(1, size * 0.022);
  for (const [from, to, col] of [
    [Math.PI / 2, (Math.PI * 3) / 2, cool],
    [-Math.PI / 2, Math.PI / 2, warm],
  ] as [number, number, Rgb][]) {
    ctx.strokeStyle = rgba(col, 0.75 * glow);
    ctx.shadowColor = rgba(col, 0.9);
    ctx.shadowBlur = size * 0.06;
    ctx.beginPath();
    for (let i = 0; i <= 48; i++) {
      const a = from + ((to - from) * i) / 48;
      const r = R + Math.sin(a * 6 + time * 7) * wobble;
      const x = c + Math.cos(a) * r;
      const y = c + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  // İç kesikli halka (logodaki noktalı halka); düşünürken hızla döner.
  ctx.shadowBlur = 0;
  ctx.lineWidth = Math.max(0.6, size * 0.01);
  ctx.setLineDash([size * 0.02, size * 0.035]);
  ctx.lineDashOffset = -spin * size * 0.05;
  ctx.strokeStyle = rgba(mix(cool, warm, 0.5), 0.45 * glow);
  ctx.beginPath();
  ctx.arc(c, c, R * 0.86, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
  // Perçinler: hâlenin üzerinde dönen ışık noktaları.
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + spin * 0.3;
    const x = c + Math.cos(a) * R;
    const y = c + Math.sin(a) * R;
    const col = Math.cos(a) < 0 ? cool : warm;
    ctx.fillStyle = rgba(col, 0.9 * glow);
    ctx.beginPath();
    ctx.arc(x, y, Math.max(0.8, size * 0.018), 0, Math.PI * 2);
    ctx.fill();
  }

  // Maske: kâhin yüzü. Düşünürken bakış yana kayar, dinlerken gözler biraz açılır.
  const gaze = state === "thinking" ? Math.sin(time * 1.1) * size * 0.03 : 0;
  const s = size / 100; // tasarım ölçeği (100 birimlik yüz)
  const mx = (x: number) => c + (x - 50) * s;
  const my = (y: number) => c + (y - 52) * s;
  const line = (col: Rgb, alpha: number, width: number) => {
    ctx.strokeStyle = rgba(col, alpha * glow);
    ctx.lineWidth = Math.max(0.7, width * s);
    ctx.shadowColor = rgba(col, 0.85);
    ctx.shadowBlur = size * 0.04;
  };

  // Yüz hattı: alnından çenesine bir kalkan; sol yarı serin, sağ yarı sıcak.
  line(cool, 0.55, 1.6);
  ctx.beginPath();
  ctx.moveTo(mx(50), my(16));
  ctx.bezierCurveTo(mx(30), my(17), mx(24), my(36), mx(26), my(54));
  ctx.bezierCurveTo(mx(28), my(72), mx(40), my(84), mx(50), my(88));
  ctx.stroke();
  line(warm, 0.55, 1.6);
  ctx.beginPath();
  ctx.moveTo(mx(50), my(16));
  ctx.bezierCurveTo(mx(70), my(17), mx(76), my(36), mx(74), my(54));
  ctx.bezierCurveTo(mx(72), my(72), mx(60), my(84), mx(50), my(88));
  ctx.stroke();

  // Kaş kemeri (taç gibi kıvrılan iki yay).
  line(mix(cool, warm, 0.35), 0.8, 1.8);
  ctx.beginPath();
  ctx.moveTo(mx(31), my(42));
  ctx.quadraticCurveTo(mx(40), my(33), mx(48), my(40));
  ctx.moveTo(mx(52), my(40));
  ctx.quadraticCurveTo(mx(60), my(33), mx(69), my(42));
  ctx.stroke();

  // Alında sıfır noktası (Null).
  const zero = 0.7 + 0.3 * (still ? 1 : Math.sin(time * 2.4));
  line(mix(cool, warm, 0.5), zero, 1.4);
  ctx.beginPath();
  ctx.ellipse(mx(50), my(27), 3.2 * s, 4 * s, 0, 0, Math.PI * 2);
  ctx.stroke();

  // Gözler: badem biçimli, içi ışıklı; kırpışır.
  const open = (state === "listening" ? 1.15 : state === "offline" ? 0.35 : 1) * (still ? 1 : blink(time));
  for (const [ex, col] of [
    [40, cool],
    [60, warm],
  ] as [number, Rgb][]) {
    const x = mx(ex) + gaze;
    const y = my(47);
    const w = 7.5 * s;
    const h = Math.max(0.4, 3.4 * s * open);
    line(col, 0.9, 1.3);
    ctx.beginPath();
    ctx.moveTo(x - w, y);
    ctx.quadraticCurveTo(x, y - h * 1.6, x + w, y);
    ctx.quadraticCurveTo(x, y + h * 1.6, x - w, y);
    ctx.stroke();
    if (open > 0.3) {
      const pupil = ctx.createRadialGradient(x, y, 0, x, y, 3.2 * s);
      pupil.addColorStop(0, rgba({ r: 255, g: 255, b: 255 }, 0.9 * glow));
      pupil.addColorStop(0.5, rgba(col, 0.8 * glow));
      pupil.addColorStop(1, rgba(col, 0));
      ctx.fillStyle = pupil;
      ctx.shadowBlur = 0;
      ctx.beginPath();
      ctx.arc(x, y, 3.2 * s, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Burun çizgisi.
  line(mix(cool, warm, 0.5), 0.5, 1.1);
  ctx.beginPath();
  ctx.moveTo(mx(50), my(45));
  ctx.lineTo(mx(50), my(61));
  ctx.quadraticCurveTo(mx(50), my(64), mx(47), my(64));
  ctx.stroke();

  // Ağız: konuşurken sesin şiddetiyle açılan ince bir mercek.
  const mouth = state === "speaking" ? 0.6 + lv * 5.5 : state === "listening" ? 0.4 : 0.25;
  line(mix(cool, warm, 0.5), 0.85, 1.4);
  ctx.beginPath();
  ctx.moveTo(mx(42), my(72));
  ctx.quadraticCurveTo(mx(50), my(72 - mouth), mx(58), my(72));
  ctx.quadraticCurveTo(mx(50), my(72 + mouth * 1.4), mx(42), my(72));
  ctx.stroke();

  // Yanaklardaki süs çizgileri: N ve A harflerinin kırık hatları, belli belirsiz.
  line(cool, 0.3, 1);
  ctx.beginPath();
  ctx.moveTo(mx(30), my(66));
  ctx.lineTo(mx(30), my(57));
  ctx.lineTo(mx(35), my(66));
  ctx.lineTo(mx(35), my(57));
  ctx.stroke();
  line(warm, 0.3, 1);
  ctx.beginPath();
  ctx.moveTo(mx(65), my(66));
  ctx.lineTo(mx(67.5), my(57));
  ctx.lineTo(mx(70), my(66));
  ctx.moveTo(mx(66), my(63));
  ctx.lineTo(mx(69), my(63));
  ctx.stroke();

  // Hologram: yukarı süzülen parçacıklar ve tarama çizgileri.
  ctx.shadowBlur = 0;
  if (!still && !offline) {
    for (let i = 0; i < 10; i++) {
      const seed = i * 97.13;
      const p = (time * (0.12 + (i % 3) * 0.04) + (seed % 1)) % 1;
      const x = c + Math.sin(seed + time * 0.7) * R * 0.75;
      const y = c + R * 0.9 - p * R * 1.8;
      ctx.fillStyle = rgba(i % 2 ? cool : warm, 0.5 * (1 - p) * glow);
      ctx.beginPath();
      ctx.arc(x, y, Math.max(0.5, size * 0.008), 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = "rgba(0,0,0,0.18)";
  const step = Math.max(2, size / 40);
  const scroll = still ? 0 : (time * size * 0.08) % step;
  for (let y = scroll; y < size; y += step) ctx.fillRect(0, y, size, Math.max(0.6, step * 0.35));
  ctx.restore();
}
