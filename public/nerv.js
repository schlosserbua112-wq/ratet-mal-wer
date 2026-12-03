// Schreiber nerven: Während der Schreiber tippt, schicken die anderen Störeffekte auf seinen Bildschirm.
// Der Server prüft, wer wann was darf (und bremst); hier werden die Effekte nur abgespielt.
//
// Spielregeln für die Effekte:
// - Der getippte Text wird nie angefasst, nichts baut die Seite neu.
// - Abschicken geht immer: Effekte enden nach ein paar Sekunden, der flüchtende Knopf gibt nach 4 Mal auf,
//   und Enter schickt immer ab.
// - Flackern höchstens 2-mal pro Sekunde, nie zwei Flacker-Schübe direkt hintereinander, kein rotes Blitzen.
//   Bei "Bewegung reduzieren" im System gibt es kein Flackern und kein Wackeln, nur Töne.
// - Töne kommen aus Web Audio, ohne Dateien.

export const ARTEN = [
  { k: 'troete', preis: 1, icon: '📯', label: 'Tröte' },
  { k: 'tick', preis: 1, icon: '⏰', label: 'Zeitdruck' },
  { k: 'fliege', preis: 1, icon: '🪰', label: 'Fliege' },
  { k: 'zettel', preis: 1, icon: '📝', label: 'Klebezettel' },
  { k: 'beben', preis: 2, icon: '💥', label: 'Erdbeben' },
  { k: 'rutsch', preis: 2, icon: '🧈', label: 'Rutschig' },
  { k: 'spiegel', preis: 3, icon: '🙃', label: 'Kopfstand' },
  { k: 'fliehen', preis: 2, icon: '🏃', label: 'Knopf flieht' },
  { k: 'flacker', preis: 3, icon: '⚡', label: 'Flackern', blink: true },
];
// Preise und Pause wie auf dem Server (server/game.js, NERV)
export const COOLDOWN_MS = 1500;

const SPRUECHE = [
  'Schreib schneller!', 'Tick tack …', 'Wir warten 🙄', 'Bist du eingeschlafen?', 'Das wird nix.',
  'Ich seh, was du schreibst 👀', 'Rechtschreibung!!', 'Mama ruft!', 'Hihi.', 'Lieber nochmal überlegen …',
  'Das errät doch jeder', 'Hast du den Herd ausgemacht?', 'Psst … nimm was anderes',
];

const $ = (s) => document.querySelector(s);
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const reduced = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };
const vibrate = (x) => { try { navigator.vibrate?.(x); } catch {} };

// ---------- Ton ----------
let ac = null, out = null, noiseBuf = null;

/** Audio vorbereiten. Muss einmal nach einem Klick oder Tastendruck laufen, sonst bleibt der Browser stumm. */
export function audio() {
  try {
    if (!ac) {
      const A = window.AudioContext || window.webkitAudioContext;
      if (!A) return null;
      ac = new A();
      out = ac.createGain(); out.gain.value = 0.8;
      out.connect(ac.createDynamicsCompressor()).connect(ac.destination);
    }
    if (ac.state === 'suspended') ac.resume().catch(() => {});
  } catch { return null; }
  return ac;
}

function tone({ type = 'sine', f = 440, f2 = 0, t = 0, d = 0.3, g = 0.2 }) {
  const c = audio(); if (!c) return;
  const s = c.currentTime + t, o = c.createOscillator(), a = c.createGain();
  o.type = type; o.frequency.setValueAtTime(f, s);
  if (f2) o.frequency.exponentialRampToValueAtTime(f2, s + d);
  a.gain.setValueAtTime(0.0001, s);
  a.gain.exponentialRampToValueAtTime(g, s + Math.min(0.03, d / 3));
  a.gain.exponentialRampToValueAtTime(0.0001, s + d);
  o.connect(a).connect(out); o.start(s); o.stop(s + d + 0.05);
}

function noise({ t = 0, d = 0.3, g = 0.3, lp = 1000 }) {
  const c = audio(); if (!c) return;
  if (!noiseBuf) {
    noiseBuf = c.createBuffer(1, c.sampleRate, c.sampleRate);
    const x = noiseBuf.getChannelData(0);
    for (let i = 0; i < x.length; i++) x[i] = Math.random() * 2 - 1;
  }
  const s = c.currentTime + t, src = c.createBufferSource(), fl = c.createBiquadFilter(), a = c.createGain();
  src.buffer = noiseBuf; src.loop = true; fl.type = 'lowpass'; fl.frequency.value = lp;
  a.gain.setValueAtTime(g, s); a.gain.exponentialRampToValueAtTime(0.0001, s + d);
  src.connect(fl).connect(a).connect(out); src.start(s); src.stop(s + d + 0.05);
}

/** Summen einer Fliege. Gibt eine Stopp-Funktion zurück. */
function buzz() {
  const c = audio(); if (!c) return () => {};
  const s = c.currentTime, o = c.createOscillator(), lfo = c.createOscillator(), lg = c.createGain(), a = c.createGain();
  o.type = 'sawtooth'; o.frequency.value = 215; lfo.frequency.value = 6.5; lg.gain.value = 45;
  lfo.connect(lg).connect(o.frequency);
  a.gain.setValueAtTime(0.0001, s); a.gain.exponentialRampToValueAtTime(0.07, s + 0.25);
  o.connect(a).connect(out); o.start(s); lfo.start(s);
  let done = false;
  return () => {
    if (done) return; done = true;
    const n = c.currentTime;
    a.gain.cancelScheduledValues(n); a.gain.setTargetAtTime(0, n, 0.04);
    o.stop(n + 0.3); lfo.stop(n + 0.3);
  };
}

const SFX = {
  troete() {
    for (const [f, t, d] of [[240, 0, 0.28], [180, 0.34, 0.6]]) {
      tone({ type: 'sawtooth', f, f2: f * 0.93, t, d, g: 0.3 });
      tone({ type: 'sawtooth', f: f * 1.012, f2: f * 0.94, t, d, g: 0.2 });
    }
  },
  tick(i) { tone({ type: 'square', f: i % 2 ? 900 : 1250, d: 0.05, g: 0.2 }); },
  ring() { for (let i = 0; i < 8; i++) tone({ type: 'square', f: i % 2 ? 1400 : 1750, t: i * 0.07, d: 0.07, g: 0.12 }); },
  platsch() { noise({ d: 0.18, g: 0.5, lp: 900 }); tone({ f: 160, f2: 60, d: 0.18, g: 0.3 }); },
  klatsch() { noise({ d: 0.1, g: 0.5, lp: 2500 }); },
  reiss() { noise({ d: 0.22, g: 0.25, lp: 4000 }); },
  rumpel() { noise({ d: 1.4, g: 0.7, lp: 140 }); tone({ f: 55, f2: 38, d: 1.3, g: 0.35 }); },
  rutsch() { const up = Math.random() < 0.5; tone({ f: up ? 450 : 1300, f2: up ? 1300 : 450, d: 0.2, g: 0.14 }); },
  boing() { tone({ type: 'triangle', f: 220, f2: 880, d: 0.18, g: 0.3 }); tone({ type: 'triangle', f: 880, f2: 200, t: 0.18, d: 0.35, g: 0.3 }); },
  naeh() { [784, 659, 880, 784].forEach((f, i) => tone({ type: 'triangle', f, t: i * 0.13, d: 0.12, g: 0.22 })); },
  zap() { tone({ type: 'sawtooth', f: 1600, f2: 90, d: 0.18, g: 0.12 }); },
};

// ---------- Laufende Effekte ----------
const timers = new Set();
const stoppers = new Set();
const ends = {}; // Klasse -> Zeitpunkt, an dem sie wieder weg soll
const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); fn(); }, ms); timers.add(id); return id; };
const every = (fn, ms) => { const id = setInterval(fn, ms); timers.add(id); return id; };
const cancel = (id) => { clearInterval(id); timers.delete(id); };

let layer = null;
function ebene() {
  if (!layer || !layer.isConnected) { layer = document.createElement('div'); layer.className = 'nv-layer'; document.body.append(layer); }
  return layer;
}

/** CSS-Klasse am body für ms setzen; wiederholt verlängert sich die Zeit. */
function klasse(name, ms, done) {
  document.body.classList.add(name);
  ends[name] = Date.now() + ms;
  later(() => { if (Date.now() >= ends[name]) { document.body.classList.remove(name); done?.(); } }, ms + 10);
}

let flackert = false, flackerEnde = 0, tickAn = false;
let rutschBis = 0, rutschTon = 0;
let fliehBis = 0, fliehN = 0, fliehZeit = 0, fliehX = 0, fliehY = 0;
let darfBlinken = true;

const EFFEKTE = {
  troete() { SFX.troete(); vibrate(300); klasse('nv-troete', 650); },

  tick() {
    if (tickAn) return;
    tickAn = true;
    const u = document.createElement('div');
    u.className = 'nv-tick';
    u.innerHTML = '<small>Zeit läuft ab!</small><b></b>';
    ebene().append(u);
    const b = u.querySelector('b');
    for (let i = 0; i < 5; i++) later(() => {
      b.textContent = String(5 - i);
      u.classList.remove('hop'); void u.offsetWidth; u.classList.add('hop');
      SFX.tick(i);
    }, i * 800);
    later(() => { u.querySelector('small').textContent = 'War nur Spaß'; b.textContent = '😜'; SFX.ring(); }, 4000);
    later(() => { u.remove(); tickAn = false; }, 5500);
  },

  fliege() {
    const L = ebene();
    if (L.querySelectorAll('.nv-fliege').length >= 3) return;
    const f = document.createElement('button');
    f.type = 'button'; f.className = 'nv-fliege'; f.textContent = '🪰'; f.setAttribute('aria-label', 'Fliege erschlagen');
    const fly = () => {
      f.style.left = Math.round(rnd(4, innerWidth - 50)) + 'px';
      f.style.top = Math.round(rnd(60, innerHeight - 50)) + 'px';
      f.style.rotate = Math.round(rnd(-180, 180)) + 'deg';
    };
    f.style.left = (Math.random() < 0.5 ? -40 : innerWidth + 10) + 'px';
    f.style.top = Math.round(rnd(80, innerHeight - 60)) + 'px';
    L.append(f);
    const stop = buzz(); stoppers.add(stop);
    later(fly, 30);
    const iv = every(fly, 750);
    const weg = (platt) => {
      if (f.disabled) return;
      f.disabled = true; cancel(iv); stop(); stoppers.delete(stop);
      if (!platt) return f.remove();
      f.textContent = '💥'; SFX.platsch(); vibrate(60);
      later(() => f.remove(), 450);
    };
    // pointerdown statt click, damit das Textfeld den Fokus behält
    f.addEventListener('pointerdown', (e) => { e.preventDefault(); weg(true); });
    later(() => weg(false), 8000);
  },

  zettel(von) {
    const L = ebene(), alt = L.querySelectorAll('.nv-zettel');
    if (alt.length >= 4) alt[0].remove();
    const z = document.createElement('button');
    z.type = 'button'; z.className = 'nv-zettel'; z.textContent = pick(SPRUECHE);
    const s = document.createElement('small'); s.textContent = '– ' + von + ' (antippen zum Abreißen)'; z.append(s);
    z.style.left = Math.round(rnd(8, Math.max(8, innerWidth - 240))) + 'px';
    z.style.top = Math.round(rnd(90, Math.max(90, innerHeight - 200))) + 'px';
    z.style.rotate = rnd(-12, 12).toFixed(1) + 'deg';
    z.addEventListener('pointerdown', (e) => { e.preventDefault(); SFX.reiss(); z.remove(); });
    L.append(z);
    SFX.klatsch();
    later(() => z.remove(), 10000);
  },

  beben() { SFX.rumpel(); vibrate([200, 80, 300]); klasse('nv-beben', 1400); },

  rutsch() {
    rutschBis = Date.now() + 8000;
    klasse('nv-rutsch', 8000, gerade);
    verschieben();
  },

  spiegel() {
    SFX.boing();
    const k = Math.random() < 0.5 ? 'nv-spiegel' : 'nv-kopf';
    klasse(k, 5000);
  },

  fliehen() {
    fliehBis = Date.now() + 8000; fliehN = 0;
    klasse('nv-flieh', 8000, () => { fliehX = fliehY = 0; const b = knopf(); if (b) b.style.translate = ''; });
    SFX.naeh();
  },

  flacker() {
    SFX.zap();
    if (reduced() || !darfBlinken || flackert || Date.now() - flackerEnde < 4000) return;
    flackert = true;
    const html = document.documentElement;
    let n = 0;
    // 250 ms pro Wechsel = 2 Blitze pro Sekunde, 2 Sekunden lang
    const iv = every(() => {
      html.classList.toggle('nv-flip');
      if (n % 2 === 0) SFX.zap();
      if (++n >= 8) { cancel(iv); html.classList.remove('nv-flip'); flackert = false; flackerEnde = Date.now(); }
    }, 250);
  },
};

function verschieben() {
  const m = $('#main'); if (!m) return;
  m.style.translate = `${Math.round(rnd(-45, 45))}px ${Math.round(rnd(-30, 30))}px`;
  m.style.rotate = rnd(-7, 7).toFixed(1) + 'deg';
  if (Date.now() - rutschTon > 140) { rutschTon = Date.now(); SFX.rutsch(); }
}
function gerade() { const m = $('#main'); if (m) { m.style.translate = ''; m.style.rotate = ''; } }

const knopf = () => document.querySelector('[data-act=answer]');
function ausweichen(b) {
  fliehN++; fliehZeit = Date.now();
  const r = b.getBoundingClientRect();
  const baseX = r.left - fliehX, baseY = r.top - fliehY;
  const x = rnd(8, Math.max(8, innerWidth - r.width - 8)), y = rnd(80, Math.max(80, innerHeight - r.height - 8));
  fliehX = Math.round(x - baseX); fliehY = Math.round(y - baseY);
  b.style.translate = `${fliehX}px ${fliehY}px`;
  SFX.naeh();
}

let aktiv = () => false;

/**
 * Einmal beim Start aufrufen.
 * @param {() => boolean} istSchreiber true, solange dieses Gerät gerade die Antwort schreibt
 */
export function init(istSchreiber) {
  aktiv = istSchreiber;
  // Rutschig: jeder Klick und jeder Tastendruck verschiebt den Inhalt
  const rutschen = () => { if (aktiv() && Date.now() < rutschBis) verschieben(); };
  document.addEventListener('click', rutschen);
  document.addEventListener('keydown', rutschen);
  // Knopf haut ab: mit der Maus beim Drüberfahren, auf dem Handy beim Antippen, höchstens 4-mal
  const flieh = (e) => {
    if (!aktiv() || Date.now() > fliehBis || fliehN >= 4) return;
    if (e.type === 'pointerover' && e.pointerType !== 'mouse') return;
    const b = e.target.closest?.('[data-act=answer]');
    if (b) ausweichen(b);
  };
  document.addEventListener('pointerover', flieh);
  document.addEventListener('pointerdown', flieh);
  // Klick direkt nach dem Ausweichen zählt nicht (auf dem Handy landet er sonst trotzdem auf dem Knopf)
  window.addEventListener('click', (e) => {
    if (Date.now() - fliehZeit < 600 && e.target.closest?.('[data-act=answer]')) { e.stopImmediatePropagation(); e.preventDefault(); }
  }, true);
}

/** Einen Effekt abspielen (nur auf dem Gerät des Schreibers). */
export function spiele(kind, von, { blinken = true } = {}) {
  darfBlinken = blinken;
  EFFEKTE[kind]?.(von);
}

/** Alles sofort beenden, z. B. wenn die Antwort abgeschickt ist. */
export function stopAll() {
  if (!timers.size && !stoppers.size && !layer && !document.body.className && !fliehX) return;
  for (const id of timers) clearInterval(id);
  timers.clear();
  for (const s of stoppers) s();
  stoppers.clear();
  layer?.remove(); layer = null;
  for (const c of [...document.body.classList]) if (c.startsWith('nv-')) document.body.classList.remove(c);
  document.documentElement.classList.remove('nv-flip');
  flackert = false; tickAn = false; rutschBis = 0; fliehBis = 0; fliehX = fliehY = 0;
  gerade();
  const b = knopf(); if (b) b.style.translate = '';
}

/** Kurze Meldung oben einblenden, z. B. „Anna nervt dich: Tröte!“. */
export function meldung(text, stark = false) {
  const box = $('#nv'); if (!box) return;
  const d = document.createElement('div');
  d.className = 'nv-msg' + (stark ? ' stark' : '');
  d.textContent = text;
  box.append(d);
  while (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => d.remove(), 2600);
}
