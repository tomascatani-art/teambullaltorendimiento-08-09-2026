// Pantalla Gym: velocidad de la barra (seguimiento del disco) y saltos (tiempo de vuelo) sobre un video
// ya filmado, con guardado en la ficha del deportista. El cálculo está en gym.js.
import { store } from './store.js';
import { readFrameTimes, probeFrameTimes } from './pose.js';
import { seekVideo } from './clip.js';
import { trackForward, cutPatch, matchPatch } from './track.js';
import { openLink, newCode } from './gym-link.js';
import { fpsHint, fpsVerdict, GUIDE, halfFrameMs, jumpErrCm } from './fpsguide.js';
import { unlock, beep } from './beep.js';
import { detectJump } from './jumpauto.js';
import { filmGuide } from './filmguide.js';
// la pantalla del deportista se carga junto con el resto (no aparte al tocar el botón): si la app se
// actualiza mientras está abierta, así nunca se mezcla un archivo nuevo con los viejos ya cargados
import { openScreen, closeScreen } from './gym-screen.js';
import { abrirVideoDatos, pathParaGuardar, pathDeGuardado } from './gym-video.js';
import { EXERCISES, ZONES, PRACTICE, DEFICIT_LIMIT, zoneOf, practiceOf, faseVivo, seriesDeficit, effectiveSet, PLATE_MM, CORTES, corteSerie, barScale, barPath, analyzeBar, barSaved, jumpHeight, dropJump, fvProfile, loadVelocity, velocidadDelMaximo, repsEnReserva, rmPorDia, tendenciaRM } from './gym.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const f = (v, d = 2) => (Number.isFinite(v) ? v.toLocaleString('es-AR', { minimumFractionDigits: d, maximumFractionDigits: d }) : '–');
const num = (s) => { const v = parseFloat(String(s ?? '').replace(',', '.')); return Number.isFinite(v) ? v : NaN; };
const today = () => new Date().toISOString().slice(0, 10);
const corteId = () => $('gy-corte')?.value || 'def';

export const JUMPS = {
  cmj: { label: 'Con contramovimiento (CMJ)' },
  sj: { label: 'Sin contramovimiento (SJ)' },
  abk: { label: 'Con brazos (Abalakov)' },
  drop: { label: 'Con caída desde cajón (drop jump)' },
  loaded: { label: 'Con carga (para el perfil fuerza-velocidad)' },
};

let H = null, ready = false;
const S = { mode: 'bar', sound: true, live: null, file: null, url: null, times: null, frameDur: 1 / 30, W: 0, Hh: 0, tool: null, scale: null, scalePts: [], pts: [], res: null, abort: null, jumps: [], marks: {}, hint: '', auto: null, lupa: false, lupaPt: null, zoom: 1, zv: null, zm: null, disco: null, recorte: null, comprimido: '', evId: null, date: '', keepVid: true, sesion: [], rango: { a: null, b: null } };
const video = () => $('gy-video'), overlay = () => $('gy-overlay');
window.__swimGym = S; // para las pruebas automáticas
// Deshacer: copia de lo marcado antes de cada cambio (disco, punto seguido, correcciones, saltos)
const hist = [];
function snap() {
  hist.push(JSON.stringify({ scalePts: S.scalePts, scale: S.scale, pts: S.pts, marks: S.marks, jumps: S.jumps, rango: S.rango }));
  if (hist.length > 40) hist.shift();
}
function undo() {
  const h = hist.pop();
  if (!h || S.abort) return;
  Object.assign(S, JSON.parse(h));
  S.tool = null; S.hint = 'Se deshizo el último cambio.';
  compute(); panel(); draw();
}
window.__swimGym = S; // para las pruebas automáticas

const frameAt = (t) => {
  if (!S.times) return Math.floor(t / S.frameDur + 1e-4);
  let lo = 0, hi = S.times.length - 1;
  // el cuadro que se ve: el último que empezó (al buscar se va a la mitad del cuadro)
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (S.times[m] <= t + 1e-4) lo = m; else hi = m - 1; }
  return lo;
};
const timeOf = (i) => (S.times ? S.times[Math.max(0, Math.min(S.times.length - 1, i))] : i * S.frameDur);
// fin real según los cuadros leídos del archivo, para la barra del video (ver videobar.js)
function marcarFin() { const pl = $('gy-player'); if (!pl) return; pl.__fin = S.times?.length ? S.times[S.times.length - 1] + S.frameDur : null; pl.dispatchEvent(new Event('vb-rango')); }
const nFrames = () => (S.times ? S.times.length : Math.floor((video().duration || 0) / S.frameDur));
const curFrame = () => frameAt(video().currentTime);
const seekFrame = (i) => seekVideo(video(), timeOf(Math.max(0, Math.min(nFrames() - 1, i))) + S.frameDur * 0.5).then(draw);

export function initGym(helpers) {
  H = helpers;
  if (ready) return;
  ready = true;
  // los botones de medir van debajo del video (más cerca del pulgar); en pantalla completa, sobre el video
  const ubicarHerramientas = () => {
    const pl = $('gy-player'), t = $('gy-tools');
    if (!pl || !t) return;
    const full = pl.classList.contains('vb-full');
    if (full && t.parentElement !== pl) pl.appendChild(t);
    else if (!full && t.parentElement === pl) pl.after(t);
    t.__volver?.();
    t.classList.toggle('gy-afuera', !full);
  };
  ubicarHerramientas();
  new MutationObserver(ubicarHerramientas).observe($('gy-player'), { attributes: true, attributeFilter: ['class'] });
  const groups = [...new Set(Object.values(EXERCISES).map(e => e.group))];
  $('gy-ex').innerHTML = groups.map(g => `<optgroup label="${esc(g)}">${Object.entries(EXERCISES).filter(([, e]) => e.group === g).map(([k, e]) => `<option value="${k}">${esc(e.label)}</option>`).join('')}</optgroup>`).join('');
  $('gy-ex').onchange = () => { if (S.mode === 'bar' && S.res) panel(); };
  // corte de la serie elegido (queda guardado en este dispositivo)
  const corte = $('gy-corte');
  if (corte) {
    corte.innerHTML = CORTES.map(c => `<option value="${c.id}">${esc(c.label)}</option>`).join('');
    try { const g = localStorage.getItem('tb_gym_corte'); if (CORTES.some(c => c.id === g)) corte.value = g; } catch {}
    corte.onchange = () => { try { localStorage.setItem('tb_gym_corte', corte.value); } catch {} if (S.mode === 'bar' && S.res) panel(); sendState(true); };
  }
  $('gy-jtype').innerHTML = Object.entries(JUMPS).map(([k, j]) => `<option value="${k}">${esc(j.label)}</option>`).join('');
  document.querySelectorAll('[data-gymode]').forEach(b => b.onclick = () => setMode(b.dataset.gymode));
  $('gy-file').onchange = $('gy-rec').onchange = async (e) => { const file = e.target.files[0]; e.target.value = ''; if (file) await load(file); };
  $('gy-prev').onclick = () => { video().pause(); seekFrame(curFrame() - 1); };
  $('gy-next').onclick = () => { video().pause(); seekFrame(curFrame() + 1); };
  $('gy-play').onclick = () => { const v = video(); if (v.paused) { v.playbackRate = +$('gy-speed').value; v.play().catch(() => {}); } else v.pause(); };
  $('gy-speed').onchange = () => { video().playbackRate = +$('gy-speed').value; };
  const v = video();
  ['timeupdate', 'seeked', 'play', 'pause'].forEach(ev => v.addEventListener(ev, draw));
  v.addEventListener('play', () => { const tick = () => { if (!v.paused) { draw(); requestAnimationFrame(tick); } }; requestAnimationFrame(tick); });
  overlay().addEventListener('pointerdown', onTap);
  gestos();
  $('gy-player').addEventListener('vb-cerrar', cerrarVideo);
  window.addEventListener('resize', () => { if (S.file) draw(); });
  $('gy-jtype').onchange = () => panel();
  $('gy-live').onclick = () => startLive();
  $('gy-fullscreen').onclick = () => {
    const pl = $('gy-player');
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    else {
      const r = (pl.requestFullscreen || pl.webkitRequestFullscreen)?.call(pl);
      // en el celular, un video horizontal se ve mejor acostado
      Promise.resolve(r).then(() => { if (S.W > S.Hh) screen.orientation?.lock?.('landscape').catch(() => {}); }).catch(() => {});
    }
  };
  document.addEventListener('fullscreenchange', () => setTimeout(draw, 50));
  $('gy-screen').onclick = () => { stopLive(); openScreen(); };
  cajaCodigo();
  $('gy-athlete').addEventListener('change', () => { cargarDatos().then(() => { if (S.mode === 'jump' || S.res) panel(); }); });
  cargarDatos();
  setMode('bar');
}

// ---------- datos del deportista (peso, pierna, cadera): se recuerdan por deportista ----------
const DATOS_KEY = 'tb-gym-datos-v1';
const leerDatos = () => { try { return JSON.parse(localStorage.getItem(DATOS_KEY) || '{}'); } catch { return {}; } };
function guardarDatos() {
  const aid = $('gy-athlete')?.value;
  if (!aid) return;
  const d = leerDatos();
  d[aid] = { mass: S.mass ?? '', leg: S.leg ?? '', squat: S.squat ?? '' };
  try { localStorage.setItem(DATOS_KEY, JSON.stringify(d)); } catch { /* sin espacio: no se recuerda */ }
}
async function cargarDatos() {
  const aid = $('gy-athlete')?.value;
  S.evsAlumno = [];
  if (!aid) return;
  const g = leerDatos()[aid] || {};
  let ult = null, ath = null;
  try {
    const evs = await store.listEvaluations(aid);
    S.evsAlumno = (evs || []).filter(e => e.kind === 'gym' && e.data?.type === 'bar');
    ult = (evs || []).filter(e => e.kind === 'gym' && e.data?.type === 'jump' && (e.data.mass || e.data.hpo)).sort((a, b) => String(b.date).localeCompare(String(a.date)))[0]?.data || null;
  } catch { /* sin evaluaciones */ }
  try { ath = await store.getAthlete(aid); } catch { /* sin ficha */ }
  const txt = (v) => (Number.isFinite(+v) && +v > 0 ? String(v).replace('.', ',') : '');
  S.mass = g.mass || txt(ult?.mass) || txt(ath?.mass) || '';
  S.leg = g.leg || txt(ult?.leg) || '';
  S.squat = g.squat || txt(ult?.squat) || '';
  S.hpoGuardado = ult?.hpo ? String(ult.hpo) : '';
  S.hpo = hpoDe(S.leg, S.squat);
}

// ---------- marcado automático ----------
async function autoMarcar() {
  if (!S.file || S.auto?.busy) return;
  const v = video(); v.pause();
  const drop = $('gy-jtype').value === 'drop';
  const abort = new AbortController();
  S.auto = { busy: true, prog: 0, abort };
  panel();
  const vuelta = curFrame();
  try {
    const r = await detectJump(v, S.times, S.frameDur, {
      drop, signal: abort.signal, landmarker: window.__jumpTestLandmarker || null,
      onProgress: (p) => { S.auto.prog = p; const b = $('gy-jauto'); if (b) b.textContent = `Buscando los pies… ${f(100 * p, 0)} %`; },
    });
    if (r.error) { S.auto = null; S.hint = r.error; await seekFrame(vuelta); panel(); return; }
    snap();
    S.marks = { take: timeOf(r.take), land: timeOf(r.land), ...(drop && r.contact != null ? { contact: timeOf(r.contact) } : {}) };
    S.auto = { ok: true, pies: r.pies };
    S.hint = `Propuesta: despegue en el cuadro ${r.take + 1} y caída en el ${r.land + 1}${drop && r.contact != null ? `, contacto en el ${r.contact + 1}` : ''}. Revisalas antes de agregar el salto.`;
    await seekFrame(r.take);
  } catch (err) {
    S.auto = null;
    S.hint = err?.name === 'AbortError' ? 'Búsqueda cancelada.' : 'No se pudo marcar automático: ' + (err?.message || err) + '. Marcá a mano.';
    await seekFrame(vuelta);
  }
  panel(); draw();
}

// dónde están los pies en el cuadro i (lo más cercano que se midió), en píxeles del video
function piesEn(i) {
  if (S.lupaPt) return S.lupaPt;
  const ps = S.auto?.pies;
  if (!ps?.length) return null;
  let best = ps[0];
  for (const q of ps) if (Math.abs(q.i - i) < Math.abs(best.i - i)) best = q;
  return [best.x, best.y];
}

export async function refreshAthletes(selectId) {
  const list = await store.listAthletes();
  const sel = $('gy-athlete'), prev = selectId || sel.value;
  sel.innerHTML = `<option value="">Sin elegir (no se guarda)</option>${list.map(a => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}`;
  if (list.some(a => a.id === prev)) sel.value = prev;
}

function setMode(m) {
  S.mode = m;
  calidadVideo();
  document.querySelectorAll('[data-gymode]').forEach(b => b.setAttribute('aria-selected', b.dataset.gymode === m));
  document.querySelectorAll('.gy-bar').forEach(el => { el.hidden = m !== 'bar'; });
  document.querySelectorAll('.gy-jump').forEach(el => { el.hidden = m !== 'jump'; });
  $('gy-tip').textContent = m === 'bar'
    ? `Filmá de costado, con el celular quieto (trípode o apoyado), a la altura de la barra y perpendicular a su recorrido, con el disco entero a la vista. ${fpsHint('bar')}`
    : `Filmá con el celular quieto y los pies a la vista, al nivel del piso. ${fpsHint('jump')}`;
  $('gy-guide').innerHTML = filmGuide(m === 'bar' ? 'bar' : 'jump');
  S.tool = null;
  panel(); draw();
}

// Videos que pasaron por WhatsApp u otra app de mensajes: vienen a 30 cuadros por segundo y muy
// comprimidos, aunque se hayan filmado en cámara lenta. Se reconoce por el nombre del archivo o por
// pocos cuadros con poco peso por segundo.
function videoComprimido(file, dur, fps) {
  const n = file?.name || '';
  if (fps >= 50) return '';
  if (/WA\d{4}|whatsapp/i.test(n)) return 'whatsapp';
  const mbps = dur > 0 ? (file.size * 8) / dur / 1e6 : NaN;
  if (fps < 40 && Number.isFinite(mbps) && mbps < 2.5 && Math.max(S.W, S.Hh) <= 1280) return 'comprimido';
  return '';
}
function avisoComprimido() {
  if (!S.comprimido) return '';
  const de = S.comprimido === 'whatsapp' ? 'Este video pasó por WhatsApp' : 'Este video parece comprimido por una app de mensajes';
  return `<p class="notice">${de}: queda en ${f(S.fps, 0)} cuadros por segundo aunque lo hayas filmado en cámara lenta, y cada marca puede quedar corrida hasta ${f(500 / S.fps, 0)} milésimas de segundo para un lado o para el otro. Usá el video original del celular que filmó (por cable, Drive, AirDrop o en WhatsApp con "Enviar como documento").</p>`;
}

// Calidad del video apenas se carga: cuadros por segundo, definición y cuánto error de tiempo suma.
// Barra: cada repetición tiene dos marcas (inicio y fin de la subida), cada una ±½ cuadro.
// Salto: el error de la altura sale del tiempo de vuelo (jumpErrCm, en un salto de 30 cm).
function calidadVideo() {
  const box = $('gy-calidad');
  if (!box) return;
  if (!S.file || !(S.fps > 0)) { box.hidden = true; return; }
  const kind = S.mode === 'jump' ? 'jump' : 'bar';
  const g = GUIDE[kind], fps = S.fps;
  const corto = Math.min(S.W, S.Hh), defi = `${S.W}×${S.Hh}${corto >= 2000 ? ' (4K)' : corto >= 1060 ? ' (Full HD)' : corto >= 700 ? ' (HD)' : ''}`;
  const fpsOk = fps >= g.min * 0.97, fpsIdeal = fps >= g.rec * 0.97, defiOk = corto >= 700;
  const nivel = !fpsOk || S.comprimido ? 'mal' : !fpsIdeal || !defiOk ? 'medio' : 'bien';
  const ms = halfFrameMs(fps);
  let error;
  if (kind === 'bar') {
    const pct = (2 * ms) / 600 * 100; // en una subida de 0,6 s
    error = `Cada marca ±${f(ms, 0)} ms; en una subida de 0,6 s la velocidad puede variar hasta ±${f(pct, 0)} %.`;
  } else {
    error = `Cada marca ±${f(ms, 0)} ms; en un salto de 30 cm la altura puede variar hasta ±${f(jumpErrCm(fps), 1)} cm.`;
  }
  const consejo = [];
  if (!fpsIdeal) consejo.push(kind === 'jump' ? `Filmá en cámara lenta (${g.rec}, mínimo ${g.min}).` : `Filmá a ${g.rec} cuadros por segundo (mínimo ${g.min}).`);
  if (!defiOk) consejo.push('Definición baja: los puntos se marcan con menos precisión; usá 720p o más.');
  if (S.comprimido) consejo.push('Pasó por WhatsApp o una app de mensajes: usá el video original del celular.');
  const icono = { bien: '✓', medio: '⚠', mal: '⚠' }[nivel];
  box.dataset.nivel = nivel;
  box.innerHTML = `<b>${icono} ${f(fps, 0)} fps · ${defi}</b><span>${nivel === 'bien' ? 'Calidad ideal. ' : ''}${error}</span>${consejo.length ? `<span>${consejo.join(' ')}</span>` : ''}`;
  box.hidden = false;
}

// ✕ del video: lo cierra y vuelve a la elección de video (si hay marcas sin guardar, pregunta antes).
function cerrarVideo() {
  const sinGuardar = (!S.evId && (S.pts.length > 1 || S.jumps.length || Object.keys(S.marks).length)) || S.sesion.length;
  if (sinGuardar && !confirm('¿Cerrar este video? Las marcas que no guardaste se pierden.')) return;
  stopLive();
  const v = video();
  v.pause(); v.srcObject = null; v.removeAttribute('src'); v.load();
  if (S.url) URL.revokeObjectURL(S.url);
  S.file = null; S.url = null; S.times = null; marcarFin();
  S.scale = null; S.scalePts = []; S.pts = []; S.res = null; S.jumps = []; S.marks = {}; S.tool = null; S.hint = ''; S.auto = null; S.lupaPt = null; S.zoom = 1; S.zv = S.zm = S.disco = null; S.recorte = null; recortar(null); S.evId = null; S.date = ''; S.rango = { a: null, b: null }; S.maximo = false; hist.length = 0;
  aplicarZoom(0);
  $('gy-work').hidden = true;
  if ($('gy-calidad')) $('gy-calidad').hidden = true;
  $('gy-panel').innerHTML = '';
  renderTools();
  $('view-gym')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

async function load(file) {
  stopLive();
  video().srcObject = null; $('gy-player')?.classList.remove('gy-en-vivo');
  $('gy-show').hidden = true;
  if (S.url) URL.revokeObjectURL(S.url);
  S.file = file; S.url = URL.createObjectURL(file);
  S.scale = null; S.scalePts = []; S.pts = []; S.res = null; S.jumps = []; S.marks = {}; S.tool = null; S.hint = ''; S.auto = null; S.lupaPt = null; S.zoom = 1; S.zv = S.zm = S.disco = null; S.recorte = null; recortar(null); S.evId = null; S.date = ''; S.rango = { a: null, b: null }; S.maximo = false; hist.length = 0;
  const v = video();
  await new Promise((resolve, reject) => { v.onloadeddata = resolve; v.onerror = () => reject(new Error('Este navegador no puede leer el video.')); v.src = S.url; v.load(); }).catch(err => { H?.notify?.(err.message); throw err; });
  S.W = v.videoWidth; S.Hh = v.videoHeight;
  $('gy-stage').style.aspectRatio = `${S.W} / ${S.Hh}`; $('gy-stage').style.setProperty('--ar', S.W / S.Hh);
  // tiempos de cada cuadro: del contenedor (MP4/MOV) o, si no se puede, midiendo la reproducción
  let timing = await readFrameTimes(file).catch(() => null);
  if (!timing?.times?.length) timing = await probeFrameTimes(v).catch(() => null);
  if (!timing?.times?.length) { H?.notify?.('No pude leer los cuadros por segundo de este video. Probá con un MP4 o MOV.'); return; }
  S.times = timing.times.filter(t => t < v.duration); S.frameDur = timing.frameDur;
  marcarFin();
  S.fps = 1 / timing.frameDur;
  S.comprimido = videoComprimido(file, v.duration, S.fps);
  calidadVideo();
  H?.notify?.('');
  $('gy-work').hidden = false;
  await seekFrame(0);
  panel();
  ($('gy-calidad')?.hidden ? $('gy-player') : $('gy-calidad')).scrollIntoView({ block: 'start', behavior: 'smooth' });
}

// toque sobre el video: escala, punto a seguir
function toVideo(e) { const r = overlay().getBoundingClientRect(); return [(e.clientX - r.left) / r.width * S.W, (e.clientY - r.top) / r.height * S.Hh]; }
function onTap(e) {
  if (!S.tool || !S.file || S.tool === 'disco') return;
  e.preventDefault();
  if (!S.live) video().pause();
  const p = toVideo(e);
  if (S.tool === 'scale') {
    snap();
    S.scalePts.push(p);
    if (S.scalePts.length === 2) {
      const D = num($('gy-plate')?.value) / 1000;
      S.scale = barScale(S.scalePts[0], S.scalePts[1], D);
      S.tool = null; S.hint = S.scale ? '' : 'Los dos puntos quedaron muy juntos: volvé a marcar los bordes del disco.';
      if (S.pts.length > 1) compute();
      if (S.scale && seguirAlMarcar()) { const [a, c] = S.scalePts; arrancarSeguimiento([(a[0] + c[0]) / 2, (a[1] + c[1]) / 2]); return; }
    }
    panel(); draw();
  } else if (S.tool === 'disco-toque') {
    // un toque en el centro: el círculo se ajusta solo al borde del disco (después se confirma con «Listo»)
    const fit = medirDisco(p);
    S.disco = fit || { x: p[0], y: p[1], r: S.W * 0.12 / (S.zoom || 1) };
    S.tool = 'disco';
    S.hint = fit ? 'Lo medí solo: fijate que el círculo coincida con el borde del disco y tocá «✓ Listo, es el disco».' : 'No pude medirlo solo: ajustá el círculo al borde del disco y tocá «✓ Listo, es el disco».';
    panel(); draw();
  } else if (S.tool === 'center') { snap(); S.tool = null; if (S.live) liveTrack(p); else track(p); }
  else if (S.tool === 'fix') {
    snap();
    fixAt(p);
    const cv = overlay();
    cv.setPointerCapture?.(e.pointerId);
    const move = (ev) => fixAt(toVideo(ev));
    const up = () => { cv.removeEventListener('pointermove', move); cv.removeEventListener('pointerup', up); cv.removeEventListener('pointercancel', up); compute(); panel(); draw(); };
    cv.addEventListener('pointermove', move); cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  }
}

// Apenas se confirma el disco se lo empieza a seguir desde su centro (no hace falta tocarlo otra vez).
// Solo la primera vez: si ya hay un recorrido seguido, cambiar el disco solo corrige la escala.
const seguirAlMarcar = () => !S.abort && !(S.live?.done) && (S.live ? true : S.pts.length < 2);
function arrancarSeguimiento(c) {
  S.tool = null;
  if (S.live) liveTrack(c); else track(c);
}
// Tamaño de trabajo y molde según el disco marcado: se achica el cuadro hasta que el disco tenga unos
// 30 px de radio y se usa como molde casi todo el disco (no un cuadradito en el centro, que se confunde
// con la barra o con el fondo). Así sigue igual de bien un disco chico o uno que ocupa media pantalla.
function medidasSeguimiento(maxW, enVivo) {
  let sc = Math.min(maxW, S.W) / S.W;
  const r = S.scale ? S.scale.px / 2 : 0;
  if (r > 0) {
    sc = Math.max(Math.min(sc, 30 / r), Math.min(sc, 160 / S.W));
    const rk = r * sc;
    return { sc, half: Math.max(6, Math.round(0.7 * rk)), search: Math.max(enVivo ? 10 : 12, Math.round((enVivo ? 0.6 : 0.8) * rk)), minScore: 0.5 };
  }
  const Wk = Math.min(maxW, S.W);
  return enVivo
    ? { sc, half: Math.max(8, Math.round(14 * Wk / 720)), search: Math.max(16, Math.round(30 * Wk / 720)), minScore: 0.6 }
    : { sc, half: Math.max(10, Math.round(14 * Wk / 720)), search: Math.max(24, Math.round(40 * Wk / 720)), minScore: 0.6 };
}

async function track(p0) {
  const v = video(), i0 = curFrame();
  const M = medidasSeguimiento(960, false), sc = M.sc, Wk = Math.round(S.W * sc), Hk = Math.round(S.Hh * sc);
  const cv = document.createElement('canvas'); cv.width = Wk; cv.height = Hk;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  const getGray = async (i) => {
    if (i >= nFrames()) return null;
    await seekVideo(v, timeOf(i) + S.frameDur * 0.5);
    cx.drawImage(v, 0, 0, Wk, Hk);
    const d = cx.getImageData(0, 0, Wk, Hk).data, G = new Float32Array(Wk * Hk);
    for (let k = 0, q = 0; k < G.length; k++, q += 4) G[k] = 0.299 * d[q] + 0.587 * d[q + 1] + 0.114 * d[q + 2];
    return { G, w: Wk, h: Hk };
  };
  // si se retoma después de perder el punto, se conserva lo seguido antes de este cuadro
  const t0 = timeOf(i0);
  S.pts = S.pts.filter(q => q.t < t0 - S.frameDur * 0.5);
  S.pts.push({ t: t0, x: p0[0], y: p0[1] });
  S.res = null;
  S.abort = new AbortController();
  S.hint = 'Siguiendo el disco…'; panel();
  let res;
  try {
    res = await trackForward(getGray, i0, [p0[0] * sc, p0[1] * sc], {
      maxFrames: nFrames() - 1 - i0, half: M.half, search: M.search, minScore: M.minScore, subpixel: true, signal: S.abort.signal,
      onPoint: (pt, k) => { S.pts.push({ t: timeOf(pt.i), x: pt.x / sc, y: pt.y / sc }); if (k % 3 === 0) { draw(); $('gy-hint').textContent = `Siguiendo el disco… ${f(timeOf(pt.i) - t0, 1)} s`; } },
    });
  } finally { S.abort = null; }
  const last = S.pts[S.pts.length - 1];
  await seekVideo(v, last.t + S.frameDur * 0.5);
  if (res.lost) { S.tool = 'center'; S.hint = `Perdí el disco a los ${f(last.t, 2)} s (se tapó o cambió mucho). El video quedó en ese cuadro: tocá el centro del disco para seguir desde ahí.`; }
  else S.hint = `Listo: ${S.pts.length} cuadros seguidos. Revisá con el reproductor que el círculo vaya con el disco. Para contar solo la serie, marcá «Inicio» y «Fin» (paso 3).`;
  compute(); panel(); draw();
}

// Recorrido y repeticiones. Con inicio y fin marcados a mano solo se usa ese tramo (con un margen chico
// para que la velocidad de las puntas se calcule bien) y solo cuentan las subidas de adentro.
function analizar() {
  if (!S.scale || S.pts.length <= 10) return null;
  const { a, b } = S.rango || {};
  if (a == null && b == null) return analyzeBar(barPath(S.pts, S.scale), S.scale);
  const pad = 0.3, lo = a ?? -Infinity, hi = b ?? Infinity;
  const pts = S.pts.filter(q => q.t >= lo - pad && q.t <= hi + pad);
  if (pts.length <= 10) return { error: 'Entre el inicio y el fin que marcaste hay muy pocos cuadros seguidos.' };
  return analyzeBar(barPath(pts, S.scale), S.scale, { win: [a, b] });
}
function compute() { S.res = analizar(); }
// Un solo botón sobre el video para marcar la serie: el primer toque marca el inicio en el cuadro que se
// ve, el segundo el fin; con los dos puestos, otro toque las borra para marcar de nuevo.
function botonSerie() {
  const pl = $('gy-player');
  if (!pl) return;
  let el = $('gy-marca');
  if (!el) {
    el = document.createElement('button'); el.id = 'gy-marca'; el.type = 'button'; el.className = 'gy-marca';
    ['pointerdown', 'touchstart'].forEach(ev => el.addEventListener(ev, (e) => e.stopPropagation(), { passive: true }));
    el.addEventListener('click', (e) => {
      e.stopPropagation(); video().pause();
      const { a, b } = S.rango;
      if (a == null) marcarRango('a');
      else if (b == null) marcarRango('b');
      else { snap(); S.rango = { a: null, b: null }; S.hint = 'Marcas borradas: pará en el comienzo de la serie y tocá «Inicio».'; compute(); panel(); draw(); }
    });
    pl.appendChild(el);
  }
  const ver = S.mode === 'bar' && S.file && !S.live && !S.abort && S.tool !== 'disco' && S.pts.length > 1;
  el.hidden = !ver;
  if (!ver) return;
  const { a, b } = S.rango, s1 = (t) => f(t, 1) + ' s';
  const [txt, sub, est] = a == null ? ['⏵ Inicio', 'tocá donde empieza la serie', 'ini']
    : b == null ? ['⏹ Fin', `inicio ${s1(a)} · tocá donde termina`, 'fin']
    : ['↺ Marcar de nuevo', `serie ${s1(a)} a ${s1(b)}`, 'ok'];
  const html = `<b>${txt}</b><small>${sub}</small>`;
  if (el.innerHTML !== html) el.innerHTML = html;
  el.dataset.est = est;
}

// Marcar inicio o fin de la serie en el cuadro que se ve (tocar de nuevo en el mismo cuadro lo quita).
function marcarRango(k) {
  const t = timeOf(curFrame());
  snap();
  const r = { ...S.rango };
  r[k] = r[k] != null && Math.abs(r[k] - t) < S.frameDur * 0.5 ? null : t;
  if (r.a != null && r.b != null && r.b <= r.a) { S.hint = k === 'a' ? 'El inicio tiene que ir antes del fin.' : 'El fin tiene que ir después del inicio.'; hist.pop(); panel(); return; }
  S.rango = r;
  S.hint = r[k] == null ? (k === 'a' ? 'Se quitó el inicio.' : 'Se quitó el fin.') : `${k === 'a' ? 'Inicio' : 'Fin'} de la serie en el cuadro ${curFrame() + 1} (${f(t, 2)} s).`;
  compute(); panel(); draw();
}

// ---------- salto: zoom, recorte y resultado ----------
// Salto con las marcas puestas (todavía sin agregar): para mostrar la altura apenas se marca.
function saltoMarcado() {
  const m = S.marks, drop = $('gy-jtype')?.value === 'drop';
  if (m.take == null || m.land == null) return null;
  return drop ? (m.contact != null ? dropJump(m.contact, m.take, m.land, S.frameDur) : null) : jumpHeight(m.take, m.land, S.frameDur);
}
// Zoom del video (1× a 4×) centrado en los pies (o donde se tocó): se agranda el video entero,
// nítido, en vez de un recuadro chico. Las marcas y los toques siguen funcionando igual.
function aplicarZoom(i) {
  const st = $('gy-stage');
  if (!st) return;
  const z = !S.live ? S.zoom || 1 : 1;
  if (z === 1) { st.style.transform = ''; st.dataset.tx = st.dataset.ty = 0; $('gy-player')?.classList.remove('gy-zoom'); return; }
  const w = st.clientWidth, h = st.clientHeight, k = w / S.W;
  // con los dedos: el punto del video S.zv queda bajo el punto de la pantalla S.zm; si no, centrado en los pies
  let tx, ty;
  if (S.zv && S.zm) { tx = S.zm[0] - z * S.zv[0] * k; ty = S.zm[1] - z * S.zv[1] * k; }
  else { const c = piesEn(i) || [S.W / 2, S.Hh * (S.mode === 'jump' ? 0.85 : 0.5)]; tx = w / 2 - z * c[0] * k; ty = h / 2 - z * c[1] * k; }
  tx = Math.max(w - z * w, Math.min(0, tx)); ty = Math.max(h - z * h, Math.min(0, ty));
  st.style.transformOrigin = '0 0';
  st.style.transform = `translate(${tx}px, ${ty}px) scale(${z})`;
  st.dataset.tx = tx; st.dataset.ty = ty;
  $('gy-player')?.classList.add('gy-zoom');
}
const fmtZoom = () => `${(S.zoom || 1).toFixed(1).replace('.0', '').replace('.', ',')}×`;
// punto del video que se ve en el medio de la pantalla (con o sin zoom)
function centroVisible() {
  const st = $('gy-stage'), r = overlay().getBoundingClientRect(), base = st.parentElement.getBoundingClientRect();
  const cx = base.left + st.offsetLeft + st.clientWidth / 2, cy = base.top + st.offsetTop + st.clientHeight / 2;
  return [(cx - r.left) / r.width * S.W, (cy - r.top) / r.height * S.Hh];
}
// Gestos sobre el video: el círculo del disco se arrastra con un dedo y se agranda o achica con dos
// (o desde el punto del borde); sin herramienta, dos dedos hacen zoom y un dedo mueve el video con zoom.
function gestos() {
  const cv = overlay(), st = $('gy-stage');
  const lista = (e) => [...e.touches].map(t => [t.clientX, t.clientY]);
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const medio = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const enVideo = (p) => toVideo({ clientX: p[0], clientY: p[1] });
  const enStage = (p) => { const base = st.parentElement.getBoundingClientRect(); return [p[0] - base.left - st.offsetLeft, p[1] - base.top - st.offsetTop]; };
  const pxVideo = () => overlay().getBoundingClientRect().width / S.W;
  const enBorde = (p) => { const d = S.disco, v = enVideo(p); return d && Math.abs(Math.hypot(v[0] - d.x, v[1] - d.y) - d.r) * pxVideo() < 26; };
  let g = null;
  const empezar = (ps) => {
    if (!S.file && !S.live) return (g = null);
    if (S.tool === 'disco' && S.disco) {
      const d0 = { ...S.disco };
      g = ps.length >= 2 ? { tipo: 'disco2', d0, ps } : { tipo: enBorde(ps[0]) ? 'borde' : 'mover', d0, v0: enVideo(ps[0]) };
    } else if (ps.length >= 2 && !S.live) {
      const m = medio(ps[0], ps[1]);
      g = { tipo: 'zoom', z0: S.zoom || 1, d: dist(ps[0], ps[1]), v0: enVideo(m) };
    } else if (ps.length === 1 && (S.zoom || 1) > 1 && !S.tool && !S.live) g = { tipo: 'pan', v0: enVideo(ps[0]) };
    else g = null;
  };
  const mover = (ps) => {
    if (!g) return false;
    if (g.tipo === 'mover') { const v = enVideo(ps[0]); S.disco = { ...g.d0, x: g.d0.x + v[0] - g.v0[0], y: g.d0.y + v[1] - g.v0[1] }; }
    else if (g.tipo === 'borde') { const v = enVideo(ps[0]); S.disco = { ...g.d0, r: Math.max(4, Math.hypot(v[0] - g.d0.x, v[1] - g.d0.y)) }; }
    else if (g.tipo === 'disco2') {
      if (ps.length < 2) return true;
      const f = dist(ps[0], ps[1]) / Math.max(1, dist(g.ps[0], g.ps[1])), k = pxVideo();
      const m0 = medio(g.ps[0], g.ps[1]), m = medio(ps[0], ps[1]);
      S.disco = { x: g.d0.x + (m[0] - m0[0]) / k, y: g.d0.y + (m[1] - m0[1]) / k, r: Math.max(4, g.d0.r * f) };
    } else if (g.tipo === 'zoom') {
      if (ps.length < 2) return true;
      S.zoom = Math.max(1, Math.min(6, g.z0 * dist(ps[0], ps[1]) / Math.max(1, g.d)));
      S.zv = g.v0; S.zm = enStage(medio(ps[0], ps[1]));
      if (S.zoom < 1.05) { S.zoom = 1; S.zv = S.zm = null; }
    } else if (g.tipo === 'pan') { S.zv = g.v0; S.zm = enStage(ps[0]); }
    draw();
    return true;
  };
  const terminar = () => { if (g && (g.tipo === 'zoom' || g.tipo === 'pan')) { renderTools(); bindPanel(); } g = null; };
  cv.addEventListener('touchstart', (e) => { const ps = lista(e); empezar(ps); if (g && (g.tipo !== 'pan' || ps.length > 1)) e.preventDefault(); }, { passive: false });
  cv.addEventListener('touchmove', (e) => { if (mover(lista(e))) e.preventDefault(); }, { passive: false });
  cv.addEventListener('touchend', (e) => { const ps = lista(e); if (ps.length) empezar(ps); else terminar(); });
  cv.addEventListener('touchcancel', terminar);
  ['gesturestart', 'gesturechange'].forEach(ev => cv.addEventListener(ev, (e) => e.preventDefault()));
  // con mouse (compu): arrastrar el círculo o su borde, y la rueda lo agranda o achica (o hace zoom)
  cv.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || S.tool !== 'disco') return;
    empezar([[e.clientX, e.clientY]]);
    const mv = (ev) => mover([[ev.clientX, ev.clientY]]);
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); terminar(); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  });
  cv.addEventListener('wheel', (e) => {
    if (S.tool === 'disco' && S.disco) { e.preventDefault(); S.disco = { ...S.disco, r: Math.max(4, S.disco.r * (e.deltaY < 0 ? 1.05 : 0.95)) }; draw(); }
  }, { passive: false });
}


// ---------- disco automático ----------
// Cuadro actual del video en grises, a la escala sc.
function grisDe(sc) {
  const w = Math.max(8, Math.round(S.W * sc)), h = Math.max(8, Math.round(S.Hh * sc));
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  cx.drawImage(video(), 0, 0, w, h);
  const d = cx.getImageData(0, 0, w, h).data, G = new Float32Array(w * h);
  for (let k = 0, q = 0; k < G.length; k++, q += 4) G[k] = 0.299 * d[q] + 0.587 * d[q + 1] + 0.114 * d[q + 2];
  return { G, w, h };
}
// Medir el disco con un toque en su centro: desde ese punto se buscan bordes en 64 direcciones y se
// elige el círculo que más direcciones comparten (ajustando un poco el centro). Entre los círculos que
// casi empatan se queda con el más grande: el borde de afuera del disco, no los anillos de adentro.
function medirDisco(p) {
  try {
    const sc = Math.min(1, 640 / Math.max(S.W, S.Hh)), { G, w, h } = grisDe(sc);
    const at = (x, y) => { const xi = Math.min(w - 2, Math.max(0, x | 0)), yi = Math.min(h - 2, Math.max(0, y | 0)), fx = x - xi, fy = y - yi, i = yi * w + xi; return G[i] * (1 - fx) * (1 - fy) + G[i + 1] * fx * (1 - fy) + G[i + w] * (1 - fx) * fy + G[i + w + 1] * fx * fy; };
    const N = 64, rmin = 6, rmax = Math.floor(0.45 * Math.min(w, h)), c0 = [p[0] * sc, p[1] * sc];
    let mejor = null;
    const cands = [];
    for (let dy = -12; dy <= 12; dy += 3) for (let dx = -12; dx <= 12; dx += 3) {
      const cx = c0[0] + dx, cy = c0[1] + dy, sup = new Float32Array(rmax + 2);
      for (let a = 0; a < N; a++) {
        const ca = Math.cos(2 * Math.PI * a / N), sa = Math.sin(2 * Math.PI * a / N), prof = new Float32Array(rmax + 3), dr = new Float32Array(rmax + 2);
        for (let r = 0; r <= rmax + 2; r++) prof[r] = at(cx + ca * r, cy + sa * r);
        let mx = 0;
        for (let r = rmin; r <= rmax; r++) { dr[r] = Math.abs(prof[r + 1] - prof[r - 1]); if (dr[r] > mx) mx = dr[r]; }
        if (mx < 8) continue; // sin bordes en esta dirección
        for (let r = rmin; r <= rmax; r++) if (Math.max(dr[r - 1] || 0, dr[r], dr[r + 1] || 0) >= 0.4 * mx) sup[r]++;
      }
      for (let r = rmin; r <= rmax; r++) { cands.push({ x: cx, y: cy, r, s: sup[r] }); if (!mejor || sup[r] > mejor.s) mejor = { x: cx, y: cy, r, s: sup[r] }; }
    }
    if (!mejor || mejor.s < 0.5 * N) return null;
    const ok = cands.filter(c => c.s >= Math.max(0.5 * N, 0.8 * mejor.s));
    let g = ok.reduce((a, c) => (c.r > a.r || (c.r === a.r && c.s > a.s) ? c : a), ok[0]);
    // afinado: en cada dirección el punto de borde más fuerte cerca de ese radio, y un círculo
    // ajustado a esos puntos (dos vueltas, descartando los que quedan lejos)
    let c = { x: g.x, y: g.y, r: g.r };
    for (let vuelta = 0; vuelta < 4; vuelta++) {
      const pts = [];
      for (let a = 0; a < 128; a++) {
        const ca = Math.cos(2 * Math.PI * a / 128), sa = Math.sin(2 * Math.PI * a / 128);
        // el borde más de afuera que sea fuerte (no un anillo de adentro del disco)
        const rs = [], ds = [];
        for (let r = Math.max(rmin, c.r - 4); r <= Math.min(rmax, c.r + 6); r += 0.5) { rs.push(r); ds.push(Math.abs(at(c.x + ca * (r + 1), c.y + sa * (r + 1)) - at(c.x + ca * (r - 1), c.y + sa * (r - 1)))); }
        const mx = Math.max(...ds);
        if (mx < 12) continue;
        let k = -1;
        for (let i = ds.length - 1; i >= 0; i--) if (ds[i] >= 0.6 * mx && (i === ds.length - 1 || ds[i] >= ds[i + 1]) && (i === 0 || ds[i] >= ds[i - 1])) { k = i; break; }
        if (k >= 0) pts.push([c.x + ca * rs[k], c.y + sa * rs[k]]);
      }
      const res = pts.map(q => Math.abs(Math.hypot(q[0] - c.x, q[1] - c.y) - c.r)).sort((a, b) => a - b);
      const lim = Math.max(1.5, 2.5 * (res[res.length >> 1] || 0));
      const usar = pts.filter(q => Math.abs(Math.hypot(q[0] - c.x, q[1] - c.y) - c.r) <= lim);
      if (usar.length < 40) break;
      // círculo por mínimos cuadrados (Kåsa): x² + y² + D x + E y + F = 0
      let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sz = 0, sxz = 0, syz = 0; const n = usar.length;
      for (const [x, y] of usar) { const z = x * x + y * y; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; sz += z; sxz += x * z; syz += y * z; }
      const M = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]], v = [-sxz, -syz, -sz];
      const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
      const d0 = det(M); if (Math.abs(d0) < 1e-9) break;
      const col = (k) => M.map((row, i) => row.map((x, j) => (j === k ? v[i] : x)));
      const D = det(col(0)) / d0, E = det(col(1)) / d0, F = det(col(2)) / d0;
      const nc = { x: -D / 2, y: -E / 2, r: Math.sqrt(D * D / 4 + E * E / 4 - F) };
      if (!Number.isFinite(nc.r) || Math.hypot(nc.x - g.x, nc.y - g.y) > 10 || Math.abs(nc.r - g.r) > 8) break;
      c = nc;
    }
    return { x: c.x / sc, y: c.y / sc, r: c.r / sc };
  } catch { return null; }
}
// Al empezar a seguir el disco en vivo se guarda cómo se ve su centro (la punta de la barra, que no
// cambia aunque el disco gire). En la serie siguiente se lo busca solo en la imagen: primero cerca de
// donde estaba y, si no está, en todo el cuadro.
function guardarMolde(G, w, h, p, sc) {
  const rk = S.scale ? (S.scale.px / 2) * sc : 20;
  S.moldeDisco = { G, w, h, p, sc, half: Math.max(5, Math.round(0.45 * rk)) };
}
function achicar(G, w, h) {
  const w2 = w >> 1, h2 = h >> 1, R = new Float32Array(w2 * h2);
  for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) { const i = 2 * y * w + 2 * x; R[y * w2 + x] = (G[i] + G[i + 1] + G[i + w] + G[i + w + 1]) / 4; }
  return { G: R, w: w2, h: h2 };
}
function buscarDisco() {
  const m = S.moldeDisco;
  if (!m || !S.W) return null;
  try {
    const fr = grisDe(m.sc), T = cutPatch(m.G, m.w, m.h, m.p[0], m.p[1], m.half);
    const ult = S.pts[S.pts.length - 1], cerca = ult ? [ult.x * m.sc, ult.y * m.sc] : m.p;
    let r = matchPatch(fr.G, fr.w, fr.h, T, m.half, cerca[0], cerca[1], Math.round(m.half * 6), true);
    if (r.score < 0.7) {
      const a = achicar(m.G, m.w, m.h), b = achicar(fr.G, fr.w, fr.h), h2 = Math.max(3, m.half >> 1);
      const g = matchPatch(b.G, b.w, b.h, cutPatch(a.G, a.w, a.h, m.p[0] / 2, m.p[1] / 2, h2), h2, b.w / 2, b.h / 2, Math.max(b.w, b.h));
      r = matchPatch(fr.G, fr.w, fr.h, T, m.half, g.x * 2, g.y * 2, 4, true);
    }
    return r.score >= 0.6 ? [r.x / m.sc, r.y / m.sc] : null;
  } catch { return null; }
}

// Al terminar una serie en vivo sin cortar la cámara: queda guardada en la sesión y la pantalla del
// deportista pasa sola a la siguiente (esperando la primera repetición).
function cerrarSerieVivo() {
  const L = S.live;
  if (!L || S.rango.a == null) return;
  const u = S.pts[S.pts.length - 1];
  if (u) S.rango = { ...S.rango, b: u.t };
  compute();
  if (serieValida()) S.sesion.push(serieActual());
  S.res = null; S.rango = { a: null, b: null }; L.sentKey = null;
  S.pts = S.pts.slice(-2); // el recorrido de la serie anterior ya no se dibuja
}
async function empezarSerieVivo() {
  const L = S.live;
  if (!L || L.done) return;
  unlock();
  if (S.rango.a != null) { if (!(S.res?.reps?.length)) return; cerrarSerieVivo(); }
  if (!S.abort) {
    // se perdió el disco entre series (se tapó al apoyar la barra): se lo busca solo
    const p = buscarDisco();
    if (!p) { S.tool = 'center'; S.hint = 'No encontré el disco: tocá su centro y después «▶ Empieza la serie».'; sendState(true); panel(); draw(); return; }
    S.tool = null; S.iniPendiente = true;
    liveTrack(p);
  } else {
    const u = S.pts[S.pts.length - 1];
    S.rango = { a: u ? u.t : 0, b: null };
  }
  S.hint = `Serie ${S.sesion.length + 1}: contando. Para la próxima tocá «▶ Empieza la serie ${S.sesion.length + 2}» y para cortar, «Terminar la serie».`;
  sendState(true); liveUpdate(true); panel();
}

// Recortar: la barra del video y la reproducción quedan solo en el tramo del salto.
function recortar(r) {
  const pl = $('gy-player');
  if (!pl) return;
  pl.__rango = r;
  pl.dispatchEvent(new Event('vb-rango'));
}
function tramoDelSalto() {
  const m = S.marks, d = video().duration || 0, t = video().currentTime;
  const a0 = m.contact ?? m.take, b0 = m.land;
  let a = a0 != null ? a0 - 0.5 : t - 0.8, b = b0 != null ? b0 + 0.5 : (a0 != null ? a0 + 1.4 : t + 1.2);
  return { a: Math.max(0, a), b: Math.min(d || b, b) };
}

// ---------- dibujo ----------
function draw() {
  const cv = overlay(), st = $('gy-stage');
  if (!cv || !S.file) return;
  const w = st.clientWidth, h = st.clientHeight, dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  cv.classList.toggle('tool', !!S.tool);
  const fb = $('gy-from'); if (fb) fb.disabled = !curPoint();
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
  const k = w / S.W, X = (p) => [p[0] * k, p[1] * k];
  const t = S.live ? Infinity : video().currentTime, i = S.live ? -1 : curFrame();
  if (S.mode === 'bar') {
    // disco: mientras se ajusta, círculo con centro y punto del borde para agrandar; después, solo el contorno fino
    const z = S.mode === 'bar' && !S.live ? S.zoom || 1 : 1;
    if (S.tool === 'disco' && S.disco) {
      const c = X([S.disco.x, S.disco.y]), r = S.disco.r * k;
      ctx.fillStyle = 'rgba(76,201,240,.14)'; ctx.strokeStyle = '#4cc9f0'; ctx.lineWidth = 2.5 / z;
      ctx.beginPath(); ctx.arc(c[0], c[1], r, 0, 7); ctx.fill(); ctx.stroke();
      ctx.lineWidth = 1.5 / z; ctx.beginPath(); ctx.moveTo(c[0] - 8 / z, c[1]); ctx.lineTo(c[0] + 8 / z, c[1]); ctx.moveTo(c[0], c[1] - 8 / z); ctx.lineTo(c[0], c[1] + 8 / z); ctx.stroke();
      ctx.fillStyle = '#4cc9f0'; ctx.beginPath(); ctx.arc(c[0] + r, c[1], 9 / z, 0, 7); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2 / z; ctx.stroke();
    } else if (S.scalePts.length === 2) {
      // el círculo acompaña al disco: va centrado en el punto seguido de este cuadro. Si todavía no hay
      // recorrido, queda punteado donde se marcó; si en este cuadro no hay punto, no se dibuja (no queda
      // un círculo fijo en la pantalla que no sigue a nada).
      const [a, b] = [X(S.scalePts[0]), X(S.scalePts[1])], rr = Math.hypot(b[0] - a[0], b[1] - a[1]) / 2;
      const cur = S.pts.length ? (S.live ? S.pts[S.pts.length - 1] : S.pts.find(q => Math.abs(q.t - timeOf(i)) < S.frameDur * 0.5)) : null;
      if (cur) {
        const c = X([cur.x, cur.y]);
        ctx.strokeStyle = '#4cc9f0'; ctx.lineWidth = 2.5 / z;
        ctx.beginPath(); ctx.arc(c[0], c[1], rr, 0, 7); ctx.stroke();
      } else if (!S.pts.length) {
        ctx.strokeStyle = 'rgba(76,201,240,.8)'; ctx.lineWidth = 1.5 / z; ctx.setLineDash([5 / z, 4 / z]);
        ctx.beginPath(); ctx.arc((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, rr, 0, 7); ctx.stroke(); ctx.setLineDash([]);
      }
    }
    if (S.pts.length > 1) {
      // recorrido hasta el instante actual; las subidas en color
      // dos trazos (subidas y el resto) en vez de uno por cuadro; en vivo, solo los últimos 8 s,
      // así el dibujo no se pone más pesado a medida que la serie se alarga
      const reps = S.res?.reps || [];
      const subida = new Path2D(), resto = new Path2D();
      let j = 1, r = 0;
      if (S.live) { const t0 = S.pts[S.pts.length - 1].t - 8; while (j < S.pts.length - 1 && S.pts[j].t < t0) j++; }
      for (; j < S.pts.length && S.pts[j].t <= t + 1e-6; j++) {
        const tt = S.pts[j].t;
        while (r < reps.length && reps[r].t1 < tt) r++;
        const a = X([S.pts[j - 1].x, S.pts[j - 1].y]), b = X([S.pts[j].x, S.pts[j].y]);
        const pa = r < reps.length && tt >= reps[r].t0 ? subida : resto;
        pa.moveTo(a[0], a[1]); pa.lineTo(b[0], b[1]);
      }
      ctx.lineWidth = 2.5; ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.stroke(resto);
      ctx.strokeStyle = '#ff9f1c'; ctx.stroke(subida);
      const cur = S.live ? S.pts[S.pts.length - 1] : S.pts.find(q => Math.abs(q.t - timeOf(i)) < S.frameDur * 0.5);
      if (cur) {
        const c = X([cur.x, cur.y]), big = S.tool === 'fix';
        ctx.strokeStyle = cur.fixed ? '#80ed99' : '#fff'; ctx.fillStyle = '#ff9f1c'; ctx.lineWidth = big ? 3 : 2;
        ctx.beginPath(); ctx.arc(c[0], c[1], big ? 10 : 6, 0, 7); ctx.fill(); ctx.stroke();
        if (big) { ctx.beginPath(); ctx.moveTo(c[0] - 18, c[1]); ctx.lineTo(c[0] + 18, c[1]); ctx.moveTo(c[0], c[1] - 18); ctx.lineTo(c[0], c[1] + 18); ctx.stroke(); }
      }
    }
  }
  aplicarZoom(i);
  botonSerie();
  // el resultado del salto marcado, grande sobre el video (fuera del zoom, para que se lea nítido)
  let badge = $('gy-jbadge');
  if (!badge) { badge = document.createElement('div'); badge.id = 'gy-jbadge'; badge.className = 'gy-jbadge'; $('gy-player').appendChild(badge); }
  const jm = S.mode === 'jump' && !S.live ? saltoMarcado() : null;
  badge.hidden = !jm;
  if (jm) badge.innerHTML = `<b>${f(100 * jm.h, 1)} cm</b><span>vuelo ${f(1000 * jm.ft, 0)} ms${jm.rsi != null ? ` · RSI ${f(jm.rsi, 2)}` : ''}</span>`;
  if (S.live) {
    const last = S.res?.reps?.[S.res.reps.length - 1];
    $('gy-hud').textContent = `en vivo · ${f(1 / S.frameDur, 0)} cuadros/s${last ? ` · rep ${last.n}: ${f(last.mv)} m/s` : ''}`;
    return;
  }
  // HUD: cuadro, tiempo y velocidad de la barra en este cuadro
  let hud = `cuadro ${i + 1} / ${nFrames()} · ${f(timeOf(i), 3)} s`;
  if (S.mode === 'bar' && S.res?.curve) {
    const c = S.res.curve; let j = 0; while (j < c.t.length - 1 && c.t[j + 1] <= t) j++;
    if (Number.isFinite(c.v[j]) && Math.abs(c.t[j] - t) < 2 * S.frameDur) hud += ` · barra ${f(c.v[j], 2)} m/s`;
  }
  if (S.mode === 'bar' && (S.rango.a != null || S.rango.b != null)) hud += `${S.rango.a != null ? ' · inicio ✓' : ''}${S.rango.b != null ? ' · fin ✓' : ''}`;
  if (S.mode === 'bar' && S.res?.reps?.length) { const rs = S.res.reps; hud += ` · ${rs.length} rep · mejor ${f(S.res.best.mv)} m/s`; }
  if (S.mode === 'jump') { const m = S.marks; hud += [m.contact != null && ' · contacto ✓', m.take != null && ' · despegue ✓', m.land != null && ' · caída ✓'].filter(Boolean).join(''); }
  $('gy-hud').textContent = hud;
  $('gy-play').setAttribute('aria-label', video().paused ? 'Reproducir' : 'Pausar');
  $('gy-play-ico').setAttribute('d', video().paused ? 'M7 5l12 7-12 7z' : 'M7 5h4v14H7zM13 5h4v14h-4z');
}

// En vivo la cámara se abre a pantalla completa, con los botones abajo (a mano del pulgar) y el código
// y la última repetición arriba: no hace falta bajar para encuadrar. Al terminar la serie se vuelve.
function vivoCompleto(on) {
  const pl = $('gy-player');
  if (!pl || pl.classList.contains('vb-full') === on) return;
  pl.classList.toggle('vb-full', on);
  document.documentElement.classList.toggle('vb-full-on', on);
  if (S.W && S.Hh) pl.style.setProperty('--vb-ar', S.W / S.Hh);
  try { if (window.parent !== window) window.parent.postMessage({ tb: 'bio', type: 'pantallaCompleta', on }, location.origin); } catch {}
  [60, 350, 800].forEach(ms => setTimeout(() => window.dispatchEvent(new Event('resize')), ms));
}
function hudVivo() {
  const pl = $('gy-player');
  let el = $('gy-vivo-hud');
  if (!S.live || S.live.done) { if (el) el.hidden = true; return; }
  if (!el) { el = document.createElement('div'); el.id = 'gy-vivo-hud'; el.className = 'gy-vivo-hud'; pl.appendChild(el); }
  const reps = S.res?.reps || [], u = reps[reps.length - 1];
  el.hidden = false;
  const fc = fpsCamara(), cuadros = Number.isFinite(fc) ? `<span class="gy-vivo-code${fc < 50 ? ' bajo' : ''}">${f(fc, 0)} cuadros/s${fc < 50 ? ' · poné más luz' : ''}</span>` : '';
  el.innerHTML = `<span class="gy-vivo-code">Código <b class="mono">${S.live.code}</b></span>${cuadros}${u ? `<span class="gy-vivo-rep"><small>Rep ${u.n}</small><b class="mono">${f(u.mv)}</b><small>m/s</small></span>` : ''}${(() => { const q = rirActual(); return q && !q.lejos ? `<span class="gy-vivo-rep gy-vivo-rir"><small>Le quedan</small><b class="mono">${esc(q.n === 0 ? '0' : q.hi > q.lo ? `${q.lo}-${q.hi}` : String(q.n))}</b><small>reps</small></span>` : ''; })()}${(() => { const fz = u && faseVivo(u.mv); return fz ? `<span class="gy-vivo-fase" style="--fz:${fz.color}"><small>Fase</small><b>${esc(fz.fase)}</b><small>${esc(fz.calidad)}${fz.pct ? ` · ${esc(fz.pct)}` : ''}</small></span>` : ''; })()}${S.hint ? `<span class="gy-vivo-hint">${esc(S.hint)}</span>` : ''}`;
}

// Cuadros por segundo fijos: la cámara baja sola a 30 (o menos) cuando hay poca luz, y entonces la
// velocidad de la barra sale más gruesa. Si la cámara puede, se le pide que no baje de 50 y se queda en 60.
async function fijarCuadros(stream) {
  const tr = stream.getVideoTracks()[0];
  if (!tr?.applyConstraints) return;
  const max = tr.getCapabilities?.().frameRate?.max;
  if (!(max >= 50)) return;
  const fps = Math.min(60, Math.floor(max));
  for (const extra of [{}, { width: { ideal: 1280 }, height: { ideal: 720 } }, { width: { ideal: 960 }, height: { ideal: 540 } }]) {
    try { await tr.applyConstraints({ ...extra, frameRate: { min: Math.min(50, fps), ideal: fps, max: fps } }); return; } catch { /* probar con menos resolución */ }
  }
}
const fpsCamara = () => S.live?.stream?.getVideoTracks()[0]?.getSettings?.().frameRate;

// ---------- en vivo: la cámara de este dispositivo, con las velocidades hacia la pantalla del deportista ----------
// seguir: la serie anterior de la misma sesión (mismo código, misma pantalla del deportista y misma escala)
async function startLive(seguir = null) {
  if (!navigator.mediaDevices?.getUserMedia) { H?.notify?.('Este navegador no deja usar la cámara. Probá con Chrome o Safari actualizado.'); return; }
  if (!seguir) stopLive();
  unlock();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } } });
  } catch (err) { H?.notify?.('No pude abrir la cámara: ' + (err.message || err.name)); return; }
  await fijarCuadros(stream);
  const v = video();
  if (S.url) { URL.revokeObjectURL(S.url); S.url = null; }
  v.removeAttribute('src'); v.srcObject = stream;
  $('gy-player').classList.add('gy-en-vivo'); // en vivo no hay cuadro por cuadro
  await v.play().catch(() => {});
  if (!v.videoWidth) await new Promise(r => v.addEventListener('loadedmetadata', r, { once: true }));
  H?.notify?.('');
  $('gy-show').hidden = true;
  S.live = { stream, code: seguir?.code || miCodigo(), link: seguir?.link || null, kind: seguir?.kind || '', quiereVideo: !!seguir?.quiereVideo, T0: null, times: [], peer: null, done: false };
  S.live.rec = grabarVivo(stream, S.live);
  S.file = { name: 'en vivo' }; S.times = null; marcarFin(); S.grabado = null; S.W = v.videoWidth; S.Hh = v.videoHeight;
  S.scale = null; S.scalePts = []; S.pts = []; S.res = null; S.tool = 'scale'; S.hint = ''; hist.length = 0; S.evId = null; S.rango = { a: null, b: null };
  if (seguir?.scale) { S.scale = seguir.scale; S.scalePts = seguir.scalePts; S.tool = 'center'; S.hint = `Serie ${S.sesion.length + 1}: con la barra quieta, tocá el centro del disco.`; setTimeout(() => { if (S.live && !S.live.done && S.tool === 'center' && !S.abort) { const p = buscarDisco(); if (p) { S.tool = null; liveTrack(p); } } }, 700); }
  $('gy-stage').style.aspectRatio = `${S.W} / ${S.Hh}`; $('gy-stage').style.setProperty('--ar', S.W / S.Hh);
  $('gy-work').hidden = false;
  panel();
  vivoCompleto(true);
  // se redibuja solo cuando llega un punto nuevo o cambia la herramienta (no 60 veces por segundo)
  let ult = '';
  const tick = () => { if (S.live && !S.live.done) { const k = S.pts.length + '|' + S.tool + '|' + (S.disco ? S.disco.x + ',' + S.disco.y + ',' + S.disco.r : '') + '|' + S.scalePts.length; if (k !== ult) { ult = k; draw(); } requestAnimationFrame(tick); } };
  requestAnimationFrame(tick);
  const L = S.live;
  if (seguir?.link) { sendState(true); if (L.quiereVideo) startPeer(); return; }
  try { L.link = await openLink(L.code, onLinkMsg); L.kind = L.link.kind; } catch (err) { L.kind = 'error'; S.hint = err.message; }
  if (S.live === L) panel();
}

// Código fijo: el celular que filma usa siempre el mismo (lo elige el entrenador/a con «Cambiar código»),
// así la tablet queda enlazada y no hay que escribir uno nuevo en cada serie ni en cada sesión.
const CODIGO_KEY = 'tb-gym-codigo';
function miCodigo() {
  try { const c = localStorage.getItem(CODIGO_KEY); if (/^\d{4}$/.test(c || '')) return c; } catch {}
  const c = newCode();
  try { localStorage.setItem(CODIGO_KEY, c); } catch {}
  return c;
}
async function cambiarCodigo(c) {
  const L = S.live;
  if (!/^\d{4}$/.test(c)) { H?.notify?.('El código tiene 4 números.'); return; }
  try { localStorage.setItem(CODIGO_KEY, c); } catch {}
  S.editCodigo = false; cajaCodigo();
  if (!L || L.code === c) return;
  L.link?.close(); L.link = null; L.code = c; L.kind = '';
  panel(); hudVivo();
  try { L.link = await openLink(c, onLinkMsg); L.kind = L.link.kind; } catch (err) { L.kind = 'error'; S.hint = err.message; }
  if (S.live === L) { panel(); hudVivo(); sendState(true); }
}

// Debajo de los botones de Gym: el código que usa este celular, con «Cambiar» para elegir uno propio.
function cajaCodigo() {
  const fila = $('gy-screen')?.parentElement;
  if (!fila) return;
  let el = $('gy-codigo-box');
  if (!el) { el = document.createElement('div'); el.id = 'gy-codigo-box'; el.className = 'gy-codigo-box'; fila.after(el); }
  const c = miCodigo();
  el.innerHTML = S.editCodigo
    ? `<span class="fine-label">Código nuevo (4 números)</span><input type="text" id="gy-mi-codigo" inputmode="numeric" maxlength="4" value="${esc(c)}" aria-label="Código nuevo"><button class="btn primary small" id="gy-codigo-ok" type="button">Guardar</button><button class="btn ghost small" id="gy-codigo-no" type="button">Cancelar</button>`
    : `<span class="fine-label">Código para la pantalla del deportista</span><b class="mono">${esc(c)}</b><button class="btn ghost small" id="gy-cambiar-codigo" type="button">Cambiar</button><span class="fine">Es siempre el mismo: en la tablet se escribe una sola vez y queda enlazada.</span>`;
  const on = (id, fn) => { const b = $(id); if (b) b.onclick = fn; };
  on('gy-cambiar-codigo', () => { S.editCodigo = true; cajaCodigo(); const i = $('gy-mi-codigo'); i?.focus(); i?.select(); });
  on('gy-codigo-no', () => { S.editCodigo = false; cajaCodigo(); });
  on('gy-codigo-ok', () => cambiarCodigo(($('gy-mi-codigo')?.value || '').trim()));
  const i = $('gy-mi-codigo');
  if (i) {
    i.oninput = () => { const v = i.value.replace(/\D/g, '').slice(0, 4); if (v !== i.value) i.value = v; };
    i.onkeydown = (e) => { if (e.key === 'Enter') cambiarCodigo(i.value.trim()); };
  }
}

function liveBox() {
  const L = S.live, where = { room: '', cloud: '', local: ' (solo en otra pestaña de este mismo dispositivo: para usar otro dispositivo hace falta la nube o la app publicada)', error: ' (sin conexión)' }[L.kind] ?? ' (conectando…)';
  const fps = S.pts.length > 10 ? 1 / S.frameDur : NaN;
  return `<div class="gy-live"><span class="fine-label">Código para la pantalla del deportista</span><b class="mono gy-code">${L.code}</b><span class="fine">${esc(where)}</span>
    ${Number.isFinite(fps) && fps < 50 ? `<span class="fine">Se están procesando ${f(fps, 0)} cuadros por segundo: cada punta de la subida puede correrse hasta un cuadro, y por eso el margen de cada repetición es más grande que filmando a 60.</span>` : ''}</div>`;
}

// mensajes de la pantalla del deportista
function onLinkMsg(m) {
  const L = S.live;
  if (!L || !m || typeof m !== 'object') return;
  if (m.type === 'hello') sendState(true);
  else if (m.type === 'want-video') { L.quiereVideo = true; startPeer(); }
  else if (m.type === 'answer' && L.peer && typeof m.sdp === 'string') L.peer.setRemoteDescription({ type: 'answer', sdp: m.sdp }).catch(() => {});
  else if (m.type === 'ice' && L.peer && m.c) L.peer.addIceCandidate(m.c).catch(() => {});
}
async function startPeer() {
  const L = S.live;
  if (!L || L.done || typeof RTCPeerConnection === 'undefined') return;
  L.peer?.close();
  const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
  L.peer = pc;
  L.stream.getTracks().forEach(tr => pc.addTrack(tr, L.stream));
  pc.onicecandidate = (e) => { if (e.candidate) L.link?.send({ type: 'ice', c: e.candidate.toJSON() }); };
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  L.link?.send({ type: 'offer', sdp: offer.sdp });
}

// Estado que ve el deportista: cada repetición terminada, la zona de la serie y el déficit.
function sendState(force = false) {
  const L = S.live;
  if (!L?.link) return;
  const reps = (S.res?.reps || []).map(r => ({ n: r.n, mv: +r.mv.toFixed(3), se: +r.se.toFixed(3) }));
  const key = reps.map(r => r.mv).join(',') + (L.done ? '|fin' : '') + '|' + corteId() + '|' + (vMaximo()?.v ?? '');
  if (!force && key === L.sentKey) return;
  L.sentKey = key;
  const d = seriesDeficit(reps), c = corteSerie(reps, corteId());
  const q = rirActual();
  L.link.send({ type: 'state', reps, rir: q && !q.lejos ? { n: q.n, lo: q.lo, hi: q.hi } : null, deficit: d ? +d.v.toFixed(2) : null, stop: !!c?.stop, corte: c?.corto || '', serie: S.sesion.length + 1, ex: $('gy-ex').value, load: num($('gy-load').value) || null, done: L.done, tracking: !!S.abort });
}

// Siguiente cuadro de la cámara, con su hora (s). requestVideoFrameCallback da la hora de captura.
function nextFrame(v) {
  return new Promise((resolve) => {
    if ('requestVideoFrameCallback' in v) v.requestVideoFrameCallback((now, m) => resolve((m.captureTime ?? m.expectedDisplayTime ?? now) / 1000));
    else requestAnimationFrame((now) => resolve(now / 1000));
  });
}

async function liveTrack(p0) {
  const L = S.live, v = video();
  if (!L || L.done) return;
  // en vivo cada cuadro tiene que procesarse antes del siguiente: copia más chica y búsqueda más corta
  const M = medidasSeguimiento(480, true), sc = M.sc, Wk = Math.round(S.W * sc), Hk = Math.round(S.Hh * sc);
  const cv = document.createElement('canvas'); cv.width = Wk; cv.height = Hk;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  const times = [];
  const getGray = async (i) => {
    if (!S.live || S.live.done || L !== S.live) return null;
    const t = await nextFrame(v);
    if (L.T0 == null) L.T0 = t;
    times[i] = t - L.T0;
    cx.drawImage(v, 0, 0, Wk, Hk);
    const d = cx.getImageData(0, 0, Wk, Hk).data, G = new Float32Array(Wk * Hk);
    for (let k = 0, q = 0; k < G.length; k++, q += 4) G[k] = 0.299 * d[q] + 0.587 * d[q + 1] + 0.114 * d[q + 2];
    if (i === 0) guardarMolde(G, Wk, Hk, [p0[0] * sc, p0[1] * sc], sc);
    return { G, w: Wk, h: Hk };
  };
  S.res = S.pts.length ? S.res : null;
  S.abort = new AbortController();
  if (!S.iniPendiente) S.hint = S.rango.a == null ? 'Sigo el disco. Tocá «▶ Empieza la serie» justo antes de la primera repetición: recién ahí cuento.' : 'Siguiendo el disco en vivo…'; panel();
  let first = true, k0 = 0, res;
  try {
    res = await trackForward(getGray, 0, [p0[0] * sc, p0[1] * sc], {
      maxFrames: 60 * 3600, half: M.half, search: M.search, minScore: M.minScore, subpixel: true, signal: S.abort.signal,
      onPoint: (pt, k) => {
        if (first) { S.pts.push({ t: times[0], x: p0[0], y: p0[1] }); first = false; if (S.iniPendiente) { S.iniPendiente = false; S.rango = { a: times[0], b: null }; } }
        S.pts.push({ t: times[pt.i], x: pt.x / sc, y: pt.y / sc });
        if (k - k0 >= 5) { k0 = k; liveUpdate(); } // unas 6 veces por segundo a 30 cuadros
      },
    });
  } finally { S.abort = null; }
  if (L !== S.live) return;
  if (res?.lost && !L.done) { S.tool = 'center'; S.hint = 'Perdí el disco (se tapó o se movió mucho). Tocá el centro del disco para seguir.'; }
  liveUpdate(true);
  panel();
}

function liveUpdate(force = false) {
  if (S.pts.length < 3) return;
  // cuadros por segundo con los últimos 120 cuadros (no con toda la serie, que se alarga)
  const ts = S.pts.slice(-121).map(p => p.t), d = [];
  for (let i = 1; i < ts.length; i++) d.push(ts[i] - ts[i - 1]);
  d.sort((a, b) => a - b);
  if (d[d.length >> 1] > 0) S.frameDur = d[d.length >> 1];
  if (!S.scale) return;
  // en vivo no se cuenta nada hasta que se toca «Empieza la serie»
  if (S.live && !S.live.done && S.rango.a == null) { if (force) panel(); return; }
  const before = (S.res?.reps || []).length;
  const r = analizar();
  if (!r || (r.error && !force)) return;
  S.res = r.error ? (S.res || r) : r;
  const now = (S.res.reps || []).length;
  if (now > before && S.live && !S.live.done) {
    // demora entre el final real de la subida y el aviso (para las pruebas y para saber cuánto tarda)
    const lastRep = S.res.reps[now - 1];
    if (S.live.T0 != null) (S.live.lags ||= []).push(performance.now() / 1000 - (S.live.T0 + lastRep.t1));
    if (S.sound) beep(corteSerie(S.res.reps, corteId())?.stop ? 'stop' : 'rep');
  }
  sendState();
  if ((S.res.reps || []).length !== before || force) panel();
}

// En vivo también se graba el video (MediaRecorder), así al terminar la serie se puede revisar cuadro por
// cuadro con el recorrido encima, en vez de quedar la pantalla en negro.
function grabarVivo(stream, L) {
  if (typeof MediaRecorder === 'undefined') return null;
  const tipo = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find(t => MediaRecorder.isTypeSupported?.(t)) || '';
  try {
    const r = new MediaRecorder(stream, { ...(tipo ? { mimeType: tipo } : {}), videoBitsPerSecond: 8e6 });
    const partes = [];
    r.ondataavailable = (e) => { if (e.data?.size) partes.push(e.data); };
    r.onstart = () => { L.recT0 = performance.now() / 1000; };
    r.start(1000);
    return { r, partes, tipo: r.mimeType || tipo || 'video/webm' };
  } catch { return null; }
}
function cortarGrabacion(L) {
  const rec = L.rec;
  if (!rec || rec.r.state === 'inactive') return Promise.resolve();
  return new Promise((ok) => { rec.r.onstop = ok; try { rec.r.stop(); } catch { ok(); } setTimeout(ok, 3000); });
}
// Carga lo grabado en el reproductor: los puntos seguidos se pasan a la hora del video grabado.
async function verGrabacion(L) {
  if (S.live !== L || !L.rec?.partes.length) return;
  const tipo = L.rec.tipo.split(';')[0], ext = /mp4/.test(tipo) ? 'mp4' : 'webm';
  const file = new File(L.rec.partes, `serie-en-vivo-${today()}.${ext}`, { type: tipo });
  const v = video(), url = URL.createObjectURL(file);
  const ok = await new Promise((res) => { v.onloadeddata = () => res(true); v.onerror = () => res(false); v.src = url; v.load(); });
  if (!ok || S.live !== L) { URL.revokeObjectURL(url); if (S.live === L) v.removeAttribute('src'); return; }
  // los WebM grabados no traen la duración: se la obtiene yendo al final
  if (!Number.isFinite(v.duration)) {
    await new Promise((res) => { v.addEventListener('durationchange', res, { once: true }); v.currentTime = 1e7; setTimeout(res, 2000); });
    v.currentTime = 0;
  }
  const timing = await readFrameTimes(file).catch(() => null);
  if (S.live !== L) { URL.revokeObjectURL(url); return; }
  const off = L.T0 != null && L.recT0 != null ? L.T0 - L.recT0 : 0;
  S.pts = S.pts.map(p => ({ ...p, t: p.t + off }));
  S.rango = { a: S.rango.a != null ? S.rango.a + off : null, b: S.rango.b != null ? S.rango.b + off : null };
  if (timing?.times?.length) { S.times = timing.times.filter(t => t < v.duration); S.frameDur = timing.frameDur; }
  else S.times = null;
  marcarFin();
  S.url = url; S.file = file; S.grabado = file; hist.length = 0;
  // la serie ya terminó: desde acá es un video común (el enlace con la pantalla del deportista queda abierto)
  S.liveFin = L; S.live = null;
  compute(); panel();
  await seekFrame(S.pts.length ? frameAt(S.pts[0].t) : 0);
}
// Guardar el video grabado en el celular (compartir en iPhone, descargar en el resto).
async function guardarGrabacion() {
  const file = S.grabado;
  if (!file) return;
  try { if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file] }); return; } } catch (e) { if (e?.name === 'AbortError') return; }
  const a = Object.assign(document.createElement('a'), { href: S.url, download: file.name });
  document.body.appendChild(a); a.click(); a.remove();
}

// ---------- varias series seguidas en vivo ----------
// La serie terminada queda en la sesión (con su ejercicio y su carga) y la siguiente arranca con la misma
// cámara, el mismo código para la pantalla del deportista y la misma medida del disco.
function serieActual() {
  const ex = $('gy-ex').value, load = num($('gy-load').value);
  const meta = { fileName: S.file?.name || 'en vivo', fps: +(1 / S.frameDur).toFixed(2), width: S.W, height: S.Hh };
  const data = barSaved(S.res, { exercise: ex, load: Number.isFinite(load) ? load : null, meta, scale: { p1: S.scalePts[0], p2: S.scalePts[1], D: S.scale.D }, corte: corteId(), rango: S.rango.a != null || S.rango.b != null ? S.rango : null, path: pathParaGuardar(S.pts, S.rango), ...(S.maximo && S.res.reps.length === 1 ? { maximo: true } : {}) });
  return { ex, load: Number.isFinite(load) ? load : null, data, file: S.file instanceof Blob ? S.file : null };
}
// Velocidad del 1RM para este deportista y ejercicio (la propia si tiene un máximo marcado; si no, la típica)
const vMaximo = (ex = $('gy-ex').value) => velocidadDelMaximo(ex, S.evsAlumno || []);
const rirActual = () => { const v = vMaximo(); return v && S.res?.reps ? repsEnReserva(S.res.reps, v.v) : null; };
const rirTexto = (r) => (!r ? '' : r.lejos ? 'todavía lejos del fallo' : r.n === 0 ? 'cerca del fallo' : r.hi > r.lo ? `${r.lo} a ${r.hi}` : `${r.n}`);
const serieValida = () => S.mode === 'bar' && S.scale && S.res && !S.res.error && S.res.reps?.length > 0;
const finVivo = () => S.liveFin || (S.live?.done ? S.live : null);
async function siguienteSerie() {
  const L = finVivo();
  if (!L) return;
  if (serieValida() && !S.evId) S.sesion.push(serieActual());
  S.maximo = false;
  const seguir = { code: L.code, link: L.link, kind: L.kind, quiereVideo: L.quiereVideo, scale: S.scale, scalePts: S.scalePts };
  L.link = null; // el enlace pasa a la serie nueva (no se cierra)
  S.liveFin = null; S.live = null;
  const v = video(); v.pause(); v.removeAttribute('src');
  if (S.url) { URL.revokeObjectURL(S.url); S.url = null; }
  S.grabado = null;
  await startLive(seguir);
}
// Series ya hechas en esta sesión (y el RM del día si hay dos cargas o más del mismo ejercicio).
function sesionHtml() {
  if (!S.sesion.length && !S.serieQuitada) return '';
  const filas = [...S.sesion, ...(serieValida() && !S.evId ? [{ ...serieActual(), actual: true }] : [])];
  if (!filas.length) return `<div class="gy-sesion"><p class="fine">Quitaste la serie ${S.serieQuitada.i + 1}. <button class="linkish" type="button" id="gy-serie-volver">Deshacer</button></p></div>`;
  let rm = '';
  const variosEj = new Set(filas.map(x => x.ex)).size > 1;
  const ex = filas[filas.length - 1].ex, vm = vMaximo(ex), v1 = vm?.v, mismas = filas.filter(x => x.ex === ex && Number.isFinite(x.load));
  if (v1 && new Set(mismas.map(x => x.load)).size >= 2) {
    const r = loadVelocity(mismas.map(x => ({ load: x.load, v: x.data.best.mv }))).loadAt?.(v1);
    if (r?.load > 0) rm = `<p class="fine ok-line">RM del día en ${esc(EXERCISES[ex].label.toLowerCase())}, con estas series: <b class="mono">${f(r.load, 1)} kg</b>${vm.propia ? ' (con su velocidad del máximo)' : ''}. Al guardar, el plan del alumno/a en Team Bull usa este RM para los pesos con % de hoy.</p>`;
  }
  return `<div class="gy-sesion"><span class="fine-label">Series de esta sesión</span>
    <div class="table-wrap"><table class="data sheet"><tr><th>Serie</th>${variosEj ? '<th>Ejercicio</th>' : ''}<th>Carga</th><th>Reps</th><th>Mejor vel.</th><th>Corte</th><th></th></tr>
    ${filas.map((x, i) => { const c = corteSerie(x.data.reps, x.data.corte); return `<tr${x.actual ? ' class="hl"' : ''}><th scope="row">${i + 1}${x.actual ? ' <small>(esta)</small>' : ''}</th>${variosEj ? `<td>${esc(EXERCISES[x.ex]?.label || '')}</td>` : ''}<td class="mono">${x.load != null ? f(x.load, 1) + ' kg' : '–'}</td><td class="mono">${x.data.reps.length}</td><td class="mono">${f(x.data.best.mv)}</td><td>${c ? (c.stop ? '⚠ ' : '') + esc(c.corto.replace(/ \(corte .*\)$/, '')) : '–'}</td><td>${x.actual ? '' : `<button class="linkish" type="button" data-gyserdel="${i}">Quitar</button>`}</td></tr>`; }).join('')}</table></div>${S.serieQuitada ? `<p class="fine">Quitaste la serie ${S.serieQuitada.i + 1}. <button class="linkish" type="button" id="gy-serie-volver">Deshacer</button></p>` : ''}${rm}</div>`;
}

function endLive() {
  const L = S.live;
  if (!L || L.done) return;
  L.done = true;
  S.abort?.abort();
  const grabacion = cortarGrabacion(L);
  L.stream.getTracks().forEach(tr => tr.stop());
  L.peer?.close(); L.peer = null;
  video().srcObject = null; $('gy-player')?.classList.remove('gy-en-vivo');
  vivoCompleto(false);
  S.tool = null;
  if (S.rango.a != null && S.rango.b == null && S.pts.length) S.rango = { ...S.rango, b: S.pts[S.pts.length - 1].t };
  compute();
  S.hint = S.pts.length ? `Serie terminada: ${S.pts.length} cuadros seguidos a ${f(1 / S.frameDur, 0)} cuadros por segundo.` : '';
  sendState(true);
  panel(); draw();
  grabacion.then(() => verGrabacion(L)).catch(() => {});
  // de vuelta en la página: directo a los resultados y a guardar
  setTimeout(() => $('gy-panel')?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 400);
}

function stopLive() {
  if (S.liveFin) { S.liveFin.link?.close(); S.liveFin = null; }
  S.grabado = null; S.sesion = []; S.serieQuitada = null; S.moldeDisco = null; S.iniPendiente = false;
  const L = S.live;
  if (!L) return;
  if (!L.done) { L.done = true; S.abort?.abort(); try { L.rec?.r.stop(); } catch {} L.stream.getTracks().forEach(tr => tr.stop()); L.peer?.close(); }
  L.link?.close();
  S.live = null;
  video().srcObject = null; $('gy-player')?.classList.remove('gy-en-vivo');
  vivoCompleto(false); hudVivo();
}
export function leaveGym() { stopLive(); closeScreen(); }

// ---------- panel de la derecha ----------
function panel() {
  const box = $('gy-panel');
  if (!box) return;
  box.innerHTML = (S.file ? avisoComprimido() : '') + (S.mode === 'bar' ? barPanel() : jumpPanel());
  renderTools();
  bindPanel();
}

// ---------- herramientas sobre el video ----------
const curPoint = () => (S.live ? null : S.pts.find(q => Math.abs(q.t - timeOf(curFrame())) < S.frameDur * 0.5) || null);
function renderTools() {
  const bar = $('gy-tools');
  if (!bar) return;
  if (!S.file) { bar.innerHTML = ''; return; }
  const b = (id, label, { on = false, primary = false, attr = '' } = {}) => `<button class="btn small${on ? ' on' : primary ? ' primary' : ' ghost'}" id="${id}" type="button"${attr}>${label}</button>`;
  let h = (S.live && !S.live.done) ? '' : b('gy-undo', '↶ Deshacer', { attr: hist.length && !S.abort ? ' title="Deshacer el último cambio"' : ' disabled' }), tip = '';
  if (S.mode === 'bar') {
    const tracking = !!S.abort, done = !!S.live?.done;
    if (S.tool === 'disco') h += b('gy-disco-ok', '✓ Listo, es el disco', { primary: true }) + b('gy-scale', 'Cancelar');
    else if (S.tool === 'disco-toque') h += b('gy-scale', 'Cancelar');
    else if (!done) h += b('gy-scale', S.scale ? 'Disco ✓' : '1 · Marcar disco', { primary: !S.scale });
    if (tracking) h += b('gy-stop', 'Detener', { primary: true });
    else if (!done && S.tool !== 'disco' && S.tool !== 'disco-toque') h += b('gy-center', S.tool === 'center' ? 'Tocá el centro…' : S.pts.length ? (S.live ? 'Tocar el centro de nuevo' : 'Tocar el centro') : '2 · Seguir la barra', { on: S.tool === 'center', primary: !!S.scale && !S.pts.length });
    if (S.pts.length > 1 && !S.live && !tracking) {
      h += b('gy-fix', S.tool === 'fix' ? 'Listo' : 'Corregir punto', { on: S.tool === 'fix' });
      h += b('gy-from', 'Seguir desde acá', { attr: curPoint() ? '' : ' disabled title="En este cuadro no hay punto: tocá el centro"' });
    }
    const nSerie = S.sesion.length + 1;
    if (S.live && !done && S.scale && S.rango.a == null && (tracking || S.moldeDisco)) h += b('gy-ini-vivo', nSerie > 1 ? `▶ Empieza la serie ${nSerie}` : '▶ Empieza la serie', { primary: true });
    else if (S.live && !done && S.rango.a != null && S.res?.reps?.length) h += b('gy-ini-vivo', `▶ Empieza la serie ${nSerie + 1}`, { primary: true });
    if ((S.zoom || 1) > 1 && !S.live) h += b('gy-zoom-off', `🔍 ${fmtZoom()} · Quitar zoom`, { on: true });
    if (S.live && !done) h += b('gy-live-sound', S.sound ? 'Sonido ✓' : 'Sin sonido', { on: S.sound }) + b('gy-live-end', 'Terminar la serie', { primary: true });
    if (finVivo() && !tracking) h += b('gy-otra-serie', 'Siguiente serie ▶', { primary: true });
    tip = S.tool === 'disco-toque' ? 'Tocá el centro del disco: lo mido solo.' : S.tool === 'disco' ? 'Arrastrá el círculo hasta el disco y agrandalo o achicalo con dos dedos (o desde el punto del borde) hasta que coincida con el borde del disco.'
      : S.tool === 'center' ? 'Tocá el centro del disco.'
      : S.tool === 'fix' ? 'Arrastrá el punto naranja al centro del disco (o tocá donde va). Pasá de cuadro con ◀ ▶ y corregí los que haga falta.'
      : !S.scale && !S.live ? 'Con dos dedos podés hacer zoom sobre el video; con un dedo lo movés.'
      : '';
  } else {
    h += ['contact', 'take', 'land'].filter(k => k !== 'contact' || $('gy-jtype').value === 'drop').map(k => `<button class="btn small${S.marks[k] != null ? ' on' : ' ghost'}" type="button" data-gymark="${k}">${{ contact: 'Contacto', take: 'Despegue', land: 'Caída' }[k]}${S.marks[k] != null ? ' ✓' : ''}</button>`).join('');
    h += b('gy-jadd2', 'Agregar salto', { primary: true });
    h += b('gy-zoom', (S.zoom || 1) > 1 ? `🔍 ${fmtZoom()} · Quitar` : '🔍 2×', { on: (S.zoom || 1) > 1 });
    h += b('gy-recorte', S.recorte ? '✂ Ver todo' : '✂ Recortar', { on: !!S.recorte });
    tip = (S.zoom || 1) > 1 ? 'Zoom: con dos dedos agrandás o achicás, con un dedo movés el video. Mové cuadro a cuadro y marcá cada momento.' : 'Mové el video cuadro a cuadro y marcá cada momento. Con dos dedos hacés zoom a los pies; ✂ deja la barra solo en el salto.';
  }
  bar.innerHTML = h + (tip ? `<span class="gy-tip-line">${esc(tip)}</span>` : '');
  hudVivo();
}

function fixAt(p) {
  const i = curFrame(), t = timeOf(i);
  let q = S.pts.find(z => Math.abs(z.t - t) < S.frameDur * 0.5);
  if (!q) { q = { t, x: p[0], y: p[1] }; S.pts.push(q); S.pts.sort((a, c) => a.t - c.t); }
  q.x = p[0]; q.y = p[1]; q.fixed = true;
  draw();
}

function barPanel() {
  if (!S.file) return '<p class="fine">Elegí el video de la serie para empezar.</p>';
  const sc = S.scale, r = S.res;
  let h = `<div class="gy-step"><div class="gy-step-n">1</div><div><b>Escala</b>
    <p class="fine">Tocá «Marcar disco», llevá el círculo hasta el disco y agrandalo o achicalo con dos dedos hasta que coincida con el borde. Los discos de competencia miden ${PLATE_MM} mm (reglamento IWF); medí el tuyo si es de otro tipo.</p>
    <div class="gy-row"><label>Diámetro del disco (mm)<input type="text" id="gy-plate" inputmode="decimal" value="${esc(sc ? Math.round(sc.D * 1000) : PLATE_MM)}"></label></div>
    ${sc ? `<p class="fine ok-line">Disco: ${f(sc.px, 0)} px = ${f(sc.D * 1000, 0)} mm. Error de la escala ±${f(100 * sc.rel, 1)} % (1 px en cada borde).</p>` : ''}</div></div>
    <div class="gy-step"><div class="gy-step-n">2</div><div><b>Seguir la barra</b>
    <p class="fine">${S.live ? 'Apenas tocás «Listo, es el disco» lo empiezo a seguir: el círculo se mueve con el disco. Cuando el deportista va a empezar, tocá <b>▶ Empieza la serie</b>; recién ahí cuento repeticiones, hasta que tocás «Terminar la serie».' : 'Pausá antes de que empiece la serie y marcá el disco: al tocar «Listo, es el disco» lo sigo solo cuadro a cuadro hasta el final del video, y el círculo va con el disco.'}</p>
    ${S.live && !S.live.done ? `<div class="gy-row">${liveBox()}</div>` : ''}
    <p class="fine">Los botones están arriba del video. Si la línea se va del disco en algún cuadro, tocá <b>Corregir punto</b> y arrastralo (o tocá donde va); <b>Seguir desde acá</b> vuelve a seguir desde el punto corregido.</p>
    <p class="fine" id="gy-hint">${esc(S.hint)}</p></div></div>
    ${S.live ? '' : `<div class="gy-step"><div class="gy-step-n">3</div><div><b>Marcar la serie</b>
    <p class="fine">Para que cuente solo lo que vos querés: pará el video justo antes de que empiece la primera repetición y tocá el botón <b>⏵ Inicio</b> que está arriba del video; ese mismo botón pasa a ser <b>⏹ Fin</b>: tocalo donde termina la última. Lo de afuera (sacar la barra, acomodarse, dejarla) no se cuenta. Si no marcás nada, busca las repeticiones solo en todo el video.</p>
    ${S.rango.a != null || S.rango.b != null ? `<p class="fine ok-line">Serie marcada: ${S.rango.a != null ? `desde ${f(S.rango.a, 2)} s` : 'desde el principio'} ${S.rango.b != null ? `hasta ${f(S.rango.b, 2)} s` : 'hasta el final'}. ${S.rango.a != null ? '<button class="linkish" type="button" data-gyir="a">ver inicio</button> ' : ''}${S.rango.b != null ? '<button class="linkish" type="button" data-gyir="b">ver fin</button> ' : ''}<button class="linkish" type="button" id="gy-rango-borrar">quitar marcas</button></p>` : ''}</div></div>`}`;
  if (!S.live && S.fps) { const fv = fpsVerdict('bar', S.fps); if (fv.text) h = `<p class="${fv.ok ? 'fine ok-line' : 'notice'}">${esc(fv.text)}</p>` + h; }
  if (S.pts.length > 10 && !sc) h += '<p class="notice">Falta la escala (paso 1) para pasar el recorrido a metros.</p>';
  if (r?.error) h += `<p class="notice">${esc(r.error)}</p>`;
  if (r && !r.error) h = repsTop(r) + h;
  if (r && !r.error) {
    const ex = EXERCISES[$('gy-ex').value]?.label || '', load = num($('gy-load').value);
    h += `<div class="kpis gy-kpis">
      <div class="kpi"><span class="fine-label">Repeticiones</span><b class="mono">${r.reps.length}</b></div>
      <div class="kpi"><span class="fine-label">Mejor velocidad media</span><b class="mono">${f(r.best.mv)} <small>m/s</small></b><small>±${f(1.96 * r.best.se)} · rep ${r.best.n}</small></div>
      <div class="kpi"><span class="fine-label">Pérdida de velocidad</span><b class="mono">${r.vl ? `${f(r.vl.v, 1)} <small>%</small>` : '–'}</b><small>${r.vl ? `±${f(1.96 * r.vl.se, 1)} · rep ${r.vl.from} a ${r.vl.to}` : 'hace falta más de una'}</small></div>
      ${deficitKpi(seriesDeficit(r.reps))}
      ${rirKpi()}
    </div>
    ${maximoHtml(r)}
    ${zoneHtml(r.reps, $('gy-ex').value, corteId())}
    ${velChart(r)}
    <div class="table-wrap"><table class="data sheet"><tr><th>Rep</th><th>Vel. media <small>(m/s)</small></th><th>Pico <small>(m/s)</small></th><th>Recorrido <small>(cm)</small></th><th>Subida <small>(s)</small></th><th>Bajada <small>(s)</small></th><th>Desvío horiz. <small>(cm)</small></th><th>Calidad</th></tr>
    ${r.reps.map(x => `<tr><th scope="row"><button class="linkish" type="button" data-gyrep="${x.n}">${x.n}</button></th><td class="mono">${f(x.mv)}<span class="ci">±${f(1.96 * x.se)}</span></td><td class="mono">${f(x.pv)}</td><td class="mono">${f(100 * x.rom, 0)}</td><td class="mono">${f(x.dur)}</td><td class="mono">${x.ecc != null ? f(x.ecc) : '–'}</td><td class="mono">${f(100 * x.dx, 1)}</td><td>${esc(zoneName(x.mv))}</td></tr>`).join('')}</table></div>
    <p class="fine">Velocidad media: lo que sube la barra dividido por lo que dura la subida (de velocidad cero a velocidad cero). Pérdida de velocidad: de la repetición más rápida a la última. El número chico con ± (más o menos) es el margen de error: el valor real está entre el número menos ese margen y el número más ese margen. Sale del ruido del seguimiento medido en este video (${f(1000 * r.sigmaX, 1)} mm), escala (±${f(100 * r.scaleRel, 1)} %) y hasta un cuadro en cada punta de la subida. Vale solo si la cámara estuvo quieta y perpendicular al recorrido: si el disco se acerca o se aleja de la cámara, la escala cambia.${r.cut ? ' La última subida quedó cortada por el final del video y no se cuenta.' : ''}</p>
    ${finVivo() ? '<p class="fine">¿Otra serie? Cambiá la carga arriba si hace falta y tocá <b>Siguiente serie ▶</b>: sigue la misma cámara, el mismo código y la misma medida del disco. Al final guardás todas juntas.</p>' : ''}
    ${S.file instanceof Blob ? `<div class="gy-compartir"><button class="btn primary" id="gy-video-datos" type="button">Video con datos para compartir</button><span class="fine">El video de la serie con la velocidad, el recorrido de la barra, los ángulos y tus datos adentro. Elegís qué mostrar.</span></div>` : ''}
    ${sesionHtml()}
    ${saveRow(S.sesion.length ? `Guardar las ${S.sesion.length + (S.evId ? 0 : 1)} series en la ficha` : 'Guardar la serie en la ficha', S.sesion.length ? '' : `${esc(ex)}${Number.isFinite(load) ? ` · ${f(load, 1)} kg` : ' · sin carga anotada'}`)}`;
  }
  return h;
}

// Lo principal de la serie, arriba de todo: cada repetición con su velocidad media, una debajo
// de la otra, y cuánto bajó respecto de la más rápida (la pérdida de velocidad que se va acumulando).
function repsTop(r) {
  const reps = r.reps.filter(x => Number.isFinite(x.mv));
  if (!reps.length) return '';
  const max = Math.max(...reps.map(x => x.mv)), best = r.best?.mv || max;
  const filas = reps.map(x => {
    const caida = best > 0 ? 100 * (best - x.mv) / best : 0;
    const nivel = caida < 10 ? 'bien' : caida < 20 ? 'medio' : 'mal';
    const txt = x.mv >= best - 1e-9 ? 'la más rápida' : `−${f(caida, 0)} %`;
    return `<button type="button" class="gy-rt-fila" data-gyrep="${x.n}" data-nivel="${nivel}"><span class="gy-rt-n">${x.n}</span><span class="gy-rt-bar"><i style="width:${Math.max(4, 100 * x.mv / max).toFixed(1)}%"></i></span><b class="gy-rt-v">${f(x.mv)}<small> m/s</small></b><span class="gy-rt-c">${txt}</span></button>`;
  }).join('');
  const ultima = reps[reps.length - 1];
  const total = reps.length > 1 && best > 0 ? 100 * (best - ultima.mv) / best : null;
  return `<div class="gy-rt"><div class="gy-rt-head"><b>Velocidad de cada repetición</b>${total != null ? `<span>Pérdida hasta la última: <b>${f(total, 0)} %</b></span>` : ''}</div>${filas}<p class="fine">Tocá una repetición para verla en el video.</p></div>`;
}

// ---------- zonas de velocidad (tabla de Prilepin adaptada) ----------
const rng = (z) => (z.hi === Infinity ? `más de ${f(z.lo, 2)}` : z.lo === 0 ? `menos de ${f(z.hi, 2)}` : `${f(z.lo, 2)} a ${f(z.hi, 2)}`);
function zoneName(v) {
  const z = zoneOf(v);
  return !z ? '' : z.zone ? z.zone.label : z.out === 'below' ? 'debajo de la tabla' : 'arriba de la tabla';
}
function setMean(reps) {
  const v = reps.map(x => x.mv).filter(Number.isFinite), n = v.length;
  return { v: n ? v.reduce((a, b) => a + b, 0) / n : NaN, se: n ? Math.sqrt(reps.reduce((a, x) => a + (Number.isFinite(x.se) ? x.se ** 2 : 0), 0)) / n : NaN };
}
// Repeticiones en reserva: cuántas más podría hacer antes del fallo, por cómo viene bajando la velocidad.
function rirKpi() {
  const vm = vMaximo(), q = rirActual();
  if (!vm) return '';
  return `<div class="kpi"><span class="fine-label">Le quedaban</span><b class="mono">${q ? (q.lejos ? 'muchas' : esc(rirTexto(q))) : '–'} <small>${q && !q.lejos && q.n !== 0 ? 'reps' : ''}</small></b><small>${q ? (q.lejos ? 'la velocidad casi no bajó' : `hasta el fallo (≈ ${f(vm.v)} m/s${vm.propia ? ', su máximo' : ''})`) : 'hacen falta 3 repeticiones'}</small></div>`;
}
// Una serie de 1 repetición se puede marcar como su máximo: esa velocidad pasa a ser la de su 1RM.
function maximoHtml(r) {
  if (!vMaximo() || r.reps.length !== 1) return '';
  return `<label class="gy-check"><input type="checkbox" id="gy-maximo"${S.maximo ? ' checked' : ''}> Fue su máximo (1RM): usar esta velocidad (${f(r.reps[0].mv)} m/s) como la de su máximo en ${esc(EXERCISES[$('gy-ex').value]?.label.toLowerCase() || '')}</label>
    <p class="fine">Así el RM estimado, el RM del día y las repeticiones que le quedan se calculan con su velocidad y no con la típica del ejercicio. Cada persona llega al máximo a una velocidad algo distinta.</p>`;
}
function deficitKpi(d) {
  return `<div class="kpi"><span class="fine-label">Déficit de la serie</span><b class="mono">${d ? `${f(d.v, 2)} <small>%</small>` : '–'}</b><small>${d ? `±${f(1.96 * d.se, 1)} · 1.ª ${f(d.first)} / media ${f(d.mean)}` : 'hace falta más de una'}</small></div>`;
}
// Qué calidad trabaja la serie según la velocidad media de sus repeticiones.
export function zoneHtml(reps, exKey, corte = 'def') {
  const { v, se } = setMean(reps);
  const z = zoneOf(v, se), p = practiceOf(v, se), d = seriesDeficit(reps), ex = EXERCISES[exKey] || EXERCISES.other;
  if (!z) return '';
  const zr = z.zone;
  let h = `<div class="gy-zone"><div class="gy-zone-head"><span class="fine-label">Trabaja</span><b>${zr ? esc(zr.label) : z.out === 'below' ? 'Por debajo de la tabla (menos de 0,15 m/s)' : 'Por encima de la tabla (más de 1,30 m/s)'}</b>
    <span class="mono">velocidad media de la serie ${f(v)} ±${f(1.96 * se)} m/s</span></div>`;
  if (z.near) h += `<p class="fine">Con el margen de la medición también podría ser ${esc(z.near.label)}.</p>`;
  if (zr) h += `<p>${esc(zr.pct)} de un día normal · ${esc(zr.reps)} repeticiones por serie · ${esc(zr.sets)} series · ${esc(zr.total)} repeticiones en total.</p>`;
  if (p?.zone) h += `<p>En la práctica: <b>${esc(p.zone.label)}</b> (${rng(p.zone)} m/s) · ${esc(p.zone.reps)} repeticiones por serie · ${esc(p.zone.sets)} series · ${esc(p.zone.total)} en total.</p>`;
  const c = corteSerie(reps, corte);
  if (c?.stop) h += `<p class="notice">${esc(c.aviso)}</p>`;
  if (ex.table === 'other') h += `<p class="fine">Las velocidades de la tabla salen de la sentadilla. En ${esc(ex.label.toLowerCase())} la misma velocidad corresponde a otro porcentaje del máximo (por ejemplo, el 1RM se alcanza a unos 0,30 m/s en sentadilla completa y a unos 0,15 m/s en press de banca), así que tomalo como orientación o usá el perfil carga-velocidad del deportista.</p>`;
  if (ex.table === 'olympic') h += `<p class="fine">En los levantamientos olímpicos la referencia habitual es la velocidad pico, no la media: la zona de la tabla (velocidad media, hecha con sentadilla) no se aplica directamente.</p>`;
  // tabla en filas de dos renglones (calidad y velocidad; después %, reps y series) para que entre en el celular
  const fila = (x, hl, pct) => `<div class="gy-zt-fila${hl ? ' hl' : ''}"><div class="gy-zt-1"><b>${esc(x.label)}</b><span class="mono">${rng(x)} m/s</span></div><div class="gy-zt-2">${pct ? `${esc(x.pct)} de un día normal · ` : ''}${esc(x.reps)} reps por serie · ${esc(x.sets)} series · ${esc(x.total)} en total</div></div>`;
  h += `<details class="gy-table"><summary>Ver la tabla</summary><div class="gy-zt"><div class="gy-zt-tit">Calidad</div>${ZONES.map(x => fila(x, x === zr, true)).join('')}</div>
    <div class="gy-zt"><div class="gy-zt-tit">En la práctica</div>${PRACTICE.map(x => fila(x, x === p?.zone, false)).join('')}</div>
    <p class="fine">Tabla de Prilepin adaptada al entrenamiento basado en la velocidad (Medvedyev, 1986; D. Baker y col., 2000). Adaptación a la práctica: Prof. Jorge González Guedes, con datos de sentadilla. Si el déficit de la serie supera −10 %, solo se sigue una serie más. Déficit de la serie = (velocidad media de las repeticiones − velocidad de la 1.ª) / velocidad media.</p></details></div>`;
  return h;
}

function velChart(r) {
  const c = r.curve, W = 380, Hc = 170, L = 34, R = 10, T = 10, B = 24;
  const ts = c.t, vs = c.v.map(v => (Number.isFinite(v) ? v : null));
  const vmax = Math.max(0.2, ...vs.filter(v => v != null)), vmin = Math.min(0, ...vs.filter(v => v != null));
  const X = (t) => L + (t - ts[0]) / (ts[ts.length - 1] - ts[0] || 1) * (W - L - R), Y = (v) => T + (1 - (v - vmin) / (vmax - vmin)) * (Hc - T - B);
  const path = vs.map((v, i) => (v == null ? '' : `${i && vs[i - 1] != null ? 'L' : 'M'}${X(ts[i]).toFixed(1)},${Y(v).toFixed(1)}`)).join('');
  const bands = r.reps.map(x => `<rect x="${X(x.t0).toFixed(1)}" y="${T}" width="${Math.max(1, X(x.t1) - X(x.t0)).toFixed(1)}" height="${Hc - T - B}" class="gy-band"/><text x="${((X(x.t0) + X(x.t1)) / 2).toFixed(1)}" y="${T + 12}" text-anchor="middle" class="evo-tick">${x.n}</text>`).join('');
  const step = vmax - vmin > 1.5 ? 0.5 : vmax - vmin > 0.6 ? 0.2 : 0.1, ticks = [];
  for (let v = Math.ceil(vmin / step) * step; v <= vmax + 1e-9; v += step) ticks.push(v);
  return `<div class="gy-chart"><svg viewBox="0 0 ${W} ${Hc}" role="img" aria-label="Velocidad vertical de la barra en el tiempo">${bands}${ticks.map(v => `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" class="evo-grid"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end" class="evo-tick">${f(v, 1)}</text>`).join('')}<path d="${path}" class="evo-line"/><text x="${W - R}" y="${Hc - 6}" text-anchor="end" class="evo-tick">velocidad vertical (m/s) · subidas sombreadas</text></svg></div>`;
}

function jumpPanel() {
  if (!S.file) return '<p class="fine">Elegí el video del salto para empezar.</p>';
  const type = $('gy-jtype').value, drop = type === 'drop', m = S.marks, fd = S.frameDur;
  const fps = 1 / fd, errCm = 100 * jumpHeight(0, 0.5, fd).se * 1.96;
  const mk = (k, label) => `<span class="gy-mk"><button class="btn small${m[k] != null ? '' : ' ghost'}" type="button" data-gymark="${k}">${label}${m[k] != null ? `: cuadro ${frameAt(m[k]) + 1}` : ''}</button>${m[k] != null ? `<button class="linkish" type="button" data-gygo="${k}">ver</button>` : ''}</span>`;
  const autoBtn = `<div class="gy-row"><button class="btn small ${S.auto?.busy ? 'ghost' : m.take == null ? 'primary' : 'ghost'}" id="gy-jauto" type="button"${S.auto?.busy ? ' disabled' : ''}>${S.auto?.busy ? `Buscando los pies… ${f(100 * (S.auto.prog || 0), 0)} %` : '✨ Marcar automático'}</button>${S.auto?.busy ? '<button class="linkish" id="gy-jauto-stop" type="button">Cancelar</button>' : ''}</div>
    <p class="fine">${S.auto?.ok ? '<b>Marcas propuestas por la app.</b> Revisalas con «ver» y ◀ ▶. Si alguna no cae justo, parate en el cuadro correcto y tocá su botón: la marca pasa a ese cuadro.' : 'La app sigue los pies y propone las marcas; después podés corregirlas o marcarlas vos a mano.'}</p>`;
  let h = saltosTop() + autoBtn + `<p class="fine">Buscá con los botones de cuadro a cuadro y marcá en el cuadro justo. <b>Despegue</b>: el primer cuadro con los dos pies en el aire. <b>Caída</b>: el primer cuadro con un pie tocando el piso.${drop ? ' <b>Contacto</b>: el primer cuadro en que toca el piso al bajar del cajón.' : ''}</p>
    ${fps < 100 ? `<p class="notice">Este video tiene ${f(fps, 0)} cuadros por segundo: la altura de cada salto puede dar hasta ${f(errCm, 1)} cm de más o de menos. En cámara lenta (120 o 240) ese margen baja a la mitad o a la cuarta parte.</p>` : `<p class="fine">${f(fps, 0)} cuadros por segundo: la altura puede dar hasta ${f(errCm, 1)} cm de más o de menos (en un salto de 30 cm).</p>`}
    <div class="gy-row">${drop ? mk('contact', 'Contacto') : ''}${mk('take', 'Despegue')}${mk('land', 'Caída')}</div>
    ${type === 'loaded' ? `<div class="gy-row"><label>Carga agregada (kg)<input type="text" id="gy-jload" inputmode="decimal" placeholder="0"></label></div>` : ''}
    <div class="gy-row"><button class="btn primary small" id="gy-jadd" type="button">Agregar el salto</button><button class="linkish" id="gy-jclear" type="button">Borrar marcas</button></div>
    <p class="fine" id="gy-hint">${esc(S.hint)}</p>`;
  if (S.jumps.length) {
    h += `<div class="table-wrap"><table class="data sheet"><tr><th>#</th><th>Tipo</th><th>Vuelo <small>(ms)</small></th><th>Altura <small>(cm)</small></th>${S.jumps.some(j => j.rsi != null) ? '<th>Contacto <small>(ms)</small></th><th>RSI <small>(m/s)</small></th>' : ''}${S.jumps.some(j => j.load) ? '<th>Carga <small>(kg)</small></th>' : ''}${potOk() ? '<th>Potencia <small>(W)</small></th><th>Fuerza <small>(N)</small></th><th>Vel. <small>(m/s)</small></th>' : ''}<th></th></tr>
      ${S.jumps.map((j, k) => `<tr><th scope="row">${k + 1}</th><td>${esc(JUMPS[j.type].label.split(' (')[0])}</td><td class="mono">${f(1000 * j.ft, 0)}</td><td class="mono">${f(100 * j.h, 1)}</td>${S.jumps.some(x => x.rsi != null) ? `<td class="mono">${j.tc != null ? f(1000 * j.tc, 0) : '–'}</td><td class="mono">${j.rsi != null ? f(j.rsi, 2) : '–'}</td>` : ''}${S.jumps.some(x => x.load) ? `<td class="mono">${f(j.load || 0, 1)}</td>` : ''}${potOk() ? (() => { const q = potencia(j); return `<td class="mono">${f(q.P, 0)}</td><td class="mono">${f(q.F, 0)}</td><td class="mono">${f(q.v, 2)}</td>`; })() : ''}<td>${j.take != null && j.land != null && S.file ? `<button class="linkish" type="button" data-gyjfix="${k}">Corregir</button> ` : ''}<button class="linkish" type="button" data-gyjdel="${k}">Quitar</button></td></tr>`).join('')}</table></div>
      <p class="fine">Altura por tiempo de vuelo: h = g·t²/8. Supone que despega y cae con el cuerpo en la misma posición (piernas extendidas); si cae con las rodillas flexionadas, la altura sale más alta de lo real. RSI = altura / tiempo de contacto. Margen de error de la altura: unos ${f(Math.max(...S.jumps.map(j => 196 * j.se)), 1)} cm de más o de menos.</p>`;
    h += `<div class="mgroup">Datos del deportista</div>
      <p class="fine">Con el peso y la distancia de empuje salen la potencia, la fuerza y la velocidad de cada salto (método de Samozino, como My Jump). Largo de pierna: de la cadera (trocánter) a la punta del pie, con la pierna estirada y en puntas. Altura de cadera: del piso a la cadera en la posición de arranque del salto (sentadilla a 90°). Quedan guardados para la próxima vez.</p>
      <div class="gy-row"><label>Peso (kg)<input type="text" id="gy-mass" inputmode="decimal" value="${esc(S.mass ?? '')}"></label><label>Largo de pierna (cm)<input type="text" id="gy-leg" inputmode="decimal" value="${esc(S.leg ?? '')}" placeholder="95"></label><label>Altura de cadera (cm)<input type="text" id="gy-squat" inputmode="decimal" value="${esc(S.squat ?? '')}" placeholder="55"></label></div>
      <p class="fine" id="gy-hpo-line">${Number.isFinite(num(S.hpo)) ? `Distancia de empuje: ${f(num(S.hpo), 2)} m.` : ''}</p>`;
    if (S.jumps.some(j => j.type === 'loaded')) h += `<div class="mgroup">Perfil fuerza-velocidad</div><div id="gy-fv">${fvHtml()}</div>`;
    h += saveRow('Guardar los saltos en la ficha');
  }
  return h;
}

// Lo principal del salto, arriba de todo: la altura del salto marcado (apenas están el despegue y
// la caída) y la lista de los saltos agregados, uno debajo del otro, con el mejor marcado.
function saltosTop() {
  const j = saltoMarcado(), drop = $('gy-jtype').value === 'drop';
  let h = '';
  if (j) {
    h += `<div class="gy-jres"><span class="fine-label">Este salto</span><b>${f(100 * j.h, 1)}<small> cm</small></b>
      <span class="fine">±${f(196 * j.se, 1)} cm · vuelo ${f(1000 * j.ft, 0)} ms${j.rsi != null ? ` · contacto ${f(1000 * j.tc, 0)} ms · RSI ${f(j.rsi, 2)}` : ''}</span>
      <button class="btn primary small" id="gy-jadd3" type="button">Agregar el salto</button></div>`;
  } else if (S.file) {
    const falta = [drop && S.marks.contact == null && 'el contacto', S.marks.take == null && 'el despegue', S.marks.land == null && 'la caída'].filter(Boolean);
    h += `<div class="gy-jres vacio"><span class="fine-label">Este salto</span><span class="fine">Marcá ${falta.join(', ').replace(/, ([^,]*)$/, ' y $1')} y acá aparece cuánto saltó.</span></div>`;
  }
  if (S.jumps.length) {
    const best = Math.max(...S.jumps.map(x => x.h));
    h += `<div class="gy-rt"><div class="gy-rt-head"><b>Saltos</b><span>Mejor: <b>${f(100 * best, 1)} cm</b></span></div>${S.jumps.map((x, k) => {
      const caida = best > 0 ? 100 * (best - x.h) / best : 0, nivel = caida < 5 ? 'bien' : caida < 10 ? 'medio' : 'mal';
      return `<div class="gy-rt-fila" data-nivel="${nivel}"><span class="gy-rt-n">${k + 1}</span><span class="gy-rt-bar"><i style="width:${Math.max(4, 100 * x.h / best).toFixed(1)}%"></i></span><b class="gy-rt-v">${f(100 * x.h, 1)}<small> cm</small></b><span class="gy-rt-c">${x.h >= best ? 'el mejor' : `−${f(caida, 0)} %`}</span></div>`;
    }).join('')}</div>`;
  }
  return h;
}

// Fila de guardar: fecha (se puede cambiar), video en este celular y, si es una medición ya guardada, reemplazarla.
function saveRow(txt, extra = '') {
  return `<div class="gy-row gy-save-row"><label>Fecha<input type="date" id="gy-date" value="${esc(S.date || today())}"></label><button class="btn primary gy-save-grande" id="gy-save" type="button">${S.evId ? '✅ Guardar los cambios' : '✅ ' + txt}</button>${extra ? `<span class="fine">${extra}</span>` : ''}</div>
    ${S.file instanceof Blob ? `<p class="fine">Al tocar Guardar queda todo en la ficha del alumno, con el video (el video queda en este celular).${S.grabado ? ' Si además lo querés en la galería: <button class="btn" id="gy-grabado" type="button">⬇ Guardar el video en el celu</button>' : ''}</p>` : ''}
    ${S.evId ? '<p class="fine">Es una medición guardada: al guardar se reemplaza por esta versión.</p>' : ''}`;
}

// Reabre una medición guardada con su video, con las marcas y los datos como quedaron.
export async function openSaved(ev, file, opts = {}) {
  const d = ev.data || {};
  setMode(d.type === 'jump' ? 'jump' : 'bar');
  await refreshAthletes(ev.athleteId);
  await cargarDatos();
  if (d.type === 'bar') { if (d.exercise && EXERCISES[d.exercise]) $('gy-ex').value = d.exercise; $('gy-load').value = d.load != null ? String(d.load).replace('.', ',') : ''; }
  await load(file);
  S.evId = ev.id; S.date = ev.date || '';
  const txt = (v) => (Number.isFinite(+v) && +v > 0 ? String(v).replace('.', ',') : '');
  if (d.type === 'jump') {
    S.jumps = (d.jumps || []).map(j => ({ ...j, contact: j.contact ?? null, load: j.load || 0 }));
    if (S.jumps[0]?.type && JUMPS[S.jumps[0].type]) $('gy-jtype').value = S.jumps[0].type;
    S.mass = txt(d.mass) || S.mass; S.leg = txt(d.leg) || S.leg; S.squat = txt(d.squat) || S.squat;
    if (d.hpo) S.hpoGuardado = String(d.hpo);
    S.hpo = hpoDe(S.leg, S.squat);
    S.hint = S.jumps.length ? 'Medición guardada. Para mover una marca tocá «Corregir» en el salto; para sumar otro, marcalo y tocá «Agregar el salto».' : '';
  } else {
    if (d.scale?.p1 && d.scale?.p2 && d.scale.D) { S.scalePts = [d.scale.p1, d.scale.p2]; S.scale = barScale(d.scale.p1, d.scale.p2, d.scale.D); S.tool = 'center'; }
    if (d.rango) S.rango = { a: d.rango.a ?? null, b: d.rango.b ?? null };
    S.maximo = !!d.maximo;
    const guardado = pathDeGuardado(d.path);
    if (guardado && S.scale) { S.pts = guardado; S.tool = null; compute(); }
    S.hint = guardado ? 'Medición guardada, con el recorrido de la barra. Si querés corregirla, tocá el centro del disco en el primer cuadro para volver a seguirlo.' : opts.compartir ? 'Para armar el video con datos, primero tocá el centro del disco en el primer cuadro: lo sigo de nuevo y después tocá «Video con datos para compartir».' : 'Medición guardada: tocá el centro del disco en el primer cuadro para volver a seguirlo y corregir la serie.';
  }
  panel(); draw();
  if (opts.compartir && S.res && !S.res.error) videoDatos();
}

// Potencia, fuerza y velocidad media del empuje de un salto (Samozino y col., 2008).
const G0 = 9.81;
const potOk = () => num(S.mass) > 0 && num(S.hpo) > 0.05;
function potencia(j) {
  const m = num(S.mass) + (j.load || 0), hpo = num(S.hpo);
  const F = m * G0 * (j.h / hpo + 1), v = Math.sqrt(G0 * j.h / 2);
  return { F, v, P: F * v };
}
function hpoDe(leg, squat) { const L = num(leg), Q = num(squat); return L > 0 && Q > 0 && L > Q ? String((L - Q) / 100) : (S.hpoGuardado ?? ''); }

function fvHtml() {
  const jl = S.jumps.filter(j => j.type === 'loaded');
  const fv = fvProfile(num(S.mass), num(S.hpo), jl.map(j => ({ h: j.h, load: j.load || 0 })));
  if (fv.error) return `<p class="fine">${esc(fv.error)}</p>`;
  return `<div class="kpis gy-kpis"><div class="kpi"><span class="fine-label">F0</span><b class="mono">${f(fv.F0, 1)} <small>N/kg</small></b></div><div class="kpi"><span class="fine-label">V0</span><b class="mono">${f(fv.V0, 2)} <small>m/s</small></b></div><div class="kpi"><span class="fine-label">Potencia máxima</span><b class="mono">${f(fv.Pmax, 1)} <small>W/kg</small></b></div></div>
    <p class="fine">Método de Samozino (2008), con ${fv.n} saltos (R² ${f(fv.r2, 3)}). F0 y V0 son prolongaciones de la recta fuera de lo medido: cuanto más separadas las cargas, más confiables.</p>`;
}

function bindPanel() {
  const on = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
  const mx = $('gy-maximo'); if (mx) mx.onchange = () => { S.maximo = mx.checked; };
  on('gy-scale', () => {
    if (S.tool === 'disco' || S.tool === 'disco-toque') { S.tool = null; S.disco = null; panel(); draw(); return; }
    if (!S.live) video().pause();
    // la primera vez: un toque en el centro y el círculo se ajusta solo
    if (S.scalePts.length !== 2) { S.tool = 'disco-toque'; S.disco = null; S.hint = 'Tocá el centro del disco: lo mido solo.'; panel(); draw(); return; }
    S.tool = 'disco';
    // arranca con el círculo anterior, o uno mediano en el centro de lo que se ve
    if (S.scalePts.length === 2) { const [a, c] = S.scalePts; S.disco = { x: (a[0] + c[0]) / 2, y: (a[1] + c[1]) / 2, r: Math.hypot(c[0] - a[0], c[1] - a[1]) / 2 }; }
    else { const v = centroVisible(); S.disco = { x: v[0], y: v[1], r: S.W * 0.12 / (S.zoom || 1) }; }
    panel(); draw();
  });
  on('gy-disco-ok', () => {
    const d = S.disco; if (!d) return;
    snap();
    S.scalePts = [[d.x - d.r, d.y], [d.x + d.r, d.y]];
    S.scale = barScale(S.scalePts[0], S.scalePts[1], num($('gy-plate')?.value) / 1000);
    S.tool = null; S.disco = null; S.hint = S.scale ? '' : 'El círculo quedó muy chico: agrandalo hasta el borde del disco.';
    if (!S.scale) { S.tool = 'disco'; S.disco = d; }
    if (S.scale && S.pts.length > 1) compute();
    if (S.scale && seguirAlMarcar()) { arrancarSeguimiento([d.x, d.y]); return; }
    panel(); draw();
  });
  on('gy-zoom-off', () => { S.zoom = 1; S.zv = S.zm = null; renderTools(); bindPanel(); draw(); });
  on('gy-center', () => { S.tool = S.tool === 'center' ? null : 'center'; if (!S.live) video().pause(); panel(); });
  on('gy-live-end', () => endLive());
  on('gy-fix', () => { S.tool = S.tool === 'fix' ? null : 'fix'; video().pause(); panel(); draw(); });
  on('gy-from', () => { const q = curPoint(); if (q) { snap(); S.tool = null; track([q.x, q.y]); } });
  on('gy-undo', undo);
  on('gy-jadd2', () => $('gy-jadd')?.click());
  on('gy-jadd3', () => $('gy-jadd')?.click());
  on('gy-zoom', () => { S.zoom = (S.zoom || 1) > 1 ? 1 : 2; S.zv = S.zm = null; renderTools(); bindPanel(); draw(); });
  on('gy-recorte', () => { S.recorte = S.recorte ? null : tramoDelSalto(); recortar(S.recorte); if (S.recorte) { video().pause(); seekFrame(frameAt(S.recorte.a + 0.001)); } renderTools(); bindPanel(); draw(); });
  on('gy-live-sound', () => { S.sound = !S.sound; unlock(); panel(); });
  on('gy-stop', () => S.abort?.abort());
  on('gy-ini', () => { video().pause(); marcarRango('a'); });
  on('gy-rango-borrar', () => { snap(); S.rango = { a: null, b: null }; S.hint = 'Se quitaron las marcas de inicio y fin.'; compute(); panel(); draw(); });
  document.querySelectorAll('[data-gyir]').forEach(b => b.onclick = () => { const t = S.rango[b.dataset.gyir]; if (t != null) { video().pause(); seekFrame(frameAt(t + 1e-4)); } });
  on('gy-fin', () => { video().pause(); marcarRango('b'); });
  on('gy-ini-vivo', () => empezarSerieVivo());
  // serie mal tomada: se saca de la sesión antes de guardar (no cuenta para el RM del día ni va a la ficha)
  document.querySelectorAll('[data-gyserdel]').forEach(b => b.onclick = () => { const i = +b.dataset.gyserdel; const x = S.sesion[i]; if (!x) return; S.sesion.splice(i, 1); S.serieQuitada = { i, x }; panel(); });
  on('gy-serie-volver', () => { const q = S.serieQuitada; if (!q) return; S.sesion.splice(Math.min(q.i, S.sesion.length), 0, q.x); S.serieQuitada = null; panel(); });
  const pl = $('gy-plate');
  if (pl) pl.onchange = () => { if (S.scalePts.length === 2) { S.scale = barScale(S.scalePts[0], S.scalePts[1], num(pl.value) / 1000); compute(); panel(); } };
  document.querySelectorAll('[data-gyrep]').forEach(b => b.onclick = () => { if (S.live) return; const r = S.res.reps[+b.dataset.gyrep - 1]; video().pause(); seekFrame(frameAt(r.t0)); });
  document.querySelectorAll('[data-gymark]').forEach(b => b.onclick = () => { snap(); video().pause(); S.marks[b.dataset.gymark] = timeOf(curFrame()); S.hint = ''; panel(); draw(); });
  on('gy-jclear', () => { snap(); S.marks = {}; S.hint = ''; panel(); draw(); });
  on('gy-jadd', () => {
    const type = $('gy-jtype').value, m = S.marks;
    const j = type === 'drop' ? (m.contact != null && m.take != null && m.land != null ? dropJump(m.contact, m.take, m.land, S.frameDur) : null) : (m.take != null && m.land != null ? jumpHeight(m.take, m.land, S.frameDur) : null);
    if (!j) { S.hint = type === 'drop' ? 'Marcá el contacto, el despegue y la caída, en ese orden.' : 'Marcá el despegue y después la caída.'; panel(); return; }
    snap();
    S.jumps.push({ type, ...j, take: m.take, land: m.land, contact: m.contact ?? null, load: type === 'loaded' ? (num($('gy-jload')?.value) || 0) : 0 });
    S.marks = {}; S.auto = S.auto?.pies ? { pies: S.auto.pies } : null; S.hint = `Salto ${S.jumps.length}: ${f(100 * j.h, 1)} cm.`; panel(); draw();
  });
  document.querySelectorAll('[data-gyjdel]').forEach(b => b.onclick = () => { snap(); S.jumps.splice(+b.dataset.gyjdel, 1); panel(); });
  // corregir un salto ya agregado: vuelve a sus marcas para moverlas y agregarlo de nuevo
  document.querySelectorAll('[data-gyjfix]').forEach(b => b.onclick = async () => {
    snap();
    const [j] = S.jumps.splice(+b.dataset.gyjfix, 1);
    $('gy-jtype').value = j.type;
    S.marks = { take: j.take, land: j.land, ...(j.contact != null ? { contact: j.contact } : {}) };
    S.hint = 'Corregí las marcas (◀ ▶ y tocá Despegue o Caída en el cuadro justo) y tocá «Agregar el salto».';
    panel(); video().pause(); await seekFrame(frameAt(j.take));
    $('gy-player').scrollIntoView({ block: 'start', behavior: 'smooth' });
  });
  const dt = $('gy-date'); if (dt) dt.onchange = () => { S.date = dt.value; };
  const kv = $('gy-keepvid'); if (kv) kv.onchange = () => { S.keepVid = kv.checked; };
  const mass = $('gy-mass'), leg = $('gy-leg'), squat = $('gy-squat');
  const cambio = () => {
    S.mass = mass.value; S.leg = leg.value; S.squat = squat.value; S.hpo = hpoDe(S.leg, S.squat);
    guardarDatos();
    clearTimeout(cambio.t); cambio.t = setTimeout(() => { const el = document.activeElement?.id; panel(); if (el) { const x = $(el); x?.focus(); try { x.setSelectionRange(x.value.length, x.value.length); } catch {} } }, 700);
  };
  [mass, leg, squat].forEach(el => { if (el) el.oninput = cambio; });
  on('gy-jauto', autoMarcar);
  on('gy-jauto-stop', () => S.auto?.abort?.abort());
  document.querySelectorAll('[data-gygo]').forEach(b => b.onclick = () => { const t = S.marks[b.dataset.gygo]; if (t != null) { video().pause(); seekFrame(frameAt(t)); } });
  on('gy-save', save);
  on('gy-video-datos', videoDatos);
  on('gy-grabado', guardarGrabacion);
  on('gy-otra-serie', siguienteSerie);
}

// Video para compartir con los datos adentro (gym-video.js)
function videoDatos() {
  if (!(S.file instanceof Blob) || !S.res || S.res.error) return;
  video().pause();
  const sel = $('gy-athlete'), load = num($('gy-load').value);
  abrirVideoDatos({ file: S.file, pts: S.pts, scale: { p1: S.scalePts[0], p2: S.scalePts[1], D: S.scale.D }, rango: S.rango, exercise: $('gy-ex').value, load: Number.isFinite(load) ? load : null, nombre: sel?.value ? sel.selectedOptions[0]?.textContent?.trim() : '', fecha: $('gy-date')?.value || S.date || today(), corte: corteId(), times: S.times, frameDur: S.frameDur });
}

async function save() {
  const aid = $('gy-athlete').value;
  if (!aid) {
    // no hay deportista elegido: se elige acá abajo y se guarda en ese mismo toque
    const opts = [...$('gy-athlete').options].filter(o => o.value);
    const row = $('gy-save').closest('.gy-save-row');
    document.querySelector('.gy-elegir')?.remove();
    const box = document.createElement('div'); box.className = 'gy-elegir';
    box.innerHTML = `<p class="fine">${opts.length ? '¿De quién es? Tocá el nombre y se guarda:' : 'Primero cargá el alumno en Team Bull (pestaña Alumnos/as).'}</p><div class="elegir-alumno"></div>`;
    for (const o of opts) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'btn'; b.textContent = o.textContent;
      b.onclick = () => { const sel = $('gy-athlete'); sel.value = o.value; sel.dispatchEvent(new Event('change')); box.remove(); save(); };
      box.querySelector('.elegir-alumno').append(b);
    }
    row.after(box); box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    return;
  }
  const btn = $('gy-save'), txt = btn.textContent; btn.disabled = true; btn.textContent = 'Guardando…';
  // que el botón muestre «Guardando…» antes de hacer el trabajo
  await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
  try {
    const meta = { fileName: S.file.name, fps: +(1 / S.frameDur).toFixed(2), width: S.W, height: S.Hh };
    const date = $('gy-date')?.value || today();
    // sesión en vivo: cada serie se guarda como una medición (así la ficha arma el perfil carga-velocidad)
    if (S.mode === 'bar' && S.sesion.length) {
      const series = [...S.sesion, ...(serieValida() && !S.evId ? [serieActual()] : [])];
      let rec;
      for (const x of series) {
        rec = await store.saveEvaluation({ athleteId: aid, kind: 'gym', date, title: `Gym · ${EXERCISES[x.ex].label}`, event: Number.isFinite(x.load) ? `${f(x.load, 1)} kg` : '', summary: { mv: x.data.best.mv }, data: x.data, videoLocal: store.backend !== 'cloud' && S.keepVid ? x.file || null : null });
      }
      S.sesion = []; S.serieQuitada = null; S.evId = rec?.id || null; S.date = date;
      panel(); cargarDatos().then(() => panel());
      H?.notify?.(`Guardé las ${series.length} series en la ficha con fecha ${date.split('-').reverse().join('/')}.`);
      return;
    }
    let ev;
    if (S.mode === 'bar') {
      const ex = $('gy-ex').value, load = num($('gy-load').value);
      const data = barSaved(S.res, { exercise: ex, load: Number.isFinite(load) ? load : null, meta, scale: { p1: S.scalePts[0], p2: S.scalePts[1], D: S.scale.D }, corte: corteId(), rango: S.rango.a != null || S.rango.b != null ? S.rango : null, path: pathParaGuardar(S.pts, S.rango), ...(S.maximo && S.res.reps.length === 1 ? { maximo: true } : {}) });
      ev = { athleteId: aid, kind: 'gym', date, title: `Gym · ${EXERCISES[ex].label}`, event: Number.isFinite(load) ? `${f(load, 1)} kg` : '', summary: { mv: data.best.mv }, data };
    } else {
      const fv = fvProfile(num(S.mass), num(S.hpo), S.jumps.filter(j => j.type === 'loaded').map(j => ({ h: j.h, load: j.load || 0 })));
      const r4 = (v) => (Number.isFinite(v) ? +v.toFixed(4) : null);
      const data = { type: 'jump', meta, jumps: S.jumps.map(j => ({ type: j.type, ft: r4(j.ft), h: r4(j.h), se: r4(j.se), tc: r4(j.tc), rsi: r4(j.rsi), rsiSe: r4(j.rsiSe), load: j.load || 0, take: r4(j.take), land: r4(j.land), contact: r4(j.contact), ...(potOk() ? (() => { const q = potencia(j); return { P: r4(q.P), F: r4(q.F), v: r4(q.v) }; })() : {}) })), mass: num(S.mass) || null, hpo: num(S.hpo) || null, leg: num(S.leg) || null, squat: num(S.squat) || null, fv: fv.error ? null : { F0: r4(fv.F0), V0: r4(fv.V0), Pmax: r4(fv.Pmax), r2: r4(fv.r2), n: fv.n } };
      const best = Math.max(...S.jumps.map(j => j.h));
      ev = { athleteId: aid, kind: 'gym', date, title: `Gym · Saltos`, event: [...new Set(S.jumps.map(j => JUMPS[j.type].label.split(' (')[0]))].join(', '), summary: { jump: best }, data };
    }
    // el video queda en este dispositivo (no viaja a la nube) para reabrir la medición y corregirla
    if (S.evId) ev.id = S.evId;
    ev.videoLocal = store.backend !== 'cloud' && S.keepVid && S.file instanceof Blob ? S.file : null;
    const rec = await store.saveEvaluation(ev);
    const nuevo = !S.evId;
    S.evId = rec.id; S.date = date;
    panel();
    cargarDatos().then(() => panel());
    H?.notify?.(nuevo ? `Guardado en la ficha con fecha ${date.split('-').reverse().join('/')}. Para corregirlo después: Alumnos → la ficha → tocá la medición.` : 'Cambios guardados.');
  } catch (err) { H?.notify?.('No se pudo guardar: ' + err.message); btn.disabled = false; btn.textContent = txt; }
}

// ---------- ficha del deportista ----------
const day = (d) => (d || '').split('-').reverse().join('/');

// Resumen de una evaluación de gimnasio (detalle en la ficha).
export function gymSummary(d) {
  if (d.type === 'bar') {
    return `<div class="kpis"><div class="kpi"><span class="fine-label">Ejercicio</span><b>${esc(EXERCISES[d.exercise]?.label || '')}</b><small>${d.load != null ? `${f(d.load, 1)} kg` : 'sin carga anotada'}</small></div><div class="kpi"><span class="fine-label">Mejor velocidad media</span><b class="mono">${f(d.best?.mv)} m/s</b><small>±${f(1.96 * (d.best?.se ?? NaN))}</small></div><div class="kpi"><span class="fine-label">Pérdida de velocidad</span><b class="mono">${d.vl ? `${f(d.vl.v, 1)} %` : '–'}</b></div>${deficitKpi(seriesDeficit(d.reps || []))}</div>
      ${zoneHtml(d.reps || [], d.exercise, d.corte)}
      <div class="table-wrap"><table class="data sheet"><tr><th>Rep</th><th>Vel. media (m/s)</th><th>Pico (m/s)</th><th>Recorrido (cm)</th><th>Subida (s)</th></tr>${d.reps.map(x => `<tr><th scope="row">${x.n}</th><td class="mono">${f(x.mv)}<span class="ci">±${f(1.96 * x.se)}</span></td><td class="mono">${f(x.pv)}</td><td class="mono">${f(100 * x.rom, 0)}</td><td class="mono">${f(x.dur)}</td></tr>`).join('')}</table></div>
      <p class="fine">Video ${esc(d.meta?.fileName || '')} a ${f(d.meta?.fps, 0)} cuadros/s. Escala con disco de ${f(1000 * (d.scale?.D ?? NaN), 0)} mm.</p>`;
  }
  const js = d.jumps || [];
  return `<div class="table-wrap"><table class="data sheet"><tr><th>#</th><th>Tipo</th><th>Altura (cm)</th><th>Vuelo (ms)</th><th>RSI</th><th>Carga (kg)</th></tr>${js.map((j, k) => `<tr><th scope="row">${k + 1}</th><td>${esc(JUMPS[j.type]?.label.split(' (')[0] || j.type)}</td><td class="mono">${f(100 * j.h, 1)}</td><td class="mono">${f(1000 * j.ft, 0)}</td><td class="mono">${j.rsi != null ? f(j.rsi, 2) : '–'}</td><td class="mono">${f(j.load || 0, 1)}</td></tr>`).join('')}</table></div>
    ${d.fv ? `<p>Perfil fuerza-velocidad: F0 ${f(d.fv.F0, 1)} N/kg · V0 ${f(d.fv.V0, 2)} m/s · potencia máxima ${f(d.fv.Pmax, 1)} W/kg (${d.fv.n} saltos, masa ${f(d.mass, 1)} kg, empuje ${f(d.hpo, 2)} m).</p>` : ''}
    <p class="fine">Video ${esc(d.meta?.fileName || '')} a ${f(d.meta?.fps, 0)} cuadros/s. Altura por tiempo de vuelo.</p>`;
}

// Sección Gym de la ficha: perfil carga-velocidad por ejercicio y saltos por fecha.
// RM estimado: la carga de la recta carga-velocidad a la velocidad del 1RM del ejercicio. Usa las series del
// último día con dos cargas distintas o más (la fuerza cambia de un día a otro); si no hay, todas las fechas.
function rmHtml(ex, rows, lvAll, vm) {
  const v1 = vm?.v;
  if (!v1) return '';
  let lv = lvAll, cuando = 'con todas las fechas';
  for (const dte of [...new Set(rows.map(e => e.date))].reverse()) {
    const sets = rows.filter(e => e.date === dte);
    if (new Set(sets.map(e => e.data.load)).size < 2) continue;
    const l = loadVelocity(sets.map(e => ({ load: e.data.load, v: e.data.best.mv })));
    if (!l.error) { lv = l; cuando = `con las series del ${day(dte)}`; }
    break;
  }
  const r = !lv.error && lv.loadAt(v1);
  if (!r || !(r.load > 0)) return '';
  return `<div class="kpis gy-kpis"><div class="kpi gy-rm"><span class="fine-label">RM estimado</span><b class="mono">${f(r.load, 1)} <small>kg</small></b><small>${Number.isFinite(r.se) ? `margen de error de ${f(1.96 * r.se, 1)} kg de más o de menos · ` : ''}${cuando}</small></div></div>
    <p class="fine">Es la carga con la que la barra subiría a ${f(v1)} m/s, ${vm.propia ? `la velocidad de su máximo real (${f(vm.load, 1)} kg el ${esc(day(vm.fecha))})` : `la velocidad típica del 1RM en ${esc(EXERCISES[ex].label.toLowerCase())}`}. Sale sin hacer el máximo: con 2 o más series a cargas distintas. Más cargas, y más pesadas, dan un RM más preciso.${vm.propia ? '' : ' Para afinarlo: cuando haga un máximo de 1 repetición, filmalo y marcá «Fue su máximo (1RM)»; desde ahí se usa su propia velocidad.'}</p>`;
}

// Evolución del RM estimado: un punto por día (con dos cargas, la recta del día; con una, su pendiente) y,
// si hay 3 fechas en 2 semanas o más, cuánto sube por semana y adónde llegaría en 4 semanas si sigue igual.
function rmEvoHtml(ex, rows, vm) {
  if (!vm?.v) return '';
  const serie = rmPorDia(rows.map(e => ({ date: e.date, load: e.data.load, v: e.data.best.mv })), vm.v);
  if (serie.length < 2) return '';
  const t = tendenciaRM(serie, 4);
  const W = 380, Hc = 150, L = 38, R = 12, T = 12, B = 22;
  const ts = serie.map(p => Date.parse(p.date + 'T12:00:00'));
  const tFin = t ? ts[ts.length - 1] + 28 * 864e5 : ts[ts.length - 1];
  const vals = serie.map(p => p.rm).concat(t ? [t.pred] : []);
  const vals2 = t ? vals.concat([t.enDia(0)]) : vals;
  let lo = Math.min(...vals2), hi = Math.max(...vals2); const pad = Math.max(2, (hi - lo) * 0.15); lo -= pad; hi += pad;
  const X = (x) => L + (x - ts[0]) / (tFin - ts[0] || 1) * (W - L - R), Y = (v) => T + (1 - (v - lo) / (hi - lo)) * (Hc - T - B);
  const linea = serie.map((p, i) => `${i ? 'L' : 'M'}${X(ts[i]).toFixed(1)},${Y(p.rm).toFixed(1)}`).join('');
  // tendencia: la recta de todas las fechas, punteada, hasta 4 semanas después de la última
  const pron = t ? `<path d="M${X(ts[0]).toFixed(1)},${Y(t.enDia(0)).toFixed(1)}L${X(tFin).toFixed(1)},${Y(t.pred).toFixed(1)}" class="evo-line" stroke-dasharray="5 4" opacity=".6"/><circle cx="${X(tFin).toFixed(1)}" cy="${Y(t.pred).toFixed(1)}" r="4" class="evo-dot" opacity=".6"/>` : '';
  const ticks = [lo + pad, (lo + hi) / 2, hi - pad];
  const svg = `<svg viewBox="0 0 ${W} ${Hc}" role="img" aria-label="RM estimado por fecha">${ticks.map(v => `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" class="evo-grid"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end" class="evo-tick">${f(v, 0)}</text>`).join('')}<path d="${linea}" class="evo-line"/>${serie.map((p, i) => `<circle cx="${X(ts[i]).toFixed(1)}" cy="${Y(p.rm).toFixed(1)}" r="3.5" class="evo-dot"/>`).join('')}${pron}<text x="${L}" y="${Hc - 6}" class="evo-tick">${esc(day(serie[0].date))}</text><text x="${W - R}" y="${Hc - 6}" text-anchor="end" class="evo-tick">${t ? 'en 4 semanas' : esc(day(serie[serie.length - 1].date))}</text></svg>`;
  const sube = t && Math.abs(t.porSemana) >= 0.1;
  const pred = t ? `<p class="gy-rm-pred">${sube ? `${t.porSemana > 0 ? 'Viene subiendo' : 'Viene bajando'} <b class="mono">${f(Math.abs(t.porSemana), 1)} kg por semana</b>. ` : 'Viene estable. '}Si sigue así, en 4 semanas estaría en <b class="mono">${f(t.pred, 0)} kg</b>${Number.isFinite(t.se) ? ` <small>(entre ${f(t.pred - 1.96 * t.se, 0)} y ${f(t.pred + 1.96 * t.se, 0)})</small>` : ''}.</p>` : '<p class="fine">Con 3 fechas o más, en al menos 2 semanas, te digo cuánto sube por semana y adónde llegaría en 4 semanas.</p>';
  return `<div class="gy-rm-evo"><span class="fine-label">Evolución del RM estimado</span>${svg}${pred}
    <details class="gy-table"><summary>Ver por fecha</summary><div class="table-wrap"><table class="data sheet"><tr><th>Fecha</th><th>RM estimado</th><th>Con</th></tr>${serie.map(p => `<tr><th scope="row">${esc(day(p.date))}</th><td class="mono">${f(p.rm, 1)} kg</td><td>${esc(p.como)}</td></tr>`).join('')}</table></div>
    <p class="fine">Con 2 cargas o más, la recta de ese día. Con 1 carga, esa serie y la inclinación de su recta carga-velocidad, que cambia poco aunque cambie la fuerza. La línea punteada es la tendencia: es una proyección, si cambia el entrenamiento, cambia.</p></details></div>`;
}

export function gymSheet(evs) {
  const gym = evs.filter(e => e.kind === 'gym' && e.data);
  if (!gym.length) return '';
  let h = '';
  const bars = gym.filter(e => e.data.type === 'bar' && e.data.load != null && Number.isFinite(e.data.best?.mv));
  for (const ex of Object.keys(EXERCISES)) {
    const rows = bars.filter(e => e.data.exercise === ex).sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    if (!rows.length) continue;
    const lv = loadVelocity(rows.map(e => ({ load: e.data.load, v: e.data.best.mv })));
    // carga efectiva por día: la serie posterior a la mayor pérdida
    const eff = new Set();
    for (const dte of new Set(rows.map(e => e.date))) {
      const sets = rows.filter(e => e.date === dte);
      const k = effectiveSet(sets.map(e => seriesDeficit(e.data.reps || [])?.v ?? NaN));
      if (k >= 0) eff.add(sets[k]);
    }
    h += `<div class="mgroup">${esc(EXERCISES[ex].label)}: carga y velocidad</div>
      <div class="table-wrap"><table class="data sheet"><tr><th>Fecha</th><th>Carga (kg)</th><th>Mejor vel. media (m/s)</th><th>Pérdida de vel.</th><th>Déficit</th><th>Calidad</th></tr>${rows.map(e => { const d = seriesDeficit(e.data.reps || []); return `<tr${eff.has(e) ? ' class="hl"' : ''}><th scope="row">${esc(day(e.date))}${eff.has(e) ? ' <span class="pill">carga efectiva</span>' : ''}${e.data.maximo ? ' <span class="pill">su máximo</span>' : ''}</th><td class="mono">${f(e.data.load, 1)}</td><td class="mono">${f(e.data.best.mv)}<span class="ci">±${f(1.96 * e.data.best.se)}</span></td><td class="mono">${e.data.vl ? f(e.data.vl.v, 1) + ' %' : '–'}</td><td class="mono">${d ? f(d.v, 2) + ' %' : '–'}</td><td>${esc(zoneName(setMean(e.data.reps || []).v))}</td></tr>`; }).join('')}</table></div>
      ${eff.size ? '<p class="fine">Carga efectiva: la serie posterior a la de mayor déficit del mismo día (series en el orden en que se guardaron).</p>' : ''}
      ${lv.error ? `<p class="fine">${esc(lv.error)}</p>` : `<p class="fine">Recta carga-velocidad con ${lv.n} series: velocidad = ${f(lv.a)} ${lv.b < 0 ? '−' : '+'} ${f(Math.abs(lv.b), 4)} × carga (R² ${f(lv.r2, 3)}). Mezcla todas las fechas: si el deportista cambió de fuerza, conviene usar series del mismo día.</p>
      ${rmHtml(ex, rows, lv, velocidadDelMaximo(ex, gym))}
      ${rmEvoHtml(ex, rows, velocidadDelMaximo(ex, gym))}
      <div class="gy-row"><label>Carga estimada a una velocidad de (m/s)<input type="text" inputmode="decimal" data-gylv="${ex}" placeholder="por ejemplo, su velocidad en el 1RM"></label><span class="mono" data-gylvout="${ex}"></span></div>`}`;
  }
  const jumps = gym.filter(e => e.data.type === 'jump').sort((a, b) => String(a.date).localeCompare(String(b.date)));
  if (jumps.length) {
    h += `<div class="mgroup">Saltos</div><div class="table-wrap"><table class="data sheet"><tr><th>Fecha</th><th>Tipo</th><th>Mejor altura (cm)</th><th>Saltos</th><th>F0 / V0 / Pmax</th></tr>${jumps.map(e => { const js = e.data.jumps || []; const b = js.reduce((a, j) => (j.h > (a?.h ?? -1) ? j : a), null); return `<tr><th scope="row">${esc(day(e.date))}</th><td>${esc(e.event || '')}</td><td class="mono">${b ? f(100 * b.h, 1) : '–'}</td><td class="mono">${js.length}</td><td class="mono">${e.data.fv ? `${f(e.data.fv.F0, 1)} / ${f(e.data.fv.V0, 2)} / ${f(e.data.fv.Pmax, 1)}` : '–'}</td></tr>`; }).join('')}</table></div>`;
  }
  return h;
}
export function bindGymSheet(root, evs) {
  root.querySelectorAll('[data-gylv]').forEach(inp => inp.oninput = () => {
    const ex = inp.dataset.gylv, out = root.querySelector(`[data-gylvout="${ex}"]`);
    const rows = evs.filter(e => e.kind === 'gym' && e.data?.type === 'bar' && e.data.exercise === ex && e.data.load != null && Number.isFinite(e.data.best?.mv));
    const lv = loadVelocity(rows.map(e => ({ load: e.data.load, v: e.data.best.mv }))), v = num(inp.value);
    const r = Number.isFinite(v) && !lv.error ? lv.loadAt(v) : null;
    out.textContent = r ? `${f(r.load, 1)} kg${Number.isFinite(r.se) ? ` ±${f(1.96 * r.se, 1)}` : ' (con 2 series no hay margen)'}${r.extrapolated ? ' · fuera de las cargas medidas' : ''}` : '';
  });
}
