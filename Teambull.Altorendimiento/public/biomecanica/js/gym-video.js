// Video para compartir: el video de la serie con los datos dibujados adentro.
// Capas que se prenden y apagan: datos del alumno y logo, número de repetición y velocidad en el momento,
// recorrido de la barra coloreado por velocidad, articulaciones con los ángulos (y el ángulo en el punto
// más bajo de cada repetición), pérdida de velocidad con el aviso de corte y cámara lenta en la mejor
// repetición. Se arma cuadro por cuadro (WebCodecs) y sale un MP4 listo para WhatsApp o Instagram.
// Se abre desde Gym (con la serie recién medida) o desde la ficha (con el recorrido guardado).
import { EXERCISES, barScale, barPath, analyzeBar, corteSerie } from './gym.js';
import { encodeClip, seekVideo, canExportClip } from './clip.js';
import { readFrameTimes, getLandmarker } from './pose.js';

const BASE = new URL('../', import.meta.url);
const MAX_LADO = 1280, MAX_SEG = 40;
const CAPAS = [
  { id: 'datos', label: 'Nombre, ejercicio, kilos, fecha y logo' },
  { id: 'reps', label: 'Repetición y velocidad en el momento' },
  { id: 'barra', label: 'Recorrido de la barra (verde rápido, rojo lento)' },
  { id: 'artic', label: 'Articulaciones y ángulos (en el punto más bajo)' },
  { id: 'perdida', label: 'Pérdida de velocidad y aviso de corte' },
  { id: 'lenta', label: 'Cámara lenta en la mejor repetición' },
];
const CLAVE = 'tb-gv-capas';
const VERDE = '#22C55E', AMARILLO = '#FACC15', ROJO = '#EF4444', NARANJA = '#FF6B35';
const FUENTE = "'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif";
const f = (v, d = 2) => (Number.isFinite(v) ? v.toLocaleString('es-AR', { minimumFractionDigits: d, maximumFractionDigits: d }) : '–');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// ---------- recorrido guardado (para volver a armar el video desde la ficha) ----------
// Solo el tramo de la serie (más un segundo a cada lado), en píxeles del video con un decimal.
export function pathParaGuardar(pts, rango) {
  if (!pts || pts.length < 10) return null;
  const a = rango?.a != null ? rango.a - 1 : -Infinity, b = rango?.b != null ? rango.b + 1 : Infinity;
  const p = pts.filter(q => q.t >= a && q.t <= b);
  if (p.length < 10) return null;
  const r1 = (v) => Math.round(v * 10) / 10;
  return { t: p.map(q => Math.round(q.t * 1000)), x: p.map(q => r1(q.x)), y: p.map(q => r1(q.y)) };
}
export const pathDeGuardado = (d) => (d?.t?.length ? d.t.map((t, i) => ({ t: t / 1000, x: d.x[i], y: d.y[i] })) : null);

// Qué articulaciones se miran en cada ejercicio (lado más visible): [hombro/cadera, vértice, extremo].
const ARTIC = { codo: [[11, 13, 15], [12, 14, 16]], rodilla: [[23, 25, 27], [24, 26, 28]], cadera: [[11, 23, 25], [12, 24, 26]] };
function articDe(ex) {
  if (/bench|ohp|push_press|row|pullup/.test(ex)) return ['codo'];
  if (/squat|lunge|leg_press/.test(ex)) return ['rodilla', 'cadera'];
  return ['cadera', 'rodilla'];
}
// ángulo mínimo creíble de cada articulación (menos que eso es una pose mal leída)
const POSIBLE = { codo: 40, rodilla: 25, cadera: 25 };
const HUESOS = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]];

// ---------- datos de la serie para dibujar ----------
function prepararSerie({ pts, scale, rango, exercise, corte }) {
  const sc = scale?.mpp ? scale : barScale(scale.p1, scale.p2, scale.D);
  const win = rango && (rango.a != null || rango.b != null) ? [rango.a, rango.b] : null;
  let usar = pts;
  if (win) { const lo = (win[0] ?? -Infinity) - 0.3, hi = (win[1] ?? Infinity) + 0.3; usar = pts.filter(q => q.t >= lo && q.t <= hi); }
  const res = analyzeBar(barPath(usar, sc), sc, win ? { win } : {});
  if (res.error) throw new Error(res.error);
  const c = res.curve;
  const vEn = (t) => { // velocidad vertical (m/s) en el instante t, de la curva ajustada
    if (t <= c.t[0]) return c.v[0]; const n = c.t.length; if (t >= c.t[n - 1]) return c.v[n - 1];
    let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (c.t[m] <= t) lo = m; else hi = m; }
    const w = (t - c.t[lo]) / (c.t[hi] - c.t[lo] || 1), a = c.v[lo], b = c.v[hi];
    return Number.isFinite(a) && Number.isFinite(b) ? a + w * (b - a) : Number.isFinite(a) ? a : b;
  };
  const reps = res.reps.map(r => ({ ...r, tb: c.t[r.from] }));
  const vmax = Math.max(...reps.map(r => r.pv).filter(Number.isFinite), 0.3);
  // en qué repetición salta el aviso de corte (la primera que lo pasa)
  let corteEn = null;
  for (let k = 2; k <= reps.length && corte !== 'no'; k++) {
    const c2 = corteSerie(reps.slice(0, k), corte || 'def');
    if (c2?.stop) { corteEn = { n: k, t: reps[k - 1].t1, txt: c2.corto }; break; }
  }
  return { res, reps, best: res.best, vEn, vmax, corteEn, pts: usar, sc, artic: articDe(exercise || ''), bajoBarra: /bench|ohp|push_press/.test(exercise || ''), discoR: sc.px / 2 };
}

// nivel de una repetición según cuánto bajó respecto de la mejor
const nivel = (mv, best) => { const p = best > 0 ? 100 * (best - mv) / best : 0; return p < 10 ? VERDE : p < 20 ? AMARILLO : ROJO; };
// color de un tramo de subida según la velocidad: rojo (lento) → amarillo → verde (rápido)
const colorVel = (v, vmax) => `hsl(${Math.round(120 * Math.max(0, Math.min(1, v / vmax)))} 90% 52%)`;

// ---------- modelo de pose (modo imagen: cada cuadro por separado) ----------
let _modelo = null;
function modelo(sample) {
  if (!_modelo) {
    _modelo = getLandmarker('full', BASE, sample, ':video').then(async (lm) => { await lm.setOptions({ runningMode: 'IMAGE', numPoses: 3 }).catch(() => lm.setOptions({ runningMode: 'IMAGE' })); return lm; });
    _modelo.catch(() => { _modelo = null; });
  }
  return _modelo;
}
// El que levanta es el que tiene las manos en la barra: se busca la pose (en todo el cuadro y en recortes
// alrededor de la barra, por si hay un ayudante adelante) cuyas muñecas quedan más cerca del disco.
// Si ninguna tiene las manos en la barra, no se dibuja nada (mejor nada que el esqueleto de otro).
// prev: la pose del cuadro anterior, para buscar primero ahí. Devuelve puntos en píxeles [x, y, visibilidad].
function detectarEn(lm, video, lienzo, x0, y0, lado) {
  const W = video.videoWidth, H = video.videoHeight, S = 512;
  const full = lado == null, sw = full ? W : lado, sh = full ? H : lado, k = S / Math.max(sw, sh);
  lienzo.width = Math.round(sw * k); lienzo.height = Math.round(sh * k);
  const ctx = lienzo.getContext('2d');
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, lienzo.width, lienzo.height);
  ctx.drawImage(video, -(full ? 0 : x0) * k, -(full ? 0 : y0) * k, W * k, H * k);
  let cands = [];
  try { lm.detect(lienzo, (r) => { cands = r.landmarks || []; }); } catch { return []; }
  return cands.map(p => p.map(o => [(full ? 0 : x0) + o.x * sw, (full ? 0 : y0) + o.y * sh, o.visibility ?? 1]));
}
function poseCuadro(lm, video, lienzo, barra, prev, ref, bajoBarra, buscarTodo = true) {
  if (!barra) return null;
  const m = Math.min(video.videoWidth, video.videoHeight);
  const nota = (q) => { // distancia de la muñeca más cercana a la barra (en unidades del disco)
    const ws = [15, 16].filter(j => q[j][2] > 0.3).map(j => Math.hypot(q[j][0] - barra.x, q[j][1] - barra.y));
    if (!ws.length) return Infinity;
    // una persona entera y bien vista: los puntos del cuerpo se ven y ocupan mucho más que un disco
    const cuerpo = [11, 12, 13, 14, 15, 16, 23, 24].map(j => q[j]);
    if (cuerpo.reduce((s, o) => s + o[2], 0) / cuerpo.length < 0.5) return Infinity;
    const xs = cuerpo.map(o => o[0]), ys = cuerpo.map(o => o[1]);
    if (Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) < 1.6 * ref) return Infinity;
    // en los press el que levanta tiene los hombros debajo de la barra (o a su altura); un ayudante parado, no
    if (bajoBarra && (q[11][1] + q[12][1]) / 2 < barra.y - 0.15 * ref) return Infinity;
    return Math.min(...ws) / ref;
  };
  const elegir = (cands) => { let best = null, bd = Infinity; for (const q of cands) { const d = nota(q); if (d < bd) { bd = d; best = q; } } return bd < 3 ? best : null; };
  if (prev) { // primero alrededor de donde estaba
    const xs = prev.map(q => q[0]), ys = prev.map(q => q[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const lado = Math.max(0.35 * m, 1.5 * Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)));
    const p = elegir(detectarEn(lm, video, lienzo, cx - lado / 2, cy - lado / 2, lado));
    if (p) return p;
  }
  let p = elegir(detectarEn(lm, video, lienzo));
  if (p || !buscarTodo) return p;
  for (const f of [0.7, 1.0, 0.45]) {
    const lado = f * m;
    for (const [dx, dy] of [[0, 0.25], [0.3, 0.3], [-0.3, 0.3], [0.5, 0.55], [-0.5, 0.55]]) {
      p = elegir(detectarEn(lm, video, lienzo, barra.x - lado / 2 + dx * lado, barra.y - lado / 2 + dy * lado, lado));
      if (p) return p;
    }
  }
  return null;
}
function angulo(p, [a, b, c]) {
  const A = p[a], B = p[b], C = p[c];
  const v1 = [A[0] - B[0], A[1] - B[1]], v2 = [C[0] - B[0], C[1] - B[1]];
  const d = Math.hypot(...v1) * Math.hypot(...v2);
  return d > 0 ? Math.acos(Math.max(-1, Math.min(1, (v1[0] * v2[0] + v1[1] * v2[1]) / d))) * 180 / Math.PI : NaN;
}
// para cada articulación, el lado que mejor se ve
function angulosDe(p, artic) {
  const out = [];
  for (const nom of artic) {
    const lados = ARTIC[nom].map(tri => ({ tri, vis: tri.reduce((s, j) => s + p[j][2], 0) }));
    const l = lados[0].vis >= lados[1].vis ? lados[0] : lados[1];
    if (l.vis / 3 < 0.45) continue;
    const deg = angulo(p, l.tri);
    if (!(deg >= POSIBLE[nom])) continue; // un ángulo imposible es una pose mal leída: mejor no mostrarlo
    out.push({ nom, tri: l.tri, deg });
  }
  return out;
}

// ---------- dibujo de un cuadro ----------
function redondeado(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h); }

function pintar(ctx, W, H, video, t, st, extra) {
  const { capas, serie, info, logo } = st;
  const k = W / video.videoWidth, u = Math.min(W, H) / 100 * (H > W * 1.2 ? 1.25 : 1); // en vertical, letras un poco más grandes
  const X = (x) => x * k, Y = (y) => y * k;
  ctx.drawImage(video, 0, 0, W, H);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const reps = serie.reps, best = serie.best.mv;
  const hechas = reps.filter(r => r.t1 <= t + 1e-6);
  const enCurso = reps.find(r => t >= r.t0 && t < r.t1);

  // articulaciones (abajo de todo, para que la barra quede encima)
  if (capas.artic && extra.pose) {
    const p = extra.pose;
    ctx.lineWidth = Math.max(2, 0.55 * u); ctx.strokeStyle = 'rgba(255,255,255,0.8)';
    for (const [a, b] of HUESOS) {
      if (p[a][2] < 0.4 || p[b][2] < 0.4) continue;
      ctx.beginPath(); ctx.moveTo(X(p[a][0]), Y(p[a][1])); ctx.lineTo(X(p[b][0]), Y(p[b][1])); ctx.stroke();
    }
    for (const j of [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) {
      if (p[j][2] < 0.4) continue;
      ctx.beginPath(); ctx.arc(X(p[j][0]), Y(p[j][1]), Math.max(3, 0.8 * u), 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
    }
    for (const a of angulosDe(p, serie.artic)) {
      if (!Number.isFinite(a.deg)) continue;
      const [ia, ib, ic] = a.tri, B = [X(p[ib][0]), Y(p[ib][1])];
      const a1 = Math.atan2(Y(p[ia][1]) - B[1], X(p[ia][0]) - B[0]), a2 = Math.atan2(Y(p[ic][1]) - B[1], X(p[ic][0]) - B[0]);
      let d = a2 - a1; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
      ctx.beginPath(); ctx.moveTo(B[0], B[1]); ctx.arc(B[0], B[1], 5 * u, a1, a1 + d, d < 0); ctx.closePath();
      ctx.fillStyle = 'rgba(56,217,255,0.28)'; ctx.fill(); ctx.strokeStyle = '#38D9FF'; ctx.lineWidth = Math.max(2, 0.4 * u); ctx.stroke();
      const txt = `${Math.round(a.deg)}°`, mid = a1 + d / 2;
      ctx.font = `800 ${3.6 * u}px ${FUENTE}`;
      const tw = ctx.measureText(txt).width, tx = B[0] + Math.cos(mid) * 8.5 * u - tw / 2, ty = B[1] + Math.sin(mid) * 8.5 * u;
      redondeado(ctx, tx - 1.2 * u, ty - 2.9 * u, tw + 2.4 * u, 4.4 * u, 1.2 * u); ctx.fillStyle = 'rgba(0,0,0,0.65)'; ctx.fill();
      ctx.fillStyle = '#38D9FF'; ctx.textBaseline = 'middle'; ctx.fillText(txt, tx, ty - 0.7 * u); ctx.textBaseline = 'alphabetic';
    }
  }

  // recorrido de la barra: las subidas con color según la velocidad, las bajadas en blanco;
  // lo de las repeticiones anteriores queda tenue
  if (capas.barra) {
    const P = serie.pts, desde = (hechas.length ? hechas[hechas.length - 1].t1 : -Infinity) - 0.05;
    const inicio = reps[0].t0 - 0.6;
    ctx.lineWidth = Math.max(3, 0.9 * u);
    for (let i = 1; i < P.length && P[i].t <= t + 1e-6; i++) {
      if (P[i].t < inicio) continue;
      const v = serie.vEn(P[i].t), viejo = P[i].t < desde;
      ctx.globalAlpha = viejo ? 0.28 : 1;
      ctx.strokeStyle = v > 0.05 ? colorVel(v, serie.vmax) : 'rgba(255,255,255,0.75)';
      ctx.beginPath(); ctx.moveTo(X(P[i - 1].x), Y(P[i - 1].y)); ctx.lineTo(X(P[i].x), Y(P[i].y)); ctx.stroke();
    }
    ctx.globalAlpha = 1;
    const cur = puntoEn(P, t);
    if (cur) {
      ctx.lineWidth = Math.max(2, 0.5 * u); ctx.strokeStyle = NARANJA;
      ctx.beginPath(); ctx.arc(X(cur.x), Y(cur.y), Math.max(6, serie.discoR * k), 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.arc(X(cur.x), Y(cur.y), Math.max(3, 0.7 * u), 0, Math.PI * 2); ctx.fillStyle = NARANJA; ctx.fill();
    }
  }

  // arriba: logo, nombre, ejercicio, kilos y fecha
  if (capas.datos) {
    const g = ctx.createLinearGradient(0, 0, 0, 16 * u);
    g.addColorStop(0, 'rgba(0,0,0,0.72)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, 16 * u);
    const L = 9 * u, m = 3 * u;
    if (logo) { ctx.save(); redondeado(ctx, m, m, L, L, 2 * u); ctx.fillStyle = '#000'; ctx.fill(); ctx.clip(); ctx.drawImage(logo, m, m, L, L); ctx.restore(); }
    const tx = m + (logo ? L + 2.4 * u : 0);
    ctx.fillStyle = '#fff'; ctx.font = `800 ${4.4 * u}px ${FUENTE}`; ctx.fillText(recortar(ctx, info.nombre || 'Team Bull', W - tx - m), tx, m + 4.2 * u);
    ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.font = `600 ${3.4 * u}px ${FUENTE}`;
    ctx.fillText(recortar(ctx, [info.ejercicio, info.kg, info.fecha].filter(Boolean).join(' · '), W - tx - m), tx, m + 8.4 * u);
  }

  // abajo a la izquierda: la repetición y su velocidad (en vivo mientras sube, fija al terminar)
  if (capas.reps && (enCurso || hechas.length)) {
    const ult = hechas[hechas.length - 1];
    const vivo = enCurso && (!ult || enCurso.n > ult.n);
    const r = vivo ? enCurso : ult;
    const v = vivo ? Math.max(0, serie.vEn(t)) : r.mv;
    const col = vivo ? '#fff' : nivel(r.mv, best);
    const edad = vivo ? 1 : (t - r.t1);
    const pop = vivo ? 1 : 1 + 0.18 * Math.max(0, 1 - edad / 0.25);
    const bw = 35 * u, bh = (capas.artic && !vivo && extra.abajo?.[r.n]?.length ? 25 : 20) * u, bx = 3 * u, by = H - bh - 3 * u;
    ctx.save(); ctx.translate(bx, by + bh); ctx.scale(pop, pop); ctx.translate(-bx, -(by + bh));
    redondeado(ctx, bx, by, bw, bh, 2.5 * u); ctx.fillStyle = 'rgba(0,0,0,0.72)'; ctx.fill();
    ctx.fillStyle = col; ctx.fillRect(bx, by + 2 * u, 0.9 * u, bh - 4 * u);
    ctx.fillStyle = 'rgba(255,255,255,0.8)'; ctx.font = `700 ${3 * u}px ${FUENTE}`;
    ctx.fillText(vivo ? `REP ${r.n} · SUBIENDO` : (r.n === serie.best.n && reps.length > 1 ? `REP ${r.n} · LA MÁS RÁPIDA` : `REP ${r.n} · VEL. MEDIA`), bx + 3 * u, by + 5.2 * u);
    ctx.fillStyle = col; ctx.font = `800 ${9 * u}px ${FUENTE}`;
    const num = f(v); ctx.fillText(num, bx + 3 * u, by + 14.5 * u);
    const nw = ctx.measureText(num).width;
    ctx.font = `700 ${3.6 * u}px ${FUENTE}`; ctx.fillText('m/s', bx + 4 * u + nw, by + 14.5 * u);
    if (!vivo && reps.length > 1 && r.n !== serie.best.n) {
      ctx.fillStyle = 'rgba(255,255,255,0.75)'; ctx.font = `600 ${2.8 * u}px ${FUENTE}`;
      ctx.fillText(`−${f(100 * (best - r.mv) / best, 0)} % de la mejor`, bx + 3 * u, by + 18.3 * u);
    }
    if (capas.artic && !vivo && extra.abajo?.[r.n]?.length) {
      ctx.fillStyle = '#38D9FF'; ctx.font = `700 ${3 * u}px ${FUENTE}`;
      ctx.fillText(recortar(ctx, 'Abajo: ' + extra.abajo[r.n].map(a => `${a.nom} ${Math.round(a.deg)}°`).join(' · '), bw - 5 * u), bx + 3 * u, by + 22.8 * u);
    }
    ctx.restore();
  }

  // abajo a la derecha: barras de cada repetición hecha, pérdida acumulada y aviso de corte
  if (capas.perdida && hechas.length) {
    const bw = 33 * u, bh = 20 * u, bx = W - bw - 3 * u, by = H - bh - 3 * u;
    redondeado(ctx, bx, by, bw, bh, 2.5 * u); ctx.fillStyle = 'rgba(0,0,0,0.72)'; ctx.fill();
    const ult = hechas[hechas.length - 1], bestHasta = Math.max(...hechas.map(r => r.mv));
    const p = hechas.length > 1 ? 100 * (bestHasta - ult.mv) / bestHasta : 0;
    ctx.fillStyle = 'rgba(255,255,255,0.8)'; ctx.font = `700 ${3 * u}px ${FUENTE}`; ctx.fillText('PÉRDIDA', bx + 3 * u, by + 5.2 * u);
    ctx.fillStyle = nivel(ult.mv, bestHasta); ctx.font = `800 ${6 * u}px ${FUENTE}`; ctx.fillText(hechas.length > 1 ? `${f(p, 0)} %` : '–', bx + 3 * u, by + 11.6 * u);
    const n = reps.length, gap = 0.8 * u, aw = (bw - 6 * u - gap * (n - 1)) / n, base = by + bh - 2.4 * u, top = by + 13.2 * u, vm = Math.max(...reps.map(r => r.mv));
    for (let i = 0; i < n; i++) {
      const r = reps[i], h = (base - top) * Math.max(0.12, r.mv / vm), x = bx + 3 * u + i * (aw + gap);
      ctx.fillStyle = r.t1 <= t + 1e-6 ? nivel(r.mv, Math.max(...reps.slice(0, i + 1).map(q => q.mv))) : 'rgba(255,255,255,0.12)';
      ctx.fillRect(x, base - h, aw, h);
    }
    const ce = serie.corteEn;
    if (ce && t >= ce.t) {
      // cartel rojo arriba del recuadro de la pérdida (titila al aparecer)
      const edad = t - ce.t;
      const ch = 11 * u, cy = by - ch - 1.5 * u;
      ctx.globalAlpha = edad < 0.6 && Math.floor(edad * 6) % 2 ? 0.55 : 1;
      redondeado(ctx, bx, cy, bw, ch, 2.5 * u); ctx.fillStyle = 'rgba(239,68,68,0.95)'; ctx.fill();
      ctx.fillStyle = '#fff'; ctx.font = `800 ${3.6 * u}px ${FUENTE}`;
      ctx.fillText('CORTAR LA SERIE', bx + 3 * u, cy + 4.9 * u);
      ctx.font = `600 ${2.7 * u}px ${FUENTE}`;
      ctx.fillText(recortar(ctx, ce.txt, bw - 6 * u), bx + 3 * u, cy + 8.6 * u);
      ctx.globalAlpha = 1;
    }
  }

  // cartel de cámara lenta
  if (extra.lenta) {
    const txt = `CÁMARA LENTA ×${extra.lenta === 2 ? '½' : '¼'} · MEJOR REPETICIÓN`;
    ctx.font = `800 ${3.2 * u}px ${FUENTE}`;
    const tw = ctx.measureText(txt).width, x = (W - tw) / 2 - 2 * u, y = (capas.datos ? 16 : 3) * u;
    redondeado(ctx, x, y, tw + 4 * u, 6 * u, 3 * u); ctx.fillStyle = NARANJA; ctx.fill();
    ctx.fillStyle = '#121017'; ctx.fillText(txt, x + 2 * u, y + 4.2 * u);
  }
}
function recortar(ctx, s, max) {
  if (ctx.measureText(s).width <= max) return s;
  while (s.length > 1 && ctx.measureText(s + '…').width > max) s = s.slice(0, -1);
  return s + '…';
}
function puntoEn(P, t) {
  if (!P.length || t < P[0].t - 0.05 || t > P[P.length - 1].t + 0.05) return null;
  let lo = 0, hi = P.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (P[m].t <= t) lo = m; else hi = m; }
  const a = P[lo], b = P[hi], w = Math.max(0, Math.min(1, (t - a.t) / (b.t - a.t || 1)));
  return { x: a.x + w * (b.x - a.x), y: a.y + w * (b.y - a.y) };
}

// ---------- cuadros del video que sale ----------
// Normal: unos 30 cuadros por segundo. Mejor repetición en cámara lenta: todos los cuadros, más largos.
function armarCuadros(st) {
  const { serie, times, fd, capas, lento } = st;
  const reps = serie.reps;
  let a = st.rango?.a ?? reps[0].t0 - 1, b = st.rango?.b ?? reps[reps.length - 1].t1 + 1;
  a = Math.max(times[0], a); b = Math.min(times[times.length - 1] + fd, b, a + MAX_SEG);
  const bb = serie.best, la = bb.t0 - 0.25, lb = bb.t1 + 0.3;
  const paso = Math.max(1, Math.round(1 / 30 / fd));
  const out = [];
  let i = times.findIndex(x => x >= a - 1e-6); if (i < 0) i = 0;
  while (i < times.length && times[i] < b) {
    const t = times[i];
    const lenta = capas.lenta && t >= la && t <= lb;
    if (lenta) { out.push({ t, dur: fd * lento, lenta: lento }); i += 1; }
    else { out.push({ t, dur: fd * paso }); i += paso; }
  }
  return out;
}

// ---------- panel ----------
export async function abrirVideoDatos(o) {
  // o: { file, pts, scale: {p1,p2,D}, rango, exercise, load, nombre, fecha, corte, times?, frameDur? }
  document.querySelector('.gv')?.remove();
  const box = document.createElement('div');
  box.className = 'gv';
  box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'Video con datos para compartir');
  box.innerHTML = `<div class="gv-head"><b>Video con datos para compartir</b><button type="button" class="gv-x" aria-label="Cerrar">✕</button></div>
    <div class="gv-body"><p class="fine gv-estado" role="status">Preparando…</p></div>`;
  document.body.append(box);
  document.documentElement.classList.add('gv-abierto');
  const url = URL.createObjectURL(o.file);
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.preload = 'auto'; video.src = url;
  let abort = null, cerrado = false;
  const cerrar = () => { cerrado = true; abort?.abort(); box.remove(); document.documentElement.classList.remove('gv-abierto'); setTimeout(() => URL.revokeObjectURL(url), 1000); };
  box.querySelector('.gv-x').onclick = cerrar;
  const estado = box.querySelector('.gv-estado');
  try {
    await new Promise((res, rej) => { video.onloadeddata = res; video.onerror = () => rej(new Error('No se pudo abrir el video.')); setTimeout(() => rej(new Error('El video tardó demasiado en abrir.')), 15000); });
    let times = o.times, fd = o.frameDur;
    if (!times?.length) { const tm = await readFrameTimes(o.file).catch(() => null); times = tm?.times; fd = tm?.frameDur; }
    fd = fd > 0 ? fd : 1 / 30;
    if (!times?.length) { times = []; for (let t = 0; t < video.duration; t += fd) times.push(t); }
    times = times.filter(t => t < video.duration);
    const serie = prepararSerie(o);
    const logo = await new Promise(r => { const im = new Image(); im.onload = () => r(im); im.onerror = () => r(null); im.src = new URL('icons/teambull-192.png', BASE).href; });
    let guardadas = {}; try { guardadas = JSON.parse(localStorage.getItem(CLAVE) || '{}'); } catch {}
    const capas = Object.fromEntries(CAPAS.map(c => [c.id, guardadas[c.id] ?? true]));
    const ex = EXERCISES[o.exercise]?.label || '';
    const info = { nombre: o.nombre || '', ejercicio: ex, kg: Number.isFinite(o.load) ? `${f(o.load, o.load % 1 ? 1 : 0)} kg` : '', fecha: (o.fecha || new Date().toISOString().slice(0, 10)).split('-').reverse().join('/') };
    const st = { capas, serie, info, logo, times, fd, rango: o.rango && (o.rango.a != null || o.rango.b != null) ? o.rango : null, lento: +(guardadas.lento || 2) };
    const esc_ = Math.min(1, MAX_LADO / Math.max(video.videoWidth, video.videoHeight));
    const W = Math.round(video.videoWidth * esc_) & ~1, H = Math.round(video.videoHeight * esc_) & ~1;
    if (cerrado) return;

    box.querySelector('.gv-body').innerHTML = `
      <div class="gv-vista"><canvas class="gv-cv" width="${W}" height="${H}"></canvas></div>
      <div class="gv-mover"><button type="button" class="btn small gv-play" aria-label="Ver cómo queda">▶ Ver cómo queda</button><input type="range" class="gv-seek" min="0" max="1000" value="0" aria-label="Mover el video"></div>
      <div class="gv-capas">${CAPAS.map(c => `<label class="gv-sw"><span>${esc(c.label)}</span><input type="checkbox" data-capa="${c.id}" ${capas[c.id] ? 'checked' : ''}><i aria-hidden="true"></i></label>`).join('')}
        <div class="gv-lento" ${capas.lenta ? '' : 'hidden'}><span class="fine">Qué tan lenta:</span><button type="button" class="btn small" data-lento="2">×½</button><button type="button" class="btn small" data-lento="4">×¼</button></div></div>
      <p class="fine gv-estado" role="status"></p>
      <div class="gv-acciones">${canExportClip() ? '<button type="button" class="btn primary gv-armar">Armar el video</button>' : '<p class="notice">Este navegador no puede armar videos. Probá con Safari actualizado o con Chrome.</p>'}</div>`;
    const cv = box.querySelector('.gv-cv'), ctx = cv.getContext('2d');
    const est = box.querySelector('.gv-estado'), seek = box.querySelector('.gv-seek'), acciones = box.querySelector('.gv-acciones');
    const lienzo = document.createElement('canvas');
    let lm = null, poses = new Map(), abajo = {};
    let cuadros = armarCuadros(st);

    let cargando = null;
    const cargarPose = () => (lm || !capas.artic ? Promise.resolve() : (cargando ||= cargarPose0().finally(() => { cargando = null; })));
    const cargarPose0 = async () => {
      est.textContent = 'Cargando el modelo de articulaciones…';
      try {
        lm = await modelo(cv);
        for (const r of serie.reps) { // ángulos en el punto más bajo de cada repetición
          await seekVideo(video, r.tb + fd * 0.5);
          const p = poseCuadro(lm, video, lienzo, puntoEn(serie.pts, r.tb), null, serie.discoR * 2, serie.bajoBarra);
          abajo[r.n] = p ? angulosDe(p, serie.artic) : [];
        }
        est.textContent = '';
      } catch (e) { est.textContent = 'No se pudieron cargar las articulaciones en este celular: ' + (e?.message || e); }
    };
    // dibuja el cuadro del tiempo t (pose de ese cuadro, con un suavizado leve si viene del anterior)
    // si no lo encuentra, la búsqueda completa (varios recortes) se hace cada tanto y no en cada cuadro
    let ultPose = null, ultT = -1, vista = null, sinVer = 0;
    const dibujarEn = async (cuadro, destino = ctx) => {
      await seekVideo(video, cuadro.t + fd * 0.5);
      let pose = null;
      if (capas.artic && lm) {
        pose = poses.get(cuadro.t);
        if (!pose) {
          const reciente = ultPose && Math.abs(cuadro.t - ultT) < 0.15 ? ultPose : null;
          const p = poseCuadro(lm, video, lienzo, puntoEn(serie.pts, cuadro.t), reciente || vista, serie.discoR * 2, serie.bajoBarra, !!reciente || sinVer % 8 === 0);
          if (p) { vista = p; sinVer = 0; } else sinVer++;
          if (p && reciente) for (let j = 0; j < p.length; j++) { p[j][0] = 0.6 * p[j][0] + 0.4 * ultPose[j][0]; p[j][1] = 0.6 * p[j][1] + 0.4 * ultPose[j][1]; }
          pose = p; if (p) poses.set(cuadro.t, p);
        }
        ultPose = pose; ultT = cuadro.t;
      }
      destino.save(); destino.fillStyle = '#000'; destino.fillRect(0, 0, W, H);
      pintar(destino, W, H, video, cuadro.t, st, { pose, abajo, lenta: cuadro.lenta });
      destino.restore();
    };
    // vista previa: el cuadro elegido con la barrita
    let ocupado = false, pendiente = null;
    const vistaEn = async (idx) => {
      pendiente = idx; if (ocupado) return;
      ocupado = true;
      while (pendiente != null) { const i = pendiente; pendiente = null; await dibujarEn(cuadros[Math.max(0, Math.min(cuadros.length - 1, i))]); }
      ocupado = false;
    };
    // arranca en la mejor repetición, recién terminada (así se ve todo junto)
    const iMejor = Math.max(0, cuadros.findIndex(c => c.t >= serie.best.t1 + 0.1));
    seek.value = Math.round(1000 * iMejor / Math.max(1, cuadros.length - 1));
    seek.oninput = () => { parar(); vistaEn(Math.round(+seek.value / 1000 * (cuadros.length - 1))); };
    let jugando = null;
    const parar = () => { if (jugando) { jugando.abort(); jugando = null; box.querySelector('.gv-play').textContent = '▶ Ver cómo queda'; } };
    box.querySelector('.gv-play').onclick = async () => {
      if (jugando) return parar();
      const ac = new AbortController(); jugando = ac;
      box.querySelector('.gv-play').textContent = '❚❚ Pausa';
      let i = Math.round(+seek.value / 1000 * (cuadros.length - 1)); if (i >= cuadros.length - 1) i = 0;
      for (; i < cuadros.length && !ac.signal.aborted; i++) {
        const t0 = performance.now();
        await dibujarEn(cuadros[i]);
        seek.value = Math.round(1000 * i / Math.max(1, cuadros.length - 1));
        const falta = cuadros[i].dur * 1000 - (performance.now() - t0);
        if (falta > 0) await new Promise(r => setTimeout(r, falta));
      }
      if (jugando === ac) parar();
    };
    const guardarCapas = () => { try { localStorage.setItem(CLAVE, JSON.stringify({ ...capas, lento: st.lento })); } catch {} };
    const marcarLento = () => box.querySelectorAll('[data-lento]').forEach(b => b.classList.toggle('primary', +b.dataset.lento === st.lento));
    marcarLento();
    box.querySelectorAll('[data-capa]').forEach(inp => inp.onchange = async () => {
      capas[inp.dataset.capa] = inp.checked; guardarCapas();
      box.querySelector('.gv-lento').hidden = !capas.lenta;
      if (inp.dataset.capa === 'lenta') { const t = cuadros[Math.round(+seek.value / 1000 * (cuadros.length - 1))]?.t; cuadros = armarCuadros(st); const j = cuadros.findIndex(c => c.t >= t - 1e-6); seek.value = Math.round(1000 * Math.max(0, j) / Math.max(1, cuadros.length - 1)); }
      if (inp.dataset.capa === 'artic') await cargarPose();
      limpiarListo(); vistaEn(Math.round(+seek.value / 1000 * (cuadros.length - 1)));
    });
    box.querySelectorAll('[data-lento]').forEach(b => b.onclick = () => { st.lento = +b.dataset.lento; guardarCapas(); marcarLento(); cuadros = armarCuadros(st); limpiarListo(); vistaEn(Math.round(+seek.value / 1000 * (cuadros.length - 1))); });
    const botonArmar = acciones.innerHTML;
    const limpiarListo = () => { if (!abort && acciones.querySelector('.gv-compartir, .gv-bajar')) { acciones.innerHTML = botonArmar; enlazarArmar(); } };
    const enlazarArmar = () => {
      const b = acciones.querySelector('.gv-armar'); if (!b) return;
      b.onclick = async () => {
        parar(); if (abort) return;
        abort = new AbortController();
        acciones.innerHTML = '<div class="gv-barra"><i></i></div><button type="button" class="btn small gv-cancelar">Cancelar</button>';
        acciones.querySelector('.gv-cancelar').onclick = () => abort?.abort();
        const barra = acciones.querySelector('.gv-barra i');
        box.querySelectorAll('[data-capa], [data-lento], .gv-play, .gv-seek').forEach(x => { x.disabled = true; });
        try {
          if (capas.artic) await cargarPose();
          const frames = cuadros.map(c => ({ dur: c.dur, prepare: async () => { await dibujarEn(c); }, draw: (x) => x.drawImage(cv, 0, 0) }));
          const out = await encodeClip({ width: W, height: H, frames, signal: abort.signal, onProgress: (p) => { barra.style.width = `${Math.round(100 * p)}%`; est.textContent = `Armando el video… ${Math.round(100 * p)} %`; } });
          const limpio = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w]+/g, '_').replace(/^_|_$/g, '').toLowerCase();
          const nombre = `teambull_${[limpio(o.nombre), limpio(ex)].filter(Boolean).join('_') || 'serie'}_${(o.fecha || new Date().toISOString().slice(0, 10))}.mp4`;
          const file = new File([out.blob], nombre, { type: 'video/mp4' });
          est.textContent = `Listo: ${f(out.seconds, 1)} s, ${f(out.blob.size / 1048576, 1)} MB.`;
          acciones.innerHTML = `${navigator.canShare?.({ files: [file] }) ? '<button type="button" class="btn primary gv-compartir">Compartir (WhatsApp, Instagram…)</button>' : ''}<button type="button" class="btn gv-bajar">Guardar en el celu</button><button type="button" class="linkish gv-otra">Cambiar algo y armarlo de nuevo</button>`;
          const sh = acciones.querySelector('.gv-compartir');
          if (sh) sh.onclick = () => navigator.share({ files: [file] }).catch(() => {});
          acciones.querySelector('.gv-bajar').onclick = async () => {
            // en el iPhone «Guardar video» sale desde compartir; en la compu se descarga
            if (navigator.canShare?.({ files: [file] }) && /iPhone|iPad|Android/i.test(navigator.userAgent)) { navigator.share({ files: [file] }).catch(() => {}); return; }
            const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = nombre; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
          };
          acciones.querySelector('.gv-otra').onclick = () => { acciones.innerHTML = botonArmar; enlazarArmar(); est.textContent = ''; };
        } catch (e) {
          est.textContent = e?.name === 'AbortError' ? 'Cancelado.' : 'No se pudo armar el video: ' + (e?.message || e);
          acciones.innerHTML = botonArmar; enlazarArmar();
        } finally {
          abort = null;
          box.querySelectorAll('[data-capa], [data-lento], .gv-play, .gv-seek').forEach(x => { x.disabled = false; });
        }
      };
    };
    enlazarArmar();
    if (!cerrado) await vistaEn(iMejor);
    if (capas.artic && !cerrado) { await cargarPose(); if (!cerrado) vistaEn(Math.round(+seek.value / 1000 * (cuadros.length - 1))); }
  } catch (e) {
    estado.textContent = 'No se pudo preparar el video: ' + (e?.message || e);
  }
}
