// Pitido al registrar cada repetición en vivo, para que el deportista sepa que la subida ya contó.
// El navegador solo deja sonar después de un toque: unlock() se llama desde un botón.
let ctx = null, salida = null;
export const beeps = { count: 0 }; // para las pruebas automáticas

export function unlock() {
  const C = window.AudioContext || window.webkitAudioContext;
  if (!C) return;
  if (!ctx) {
    ctx = new C();
    // Compresor + ganancia: sube el volumen percibido sin que el parlante distorsione.
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20; comp.knee.value = 6; comp.ratio.value = 12;
    comp.attack.value = 0.001; comp.release.value = 0.1;
    salida = ctx.createGain(); salida.gain.value = 1.6;
    comp.connect(salida).connect(ctx.destination);
    salida = comp;
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
}

// kind 'rep': un pitido agudo; 'stop': dos graves (el déficit de la serie pasó el límite).
// Onda cuadrada y un poco más largo: se escucha mucho más fuerte que un seno en parlantes chicos.
export function beep(kind = 'rep') {
  beeps.count++;
  if (!ctx) return;
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  const tones = kind === 'stop' ? [[660, 0], [660, 0.3]] : [[1500, 0]];
  for (const [hz, at] of tones) {
    const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + at;
    o.type = 'square'; o.frequency.value = hz;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(1, t + 0.005);
    g.gain.setValueAtTime(1, t + 0.2);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.26);
    o.connect(g).connect(salida);
    o.start(t); o.stop(t + 0.28);
  }
}
