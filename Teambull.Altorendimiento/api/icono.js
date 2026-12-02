// Ícono de la app (pantalla de inicio del celular, pestaña del navegador).
// Del 1/12/2026 al 4/1/2027 (hora de Argentina) manda el ícono de fiestas; desde el 5/1/2027, el de siempre.
//   /api/icono?t=512 | 192 | apple
const DESDE = Date.UTC(2026, 11, 1, 3); // 1/12/2026 00:00 en Argentina (UTC-3)
const HASTA = Date.UTC(2027, 0, 5, 3); // 5/1/2027 00:00 en Argentina: vuelve el ícono normal
const ARCHIVOS = { "512": "icon-512.png", "192": "icon-192.png", apple: "apple-touch-icon.png" };

export default function handler(req, res) {
  const t = String(req.query?.t || "192");
  const archivo = ARCHIVOS[t] || ARCHIVOS["192"];
  const ahora = Date.now();
  const fiestas = ahora >= DESDE && ahora < HASTA;
  res.statusCode = 302;
  res.setHeader("Location", fiestas ? `/fiestas/${archivo}` : `/${archivo}`);
  // Una hora de caché: así el 5 de enero cambia solo sin quedar pegado mucho tiempo.
  res.setHeader("Cache-Control", "public, max-age=3600, s-maxage=3600");
  res.end();
}
