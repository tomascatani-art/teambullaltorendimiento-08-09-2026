// Función serverless: envía una notificación push a un usuario (coach o alumno/a).
// Se llama automáticamente desde la app cada vez que se manda un mensaje de chat.

import webpush from "web-push";
import { rpc, seguroActivo, tokenDe, SUPABASE_URL, SUPABASE_KEY } from "./_pase.js";


export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Método no permitido" });
    return;
  }

  const vapidPublic = process.env.VAPID_PUBLIC_KEY;
  const vapidPrivate = process.env.VAPID_PRIVATE_KEY;
  if (!vapidPublic || !vapidPrivate) {
    res.status(500).json({ error: "Faltan VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY en las variables de entorno de Vercel." });
    return;
  }
  webpush.setVapidDetails("mailto:notificaciones@teambull.app", vapidPublic, vapidPrivate);

  try {
    const { userId, title, body, url } = req.body || {};
    if (!userId) {
      res.status(400).json({ error: "Falta userId (a quién avisarle)." });
      return;
    }
    // Con el modo seguro, solo manda avisos quien ingresó a la app: el coach a cualquiera, y cada
    // alumno/a solo al coach (lo controla Supabase en tb_destinos). Así nadie de afuera puede
    // mandarles notificaciones falsas a los chicos.
    const seguro = await seguroActivo();
    let subs;
    if (seguro) {
      const r = await rpc("tb_destinos", { p_token: tokenDe(req), p_user_id: String(userId) });
      if (r?.status !== 200) { res.status(r?.status || 500).json({ error: r?.error || "No autorizado." }); return; }
      subs = r.subs;
    } else {
      const subRes = await fetch(`${SUPABASE_URL}/rest/v1/push_subscriptions?user_id=eq.${encodeURIComponent(userId)}`, {
        headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` },
      });
      subs = await subRes.json();
    }

    if (!Array.isArray(subs) || subs.length === 0) {
      res.status(200).json({ sent: 0, info: "Ese usuario no tiene notificaciones activadas en ningún dispositivo." });
      return;
    }

    const destino = typeof url === "string" && url.startsWith("/") && !url.startsWith("//") ? url : "/"; // solo dentro de la app
    const payload = JSON.stringify({ title: String(title || "Team Bull").slice(0, 120), body: String(body || "").slice(0, 500), url: destino });
    let sent = 0;
    const vencidas = [];

    for (const row of subs) {
      try {
        await webpush.sendNotification(row.subscription, payload);
        sent++;
      } catch (err) {
        if (err.statusCode === 410 || err.statusCode === 404) vencidas.push(row.id);
      }
    }

    if (vencidas.length) {
      if (seguro) await rpc("tb_borrar_subs", { p_token: tokenDe(req), p_ids: vencidas }).catch(() => {});
      else for (const id of vencidas) {
        await fetch(`${SUPABASE_URL}/rest/v1/push_subscriptions?id=eq.${id}`, { method: "DELETE", headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` } });
      }
    }

    res.status(200).json({ sent, vencidas: vencidas.length });
  } catch (e) {
    res.status(500).json({ error: e.message || "Error inesperado en el servidor." });
  }
}
