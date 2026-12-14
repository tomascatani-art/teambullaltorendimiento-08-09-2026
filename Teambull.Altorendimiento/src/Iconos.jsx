// Íconos de línea (estilo Lucide, licencia ISC) para reemplazar los emojis de la app.
// <Icono n="buscar" /> dibuja el ícono; <ConIcono texto="🔥 Entrada en calor" /> cambia el
// emoji del principio de un texto por su ícono (si no lo conoce, lo saca y deja el texto solo).
import React from "react";

const P = {
  dashboard: <><rect x="3" y="3" width="7" height="9" rx="1.5" /><rect x="14" y="3" width="7" height="5" rx="1.5" /><rect x="14" y="12" width="7" height="9" rx="1.5" /><rect x="3" y="16" width="7" height="5" rx="1.5" /></>,
  alumnos: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></>,
  plantillas: <><rect x="8" y="2" width="8" height="4" rx="1" /><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" /><path d="M12 11h4M12 16h4M8 11h.01M8 16h.01" /></>,
  pesa: <><path d="M6.5 6.5v11M17.5 6.5v11M3.5 9v6M20.5 9v6M6.5 12h11" /></>,
  buscar: <><circle cx="11" cy="11" r="7.5" /><path d="m21 21-4.6-4.6" /></>,
  inicio: <><path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z" /></>,
  play: <><path d="M7 4.5v15l12-7.5z" fill="currentColor" /></>,
  progreso: <><path d="M22 7l-8.5 8.5-5-5L2 17" /><path d="M16 7h6v6" /></>,
  calculadora: <><rect x="4" y="2" width="16" height="20" rx="2" /><path d="M8 6h8M16 14v4M8 10h.01M12 10h.01M16 10h.01M8 14h.01M12 14h.01M8 18h.01M12 18h.01" /></>,
  chat: <><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22z" /></>,
  agua: <><path d="M2 6c.6.5 1.2 1 2.5 1C7 7 7 5 9.5 5c2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1" /><path d="M2 12c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1" /><path d="M2 18c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1" /></>,
  fuego: <><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z" /></>,
  celular: <><rect x="5" y="2" width="14" height="20" rx="2.5" /><path d="M12 18h.01" /></>,
  trofeo: <><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z" /><path d="M17 5h3v1.5A3.5 3.5 0 0 1 16.5 10M7 5H4v1.5A3.5 3.5 0 0 0 7.5 10" /></>,
  calendario: <><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></>,
  alerta: <><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9v4M12 17h.01" /></>,
  ajustes: <><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" /><circle cx="12" cy="12" r="3" /></>,
  juegos: <><rect x="2" y="6" width="20" height="12" rx="3" /><path d="M6 12h4M8 10v4M15 13h.01M18 11h.01" /></>,
  envivo: <><path d="M22 12h-4l-3 9L9 3l-3 9H2" /></>,
  nota: <><path d="M12 20h9" /><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z" /></>,
  check: <><path d="M20 6 9 17l-5-5" /></>,
  campana: <><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></>,
  menu: <><path d="M4 6h16M4 12h16M4 18h16" /></>,
  cerrar: <><path d="M18 6 6 18M6 6l12 12" /></>,
  abajo: <><path d="m6 9 6 6 6-6" /></>,
  arriba: <><path d="m18 15-6-6-6 6" /></>,
  salir: <><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="m16 17 5-5-5-5M21 12H9" /></>,
  reloj: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  bio: <><circle cx="13.5" cy="3.6" r="1.8" /><path d="M6.5 7.2h13M5.2 5.8v2.8M20.8 5.8v2.8M13 6.4 9.6 13.2l6.8 1-1.8 6.8h2.6" /></>,
  billetera: <><path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1" /><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4" /></>,
  circuito: <><path d="m17 2 4 4-4 4" /><path d="M3 11v-1a4 4 0 0 1 4-4h14" /><path d="m7 22-4-4 4-4" /><path d="M21 13v1a4 4 0 0 1-4 4H3" /></>,
};

// Emoji → ícono. Lo que no está acá se saca y queda solo el texto.
const DE_EMOJI = {
  "📊": "dashboard", "👥": "alumnos", "📋": "plantillas", "🏋️": "pesa", "🏋": "pesa", "🔍": "buscar", "🔎": "buscar",
  "🏠": "inicio", "▶️": "play", "▶": "play", "📈": "progreso", "🧮": "calculadora", "💬": "chat",
  "🌊": "agua", "🔥": "fuego", "📲": "reloj", "📱": "celular", "💳": "billetera", "💲": "billetera", "🏆": "trofeo", "📅": "calendario", "🗓️": "calendario",
  "⚠️": "alerta", "⚠": "alerta", "⚙️": "ajustes", "🎮": "juegos", "📡": "envivo", "📝": "nota", "✓": "check", "✅": "check", "🔁": "circuito", "🔄": "circuito",
};

export function Icono({ n, size = 18, color = "currentColor", grosor = 1.8, style }) {
  const d = P[n] || P[DE_EMOJI[n]];
  if (!d) return null;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={grosor} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ display: "inline-block", flexShrink: 0, verticalAlign: "-0.15em", ...style }}>
      {d}
    </svg>
  );
}

// Cuadradito con el ícono adentro, para las tarjetas de acceso (agua, pretemporada, juegos...).
export function IconoCaja({ n, color = "#FF6B35", size = 36 }) {
  return (
    <span style={{ width: size, height: size, borderRadius: 10, background: `${color}1A`, border: `1px solid ${color}33`, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
      <Icono n={n} size={Math.round(size * 0.5)} color={color} />
    </span>
  );
}

const EMOJI_INICIAL = /^\s*((?:\p{Extended_Pictographic}|[✓✕★⚠▶])️?)\s*/u;
export function partirEmoji(texto) {
  if (typeof texto !== "string") return { emoji: null, resto: texto };
  const m = texto.match(EMOJI_INICIAL);
  return m ? { emoji: m[1], resto: texto.slice(m[0].length) } : { emoji: null, resto: texto };
}

export function ConIcono({ texto, size = 15, color = "#8B8698", gap = 8 }) {
  const { emoji, resto } = partirEmoji(texto);
  if (!emoji) return texto;
  const n = DE_EMOJI[emoji] || DE_EMOJI[emoji.replace("️", "")];
  if (!n) return resto;
  return <span style={{ display: "inline-flex", alignItems: "center", gap }}><Icono n={n} size={size} color={color} />{resto}</span>;
}
