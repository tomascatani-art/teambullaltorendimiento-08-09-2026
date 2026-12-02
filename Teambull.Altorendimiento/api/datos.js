// Función serverless: la única puerta a los datos de Team Bull cuando el "modo seguro" está activo.
// La app ya no lee ni escribe la tabla team_data directo con la clave pública: entra acá con
// usuario y contraseña, recibe un pase firmado y con ese pase trae y guarda los datos.
//   - El coach recibe y guarda todo, como siempre.
//   - Cada alumno/a recibe solo lo suyo (de sus compañeros/as, solo nombre y tiempos de reacción
//     para el ranking) y solo puede guardar su propia ficha.
// Además guarda una copia de seguridad por día en team_data_backups (las últimas 60) y el coach
// puede ver la lista y volver a una.
//
// Variables de entorno necesarias en Vercel:
//   SUPABASE_SERVICE_ROLE_KEY  la clave secreta de Supabase (Settings → API Keys → secret)
//   TB_SECRET                  (opcional) texto largo y secreto para firmar los pases; si falta,
//                              se deriva de la clave secreta de Supabase
// Si falta alguna, responde { seguro: false } y la app sigue funcionando como antes.

import zlib from "zlib";
import { crearPase, leerPase, paseVigente, claveServidor, secreto, bloqueado, anotarFallo, anotarExito, esperar } from "./_pase.js";

const SUPABASE_URL = "https://phoqazemsipnxibpxboq.supabase.co";
const TABLA = `${SUPABASE_URL}/rest/v1/team_data?id=eq.main`;
const BACKUPS = `${SUPABASE_URL}/rest/v1/team_data_backups`;
const SUSCRIPCIONES = `${SUPABASE_URL}/rest/v1/push_subscriptions`;
const COPIAS_A_GUARDAR = 60;

const clave = claveServidor;
const cabeceras = (extra) => ({ apikey: clave(), Authorization: `Bearer ${clave()}`, ...extra });

// ---------- entrada y salida (comprimidas: los datos pueden pesar varios MB) ----------
async function leerCuerpo(req) {
  const partes = [];
  for await (const c of req) partes.push(c);
  let buf = Buffer.concat(partes);
  if (!buf.length) return {};
  if (req.headers["x-tb-gzip"] === "1") buf = zlib.gunzipSync(buf);
  return JSON.parse(buf.toString("utf8"));
}
function responder(req, res, status, obj) {
  const json = Buffer.from(JSON.stringify(obj));
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  if (json.length > 1024 && /\bgzip\b/.test(req.headers["accept-encoding"] || "")) {
    res.setHeader("Content-Encoding", "gzip");
    res.end(zlib.gzipSync(json));
  } else res.end(json);
}

// ---------- Supabase (con la clave secreta, que nunca sale del servidor) ----------
// Lo último que se leyó o se guardó: su versión (updated_at) viaja a la app para que, antes de bajar
// todo, pueda preguntar solo si cambió algo.
let versionLeida = null;
async function leerDatos() {
  const r = await fetch(`${TABLA}&select=data,updated_at`, { headers: cabeceras() });
  if (!r.ok) throw new Error(`Supabase respondió ${r.status}: ${(await r.text()).slice(0, 150)}`);
  const filas = await r.json();
  versionLeida = filas?.[0]?.updated_at ?? null;
  return filas?.[0]?.data || null;
}
async function leerVersion() {
  const r = await fetch(`${TABLA}&select=updated_at`, { headers: cabeceras() });
  if (!r.ok) throw new Error(`Supabase respondió ${r.status}: ${(await r.text()).slice(0, 150)}`);
  return (await r.json())?.[0]?.updated_at ?? null;
}
async function escribirDatos(data) {
  const r = await fetch(`${TABLA}&select=updated_at`, {
    method: "PATCH",
    headers: cabeceras({ "Content-Type": "application/json", Prefer: "return=representation" }),
    body: JSON.stringify({ data, updated_at: new Date().toISOString() }),
  });
  if (!r.ok) throw new Error(`Supabase respondió ${r.status}: ${(await r.text()).slice(0, 150)}`);
  try { return (await r.json())?.[0]?.updated_at ?? null; } catch { return null; }
}
// Una copia por día como máximo (si la tabla de copias todavía no existe, sigue sin copia).
async function copiaDelDia(data, forzar) {
  if (!data) return;
  try {
    if (!forzar) {
      const r = await fetch(`${BACKUPS}?select=created_at&order=created_at.desc&limit=1`, { headers: cabeceras() });
      if (!r.ok) return;
      const ultima = (await r.json())?.[0]?.created_at;
      if (ultima && Date.now() - new Date(ultima).getTime() < 20 * 60 * 60 * 1000) return;
    }
    const ins = await fetch(BACKUPS, { method: "POST", headers: cabeceras({ "Content-Type": "application/json", Prefer: "return=minimal" }), body: JSON.stringify({ data }) });
    if (!ins.ok) return;
    const viejas = await fetch(`${BACKUPS}?select=id&order=created_at.desc&offset=${COPIAS_A_GUARDAR}`, { headers: cabeceras() });
    const ids = viejas.ok ? (await viejas.json()).map((x) => x.id) : [];
    if (ids.length) await fetch(`${BACKUPS}?id=in.(${ids.join(",")})`, { method: "DELETE", headers: cabeceras() });
  } catch {
    // la copia es un extra: si falla, el guardado sigue igual
  }
}

// ---------- lo que ve cada uno ----------
// Campos de la ficha que solo cambia el coach.
const DEL_COACH = ["usuario", "password", "coachIds", "cuota", "activo"];
const sinClaves = ({ password, recoveryPin, ...resto }) => resto;
function vistaAlumno(data, id) {
  return {
    ...data,
    coaches: (data.coaches || []).map(sinClaves),
    alumnos: (data.alumnos || []).map((a) => (a.id === id ? a : { id: a.id, nombre: a.nombre, activo: a.activo, plantelGrupoId: a.plantelGrupoId, reacciones: a.reacciones || [] })),
    logActividad: [],
  };
}
const vista = (data, pase) => (!data ? null : pase.r === "coach" ? data : vistaAlumno(data, pase.i));

export default async function handler(req, res) {
  if (!clave() || !secreto()) return responder(req, res, 200, { seguro: false });
  try {
    if (req.method === "GET") {
      const pase = leerPase(req);
      if (!pase) return responder(req, res, 401, { seguro: true, error: "Tenés que ingresar de nuevo." });
      if (req.query?.version) return responder(req, res, 200, { updated_at: await leerVersion() });
      if (req.query?.copias && pase.r === "coach") {
        const r = await fetch(`${BACKUPS}?select=id,created_at&order=created_at.desc&limit=${COPIAS_A_GUARDAR}`, { headers: cabeceras() });
        return responder(req, res, 200, { copias: r.ok ? await r.json() : [], tabla: r.ok });
      }
      const data = await leerDatos();
      if (!paseVigente(pase, data)) return responder(req, res, 401, { seguro: true, error: "Tenés que ingresar de nuevo." });
      return responder(req, res, 200, { seguro: true, data: vista(data, pase), updated_at: versionLeida });
    }
    if (req.method !== "POST") return responder(req, res, 405, { error: "Método no permitido" });

    const cuerpo = await leerCuerpo(req);
    if (cuerpo.accion === "estado") return responder(req, res, 200, { seguro: true });

    if (cuerpo.accion === "login") {
      const u = String(cuerpo.usuario || "").trim(), p = String(cuerpo.password || "").trim();
      if (bloqueado(req, "login", u)) return responder(req, res, 429, { seguro: true, error: "Demasiados intentos. Esperá 15 minutos y probá de nuevo." });
      const data = await leerDatos();
      const c = (data?.coaches || []).find((x) => x.usuario === u && x.password === p);
      const a = !c && (data?.alumnos || []).find((x) => x.usuario === u && x.password === p);
      if (!c && !a) {
        anotarFallo(req, "login", u);
        await esperar(700); // cada intento fallido tarda: probar contraseñas al azar se vuelve muy lento
        return responder(req, res, 401, { seguro: true, error: "Usuario o contraseña incorrectos." });
      }
      anotarExito(req, "login", u);
      const pase = c ? { r: "coach", i: c.id } : { r: "athlete", i: a.id };
      return responder(req, res, 200, { seguro: true, token: crearPase(pase.r, pase.i, (c || a).password), rol: pase.r, id: pase.i, data: vista(data, pase), updated_at: versionLeida });
    }

    if (cuerpo.accion === "recuperar") {
      const u = String(cuerpo.usuario || "").trim();
      if (bloqueado(req, "pin", u)) return responder(req, res, 429, { ok: false, texto: "Demasiados intentos. Esperá 15 minutos y probá de nuevo." });
      const data = await leerDatos();
      const c = (data?.coaches || []).find((x) => x.usuario === u);
      if (!c) { anotarFallo(req, "pin", u); await esperar(700); return responder(req, res, 200, { ok: false, texto: "No existe ese usuario." }); }
      if (!c.recoveryPin) return responder(req, res, 200, { ok: false, texto: "Ese usuario todavía no configuró un PIN de recuperación.", sinPin: true, telefono: c.telefono || "" });
      if (c.recoveryPin !== String(cuerpo.pin || "").trim()) { anotarFallo(req, "pin", u); await esperar(700); return responder(req, res, 200, { ok: false, texto: "El PIN no coincide." }); }
      anotarExito(req, "pin", u);
      return responder(req, res, 200, { ok: true, texto: `Tu contraseña es: ${c.password}` });
    }

    const pase = leerPase(req);
    if (!pase) return responder(req, res, 401, { seguro: true, error: "Tenés que ingresar de nuevo." });

    if (cuerpo.accion === "guardar") {
      const nuevo = cuerpo.data;
      if (!nuevo || !Array.isArray(nuevo.alumnos)) return responder(req, res, 400, { error: "Datos inválidos." });
      const actual = await leerDatos();
      if (!paseVigente(pase, actual)) return responder(req, res, 401, { seguro: true, error: "Tenés que ingresar de nuevo." });
      if (pase.r === "coach") {
        await copiaDelDia(actual, false);
        return responder(req, res, 200, { ok: true, updated_at: await escribirDatos(nuevo) });
      }
      // alumno/a: solo su propia ficha. Lo que maneja el coach (usuario, contraseña, coaches, cuota,
      // si está activo/a) se toma siempre de la nube: así nadie puede, por ejemplo, sacarse la pausa
      // por falta de pago tocando la app desde su celular.
      const mio = nuevo.alumnos.find((x) => x.id === pase.i);
      const enNube = (actual?.alumnos || []).find((x) => x.id === pase.i);
      if (!mio || !enNube) return responder(req, res, 403, { error: "No encontramos tu ficha." });
      const ficha = { ...mio, id: enNube.id };
      for (const k of DEL_COACH) { if (k in enNube) ficha[k] = enNube[k]; else delete ficha[k]; }
      const uidMax = Math.max(Number(actual._uidMax) || 0, Number(nuevo._uidMax) || 0);
      const version = await escribirDatos({ ...actual, _uidMax: uidMax, alumnos: actual.alumnos.map((x) => (x.id === pase.i ? ficha : x)) });
      return responder(req, res, 200, { ok: true, updated_at: version });
    }

    // Guarda el celular de esta persona para mandarle notificaciones. El "a quién" sale del pase,
    // no de lo que manda la app: nadie puede anotar su celular para recibir los avisos de otro.
    if (cuerpo.accion === "suscribir") {
      const sub = cuerpo.subscription;
      if (!sub || typeof sub.endpoint !== "string" || !/^https:\/\//.test(sub.endpoint)) return responder(req, res, 400, { error: "Suscripción inválida." });
      const userId = pase.r === "coach" ? "coach" : pase.i;
      const r = await fetch(`${SUSCRIPCIONES}?on_conflict=endpoint`, {
        method: "POST",
        headers: cabeceras({ "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" }),
        body: JSON.stringify({ user_id: userId, subscription: sub, endpoint: sub.endpoint }),
      });
      if (!r.ok) {
        // si la tabla no tiene "endpoint" como único, se guarda como fila nueva
        const r2 = await fetch(SUSCRIPCIONES, { method: "POST", headers: cabeceras({ "Content-Type": "application/json", Prefer: "return=minimal" }), body: JSON.stringify({ user_id: userId, subscription: sub, endpoint: sub.endpoint }) });
        if (!r2.ok) return responder(req, res, 500, { error: `No se pudo guardar (${r2.status}).` });
      }
      return responder(req, res, 200, { ok: true });
    }

    if (cuerpo.accion === "restaurar" && pase.r === "coach") {
      const r = await fetch(`${BACKUPS}?id=eq.${encodeURIComponent(cuerpo.copiaId)}&select=data`, { headers: cabeceras() });
      const copia = r.ok ? (await r.json())?.[0]?.data : null;
      if (!copia) return responder(req, res, 404, { error: "No encontramos esa copia." });
      await copiaDelDia(await leerDatos(), true); // lo de ahora también queda guardado, por si acaso
      await escribirDatos(copia);
      return responder(req, res, 200, { ok: true, data: copia });
    }

    return responder(req, res, 400, { error: "Acción desconocida." });
  } catch (e) {
    return responder(req, res, 500, { error: e.message || "Error inesperado en el servidor." });
  }
}
