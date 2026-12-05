// Función serverless: la única puerta a los datos de Team Bull cuando el "modo seguro" está activo.
// Pasa los pedidos de la app a las funciones de Supabase (supabase/seguridad.sql), que son las que
// revisan usuario y contraseña, dan el pase y filtran:
//   - El coach recibe y guarda todo, como siempre.
//   - Cada alumno/a recibe solo lo suyo (de sus compañeros/as, solo nombre y tiempos de reacción
//     para el ranking) y solo puede guardar su propia ficha.
// Esta función solo descomprime lo que manda la app (los datos pueden pesar varios MB) y traduce
// las respuestas. Si las funciones todavía no están en Supabase, responde { seguro: false } y la
// app sigue funcionando como antes.

import zlib from "zlib";
import { rpc, seguroActivo, tokenDe } from "./_pase.js";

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
// Las funciones de Supabase devuelven { status, ... }: ese status pasa a ser el de la respuesta.
function devolver(req, res, r) {
  const { status = 200, ...resto } = r || { status: 500, error: "Sin respuesta." };
  return responder(req, res, status, resto);
}

// Datos "livianos": a cada alumno/a se le sacan los campos pesados (historiales, fotos, biomecánica...)
// salvo lo que hace falta para ver la pantalla; la app los completa al bajar todo.
const MANTENER = new Set(["id", "nombre", "usuario", "password", "activo", "coachIds", "plan", "planesSecundarios", "planProximo", "plantelGrupoId", "cuota", "wellness", "foto", "mesesArchivados"]);
const PESADO = 3000; // caracteres
function tamano(v) {
  if (v == null) return 0;
  if (typeof v === "string") return v.length;
  if (typeof v === "object") { try { return JSON.stringify(v).length; } catch { return 0; } }
  return 0;
}
function aliviar(d) {
  const out = { ...d };
  delete out.logActividad;
  if (tamano(out.templates) > 50000) delete out.templates;
  if (Array.isArray(d.alumnos)) {
    out.alumnos = d.alumnos.map((a) => {
      if (!a || typeof a !== "object") return a;
      const n = {};
      for (const [k, v] of Object.entries(a)) if (MANTENER.has(k) || tamano(v) <= PESADO) n[k] = v;
      return n;
    });
  }
  return out;
}

export default async function handler(req, res) {
  try {
    if (!(await seguroActivo())) return responder(req, res, 200, { seguro: false });
    const p_token = tokenDe(req);

    if (req.method === "GET") {
      if (req.query?.version) return devolver(req, res, await rpc("tb_version", { p_token }));
      if (req.query?.copias) return devolver(req, res, await rpc("tb_copias", { p_token }));
      return devolver(req, res, await rpc("tb_leer", { p_token }));
    }
    if (req.method !== "POST") return responder(req, res, 405, { error: "Método no permitido" });

    const cuerpo = await leerCuerpo(req);
    switch (cuerpo.accion) {
      case "estado": return responder(req, res, 200, { seguro: true });
      case "login": {
        const r = await rpc("tb_login", { p_usuario: String(cuerpo.usuario || ""), p_password: String(cuerpo.password || "") });
        // el coach le pausó el acceso desde el perfil (interruptor «Acceso a la app»): no entra
        if (r && r.rol === "athlete" && r.data && Array.isArray(r.data.alumnos)) {
          const yo = r.data.alumnos.find((a) => a && String(a.id) === String(r.id));
          if (yo && yo.cuota && yo.cuota.ingresoPausado) return responder(req, res, 403, { pausado: true, error: "Tu acceso a la app está pausado. Hablá con tu coach." });
        }
        // la app ya tiene los datos en el celular: solo necesita el pase y la versión (no bajar varios MB)
        if (cuerpo.sinDatos && r && typeof r === "object") delete r.data;
        // primer ingreso del coach en un aparato: primero lo liviano para entrar enseguida; la app baja
        // el resto atrás (y no sube nada a la nube hasta tenerlo completo)
        else if (cuerpo.liviano && r && r.rol === "coach" && r.data && typeof r.data === "object") { r.data = aliviar(r.data); r.parcial = true; }
        return devolver(req, res, r);
      }
      case "recuperar": return responder(req, res, 200, await rpc("tb_recuperar", { p_usuario: String(cuerpo.usuario || ""), p_pin: String(cuerpo.pin || "") }));
      case "guardar": return devolver(req, res, await rpc("tb_guardar", { p_token, p_data: cuerpo.data ?? null }));
      case "restaurar": return devolver(req, res, await rpc("tb_restaurar", { p_token, p_copia: Number(cuerpo.copiaId) || 0 }));
      case "suscribir": return devolver(req, res, await rpc("tb_suscribir", { p_token, p_sub: cuerpo.subscription ?? null }));
      default: return responder(req, res, 400, { error: "Acción desconocida." });
    }
  } catch (e) {
    return responder(req, res, 500, { error: e.message || "Error inesperado en el servidor." });
  }
}
