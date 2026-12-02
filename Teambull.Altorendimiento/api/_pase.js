// Ayudas compartidas por las funciones del servidor (/api/datos, /api/notify, /api/analyze,
// /api/reminder-cron). El guion bajo del nombre hace que Vercel no lo publique como dirección.
//
// Desde el 1/12/2026 el control de acceso vive dentro de Supabase: las tablas están cerradas a
// la clave pública y solo se entra por funciones (tb_login, tb_leer, tb_guardar...) que revisan
// usuario y contraseña, dan un pase firmado y filtran lo que ve cada uno. Ver supabase/seguridad.sql.

export const SUPABASE_URL = "https://phoqazemsipnxibpxboq.supabase.co";
// Clave pública: está bien que se vea. Con las tablas cerradas, solo sirve para llamar a las funciones.
export const SUPABASE_KEY = "sb_publishable_04mcDE0s7wlA5Z2JVAkfbA_67H7Sbvk";

export async function rpc(nombre, args) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${nombre}`, {
    method: "POST",
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(args || {}),
  });
  const texto = await r.text();
  if (!r.ok) {
    const e = new Error(`Supabase respondió ${r.status}: ${texto.slice(0, 150)}`);
    e.status = r.status;
    throw e;
  }
  try { return JSON.parse(texto); } catch { return null; }
}

// ¿Ya está instalado el modo seguro en Supabase? (se pregunta como mucho una vez por minuto)
let seguroCache = { valor: false, hasta: 0 };
export async function seguroActivo() {
  if (Date.now() < seguroCache.hasta) return seguroCache.valor;
  let valor = false;
  try { valor = (await rpc("tb_estado")) === true; } catch { valor = false; }
  seguroCache = { valor, hasta: Date.now() + 60 * 1000 };
  return valor;
}

export const tokenDe = (req) => (/^Bearer (.+)$/.exec(req.headers.authorization || "") || [])[1] || "";

// ¿Quién hace el pedido? { r: "coach" | "athlete", i: id } o null si no ingresó.
export async function quien(req) {
  const t = tokenDe(req);
  if (!t) return null;
  try { return await rpc("tb_quien", { p_token: t }); } catch { return null; }
}
