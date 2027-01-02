// Video de la salida con datos: la salida analizada en Técnica, armada cuadro por cuadro como pantalla de
// laboratorio de biomecánica y exportada en MP4 4K (3840×2160).
// Arriba el video real con el esqueleto, la cadera resaltada, el centro de masa (C. masa) con su recorrido y
// los vectores de velocidad horizontal y vertical. Debajo, sincronizado, el esqueleto digital en metros.
// A la derecha los ángulos y velocidades del cuadro; abajo, gráficos que avanzan con la distancia.
// La escala son los 5 m rojos de la corchera (desde la pared): con ella sale a cuántos metros entra la mano.
// En la entrada de la mano se marca el ángulo del cuerpo con el agua y la imagen queda quieta 1,5 s.
// Medido = sale directo de puntos detectados en el video. Estimado = modelo (centro de masa por segmentos,
// velocidades derivadas o del ajuste del vuelo, puntos interpolados).
import { encodeClip, seekVideo, canExportClip } from './clip.js';
import { swimScale } from './velocity.js';
import { apply as camApply, invert as camInvert } from './camera.js';
import { SKELETON, buildTracks } from './analysis.js';
import { getLandmarker, detectarGirado } from './pose.js';

const BASE = new URL('../', import.meta.url);
const W0 = 3840, H0 = 2160;
const PAUSA_ENTRADA = 1.5;
const TAMANOS = [[3840, 2160], [2560, 1440], [1920, 1080]];
const FUENTE = "'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif";
const C = {
  fondo: '#06070a', panel: '#0d0f14', borde: '#232833', grilla: '#1a1e27', texto: '#f3f5f9', suave: '#8b94a7',
  naranja: '#FF6B35', cadera: '#FFD60A', cm: '#38D9FF', vx: '#22C55E', vy: '#F72585', agua: '#1f6feb', rojo: '#EF4444', hueso: '#ffffff',
};
const CLAVE = 'tb-salida-video';
const f = (v, d = 2) => (Number.isFinite(v) ? v.toLocaleString('es-AR', { minimumFractionDigits: d, maximumFractionDigits: d }) : '–');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const DEG = 180 / Math.PI;

// ---------- cálculo ----------
// Centro de masa por segmentos (Dempster, ajustado por de Leva): fracción de masa y dónde cae su centro
// entre el extremo proximal y el distal.
const LADOS = [
  { s: 11, e: 13, w: 15, i: 19, h: 23, k: 25, a: 27, ta: 29, pu: 31 },
  { s: 12, e: 14, w: 16, i: 20, h: 24, k: 26, a: 28, ta: 30, pu: 32 },
];
const ANG = [
  { id: 'codo', label: 'Codo', pts: (L) => [L.s, L.e, L.w] },
  { id: 'hombro', label: 'Hombro', pts: (L) => [L.e, L.s, L.h] },
  { id: 'cuello', label: 'Cuello', pts: null },
  { id: 'muneca', label: 'Muñeca', pts: (L) => [L.e, L.w, L.i] },
  { id: 'cadera', label: 'Cadera', pts: (L) => [L.s, L.h, L.k] },
  { id: 'rodilla', label: 'Rodilla', pts: (L) => [L.h, L.k, L.a] },
];

// ángulo mínimo creíble de cada articulación en una salida
const POSIBLE = { cuello: 90, muneca: 90, codo: 30, hombro: 0, cadera: 30, rodilla: 30 };
function angulo(a, b, c) {
  const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]];
  const n = Math.hypot(...v1) * Math.hypot(...v2);
  if (!(n > 1e-6)) return NaN;
  return Math.acos(Math.max(-1, Math.min(1, (v1[0] * v2[0] + v1[1] * v2[1]) / n))) * DEG;
}
// mínimos cuadrados de grado 1 o 2 (t centrado): devuelve coeficientes [c0, c1, c2]
function ajuste(ts, vs, grado) {
  const n = grado + 1, M = Array.from({ length: n }, () => new Array(n + 1).fill(0));
  ts.forEach((t, k) => { const p = Array.from({ length: n }, (_, j) => t ** j); for (let r = 0; r < n; r++) { for (let c = 0; c < n; c++) M[r][c] += p[r] * p[c]; M[r][n] += p[r] * vs[k]; } });
  for (let c = 0; c < n; c++) { // Gauss
    let piv = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    if (Math.abs(M[c][c]) < 1e-12) return null;
    for (let r = 0; r < n; r++) if (r !== c) { const q = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= q * M[c][k]; }
  }
  const b = M.map((row, r) => row[n] / row[r]);
  while (b.length < 3) b.push(0);
  return b;
}

// cuadros que entran en el video: un poco antes del impulso (o del despegue) hasta 1 s después de la entrada
export function tramoDe(r, rows) {
  const n = r.times.length, fps = r.meta.fps, mom = (l) => rows.find(m => m.label === l);
  const desp = mom('Despegue de los pies'), ent = mom('Entrada de las manos'), ini = mom('Inicio del impulso');
  if (!desp || !ent) return null;
  const ultimo = Math.max(...rows.map(m => m.frame)), primero = Math.min(...rows.map(m => m.frame));
  return {
    i0: Math.max(0, Math.min(ini ? ini.frame - Math.round(0.3 * fps) : desp.frame - Math.round(0.9 * fps), primero)),
    i1: Math.min(n - 1, Math.max(ultimo, ent.frame) + Math.round(1.0 * fps)),
  };
}

// ---------- pose afinada para la salida ----------
// Segunda pasada solo en los cuadros de la salida, con el modelo más preciso (heavy) y el recorte girado
// para que el cuerpo quede parado: en el vuelo y la entrada el cuerpo va horizontal o cabeza abajo y el
// modelo, entrenado con gente parada, confunde brazos con piernas. Además, de un cuadro al otro se
// mantiene cada lado del cuerpo (el modelo a veces cambia izquierda por derecha) y se descarta una pose
// que salta lejos de donde venía el nadador o cambia de tamaño de golpe.
const PARES = [[1, 4], [2, 5], [3, 6], [7, 8], [9, 10], [11, 12], [13, 14], [15, 16], [17, 18], [19, 20], [21, 22], [23, 24], [25, 26], [27, 28], [29, 30], [31, 32]];
const CLAVE_J = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
let _modeloSalida = null;
function modeloSalida() {
  if (!_modeloSalida) {
    const sample = document.createElement('canvas'); sample.width = sample.height = 256;
    _modeloSalida = (async () => {
      for (const m of ['heavy', 'full']) {
        try {
          const lm = await getLandmarker(m, BASE, sample, ':salida');
          await lm.setOptions({ runningMode: 'IMAGE', numPoses: 2 }).catch(() => lm.setOptions({ runningMode: 'IMAGE' }));
          return { lm, modelo: m };
        } catch (e) { console.warn('modelo', m, e); }
      }
      throw new Error('No se pudo cargar el modelo de pose.');
    })();
    _modeloSalida.catch(() => { _modeloSalida = null; });
  }
  return _modeloSalida;
}
const medio = (P, a, b) => (P[a] && P[b] ? [(P[a][0] + P[b][0]) / 2, (P[a][1] + P[b][1]) / 2] : P[a] || P[b] || null);
function resumen(pts, minVis = 0.3) {
  const P = pts.map(q => (q && q[2] >= minVis ? q : null));
  const h = medio(P, 23, 24), sh = medio(P, 11, 12);
  const vis = CLAVE_J.reduce((a, j) => a + (pts[j]?.[2] || 0), 0) / CLAVE_J.length;
  const xs = P.filter(Boolean);
  const ext = xs.length ? Math.max(Math.max(...xs.map(q => q[0])) - Math.min(...xs.map(q => q[0])), Math.max(...xs.map(q => q[1])) - Math.min(...xs.map(q => q[1]))) : 0;
  return { h, sh, vis, ext, tronco: h && sh ? Math.hypot(sh[0] - h[0], sh[1] - h[1]) : NaN, centro: xs.length ? [xs.reduce((a, q) => a + q[0], 0) / xs.length, xs.reduce((a, q) => a + q[1], 0) / xs.length] : null };
}
const girar = (pts) => { const q = pts.slice(); for (const [a, b] of PARES) { q[a] = pts[b]; q[b] = pts[a]; } return q; };
const costoLados = (p, q) => { let c = 0; for (const [a, b] of PARES.slice(5)) for (const j of [a, b]) if (p[j] && q[j] && p[j][2] > 0.3 && q[j][2] > 0.3) c += Math.hypot(p[j][0] - q[j][0], p[j][1] - q[j][1]); return c; };

// cache: Map(índice de cuadro → pose en píxeles del análisis o null). Solo busca los cuadros que faltan.
export async function afinarPose(video, r, i0, i1, cache, { onProgress, signal } = {}) {
  const { lm, modelo } = await modeloSalida();
  const kx = r.meta.width / (video.videoWidth || r.meta.width), ky = r.meta.height / (video.videoHeight || r.meta.height);
  const size = 512, ctx = (() => { const c = document.createElement('canvas'); c.width = c.height = size; return c.getContext('2d'); })();
  const T = r.tracks, fps = r.meta.fps;
  const original = (i) => T.map(t => (Number.isFinite(t.x[i]) ? [t.x[i] / kx, t.y[i] / ky, t.vis[i] || 0.5, 1] : null));
  let prev = null, prevI = -1, troncos = [];
  // arranca del primer cuadro ya afinado anterior, si lo hay
  for (let i = i0 - 1; i >= Math.max(0, i0 - 5); i--) if (cache.get(i)) { prev = cache.get(i).map(q => q && [q[0] / kx, q[1] / ky, q[2], q[3]]); prevI = i; break; }
  const faltan = []; for (let i = i0; i <= i1; i++) if (!cache.has(i)) faltan.push(i);
  let hechos = 0;
  for (let i = i0; i <= i1; i++) {
    if (signal?.aborted) throw new DOMException('Cancelado', 'AbortError');
    if (cache.has(i)) { const c = cache.get(i); if (c) { prev = c.map(q => q && [q[0] / kx, q[1] / ky, q[2], q[3]]); prevI = i; troncos.push(resumen(prev).tronco); } continue; }
    await seekVideo(video, r.times[i] + 0.5 / (r.meta.sourceFps || fps));
    const base = prev && i - prevI <= 4 ? prev : original(i);
    const rb = resumen(base, 0.2);
    let best = null;
    if (rb.centro && rb.ext > 0) {
      const centro = rb.h && rb.sh ? [(rb.h[0] + rb.sh[0]) / 2, (rb.h[1] + rb.sh[1]) / 2] : rb.centro;
      const lado = Math.max(rb.ext * 1.5, 0.3 * Math.min(video.videoWidth, video.videoHeight));
      const eje = rb.h && rb.sh ? Math.atan2(rb.sh[1] - rb.h[1], rb.sh[0] - rb.h[0]) : -Math.PI / 2;
      let t0 = -Math.PI / 2 - eje; while (t0 > Math.PI) t0 -= 2 * Math.PI; while (t0 < -Math.PI) t0 += 2 * Math.PI;
      const giros = [t0, t0 - Math.PI / 6, t0 + Math.PI / 6, 0];
      const tMed = troncos.length ? troncos.slice(-8).sort((a, b) => a - b)[Math.floor(Math.min(8, troncos.length) / 2)] : rb.tronco;
      for (const th of giros) {
        for (const c of detectarGirado(video, lm, ctx, size, centro[0], centro[1], lado, th)) {
          const q = resumen(c.pts);
          if (!q.h || !q.centro) continue;
          const d = rb.h ? Math.hypot(q.h[0] - rb.h[0], q.h[1] - rb.h[1]) / Math.max(20, rb.ext) : 0;
          const dt = Number.isFinite(tMed) && Number.isFinite(q.tronco) ? Math.abs(q.tronco - tMed) / tMed : 0;
          const sc = q.vis - 0.9 * Math.min(1, d) - 0.6 * Math.min(1, dt);
          if (!best || sc > best.sc) best = { sc, pts: c.pts, d, dt };
        }
      }
    }
    let pts = best && best.sc > 0.2 && best.d < 0.6 && best.dt < 0.5 ? best.pts : null;
    if (pts && prev && i - prevI <= 4 && costoLados(girar(pts), prev) < costoLados(pts, prev)) pts = girar(pts);
    if (pts) { prev = pts; prevI = i; troncos.push(resumen(pts).tronco); }
    cache.set(i, pts ? pts.map(q => [q[0] * kx, q[1] * ky, q[2], q[3]]) : null);
    hechos++; onProgress?.(hechos, faltan.length, modelo);
  }
  return modelo;
}
// resultado con la pose afinada en los cuadros de la salida (lo demás queda igual)
export function conPoseAfinada(r, cache) {
  const idx = [...cache.keys()].sort((a, b) => a - b);
  if (!idx.length) return r;
  const a = idx[0], b = idx[idx.length - 1];
  const frames = [];
  for (let i = a; i <= b; i++) { const p = cache.get(i); frames.push({ t: r.times[i], lm: p ? p.map(q => [q[0] / r.meta.width, q[1] / r.meta.height, q[2], q[3]]) : null }); }
  const nuevos = buildTracks(frames, r.meta.width, r.meta.height, r.meta.fps);
  const tracks = r.tracks.map((t, j) => {
    const c = { ...t, x: t.x.slice(), y: t.y.slice(), vis: t.vis.slice(), interpolated: t.interpolated.slice(), rawValid: t.rawValid.slice() };
    for (let i = a; i <= b; i++) { const k = i - a, nt = nuevos[j]; c.x[i] = nt.x[k]; c.y[i] = nt.y[k]; c.vis[i] = nt.vis[k]; c.interpolated[i] = nt.interpolated[k]; c.rawValid[i] = nt.rawValid[k]; }
    return c;
  });
  return { ...r, tracks };
}

// r: resultado de Técnica; rows: momentos marcados; cam: movimiento de cámara (o null);
// marcas: { p1 (pared, 0 m), p2 (fin del rojo), D, frame } en píxeles del cuadro donde se marcaron.
export function prepararSalida(r, rows, cam, marcas, girado = false) {
  const n = r.times.length, fps = r.meta.fps;
  const mom = (l) => rows.find(m => m.label === l);
  const desp = mom('Despegue de los pies'), ent = mom('Entrada de las manos');
  if (!desp || !ent) return { error: 'Marcá primero «Despegue de los pies» y «Entrada de las manos» en Momentos clave.' };
  if (ent.frame <= desp.frame) return { error: 'La entrada de las manos tiene que estar después del despegue.' };
  const sc = marcas ? swimScale({ p1: marcas.p1, p2: marcas.p2, D: marcas.D || 5, frame: marcas.frame || 0 }, cam) : null;
  if (!sc) return { error: 'Falta la escala: tocá el principio y el final de los 5 m rojos de la corchera.' };
  const inv = new Map();
  const aBase = (i, p) => (cam ? camApply(cam.toBase[i], p) : p);
  const aCuadro = (i, p) => { if (!cam) return p; let T = inv.get(i); if (!T) { T = camInvert(cam.toBase[i]); inv.set(i, T); } return camApply(T, p); };
  let nor = [-sc.u[1], sc.u[0]]; if (nor[1] > 0) nor = [sc.u[1], -sc.u[0]]; // perpendicular a la corchera, hacia arriba
  const aM = (pb) => { const dx = pb[0] - sc.origin[0], dy = pb[1] - sc.origin[1]; return [(dx * sc.u[0] + dy * sc.u[1]) * sc.mpp, (dx * nor[0] + dy * nor[1]) * sc.mpp]; };
  const deM = ([X, Y]) => [sc.origin[0] + (X * sc.u[0] + Y * nor[0]) / sc.mpp, sc.origin[1] + (X * sc.u[1] + Y * nor[1]) / sc.mpp];

  const { i0, i1 } = tramoDe(r, rows);
  const T = r.tracks;
  const P = (i, j) => (Number.isFinite(T[j].x[i]) && Number.isFinite(T[j].y[i]) ? [T[j].x[i], T[j].y[i]] : null);
  const ok = (i, j) => !!(T[j].rawValid?.[i] && !T[j].interpolated?.[i]);
  const mid = (i, a, b) => { const p = P(i, a), q = P(i, b); return p && q ? [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2] : p || q; };
  const lerp = (a, b, k) => (a && b ? [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k] : null);

  // lado que mira a la cámara: el que se ve con más confianza en la salida
  const vis = LADOS.map(L => { let s = 0; for (let i = i0; i <= i1; i++) for (const j of [L.s, L.e, L.w, L.h, L.k, L.a]) s += T[j].vis[i] || 0; return s; });
  const lado = vis[0] >= vis[1] ? 0 : 1, L = LADOS[lado];

  const cuadros = [];
  for (let i = i0; i <= i1; i++) {
    const hombro = mid(i, 11, 12), cad = mid(i, 23, 24), cabeza = mid(i, 7, 8) || P(i, 0);
    // centro de masa por segmentos (en píxeles del cuadro)
    let cm = null;
    if (hombro && cad) {
      const segs = [[0.497, lerp(hombro, cad, 0.5)], [0.081, cabeza]];
      const porLado = LADOS.map(S => [
        [0.028, lerp(P(i, S.s), P(i, S.e), 0.436)],
        [0.016, lerp(P(i, S.e), P(i, S.w), 0.43)],
        [0.006, P(i, S.i) ? lerp(P(i, S.w), P(i, S.i), 0.5) : P(i, S.w)],
        [0.100, lerp(P(i, S.h), P(i, S.k), 0.433)],
        [0.0465, lerp(P(i, S.k), P(i, S.a), 0.433)],
        [0.0145, P(i, S.ta) && P(i, S.pu) ? lerp(P(i, S.ta), P(i, S.pu), 0.5) : P(i, S.a)],
      ]);
      for (let k = 0; k < 6; k++) for (let s = 0; s < 2; s++) segs.push([porLado[s][k][0], porLado[s][k][1] || porLado[1 - s][k][1]]);
      const usa = segs.filter(s => s[1]), m = usa.reduce((a, s) => a + s[0], 0);
      if (m >= 0.85) cm = [usa.reduce((a, s) => a + s[0] * s[1][0], 0) / m, usa.reduce((a, s) => a + s[0] * s[1][1], 0) / m];
    }
    // ángulos: de toma lateral los dos lados casi se superponen; en cada cuadro se usa el lado que sigue
    // la línea del cuadro anterior (una articulación no gira 60° en un cuadro) y, si no, el más visible
    const angs = {};
    const ant = cuadros[cuadros.length - 1]?.angs;
    for (const A of ANG) {
      const opciones = [];
      if (A.id === 'cuello') {
        const pts = [cabeza, hombro, cad];
        opciones.push({ pts, ok: (ok(i, 7) || ok(i, 8) || ok(i, 0)) && (ok(i, 11) || ok(i, 12)) && (ok(i, 23) || ok(i, 24)), vis: 1 });
      } else {
        for (const S2 of [L, LADOS[1 - lado]]) { const js = A.pts(S2); opciones.push({ pts: js.map(j => P(i, j)), ok: js.every(j => ok(i, j)), vis: js.reduce((a, j) => a + (T[j].vis[i] || 0), 0) / 3 - (S2 === L ? 0 : 0.05) }); }
      }
      const vals = opciones.map(o2 => ({ ...o2, v: o2.pts.every(Boolean) ? angulo(...o2.pts) : NaN })).filter(o2 => Number.isFinite(o2.v) && o2.v >= (POSIBLE[A.id] ?? 0));
      const previo = ant?.[A.id]?.v;
      let elegido = null;
      if (vals.length) elegido = Number.isFinite(previo) ? vals.sort((a, b) => Math.abs(a.v - previo) - Math.abs(b.v - previo))[0] : vals.sort((a, b) => b.vis - a.vis)[0];
      let v = elegido ? elegido.v : NaN;
      const salto = Number.isFinite(previo) && Math.abs(v - previo) > 60 * (30 / fps); // imposible en un cuadro: pose mal leída
      if (salto) v = NaN;
      angs[A.id] = { v, ok: !!elegido?.ok && Number.isFinite(v) };
    }
    cuadros.push({
      i, t: r.times[i],
      cmB: cm ? aBase(i, cm) : null,
      cadB: cad ? aBase(i, cad) : null, cadOk: ok(i, 23) || ok(i, 24),
      angs,
    });
  }
  // suavizado leve del centro de masa (±2 cuadros) y paso a metros
  const N = cuadros.length;
  for (let k = 0; k < N; k++) {
    const v = []; for (let d = -2; d <= 2; d++) { const q = cuadros[k + d]?.cmB; if (q) v.push(q); }
    const c = cuadros[k];
    c.cm = c.cmB && v.length >= 3 ? aM([v.reduce((a, p) => a + p[0], 0) / v.length, v.reduce((a, p) => a + p[1], 0) / v.length]) : c.cmB ? aM(c.cmB) : null;
    c.cad = c.cadB ? aM(c.cadB) : null;
  }
  // velocidades: derivada de 5 puntos fuera del vuelo; en el vuelo, del ajuste de tiro (x lineal, y parábola)
  const kD = desp.frame - i0, kE = ent.frame - i0;
  const enVuelo = cuadros.slice(kD, kE + 1).filter(c => c.cm);
  let vuelo = null;
  if (enVuelo.length >= 5) {
    const tc = (desp.t + ent.t) / 2, ts = enVuelo.map(c => c.t - tc);
    // en el aire el centro de masa cae con la gravedad: x lineal y y con la gravedad conocida (9,81 m/s²),
    // así pocos cuadros o un punto mal leído no tuercen la curva. La gravedad libre queda como control.
    const bx = ajuste(ts, enVuelo.map(c => c.cm[0]), 1), libre = ajuste(ts, enVuelo.map(c => c.cm[1]), 2);
    const byg = ajuste(ts, enVuelo.map((c, q) => c.cm[1] + 4.905 * ts[q] * ts[q]), 1);
    // control de escala con la cadera (puntos medidos): su caída libre tendría que dar cerca de 9,8
    const conCad = cuadros.slice(kD, kE + 1).filter(c => c.cad && c.cadOk);
    const libreCad = conCad.length >= 5 ? ajuste(conCad.map(c => c.t - tc), conCad.map(c => c.cad[1]), 2) : null;
    const gs = [libreCad, libre].map(q => (q ? -2 * q[2] : NaN)).filter(g => g > 3 && g < 20);
    if (bx && byg) vuelo = { tc, bx, by: [byg[0], byg[1], -4.905], g: gs.length ? gs[0] : NaN };
  }
  for (let k = 0; k < N; k++) {
    const c = cuadros[k];
    if (vuelo && k >= kD && k <= kE) {
      const u = c.t - vuelo.tc;
      c.vx = vuelo.bx[1]; c.vy = vuelo.by[1] + 2 * vuelo.by[2] * u; c.vFuente = 'vuelo';
      continue;
    }
    const q = [-2, -1, 1, 2].map(d => cuadros[k + d]);
    if (q.every(x => x?.cm)) {
      const dt = (q[3].t - q[0].t) / 4 || 1 / fps;
      c.vx = (-2 * q[0].cm[0] - q[1].cm[0] + q[2].cm[0] + 2 * q[3].cm[0]) / (10 * dt);
      c.vy = (-2 * q[0].cm[1] - q[1].cm[1] + q[2].cm[1] + 2 * q[3].cm[1]) / (10 * dt);
      c.vFuente = 'derivada';
    } else { c.vx = NaN; c.vy = NaN; }
  }
  // distancia de cada cuadro para los gráficos (centro de masa; si falta, la cadera)
  let ultX = NaN;
  for (const c of cuadros) { c.x = c.cm ? c.cm[0] : c.cad ? c.cad[0] : ultX; ultX = c.x; }

  // entrada de la mano: el punto de la mano más adelantado en el sentido del nado
  const cD = cuadros[kD], cE = cuadros[kE];
  const dir = 1; // la distancia crece desde la pared hacia el final del rojo: la mano más adelantada es la de mayor distancia
  const dirVista = sc.u[0] < 0 ? -1 : 1; // el esqueleto digital avanza hacia el mismo lado que en el video
  // si el entrenador tocó dónde entró la mano en ese cuadro, vale eso (medido a mano)
  const manual = marcas.mano && marcas.mano.frame === ent.frame ? [{ j: -1, pb: aBase(ent.frame, marcas.mano.p), ok: true, manual: true }] : null;
  // si en el cuadro de la entrada la espuma tapa la mano, se toma del último cuadro en que se vio (estimado)
  let manos = manual || [];
  for (let d = 0; !manos.length && d <= 3; d++) {
    const fr = ent.frame - d;
    manos = [15, 16, 19, 20].map(j => { const p = P(fr, j); return p && T[j].rawValid?.[fr] ? { j, pb: aBase(fr, p), ok: d === 0 && ok(fr, j) } : null; }).filter(Boolean);
  }
  let entrada = null;
  if (manos.length) {
    const m = manos.map(q => ({ ...q, m: aM(q.pb) })).sort((a, b) => dir * (b.m[0] - a.m[0]))[0];
    let cad = cE.cad; for (let d = 1; !cad && d <= 3; d++) cad = cuadros[kE - d]?.cad || null;
    const cuerpo = cad ? Math.atan2(cad[1] - m.m[1], Math.abs(m.m[0] - cad[0])) * DEG : NaN;
    const err = cad ? 3 * Math.SQRT2 * sc.mpp / Math.max(1e-3, Math.hypot(m.m[0] - cad[0], m.m[1] - cad[1])) * DEG : NaN;
    entrada = { dist: m.m[0], m: m.m, pb: m.pb, ok: m.ok, manual: !!m.manual, cuerpo, cuerpoErr: err, cadM: cad, cuerpoOk: m.ok && cE.cadOk };
  }
  // si tocaron primero el final del rojo, el despegue queda cerca de los 5 m: se dan vuelta las marcas
  const xD = cD.cad?.[0] ?? cD.x;
  if (!girado && Number.isFinite(xD) && Math.abs(xD - sc.D) < Math.abs(xD)) return prepararSalida(r, rows, cam, { ...marcas, p1: marcas.p2, p2: marcas.p1 }, true);
  const v0 = Number.isFinite(cD.vx) ? { v: Math.hypot(cD.vx, cD.vy), ang: Math.atan2(cD.vy, Math.abs(cD.vx)) * DEG, vx: Math.abs(cD.vx) } : null;
  const vE = Number.isFinite(cE.vx) ? { v: Math.hypot(cE.vx, cE.vy), ang: Math.atan2(cE.vy, Math.abs(cE.vx)) * DEG } : null;
  return {
    r, sc, cam, nor, aM, deM, aBase, aCuadro, i0, i1, cuadros, kD, kE, desp, ent, dir, dirVista, lado, vuelo, entrada, v0, vE,
    tVuelo: ent.t - desp.t, D: sc.D, fps, momentos: rows, girado,
  };
}

// ---------- dibujo ----------
const CAJA = { video: { x: 40, y: 150, w: 2240, h: 1260 }, esq: { x: 40, y: 1430, w: 2240, h: 380 }, datos: { x: 2320, y: 150, w: 1480, h: 1660 }, graf: { x: 40, y: 1840, w: 3760, h: 290 } };

function caja(ctx, b, titulo) {
  ctx.fillStyle = C.panel; ctx.strokeStyle = C.borde; ctx.lineWidth = 2;
  redondo(ctx, b.x, b.y, b.w, b.h, 18); ctx.fill(); ctx.stroke();
  if (titulo) { ctx.fillStyle = C.suave; ctx.font = `700 26px ${FUENTE}`; ctx.textBaseline = 'top'; ctx.fillText(titulo.toUpperCase(), b.x + 24, b.y + 18); }
}
function redondo(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
function flecha(ctx, a, b, color, grosor, etiqueta) {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!(L > 4)) return;
  const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L, pu = grosor * 4.2;
  ctx.save();
  ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.lineWidth = grosor + 5; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(b[0] - ux * pu * 0.6, b[1] - uy * pu * 0.6); ctx.stroke();
  ctx.strokeStyle = color; ctx.lineWidth = grosor;
  ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(b[0] - ux * pu * 0.6, b[1] - uy * pu * 0.6); ctx.stroke();
  ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(...b); ctx.lineTo(b[0] - ux * pu - uy * pu * 0.55, b[1] - uy * pu + ux * pu * 0.55); ctx.lineTo(b[0] - ux * pu + uy * pu * 0.55, b[1] - uy * pu - ux * pu * 0.55); ctx.closePath(); ctx.fill();
  if (etiqueta) {
    ctx.font = `700 30px ${FUENTE}`; const ancho = ctx.measureText(etiqueta).width + 24;
    const ex = Math.abs(ux) >= 0.5 ? (ux < 0 ? b[0] - ancho - 18 : b[0] + 18) : b[0] + 16;
    etiquetaEn(ctx, etiqueta, ex, b[1] + uy * 20, color, 30, undefined, CAJA.video);
  }
  ctx.restore();
}
function etiquetaEn(ctx, txt, x, y, color, tam = 30, fondo = 'rgba(6,7,10,.82)', limite = null) {
  ctx.save(); ctx.font = `700 ${tam}px ${FUENTE}`; ctx.textBaseline = 'middle';
  const w = ctx.measureText(txt).width + tam * 0.8, h = tam * 1.5;
  if (limite) { x = Math.max(limite.x + 10, Math.min(x, limite.x + limite.w - w - 10)); y = Math.max(limite.y + h / 2 + 8, Math.min(y, limite.y + limite.h - h / 2 - 8)); }
  ctx.fillStyle = fondo; redondo(ctx, x, y - h / 2, w, h, h / 2.6); ctx.fill();
  ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke();
  ctx.fillStyle = color; ctx.fillText(txt, x + tam * 0.4, y + 1);
  ctx.restore();
}
function linea(ctx, pts, color, grosor, punteada) {
  ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = grosor; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  if (punteada) ctx.setLineDash([grosor * 2.6, grosor * 2]);
  ctx.beginPath(); let abierto = false;
  for (const p of pts) { if (!p) { abierto = false; continue; } if (abierto) ctx.lineTo(...p); else { ctx.moveTo(...p); abierto = true; } }
  ctx.stroke(); ctx.restore();
}
// tramos sólidos (medido) y punteados (estimado) de una serie
function serie(ctx, pts, color, grosor, siempreEstimado = false) {
  let tramo = [], est = null;
  const cerrar = () => { if (tramo.length > 1) linea(ctx, tramo, color, grosor, est); };
  for (const p of pts) {
    if (!p) { cerrar(); tramo = []; est = null; continue; }
    const e = siempreEstimado || !p[2];
    if (est !== null && e !== est) { const ult = tramo[tramo.length - 1]; cerrar(); tramo = [ult]; }
    est = e; tramo.push(p);
  }
  cerrar();
}

function pintar(ctx, k, st, { video, pausa = false, logo = null }) {
  const S = st.S, c = S.cuadros[k], r = S.r;
  const s = ctx.canvas.width / W0;
  ctx.save(); ctx.setTransform(s, 0, 0, s, 0, 0);
  ctx.fillStyle = C.fondo; ctx.fillRect(0, 0, W0, H0);
  encabezado(ctx, c, st, logo);
  // --- video real ---
  const B = CAJA.video;
  caja(ctx, B);
  const vw = r.meta.width, vh = r.meta.height, kk = Math.min((B.w - 8) / vw, (B.h - 8) / vh);
  const ox = B.x + (B.w - vw * kk) / 2, oy = B.y + (B.h - vh * kk) / 2;
  ctx.save(); redondo(ctx, B.x + 2, B.y + 2, B.w - 4, B.h - 4, 16); ctx.clip();
  if (video) ctx.drawImage(video, ox, oy, vw * kk, vh * kk);
  const V = (p) => [ox + p[0] * kk, oy + p[1] * kk]; // píxel del cuadro → lienzo
  const VB = (pb) => V(S.aCuadro(c.i, pb)); // píxel de la referencia → lienzo
  sobreVideo(ctx, k, S, st, V, VB, kk, pausa);
  ctx.restore();
  etiquetaEn(ctx, 'VIDEO REAL · MEDIDO', B.x + 24, B.y + 44, C.texto, 26);
  esqueletoDigital(ctx, k, S, st);
  panelDatos(ctx, k, S, st, pausa);
  graficos(ctx, k, S);
  ctx.restore();
}

function encabezado(ctx, c, st, logo) {
  const S = st.S;
  ctx.fillStyle = C.panel; ctx.fillRect(0, 0, W0, 120);
  ctx.fillStyle = C.naranja; ctx.fillRect(0, 118, W0, 4);
  let x = 40;
  if (logo) { ctx.drawImage(logo, x, 18, 84, 84); x += 108; }
  ctx.textBaseline = 'middle'; ctx.fillStyle = C.texto; ctx.font = `800 44px ${FUENTE}`;
  ctx.fillText('TEAM BULL', x, 48); ctx.fillStyle = C.suave; ctx.font = `600 28px ${FUENTE}`; ctx.fillText('LABORATORIO DE BIOMECÁNICA · NATACIÓN', x, 88);
  ctx.textAlign = 'center'; ctx.fillStyle = C.naranja; ctx.font = `800 52px ${FUENTE}`; ctx.fillText('ANÁLISIS DE SALIDA', W0 / 2 - 120, 52);
  ctx.fillStyle = C.suave; ctx.font = `600 28px ${FUENTE}`; ctx.fillText(`Escala: ${f(S.D, 0)} m rojos de la corchera · cuadro a cuadro a ${f(S.fps, 0)} fps`, W0 / 2 - 120, 94);
  ctx.textAlign = 'right'; ctx.fillStyle = C.texto; ctx.font = `700 40px ${FUENTE}`;
  ctx.fillText([st.info.nombre, st.info.fecha].filter(Boolean).join(' · '), W0 - 40, 46);
  const dt = c.t - S.desp.t;
  ctx.fillStyle = C.suave; ctx.font = `600 30px ${FUENTE}`;
  ctx.fillText(`t desde el despegue ${dt >= 0 ? '+' : '−'}${f(Math.abs(dt), 3)} s · cuadro ${c.i + 1}`, W0 - 40, 90);
  ctx.textAlign = 'left';
}

function sobreVideo(ctx, k, S, st, V, VB, kk, pausa) {
  const c = S.cuadros[k], r = S.r, T = r.tracks, i = c.i;
  const gz = Math.max(2, 2.2 / kk) * kk; // grosor base en el lienzo
  // escala: los metros rojos de la corchera, sobre la línea marcada
  const p0 = VB(S.deM([0, 0])), p5 = VB(S.deM([S.D, 0]));
  linea(ctx, [p0, p5], 'rgba(239,68,68,.9)', 7, false);
  for (let m = 0; m <= S.D; m++) {
    const a = VB(S.deM([m, 0])), b = VB(S.deM([m, 0.12]));
    linea(ctx, [a, b], '#fff', 4, false);
    if (m === 0 || m === S.D) etiquetaEn(ctx, `${m} m`, b[0] - 30, b[1] - 30, C.rojo, 26, undefined, CAJA.video);
  }
  // recorrido del centro de masa hasta este cuadro (estimado) y de la cadera (medido)
  const cadT = [], cmT = [];
  for (let q = 0; q <= k; q++) { const d = S.cuadros[q]; cadT.push(d.cadB ? [...VB(d.cadB), d.cadOk] : null); cmT.push(d.cm ? [...VB(S.deM(d.cm)), false] : null); }
  serie(ctx, cadT, 'rgba(255,214,10,.85)', 5);
  serie(ctx, cmT, C.cm, 5, true);
  // esqueleto del cuadro
  const P = (j) => (Number.isFinite(T[j].x[i]) ? V([T[j].x[i], T[j].y[i]]) : null);
  const okJ = (j) => !!(T[j].rawValid?.[i] && !T[j].interpolated?.[i]);
  for (const [a, b] of SKELETON) {
    const pa = P(a), pb = P(b); if (!pa || !pb) continue;
    linea(ctx, [pa, pb], 'rgba(0,0,0,.55)', 9, false);
    linea(ctx, [pa, pb], okJ(a) && okJ(b) ? C.hueso : 'rgba(255,255,255,.7)', 4.5, !(okJ(a) && okJ(b)));
  }
  for (const j of [0, 11, 12, 13, 14, 15, 16, 25, 26, 27, 28]) {
    const p = P(j); if (!p) continue;
    ctx.beginPath(); ctx.arc(p[0], p[1], 7, 0, 7);
    if (okJ(j)) { ctx.fillStyle = C.naranja; ctx.fill(); } else { ctx.strokeStyle = C.naranja; ctx.lineWidth = 3; ctx.stroke(); }
  }
  // cadera resaltada
  if (c.cadB) {
    const h = VB(c.cadB);
    ctx.save(); ctx.shadowColor = C.cadera; ctx.shadowBlur = 24;
    ctx.beginPath(); ctx.arc(h[0], h[1], 26, 0, 7); ctx.strokeStyle = C.cadera; ctx.lineWidth = 7; ctx.stroke();
    ctx.restore();
    ctx.beginPath(); ctx.arc(h[0], h[1], 10, 0, 7); ctx.fillStyle = C.cadera; ctx.fill();
    etiquetaEn(ctx, 'CADERA', h[0] + 38, h[1] - 44, C.cadera, 28, undefined, CAJA.video);
  }
  // centro de masa y vectores de velocidad (1 m/s = 0,3 m en la escena)
  if (c.cm) {
    const m = VB(S.deM(c.cm));
    if (Number.isFinite(c.vx)) {
      const L = 0.3;
      flecha(ctx, m, VB(S.deM([c.cm[0] + c.vx * L, c.cm[1]])), C.vx, 7, `Vx ${f(Math.abs(c.vx), 2)} m/s`);
      if (Math.abs(c.vy) > 0.05) flecha(ctx, m, VB(S.deM([c.cm[0], c.cm[1] + c.vy * L])), C.vy, 7, `Vy ${c.vy >= 0 ? '+' : '−'}${f(Math.abs(c.vy), 2)} m/s`);
    }
    ctx.beginPath(); ctx.arc(m[0], m[1], 16, 0, 7); ctx.fillStyle = C.cm; ctx.fill();
    ctx.strokeStyle = '#000'; ctx.lineWidth = 3; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(m[0] - 28, m[1]); ctx.lineTo(m[0] + 28, m[1]); ctx.moveTo(m[0], m[1] - 28); ctx.lineTo(m[0], m[1] + 28); ctx.strokeStyle = C.cm; ctx.lineWidth = 3; ctx.stroke();
    etiquetaEn(ctx, 'C. MASA', m[0] - 180, m[1] + 56, C.cm, 28, undefined, CAJA.video);
  }
  // entrada de la mano: dónde entró (en metros) y el ángulo del cuerpo con el agua en ese cuadro
  const E = S.entrada;
  if (E && k >= S.kE) {
    const sup = VB(S.deM([E.m[0], 0])), mano = VB(E.pb);
    linea(ctx, [mano, sup], 'rgba(255,255,255,.8)', 3, true);
    ctx.beginPath(); ctx.arc(sup[0], sup[1], 14, 0, 7); ctx.fillStyle = C.naranja; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 4; ctx.stroke();
    etiquetaEn(ctx, `Entrada de la mano: ${f(E.dist, 2)} m`, sup[0] + 26, sup[1] + 100, C.naranja, 36, undefined, CAJA.video);
  }
  if (E && Number.isFinite(E.cuerpo) && E.cadM && k >= S.kE && S.cuadros[k].t - S.cuadros[S.kE].t < 0.35) {
    const h = VB(S.deM(E.cadM)), mano = VB(E.pb);
    const ref = VB(S.deM([E.cadM[0] + 1.2, E.cadM[1]])); // paralela al agua desde la cadera, hacia adelante
    linea(ctx, [h, ref], 'rgba(31,111,235,.95)', 5, true);
    linea(ctx, [h, mano], C.cadera, 7, false);
    const a1 = Math.atan2(ref[1] - h[1], ref[0] - h[0]), a2 = Math.atan2(mano[1] - h[1], mano[0] - h[0]);
    let d = a2 - a1; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
    ctx.beginPath(); ctx.arc(h[0], h[1], 110, a1, a1 + d, d < 0); ctx.strokeStyle = C.cadera; ctx.lineWidth = 6; ctx.stroke();
    const am = a1 + d / 2;
    etiquetaEn(ctx, `Cuerpo–agua ${f(Math.abs(E.cuerpo), 0)}°`, h[0] + Math.cos(am) * 150 - (Math.cos(am) < 0 ? 330 : 0), h[1] + Math.sin(am) * 150, C.cadera, 44, undefined, CAJA.video);
  }
  if (pausa) {
    const B = CAJA.video;
    etiquetaEn(ctx, `❚❚  ENTRADA DE LA MANO · PAUSA ${f(PAUSA_ENTRADA, 1)} s`, B.x + B.w - 860, B.y + 48, C.naranja, 34, 'rgba(20,10,6,.9)');
  }
}

// esqueleto digital en metros, sincronizado con el video (eje X = distancia a la pared)
function esqueletoDigital(ctx, k, S, st) {
  const B = CAJA.esq, c = S.cuadros[k], r = S.r, T = r.tracks, i = c.i;
  caja(ctx, B, 'Esqueleto digital sincronizado · metros desde la pared');
  const G = st.rangoEsq, pad = 60, top = B.y + 60, h = B.h - 90, w = B.w - 2 * pad;
  const esc_ = Math.min(w / (G.x1 - G.x0), h / (G.y1 - G.y0));
  const x0 = B.x + pad + (w - (G.x1 - G.x0) * esc_) / 2, yTop = top + (h - (G.y1 - G.y0) * esc_) / 2;
  const X = (m) => [x0 + (S.dirVista > 0 ? m[0] - G.x0 : G.x1 - m[0]) * esc_, yTop + (G.y1 - m[1]) * esc_];
  ctx.save(); ctx.beginPath(); ctx.rect(B.x + 2, B.y + 50, B.w - 4, B.h - 52); ctx.clip();
  // grilla cada 0,5 m, agua y pared
  ctx.strokeStyle = C.grilla; ctx.lineWidth = 2;
  for (let m = Math.ceil(G.x0 * 2) / 2; m <= G.x1; m += 0.5) { const p = X([m, 0]); ctx.beginPath(); ctx.moveTo(p[0], B.y + 50); ctx.lineTo(p[0], B.y + B.h); ctx.stroke(); }
  for (let m = Math.ceil(G.y0 * 2) / 2; m <= G.y1; m += 0.5) { const p = X([G.x0, m]); ctx.beginPath(); ctx.moveTo(B.x, p[1]); ctx.lineTo(B.x + B.w, p[1]); ctx.stroke(); }
  const agua = X([G.x0, 0])[1];
  ctx.fillStyle = 'rgba(31,111,235,.16)'; ctx.fillRect(B.x, agua, B.w, B.y + B.h - agua);
  linea(ctx, [[B.x, agua], [B.x + B.w, agua]], C.agua, 4, false);
  ctx.fillStyle = C.suave; ctx.font = `600 24px ${FUENTE}`; ctx.textBaseline = 'top';
  for (let m = Math.ceil(G.x0); m <= G.x1; m++) { const p = X([m, 0]); ctx.fillText(`${m} m`, p[0] + 6, agua + 8); }
  const pared = X([0, 0]);
  if (pared[0] > B.x && pared[0] < B.x + B.w) { ctx.fillStyle = '#3a4150'; ctx.fillRect(pared[0] - (S.dirVista > 0 ? 14 : 0), agua - 0.75 * esc_, 14, 0.75 * esc_ + 40); }
  // recorridos
  const cadT = [], cmT = [];
  for (let q = 0; q <= k; q++) { const d = S.cuadros[q]; cadT.push(d.cad ? [...X(d.cad), d.cadOk] : null); cmT.push(d.cm ? [...X(d.cm), false] : null); }
  serie(ctx, cadT, 'rgba(255,214,10,.7)', 4);
  serie(ctx, cmT, C.cm, 4, true);
  if (S.entrada && k >= S.kE) { const p = X([S.entrada.m[0], 0]); ctx.beginPath(); ctx.arc(p[0], p[1], 10, 0, 7); ctx.fillStyle = C.naranja; ctx.fill(); }
  // esqueleto
  const M = (j) => (Number.isFinite(T[j].x[i]) ? X(S.aM(S.aBase(i, [T[j].x[i], T[j].y[i]]))) : null);
  const okJ = (j) => !!(T[j].rawValid?.[i] && !T[j].interpolated?.[i]);
  for (const [a, b] of SKELETON) { const pa = M(a), pb = M(b); if (pa && pb) linea(ctx, [pa, pb], okJ(a) && okJ(b) ? '#e8ecf3' : 'rgba(232,236,243,.6)', 7, !(okJ(a) && okJ(b))); }
  for (const j of [11, 12, 13, 14, 15, 16, 25, 26, 27, 28]) { const p = M(j); if (p) { ctx.beginPath(); ctx.arc(p[0], p[1], 7, 0, 7); ctx.fillStyle = C.naranja; ctx.fill(); } }
  const cab = M(0); if (cab) { ctx.beginPath(); ctx.arc(cab[0], cab[1], 0.11 * esc_, 0, 7); ctx.strokeStyle = '#e8ecf3'; ctx.lineWidth = 6; ctx.stroke(); }
  if (c.cad) { const p = X(c.cad); ctx.save(); ctx.shadowColor = C.cadera; ctx.shadowBlur = 20; ctx.beginPath(); ctx.arc(p[0], p[1], 20, 0, 7); ctx.strokeStyle = C.cadera; ctx.lineWidth = 7; ctx.stroke(); ctx.restore(); ctx.beginPath(); ctx.arc(p[0], p[1], 8, 0, 7); ctx.fillStyle = C.cadera; ctx.fill(); etiquetaEn(ctx, 'CADERA', p[0] + 30, p[1] - 30, C.cadera, 24); }
  if (c.cm) {
    const p = X(c.cm);
    if (Number.isFinite(c.vx)) {
      const L = 0.3;
      flecha(ctx, p, X([c.cm[0] + c.vx * L, c.cm[1]]), C.vx, 6);
      if (Math.abs(c.vy) > 0.05) flecha(ctx, p, X([c.cm[0], c.cm[1] + c.vy * L]), C.vy, 6);
    }
    ctx.beginPath(); ctx.arc(p[0], p[1], 13, 0, 7); ctx.fillStyle = C.cm; ctx.fill();
    etiquetaEn(ctx, 'C. MASA', p[0] - 170, p[1] + 36, C.cm, 24);
  }
  ctx.restore();
}

function tag(ctx, x, y, medido) {
  ctx.save(); ctx.font = `800 22px ${FUENTE}`; ctx.textBaseline = 'middle';
  ctx.beginPath(); redondo(ctx, x, y - 17, 34, 34, 8);
  if (medido) { ctx.fillStyle = C.texto; ctx.fill(); ctx.fillStyle = '#000'; } else { ctx.strokeStyle = C.suave; ctx.lineWidth = 2; ctx.stroke(); ctx.fillStyle = C.suave; }
  ctx.textAlign = 'center'; ctx.fillText(medido ? 'M' : 'E', x + 17, y + 1); ctx.restore();
}

function panelDatos(ctx, k, S, st, pausa) {
  const B = CAJA.datos, c = S.cuadros[k];
  caja(ctx, B, 'Datos del cuadro');
  let y = B.y + 80;
  const x = B.x + 30, xr = B.x + B.w - 30;
  const fila = (label, valor, medido, color = C.texto, grande = false) => {
    ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    ctx.fillStyle = C.suave; ctx.font = `600 ${grande ? 34 : 32}px ${FUENTE}`; ctx.fillText(label, x + 48, y);
    tag(ctx, x, y, medido);
    ctx.textAlign = 'right'; ctx.fillStyle = color; ctx.font = `800 ${grande ? 46 : 40}px ${FUENTE}`; ctx.fillText(valor, xr, y);
    ctx.textAlign = 'left'; y += grande ? 56 : 49;
  };
  const sub = (t) => { y += 10; ctx.fillStyle = C.naranja; ctx.font = `800 28px ${FUENTE}`; ctx.textBaseline = 'middle'; ctx.fillText(t.toUpperCase(), x, y); y += 20; ctx.fillStyle = C.borde; ctx.fillRect(x, y, B.w - 60, 2); y += 38; };
  sub(`Ángulos articulares (lado ${S.lado === 0 ? 'izquierdo' : 'derecho'})`);
  for (const A of ANG) {
    const a = c.angs[A.id];
    fila(A.label, Number.isFinite(a.v) ? `${f(a.v, 0)}°` : '–', a.ok, A.id === 'cadera' ? C.cadera : C.texto, A.id === 'cadera');
  }
  sub('Centro de masa (C. masa)');
  fila('Distancia a la pared', c.cm ? `${f(c.cm[0], 2)} m` : '–', false, C.cm);
  fila('Altura sobre el agua', c.cm ? `${f(c.cm[1], 2)} m` : '–', false, C.cm);
  fila('Velocidad horizontal Vx', Number.isFinite(c.vx) ? `${f(Math.abs(c.vx), 2)} m/s` : '–', false, C.vx);
  fila('Velocidad vertical Vy', Number.isFinite(c.vy) ? `${c.vy >= 0 ? '+' : '−'}${f(Math.abs(c.vy), 2)} m/s` : '–', false, C.vy);
  fila('Velocidad total', Number.isFinite(c.vx) ? `${f(Math.hypot(c.vx, c.vy), 2)} m/s` : '–', false);
  sub('Resumen de la salida');
  const paso = (kk) => k >= kk;
  fila('Tiempo de vuelo', paso(S.kE) ? `${f(S.tVuelo, 2)} s` : '…', true);
  fila('Velocidad al despegar', paso(S.kD) && S.v0 ? `${f(S.v0.v, 2)} m/s` : '…', false);
  fila('Ángulo de despegue', paso(S.kD) && S.v0 ? `${f(S.v0.ang, 0)}°` : '…', false);
  fila('Entrada de la mano', paso(S.kE) && S.entrada ? `${f(S.entrada.dist, 2)} m` : '…', !!S.entrada?.ok, C.naranja, true);
  fila('Ángulo cuerpo–agua', paso(S.kE) && Number.isFinite(S.entrada?.cuerpo) ? `${f(Math.abs(S.entrada.cuerpo), 0)}°` : '…', !!S.entrada?.cuerpoOk, C.cadera, true);
  sub('Momentos clave (desde el despegue)');
  ctx.font = `600 30px ${FUENTE}`;
  for (const m of S.momentos.filter(q => q.label !== 'Otro').slice(0, 5)) {
    const ya = m.frame <= c.i, dt = m.t - S.desp.t;
    ctx.textAlign = 'left'; ctx.fillStyle = ya ? C.texto : '#4a5263'; ctx.fillText(`${ya ? '●' : '○'}  ${m.label}`, x, y);
    ctx.textAlign = 'right'; ctx.fillText(`${dt >= 0 ? '+' : '−'}${f(Math.abs(dt), 2)} s`, xr, y); y += 42;
  }
  ctx.textAlign = 'left';
  // leyenda
  y = B.y + B.h - 150;
  ctx.fillStyle = C.borde; ctx.fillRect(x, y - 34, B.w - 60, 2);
  ctx.font = `600 28px ${FUENTE}`;
  tag(ctx, x, y, true); linea(ctx, [[x + 52, y], [x + 132, y]], C.texto, 5, false);
  ctx.fillStyle = C.texto; ctx.fillText('Medido: punto visto en el video', x + 150, y);
  y += 50;
  tag(ctx, x, y, false); linea(ctx, [[x + 52, y], [x + 132, y]], C.texto, 5, true);
  ctx.fillStyle = C.texto; ctx.fillText('Estimado: modelo (C. masa), velocidades, ajuste del vuelo o punto tapado', x + 150, y);
  y += 50;
  ctx.fillStyle = C.suave; ctx.font = `600 24px ${FUENTE}`;
  ctx.fillText(`Toma lateral 2D. Escala ±${f(100 * 1.96 * S.sc.rel, 1)} % por marcar cada punto con 1 px de error.${S.vuelo && Number.isFinite(S.vuelo.g) ? ` Control: gravedad del vuelo ${f(S.vuelo.g, 1)} m/s² (real 9,8).` : ''}`, x, y);
}

// gráficos por distancia: la curva completa tenue y la parte recorrida encendida, con el cursor
function graficos(ctx, k, S) {
  const B = CAJA.graf, n = 4, gap = 24, w = (B.w - gap * (n - 1)) / n;
  const C_ = S.cuadros;
  const def = [
    { t: 'Altura (m)', series: [{ c: C.cadera, v: (d) => d.cad?.[1], ok: (d) => d.cadOk, n: 'Cadera' }, { c: C.cm, v: (d) => d.cm?.[1], ok: () => false, n: 'C. masa' }] },
    { t: 'Velocidad horizontal Vx (m/s)', series: [{ c: C.vx, v: (d) => (Number.isFinite(d.vx) ? Math.abs(d.vx) : NaN), ok: () => false, n: 'C. masa' }] },
    { t: 'Velocidad vertical Vy (m/s)', series: [{ c: C.vy, v: (d) => d.vy, ok: () => false, n: 'C. masa' }] },
    { t: 'Ángulos (°)', series: [{ c: C.cadera, v: (d) => d.angs.cadera.v, ok: (d) => d.angs.cadera.ok, n: 'Cadera' }, { c: '#e8ecf3', v: (d) => d.angs.rodilla.v, ok: (d) => d.angs.rodilla.ok, n: 'Rodilla' }, { c: C.naranja, v: (d) => d.angs.codo.v, ok: (d) => d.angs.codo.ok, n: 'Codo' }] },
  ];
  const xs = C_.map(d => d.x).filter(Number.isFinite);
  const xa = Math.min(...xs), xb = Math.max(...xs, xa + 0.5);
  def.forEach((g, gi) => {
    const bx = B.x + gi * (w + gap), b = { x: bx, y: B.y, w, h: B.h };
    caja(ctx, b, g.t);
    const vals = g.series.flatMap(s => C_.map(s.v)).filter(Number.isFinite);
    let ya = Math.min(...vals), yb = Math.max(...vals); if (!vals.length) { ya = 0; yb = 1; }
    if (g.t.startsWith('Velocidad vertical')) { const m = Math.max(Math.abs(ya), Math.abs(yb), 0.5); ya = -m; yb = m; }
    const pad = (yb - ya) * 0.12 || 0.5; ya -= pad; yb += pad;
    const L = bx + 90, R = bx + w - 24, Tp = B.y + 62, Bt = B.y + B.h - 44;
    const X = (v) => L + (v - xa) / (xb - xa) * (R - L), Y = (v) => Bt - (v - ya) / (yb - ya) * (Bt - Tp);
    ctx.strokeStyle = C.grilla; ctx.lineWidth = 2; ctx.fillStyle = C.suave; ctx.font = `600 22px ${FUENTE}`; ctx.textBaseline = 'middle'; ctx.textAlign = 'right';
    for (let q = 0; q <= 3; q++) { const v = ya + (yb - ya) * q / 3, yy = Y(v); ctx.beginPath(); ctx.moveTo(L, yy); ctx.lineTo(R, yy); ctx.stroke(); ctx.fillText(f(v, Math.abs(yb - ya) > 20 ? 0 : 1), L - 10, yy); }
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    const pasoX = xb - xa < 3 ? 0.5 : 1;
    for (let m = Math.ceil(xa / pasoX) * pasoX; m <= xb + 1e-9; m += pasoX) { const xx = X(m); ctx.beginPath(); ctx.moveTo(xx, Tp); ctx.lineTo(xx, Bt); ctx.stroke(); ctx.fillText(`${f(Math.abs(m) < 1e-9 ? 0 : m, m % 1 ? 1 : 0)} m`, xx, Bt + 8); }
    if (ya < 0 && yb > 0) linea(ctx, [[L, Y(0)], [R, Y(0)]], '#3a4150', 2, false);
    // momentos: despegue y entrada
    for (const [kk, lab] of [[S.kD, 'Despegue'], [S.kE, 'Entrada']]) {
      const xv = C_[kk].x; if (!Number.isFinite(xv)) continue;
      linea(ctx, [[X(xv), Tp], [X(xv), Bt]], 'rgba(255,107,53,.55)', 2, true);
      ctx.fillStyle = C.naranja; const an = ctx.measureText(lab).width; ctx.textAlign = 'left'; ctx.fillText(lab, X(xv) + 6 + an > R ? X(xv) - 6 - an : X(xv) + 6, Tp + 2 + (kk === S.kE ? 28 : 0));
    }
    for (const s of g.series) {
      const todo = C_.map(d => (Number.isFinite(s.v(d)) && Number.isFinite(d.x) ? [X(d.x), Y(s.v(d)), s.ok(d)] : null));
      ctx.save(); ctx.globalAlpha = 0.22; serie(ctx, todo, s.c, 3); ctx.restore();
      serie(ctx, todo.slice(0, k + 1), s.c, 5);
      const p = todo[k]; if (p) { ctx.beginPath(); ctx.arc(p[0], p[1], 9, 0, 7); ctx.fillStyle = s.c; ctx.fill(); }
    }
    // cursor
    const xc = C_[k].x; if (Number.isFinite(xc)) linea(ctx, [[X(xc), Tp], [X(xc), Bt]], 'rgba(255,255,255,.5)', 2, false);
    // leyenda de las series
    ctx.textAlign = 'right'; ctx.textBaseline = 'top'; ctx.font = `700 22px ${FUENTE}`;
    let lx = bx + w - 24;
    for (const s of g.series.slice().reverse()) { ctx.fillStyle = s.c; ctx.fillText(s.n, lx, B.y + 20); lx -= ctx.measureText(s.n).width + 24; }
    ctx.textAlign = 'left';
  });
}

// rango del esqueleto digital: todo lo que se mueve en la salida, con algo de aire
function rangoEsqueleto(S) {
  const T = S.r.tracks; let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const c of S.cuadros) for (const j of [0, 11, 12, 15, 16, 23, 24, 27, 28, 31, 32]) {
    const x = T[j].x[c.i], y = T[j].y[c.i]; if (!Number.isFinite(x)) continue;
    const m = S.aM(S.aBase(c.i, [x, y])); x0 = Math.min(x0, m[0]); x1 = Math.max(x1, m[0]); y0 = Math.min(y0, m[1]); y1 = Math.max(y1, m[1]);
  }
  if (!Number.isFinite(x0)) { x0 = 0; x1 = S.D; y0 = -1; y1 = 1; }
  if (S.dir > 0) x0 = Math.min(x0, -0.3); else x1 = Math.max(x1, 0.3);
  return { x0: x0 - 0.3, x1: x1 + 0.3, y0: Math.min(y0, -0.4) - 0.1, y1: Math.max(y1, 0.4) + 0.15 };
}

function cuadrosDeSalida(S, lento) {
  const out = [];
  for (let k = 0; k < S.cuadros.length; k++) {
    const t = S.cuadros[k].t, t2 = S.cuadros[k + 1]?.t ?? t + 1 / S.fps;
    out.push({ k, dur: Math.max(1 / 240, (t2 - t) * lento), pausa: false });
    if (k === S.kE) out.push({ k, dur: PAUSA_ENTRADA, pausa: true });
  }
  return out;
}

// ---------- panel ----------
// o: { r, rows, cam, url (video), file, nombre, fecha, marcas (escala guardada), onMarcas(m) }
export async function abrirVideoSalida(o) {
  document.querySelector('.gv')?.remove();
  const box = document.createElement('div');
  box.className = 'gv sv';
  box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'Video de la salida con datos');
  box.innerHTML = `<div class="gv-head"><b>Video de la salida con datos (4K)</b><button type="button" class="gv-x" aria-label="Cerrar">✕</button></div>
    <div class="gv-body"><p class="fine gv-estado" role="status">Preparando…</p></div>`;
  document.body.append(box);
  document.documentElement.classList.add('gv-abierto');
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.preload = 'auto'; video.src = o.url;
  let abort = null, cerrado = false;
  const cerrar = () => { cerrado = true; abort?.abort(); box.remove(); document.documentElement.classList.remove('gv-abierto'); };
  box.querySelector('.gv-x').onclick = cerrar;
  const estado = box.querySelector('.gv-estado');
  try {
    await new Promise((res, rej) => { if (video.readyState >= 2) return res(); video.onloadeddata = res; video.onerror = () => rej(new Error('No se pudo abrir el video.')); setTimeout(() => rej(new Error('El video tardó demasiado en abrir.')), 15000); });
    const r = o.r, rows = o.rows;
    const logo = await new Promise(res => { const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = new URL('icons/teambull-192.png', BASE).href; });
    let guard = {}; try { guard = JSON.parse(localStorage.getItem(CLAVE) || '{}'); } catch {}
    const st = { info: { nombre: o.nombre || '', fecha: (o.fecha || new Date().toISOString().slice(0, 10)).split('-').reverse().join('/') }, lento: +(guard.lento || 2), S: null, rangoEsq: null };
    let marcas = o.marcas ? { ...o.marcas } : null;
    const mom = (l) => rows.find(m => m.label === l);
    const fEscala = marcas?.frame ?? mom('Despegue de los pies')?.frame ?? 0;
    if (cerrado) return;
    const vw = r.meta.width, vh = r.meta.height;
    box.querySelector('.gv-body').innerHTML = `
      <div class="sv-paso"><b>1 · Escala con los metros rojos de la corchera</b>
        <p class="fine">Tocá en el video <b>el principio del rojo en la pared (0 m)</b> y después <b>el final del rojo</b>. Tocá sobre la corchera más cercana al nadador. Podés arrastrar cada punto para ajustarlo.</p>
        <div class="gv-vista sv-marcar"><canvas class="sv-esc" width="${vw}" height="${vh}"></canvas></div>
        <div class="gv-mover"><span class="fine">Cuadro</span><input type="range" class="gv-seek sv-esc-seek" min="0" max="${r.times.length - 1}" value="${fEscala}" aria-label="Cuadro para marcar la escala">
          <label class="sv-d">Largo del rojo <input type="text" inputmode="decimal" class="sv-dist" value="${String(marcas?.D ?? 5).replace('.', ',')}"> m</label></div>
        <div class="gv-acciones"><button type="button" class="btn small sv-borrar">Marcar de nuevo</button><span class="fine sv-esc-msg"></span></div>
      </div>
      <div class="sv-paso sv-paso-mom"><b>2 · Momentos exactos</b>
        <p class="fine">Revisá cuadro por cuadro: el despegue es el último cuadro con el pie en el bloque; la entrada, el primer cuadro en que la mano toca el agua.</p>
        <div class="sv-mom" data-mom="Despegue de los pies"><span>Despegue</span><button type="button" class="btn small" data-paso="-1" aria-label="Un cuadro antes">−1</button><b class="mono"></b><button type="button" class="btn small" data-paso="1" aria-label="Un cuadro después">+1</button><button type="button" class="linkish" data-ver>Ver</button></div>
        <div class="sv-mom" data-mom="Entrada de las manos"><span>Entrada de la mano</span><button type="button" class="btn small" data-paso="-1" aria-label="Un cuadro antes">−1</button><b class="mono"></b><button type="button" class="btn small" data-paso="1" aria-label="Un cuadro después">+1</button><button type="button" class="linkish" data-ver>Ver</button></div>
        <div class="gv-acciones"><button type="button" class="btn small sv-mano">Tocar dónde entró la mano</button><span class="fine sv-mano-msg"></span></div>
      </div>
      <div class="sv-paso sv-paso2"><b>3 · Así queda</b>
        <div class="gv-vista"><canvas class="gv-cv sv-cv" width="1920" height="1080"></canvas></div>
        <div class="gv-mover"><button type="button" class="btn small gv-play">▶ Ver cómo queda</button><input type="range" class="gv-seek sv-seek" min="0" max="1000" value="0" aria-label="Mover el video"></div>
        <div class="gv-lento"><span class="fine">Velocidad del video:</span><button type="button" class="btn small" data-lento="1">Normal</button><button type="button" class="btn small" data-lento="2">×½</button><button type="button" class="btn small" data-lento="4">×¼</button></div>
        <p class="fine">En la entrada de la mano la imagen queda quieta ${f(PAUSA_ENTRADA, 1)} s con el ángulo del cuerpo con el agua. M = medido en el video; E = estimado (centro de masa por segmentos del cuerpo, velocidades, puntos tapados). Vale con toma lateral y cámara a la altura del nadador.</p>
      </div>
      <p class="fine gv-estado" role="status"></p>
      <div class="gv-acciones sv-acciones">${canExportClip() ? '<button type="button" class="btn primary gv-armar">Armar el video 4K</button>' : '<p class="notice">Este navegador no puede armar videos. Probá con Safari actualizado o con Chrome.</p>'}</div>`;
    const cvE = box.querySelector('.sv-esc'), xE = cvE.getContext('2d');
    const segE = box.querySelector('.sv-esc-seek'), msgE = box.querySelector('.sv-esc-msg'), dist = box.querySelector('.sv-dist');
    const cv = box.querySelector('.sv-cv'), ctx = cv.getContext('2d');
    const est = box.querySelector('.gv-estado'), seek = box.querySelector('.sv-seek'), acciones = box.querySelector('.sv-acciones');
    const paso2 = box.querySelector('.sv-paso2');
    let fE = +segE.value, pts = marcas ? [marcas.p1, marcas.p2] : [];
    if (marcas && marcas.frame !== fE) { fE = marcas.frame; segE.value = fE; }
    let mano = marcas?.mano || null, modo = 'escala';
    // momentos que se pueden correr un cuadro desde acá (se avisan a Técnica con onMomento)
    let filas = rows.map(m => ({ ...m }));
    const filaDe = (l) => filas.find(m => m.label === l);
    const msgMano = box.querySelector('.sv-mano-msg');
    const pintarMom = () => {
      box.querySelectorAll('.sv-mom').forEach(el => { const fl = filaDe(el.dataset.mom); el.querySelector('b').textContent = fl ? `cuadro ${fl.frame + 1}` : '–'; });
      msgMano.textContent = mano && mano.frame === filaDe('Entrada de las manos')?.frame ? 'Mano marcada a mano en ese cuadro.' : 'Si la mano marcada no es la de la entrada, tocala vos.';
    };
    const cache = (r.__poseSalida ||= new Map());
    let rAf = r;
    const afinar = async () => {
      const tr = tramoDe(r, filas); if (!tr) return;
      est.textContent = 'Afinando la pose del nadador en la salida…';
      try {
        await afinarPose(video, r, Math.max(0, tr.i0 - 3), tr.i1, cache, { onProgress: (k, n, mod) => { est.textContent = `Afinando la pose cuadro por cuadro (${mod === 'heavy' ? 'modelo preciso' : 'modelo estándar'})… ${k}/${n}`; } });
        rAf = conPoseAfinada(r, cache);
        est.textContent = '';
      } catch (e) { rAf = r; est.textContent = 'No se pudo afinar la pose en este equipo; se usa la del análisis. ' + (e?.message || ''); }
    };

    const dibujarEscala = async () => {
      const k = vw / 900;
      if (modo === 'mano') {
        const fr = filaDe('Entrada de las manos').frame;
        await seekVideo(video, r.times[fr] + 0.5 / (r.meta.sourceFps || r.meta.fps));
        xE.drawImage(video, 0, 0, vw, vh);
        msgE.textContent = `Cuadro ${fr + 1} (entrada): tocá la punta de la mano donde toca el agua.`;
        return;
      }
      await seekVideo(video, r.times[fE] + 0.5 / (r.meta.sourceFps || r.meta.fps));
      xE.drawImage(video, 0, 0, vw, vh);
      if (pts.length === 2) { xE.strokeStyle = C.rojo; xE.lineWidth = 5 * k; xE.beginPath(); xE.moveTo(...pts[0]); xE.lineTo(...pts[1]); xE.stroke(); }
      pts.forEach((p, q) => {
        xE.beginPath(); xE.arc(p[0], p[1], 9 * k, 0, 7); xE.fillStyle = q ? C.rojo : '#fff'; xE.fill(); xE.strokeStyle = '#000'; xE.lineWidth = 2 * k; xE.stroke();
        xE.font = `800 ${Math.round(18 * k)}px ${FUENTE}`; xE.fillStyle = '#fff'; xE.strokeStyle = '#000'; xE.lineWidth = 4 * k;
        const t = q ? `${dist.value.replace('.', ',')} m` : '0 m (pared)'; xE.strokeText(t, p[0] + 12 * k, p[1] - 12 * k); xE.fillText(t, p[0] + 12 * k, p[1] - 12 * k);
      });
      msgE.textContent = pts.length === 0 ? 'Tocá el principio del rojo (pared).' : pts.length === 1 ? 'Ahora tocá el final del rojo.' : '';
    };
    const posEn = (e) => { const b = cvE.getBoundingClientRect(); return [(e.clientX - b.left) / b.width * vw, (e.clientY - b.top) / b.height * vh]; };
    let arrastro = -1;
    cvE.onpointerdown = (e) => {
      if (modo === 'mano') { mano = { frame: filaDe('Entrada de las manos').frame, p: posEn(e) }; modo = 'escala'; box.querySelector('.sv-mano').classList.remove('primary'); cambioEscala(); return; }
      const p = posEn(e), tol = vw / 25;
      arrastro = pts.findIndex(q => Math.hypot(q[0] - p[0], q[1] - p[1]) < tol);
      if (arrastro < 0 && pts.length < 2) { pts.push(p); arrastro = -1; cambioEscala(); }
      if (arrastro >= 0) cvE.setPointerCapture(e.pointerId);
    };
    cvE.onpointermove = (e) => { if (arrastro < 0) return; pts[arrastro] = posEn(e); dibujarEscala(); };
    cvE.onpointerup = () => { if (arrastro >= 0) { arrastro = -1; cambioEscala(); } };
    segE.oninput = () => { fE = +segE.value; if (pts.length) { pts = []; } cambioEscala(); };
    dist.onchange = () => cambioEscala();
    box.querySelector('.sv-borrar').onclick = () => { pts = []; modo = 'escala'; cambioEscala(); };
    box.querySelector('.sv-mano').onclick = (e) => { modo = modo === 'mano' ? 'escala' : 'mano'; e.currentTarget.classList.toggle('primary', modo === 'mano'); box.querySelector('.sv-esc').scrollIntoView({ block: 'center' }); dibujarEscala(); };
    box.querySelectorAll('.sv-mom').forEach(el => {
      el.querySelectorAll('[data-paso]').forEach(b => b.onclick = async () => {
        const f0 = filaDe(el.dataset.mom); if (!f0) return;
        const nf = Math.max(0, Math.min(r.times.length - 1, f0.frame + +b.dataset.paso));
        const nuevo = { ...f0, frame: nf, t: r.times[nf] };
        const otras = filas.filter(m => m !== f0);
        if (el.dataset.mom === 'Entrada de las manos' && nf <= filaDe('Despegue de los pies').frame) return;
        if (el.dataset.mom === 'Despegue de los pies' && nf >= filaDe('Entrada de las manos').frame) return;
        filas = [...otras, nuevo].sort((a, c) => a.frame - c.frame);
        o.onMomento?.(el.dataset.mom, f0.frame, nf);
        parar(); limpiarListo();
        await afinar();
        recalcular();
        const j = el.dataset.mom === 'Entrada de las manos' ? salidas.findIndex(s2 => s2.pausa) : st.S ? st.S.kD : 0;
        seek.value = Math.round(1000 * Math.max(0, j) / Math.max(1, salidas.length - 1));
        await vistaEn(idxSeek());
      });
      el.querySelector('[data-ver]').onclick = async () => {
        if (!st.S) return; const f0 = filaDe(el.dataset.mom);
        const j = salidas.findIndex(s2 => st.S.cuadros[s2.k].i === f0.frame);
        seek.value = Math.round(1000 * Math.max(0, j) / Math.max(1, salidas.length - 1)); parar(); await vistaEn(idxSeek());
        box.querySelector('.sv-cv').scrollIntoView({ block: 'center' });
      };
    });

    let salidas = [];
    const recalcular = () => {
      const D = parseFloat(dist.value.replace(',', '.'));
      marcas = pts.length === 2 && D > 0 ? { p1: pts[0], p2: pts[1], D, frame: fE, mano } : null;
      o.onMarcas?.(marcas);
      pintarMom();
      const S = prepararSalida(rAf, filas, o.cam, marcas);
      if (S.error) { st.S = null; est.textContent = S.error; paso2.hidden = true; acciones.hidden = true; return false; }
      st.S = S; st.rangoEsq = rangoEsqueleto(S);
      try { if (localStorage.getItem('tb-debug')) window.__tbSalida = { r: S.r, S }; } catch {} est.textContent = ''; paso2.hidden = false; acciones.hidden = false;
      salidas = cuadrosDeSalida(S, st.lento);
      return true;
    };
    const dibujarEn = async (sal, destino = ctx) => {
      const c = st.S.cuadros[sal.k];
      await seekVideo(video, c.t + 0.5 / (r.meta.sourceFps || r.meta.fps));
      pintar(destino, sal.k, st, { video, pausa: sal.pausa, logo });
    };
    let ocupado = false, pendiente = null;
    const vistaEn = async (idx) => {
      if (!st.S) return;
      pendiente = idx; if (ocupado) return;
      ocupado = true;
      while (pendiente != null) { const i = pendiente; pendiente = null; await dibujarEn(salidas[Math.max(0, Math.min(salidas.length - 1, i))]); }
      ocupado = false;
      await dibujarEscala();
    };
    const idxSeek = () => Math.round(+seek.value / 1000 * (salidas.length - 1));
    const cambioEscala = async () => {
      parar(); limpiarListo();
      const ok = recalcular();
      await dibujarEscala();
      if (ok) { const j = salidas.findIndex(s => s.pausa); seek.value = Math.round(1000 * Math.max(0, j) / Math.max(1, salidas.length - 1)); await vistaEn(idxSeek()); }
    };
    seek.oninput = () => { parar(); vistaEn(idxSeek()); };
    let jugando = null;
    const parar = () => { if (jugando) { jugando.abort(); jugando = null; box.querySelector('.gv-play').textContent = '▶ Ver cómo queda'; } };
    box.querySelector('.gv-play').onclick = async () => {
      if (jugando) return parar();
      const ac = new AbortController(); jugando = ac;
      box.querySelector('.gv-play').textContent = '❚❚ Pausa';
      let i = idxSeek(); if (i >= salidas.length - 1) i = 0;
      for (; i < salidas.length && !ac.signal.aborted; i++) {
        const t0 = performance.now();
        await dibujarEn(salidas[i]);
        seek.value = Math.round(1000 * i / Math.max(1, salidas.length - 1));
        const falta = salidas[i].dur * 1000 - (performance.now() - t0);
        if (falta > 0) await new Promise(res => setTimeout(res, falta));
      }
      if (jugando === ac) parar();
    };
    const marcarLento = () => box.querySelectorAll('[data-lento]').forEach(b => b.classList.toggle('primary', +b.dataset.lento === st.lento));
    marcarLento();
    box.querySelectorAll('[data-lento]').forEach(b => b.onclick = () => { st.lento = +b.dataset.lento; try { localStorage.setItem(CLAVE, JSON.stringify({ lento: st.lento })); } catch {} marcarLento(); recalcular(); limpiarListo(); vistaEn(idxSeek()); });
    const botonArmar = acciones.innerHTML;
    const limpiarListo = () => { if (!abort && acciones.querySelector('.gv-compartir, .gv-bajar')) { acciones.innerHTML = botonArmar; enlazarArmar(); } };
    const enlazarArmar = () => {
      const b = acciones.querySelector('.gv-armar'); if (!b) return;
      b.onclick = async () => {
        parar(); if (abort || !st.S) return;
        abort = new AbortController();
        acciones.innerHTML = '<div class="gv-barra"><i></i></div><button type="button" class="btn small gv-cancelar">Cancelar</button>';
        acciones.querySelector('.gv-cancelar').onclick = () => abort?.abort();
        const barra = acciones.querySelector('.gv-barra i');
        box.querySelectorAll('[data-lento], .gv-play, .gv-seek, .sv-borrar, .sv-dist').forEach(x => { x.disabled = true; });
        try {
          let out = null, ultimoError = null, tam = null;
          for (const [w, h] of TAMANOS) { // 4K; si el celular no lo codifica, 1440p o 1080p
            try {
              const frames = salidas.map(sal => ({ dur: sal.pausa ? 1 / 30 : sal.dur, hold: sal.pausa ? PAUSA_ENTRADA - 1 / 30 : 0, prepare: async () => { const c = st.S.cuadros[sal.k]; await seekVideo(video, c.t + 0.5 / (r.meta.sourceFps || r.meta.fps)); }, draw: (x) => pintar(x, sal.k, st, { video, pausa: sal.pausa, logo }) }));
              out = await encodeClip({ width: w, height: h, frames, signal: abort.signal, onProgress: (p) => { barra.style.width = `${Math.round(100 * p)}%`; est.textContent = `Armando el video ${h === 2160 ? '4K' : `${h}p`}… ${Math.round(100 * p)} %`; } });
              tam = [w, h]; break;
            } catch (e) { if (e?.name === 'AbortError') throw e; ultimoError = e; }
          }
          if (!out) throw ultimoError || new Error('No se pudo codificar.');
          const limpio = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w]+/g, '_').replace(/^_|_$/g, '').toLowerCase();
          const nombre = `teambull_salida_${limpio(o.nombre) || 'nadador'}_${(o.fecha || new Date().toISOString().slice(0, 10))}${tam[1] === 2160 ? '_4k' : ''}.mp4`;
          const file = new File([out.blob], nombre, { type: 'video/mp4' });
          est.textContent = `Listo: ${tam[1] === 2160 ? '4K (3840×2160)' : `${tam[0]}×${tam[1]} (este equipo no pudo 4K)`}, ${f(out.seconds, 1)} s, ${f(out.blob.size / 1048576, 1)} MB.`;
          acciones.innerHTML = `${navigator.canShare?.({ files: [file] }) ? '<button type="button" class="btn primary gv-compartir">Compartir (WhatsApp, Instagram…)</button>' : ''}<button type="button" class="btn gv-bajar">Descargar el video</button><button type="button" class="linkish gv-otra">Cambiar algo y armarlo de nuevo</button>`;
          const sh = acciones.querySelector('.gv-compartir');
          if (sh) sh.onclick = () => navigator.share({ files: [file] }).catch(() => {});
          acciones.querySelector('.gv-bajar').onclick = async () => {
            if (navigator.canShare?.({ files: [file] }) && /iPhone|iPad|Android/i.test(navigator.userAgent)) { navigator.share({ files: [file] }).catch(() => {}); return; }
            const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = nombre; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
          };
          acciones.querySelector('.gv-otra').onclick = () => { acciones.innerHTML = botonArmar; enlazarArmar(); est.textContent = ''; };
          box.__salida = { blob: out.blob, nombre, tam };
        } catch (e) {
          est.textContent = e?.name === 'AbortError' ? 'Cancelado.' : 'No se pudo armar el video: ' + (e?.message || e);
          acciones.innerHTML = botonArmar; enlazarArmar();
        } finally {
          abort = null;
          box.querySelectorAll('[data-lento], .gv-play, .gv-seek, .sv-borrar, .sv-dist').forEach(x => { x.disabled = false; });
        }
      };
    };
    enlazarArmar();
    pintarMom();
    await afinar();
    await cambioEscala();
  } catch (e) {
    estado.textContent = 'No se pudo preparar el video: ' + (e?.message || e);
  }
}
