// Actualiza los récords mundiales de natación de Biomecánica (public/biomecanica/js/records-data.js).
// Lo corre GitHub Actions una vez por semana (.github/workflows/actualizar-records.yml).
//
// Lee la lista de récords mundiales de Wikipedia (que sigue a World Aquatics) y solo cambia una prueba
// cuando aparece un tiempo MÁS RÁPIDO que el que ya está cargado. Lo demás queda como está, incluidos
// los parciales cada 50 m, las notas en castellano y los récords pendientes de ratificación.
// Si la lectura sale rara (faltan pruebas, tiempos imposibles), no toca nada.
// Si algo cambió, sube la versión del service worker de Biomecánica para que los celulares bajen el dato nuevo.
//
// Uso: node scripts/actualizar-records.mjs [--seco]   (--seco: muestra los cambios sin escribir)

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATOS = path.join(RAIZ, 'public/biomecanica/js/records-data.js');
const SW = path.join(RAIZ, 'public/biomecanica/sw.js');
const FUENTE = 'https://en.wikipedia.org/w/index.php?title=List_of_world_records_in_swimming&action=raw';
const SECO = process.argv.includes('--seco');

// ---------- traducciones ----------
const PAIS = { // nombre en {{flagu|...}} → código
  'United States': 'USA', Australia: 'AUS', France: 'FRA', Canada: 'CAN', Germany: 'GER', China: 'CHN', Russia: 'RUS',
  Netherlands: 'NED', Italy: 'ITA', 'Great Britain': 'GBR', 'South Africa': 'RSA', Lithuania: 'LTU', Hungary: 'HUN',
  Ukraine: 'UKR', Turkey: 'TUR', Sweden: 'SWE', Japan: 'JPN', Ireland: 'IRL', 'Cayman Islands': 'CAY', Belarus: 'BLR',
  Jamaica: 'JAM', Brazil: 'BRA', Argentina: 'ARG', Spain: 'ESP', Switzerland: 'SUI', Romania: 'ROU', Poland: 'POL',
  Denmark: 'DEN', Norway: 'NOR', Belgium: 'BEL', Austria: 'AUT', Serbia: 'SRB', Croatia: 'CRO', Greece: 'GRE',
  'South Korea': 'KOR', 'Hong Kong': 'HKG', Singapore: 'SGP', 'New Zealand': 'NZL', Israel: 'ISR', Finland: 'FIN',
  Zimbabwe: 'ZIM', Tunisia: 'TUN', Mexico: 'MEX', Colombia: 'COL', Venezuela: 'VEN', 'Czech Republic': 'CZE', Slovenia: 'SLO',
  Estonia: 'EST', Latvia: 'LAT', Portugal: 'POR', Bulgaria: 'BUL', Slovakia: 'SVK', Uzbekistan: 'UZB', Kazakhstan: 'KAZ',
};
const SEDE = { // código del país donde se nadó → nombre en castellano
  CHN: 'China', HUN: 'Hungría', CAN: 'Canadá', USA: 'Estados Unidos', JPN: 'Japón', ITA: 'Italia', AUS: 'Australia',
  FRA: 'Francia', SGP: 'Singapur', SWE: 'Suecia', RUS: 'Rusia', UZB: 'Uzbekistán', UAE: 'Emiratos Árabes', TUR: 'Turquía',
  ROM: 'Rumania', ROU: 'Rumania', NED: 'Países Bajos', KOR: 'Corea del Sur', GBR: 'Reino Unido', CRO: 'Croacia',
  GER: 'Alemania', ESP: 'España', POL: 'Polonia', QAT: 'Catar', AZE: 'Azerbaiyán', BRA: 'Brasil', ARG: 'Argentina',
  MEX: 'México', GRE: 'Grecia', SRB: 'Serbia', BEL: 'Bélgica', DEN: 'Dinamarca', NOR: 'Noruega', SUI: 'Suiza',
  AUT: 'Austria', ISR: 'Israel', RSA: 'Sudáfrica', NZL: 'Nueva Zelanda', HKG: 'Hong Kong', KAZ: 'Kazajistán',
};
const CIUDAD = { Rome: 'Roma', Beijing: 'Pekín', Paris: 'París', Tokyo: 'Tokio', Moscow: 'Moscú', Kazan: 'Kazán',
  Stockholm: 'Estocolmo', Sydney: 'Sídney', Indianapolis: 'Indianápolis', Tashkent: 'Taskent', 'Abu Dhabi': 'Abu Dabi',
  Montreal: 'Montreal', Budapest: 'Budapest', Singapore: 'Singapur', Doha: 'Doha', Baku: 'Bakú', Berlin: 'Berlín',
  London: 'Londres', Barcelona: 'Barcelona', Shanghai: 'Shanghái', Copenhagen: 'Copenhague', Athens: 'Atenas' };
const TORNEO = [ // inglés → castellano (el primero que coincide)
  [/Olympic Games|Summer Olympics/i, 'Juegos Olímpicos'],
  [/World (Aquatics )?Championships.*\(25 ?m\)|World Short Course/i, 'Campeonato Mundial (25 m)'],
  [/World (Aquatics )?Championships/i, 'Campeonato Mundial'],
  [/European (Aquatics )?Championships.*\(25 ?m\)|European Short Course/i, 'Campeonato Europeo (25 m)'],
  [/European (Aquatics )?Championships/i, 'Campeonato Europeo'],
  [/World Cup/i, 'Copa del Mundo'],
  [/Pan Pacific/i, 'Campeonato Pan Pacífico'],
  [/Commonwealth Games/i, 'Juegos de la Mancomunidad'],
  [/Asian Games/i, 'Juegos Asiáticos'],
  [/Pan American Games/i, 'Juegos Panamericanos'],
  [/U\.?S\.? Olympic Trials/i, 'Selectivo olímpico de EE. UU.'],
  [/Australian (Olympic )?Trials/i, 'Selectivo olímpico australiano'],
  [/Canadian (Olympic )?Trials/i, 'Selectivo canadiense'],
  [/International Swimming League|^ISL/i, 'International Swimming League'],
];
const NOTA = { sf: 'Semifinal', h: 'Eliminatoria', tt: 'Contrarreloj', r: 'Primera posta de un relevo', ss: 'Traje de poliuretano (hoy prohibido)' };
const ESTILO = { freestyle: 'crol', backstroke: 'espalda', breaststroke: 'pecho', butterfly: 'mariposa', 'individual medley': 'medley' };
const MESES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

// ---------- lectura de Wikipedia ----------
const sinLinks = (s) => String(s || '').replace(/<ref[\s\S]*?(<\/ref>|\/>)/g, '').replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/'''?/g, '').trim();
const segundos = (t) => {
  const m = String(t).replace(/[^\d:.]/g, '').match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/);
  return m ? Math.round(((Number(m[1]) || 0) * 60 + Number(m[2])) * 100) / 100 : NaN;
};
const fechaISO = (s) => {
  const m = sinLinks(s).match(/(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/);
  if (!m) return '';
  const mes = MESES.indexOf(m[2].toLowerCase()) + 1;
  return mes ? `${m[3]}-${String(mes).padStart(2, '0')}-${m[1].padStart(2, '0')}` : '';
};
const nacion = (club) => {
  const m = String(club || '').match(/flagu?\|([^}|]+)/);
  if (!m) return sinLinks(club);
  return PAIS[m[1].trim()] || m[1].trim().slice(0, 3).toUpperCase();
};
const torneo = (meet, curso) => {
  const t = sinLinks(meet);
  for (const [re, es] of TORNEO) if (re.test(t)) return (es === 'Campeonato Mundial' || es === 'Campeonato Europeo') && curso === 'SC' && !/\(25 m\)/.test(es) ? `${es} (25 m)` : es;
  return t;
};
const lugar = (city, country) => {
  const c = sinLinks(city).split(',')[0].trim();
  return [CIUDAD[c] || c, SEDE[String(country).trim()] || String(country).trim()].filter(Boolean).join(', ');
};
const nota = (info) => {
  const codigos = String(info || '').replace(/<ref[\s\S]*?(<\/ref>|\/>)/g, '').match(/align\|center\|([^}]*)/);
  if (!codigos) return '';
  return codigos[1].split(/<br\s*\/?>/).map((c) => NOTA[c.trim()]).filter(Boolean).join(' · ');
};

// Separa las plantillas {{swimmingrecord ...}} respetando las llaves anidadas.
function plantillas(texto, desde, hasta) {
  const out = [];
  let i = desde;
  while ((i = texto.indexOf('{{swimmingrecord', i)) !== -1 && i < hasta) {
    let nivel = 0, j = i;
    for (; j < texto.length; j++) {
      if (texto.startsWith('{{', j)) { nivel++; j++; } else if (texto.startsWith('}}', j)) { nivel--; j++; if (!nivel) break; }
    }
    const cuerpo = texto.slice(i + 2, j - 1);
    const nombre = cuerpo.split(/[\n|]/)[0].trim();
    if (nombre === 'swimmingrecord' || nombre === 'swimmingrecordrelay') {
      const campos = {};
      for (const linea of cuerpo.split('\n')) { const m = linea.match(/^\|\s*([a-z0-9]+)\s*=\s*(.*)$/); if (m) campos[m[1]] = m[2].trim(); }
      out.push({ rel: nombre === 'swimmingrecordrelay', pos: i, campos });
    }
    i = j;
  }
  return out;
}

function leerWikipedia(texto) {
  const fin = texto.search(/^==\s*Record holders/m);
  const corte = fin === -1 ? texto.length : fin;
  // Secciones: curso (50 m / 25 m) y sexo.
  const marcas = [];
  for (const m of texto.slice(0, corte).matchAll(/^(={2,3})\s*([^=]+?)\s*\1\s*$/gm)) marcas.push({ pos: m.index, nivel: m[1].length, titulo: m[2] });
  const seccion = (pos) => {
    let curso = null, sexo = null;
    for (const m of marcas) {
      if (m.pos > pos) break;
      if (m.nivel === 2) { curso = /Long course/i.test(m.titulo) ? 'LC' : /Short course/i.test(m.titulo) ? 'SC' : null; sexo = null; }
      else sexo = /^Men/i.test(m.titulo) ? 'M' : /^Women/i.test(m.titulo) ? 'F' : /Mixed/i.test(m.titulo) ? 'X' : null;
    }
    return { curso, sexo };
  };
  const indiv = [], postas = [];
  for (const p of plantillas(texto, 0, corte)) {
    const { curso, sexo } = seccion(p.pos);
    const c = p.campos;
    if (!curso || !sexo) continue;
    const ev = sinLinks(c.event).toLowerCase().replace(/×/g, 'x');
    const time = segundos(c.time);
    const base = { date: fechaISO(c.date), meet: torneo(c.meet, curso), place: lugar(c.cityarticle || c.city, c.country) };
    const n = nota(c.recordinfo);
    if (p.rel) {
      const m = ev.match(/4\s*x\s*(\d+)\s*m\s*(?:mixed\s+)?(freestyle|medley)/);
      if (!m) continue;
      const legs = [1, 2, 3, 4].map((k) => ({ name: sinLinks(c[`${k}name`]), split: segundos(c[`${k}split`]) }))
        .map((l) => (Number.isFinite(l.split) ? l : { name: l.name }));
      postas.push({ course: curso, sex: sexo, event: `4x${m[1]} ${m[2] === 'freestyle' ? 'libre' : 'combinada'}`, time, team: nacion(c.club), legs, ...base, ...(n && { note: n }) });
    } else {
      const m = ev.match(/^(\d+)\s*m\s*(freestyle|backstroke|breaststroke|butterfly|individual medley)/);
      if (!m) continue;
      const name = c.firstname || c.lastname ? `${sinLinks(c.firstname)} ${sinLinks(c.lastname)}`.trim() : sinLinks(c.chinesename || c.namearticle);
      indiv.push({ course: curso, sex: sexo, distance: Number(m[1]), style: ESTILO[m[2]], time, name, nation: nacion(c.club), ...base, ...(n && { note: n }) });
    }
  }
  return { indiv, postas };
}

// ---------- archivo records-data.js ----------
function leerDatos(js) {
  const asof = js.match(/RECORDS_ASOF = "([^"]+)"/)[1];
  const a = js.indexOf('export const RECORDS = ') + 'export const RECORDS = '.length;
  const b = js.indexOf('export const RELAY_RECORDS = ');
  const recs = JSON.parse(js.slice(a, b).trim().replace(/;$/, ''));
  const postas = JSON.parse(js.slice(b + 'export const RELAY_RECORDS = '.length).trim().replace(/;$/, ''));
  return { asof, recs, postas, cabeza: js.slice(0, a - 'export const RECORDS = '.length) };
}
const json = (v) => JSON.stringify(v, null, 1).replace(/^ +/gm, '');

const claveI = (r) => `${r.course}:${r.sex}:${r.distance}:${r.style}`;
const claveR = (r) => `${r.course}:${r.sex}:${r.event}`;

// Solo entra lo nuevo y más rápido; lo cargado a mano (parciales, notas, pendientes de ratificar) se respeta.
function fusionar(viejos, nuevos, clave, etiqueta) {
  const cambios = [];
  const porClave = new Map(viejos.map((r, i) => [clave(r), i]));
  const out = viejos.slice();
  for (const n of nuevos) {
    if (!Number.isFinite(n.time) || !n.date) continue;
    const i = porClave.get(clave(n));
    if (i === undefined) { out.push(n); porClave.set(clave(n), out.length - 1); cambios.push(`NUEVA ${etiqueta(n)}: ${n.time}`); continue; }
    const v = out[i];
    if (n.time >= v.time - 0.001) continue; // igual o más lento: queda lo que hay
    if (n.time < v.time * 0.9) { cambios.push(`DESCARTADO ${etiqueta(n)}: ${v.time} → ${n.time} (diferencia imposible)`); continue; }
    out[i] = n;
    cambios.push(`${etiqueta(n)}: ${v.time} (${v.name || v.team}) → ${n.time} (${n.name || n.team}, ${n.date})`);
  }
  return { out, cambios: cambios.filter((c) => !c.startsWith('DESCARTADO')), avisos: cambios.filter((c) => c.startsWith('DESCARTADO')) };
}

async function main() {
  const r = await fetch(FUENTE, { headers: { 'User-Agent': 'TeamBullRecordsBot/1.0 (actualizacion semanal de records; github actions)' } });
  if (!r.ok) throw new Error(`Wikipedia respondió ${r.status}`);
  const wiki = leerWikipedia(await r.text());
  console.log(`Leídos de Wikipedia: ${wiki.indiv.length} individuales, ${wiki.postas.length} relevos.`);
  // Hoy son 69 individuales y 24 relevos: si viene mucho menos, la página cambió de formato.
  if (wiki.indiv.length < 60 || wiki.postas.length < 18) throw new Error('La lectura salió incompleta: no se toca nada.');

  const js = readFileSync(DATOS, 'utf8');
  const d = leerDatos(js);
  const i = fusionar(d.recs, wiki.indiv, claveI, (x) => `${x.course === 'LC' ? '50 m' : '25 m'} ${x.sex} ${x.distance} ${x.style}`);
  const p = fusionar(d.postas, wiki.postas, claveR, (x) => `${x.course === 'LC' ? '50 m' : '25 m'} ${x.sex} ${x.event}`);
  [...i.avisos, ...p.avisos].forEach((a) => console.warn(a));
  const cambios = [...i.cambios, ...p.cambios];
  if (!cambios.length) { console.log('Sin récords nuevos.'); return; }
  cambios.forEach((c) => console.log('· ' + c));
  if (SECO) return;

  const hoy = new Date().toISOString().slice(0, 10);
  const cabeza = d.cabeza
    .replace(/^\/\/ Generado por .*$/m, '// Generado por scripts/actualizar-records.mjs (revisión semanal). Se puede corregir a mano: solo se reemplaza una prueba cuando aparece un tiempo más rápido.')
    .replace(/vigentes al \d{4}-\d{2}-\d{2}/, `vigentes al ${hoy}`)
    .replace(/RECORDS_ASOF = "[^"]+"/, `RECORDS_ASOF = "${hoy}"`);
  writeFileSync(DATOS, `${cabeza}export const RECORDS = ${json(i.out)};\nexport const RELAY_RECORDS = ${json(p.out)};\n`);

  // Nueva versión del service worker para que el celular baje el archivo nuevo.
  const sw = readFileSync(SW, 'utf8');
  writeFileSync(SW, sw.replace(/const VERSION = 'teambull-bio-v(\d+)'/, (_, n) => `const VERSION = 'teambull-bio-v${Number(n) + 1}'`));
  writeFileSync(path.join(RAIZ, '.records-cambios.txt'), cambios.join('\n') + '\n');
}

main().catch((e) => { console.error(e.message); process.exit(1); });
