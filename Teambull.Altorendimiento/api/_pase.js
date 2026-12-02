// Pases de sesión firmados, compartidos por las funciones del servidor (/api/datos, /api/notify,
// /api/analyze). El guion bajo del nombre hace que Vercel no lo publique como una dirección propia.
//
// Un pase dice quién sos (coach o alumno/a y tu id), hasta cuándo vale y una huella de tu
// contraseña: si el coach te cambia la contraseña, los pases viejos dejan de servir.

import crypto from "crypto";

export const DURACION_PASE = 30 * 24 * 60 * 60 * 1000; // 30 días

export const claveServidor = () => process.env.SUPABASE_SERVICE_ROLE_KEY;
// Clave para firmar los pases: TB_SECRET si está cargada; si no, una derivada de la clave secreta
// de Supabase (así alcanza con cargar una sola variable en Vercel).
export const secreto = () =>
  process.env.TB_SECRET ||
  (claveServidor() ? crypto.createHash("sha256").update("teambull-pases:" + claveServidor()).digest("base64url") : undefined);
// El modo seguro está encendido cuando el servidor tiene las dos claves.
export const modoSeguro = () => !!(secreto() && claveServidor());

const b64 = (s) => Buffer.from(s).toString("base64url");
const firmar = (txt) => crypto.createHmac("sha256", secreto()).update(txt).digest("base64url");

// Huella corta de la contraseña (no se puede volver atrás para saber la contraseña).
export const huella = (password) => firmar("pw:" + String(password || "")).slice(0, 16);

export function crearPase(rol, id, password) {
  const cuerpo = b64(JSON.stringify({ r: rol, i: id, h: huella(password), e: Date.now() + DURACION_PASE }));
  return `${cuerpo}.${firmar(cuerpo)}`;
}

export function leerPase(req) {
  if (!secreto()) return null;
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || "");
  if (!m) return null;
  const [cuerpo, firma] = m[1].split(".");
  if (!cuerpo || !firma) return null;
  const esperada = firmar(cuerpo);
  if (firma.length !== esperada.length || !crypto.timingSafeEqual(Buffer.from(firma), Buffer.from(esperada))) return null;
  try {
    const p = JSON.parse(Buffer.from(cuerpo, "base64url").toString());
    return p.e > Date.now() ? p : null;
  } catch { return null; }
}

// ¿El pase sigue valiendo con los datos de ahora? (la persona existe y no le cambiaron la contraseña)
export function paseVigente(pase, data) {
  if (!pase || !data) return false;
  const lista = pase.r === "coach" ? data.coaches : data.alumnos;
  const quien = (lista || []).find((x) => x.id === pase.i);
  if (!quien) return false;
  if (pase.r === "athlete" && quien.activo === false) return false;
  return !pase.h || pase.h === huella(quien.password);
}

// ---------- freno a los intentos repetidos (contraseña o PIN) ----------
// Vive en la memoria de cada servidor: no es perfecto, pero hace muy lento probar contraseñas
// una atrás de otra. Después de 8 intentos fallidos en 15 minutos, esa conexión espera.
const intentos = new Map();
const VENTANA = 15 * 60 * 1000, MAX_FALLOS = 8;
const claveIntento = (req, tipo, usuario) => {
  const ip = String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "").split(",")[0].trim();
  return `${tipo}|${ip}|${String(usuario || "").toLowerCase()}`;
};
export function bloqueado(req, tipo, usuario) {
  const k = claveIntento(req, tipo, usuario), x = intentos.get(k);
  if (!x || Date.now() - x.desde > VENTANA) { intentos.delete(k); return false; }
  return x.n >= MAX_FALLOS;
}
export function anotarFallo(req, tipo, usuario) {
  const k = claveIntento(req, tipo, usuario), x = intentos.get(k);
  if (!x || Date.now() - x.desde > VENTANA) intentos.set(k, { n: 1, desde: Date.now() });
  else x.n++;
  if (intentos.size > 5000) intentos.clear();
}
export const anotarExito = (req, tipo, usuario) => intentos.delete(claveIntento(req, tipo, usuario));
export const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
