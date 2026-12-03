// Spiellogik von "Petze". Läuft komplett auf dem Server.
// Ein Room hält den vollständigen Zustand; Spieler bekommen über view(id)
// nur das zu sehen, was sie in der aktuellen Phase sehen dürfen.

import { randomBytes, randomInt } from 'node:crypto';
import { AUSSAGEN_START, FIGUREN } from './inhalte.js';
import { setzeEin, hatPlatzhalter } from './platzhalter.js';

export const LIMITS = { name: 14, antwort: 90, bluff: 70, minSpieler: 2, maxSpieler: 8, minRunden: 4, maxRunden: 20 };
export const MODI = { s: 'Aussage raten (mit Bluffs)', n: 'Person raten', mix: 'Gemischt' };

// Schreiber nerven: Während der Schreibphase schicken die Rater Störeffekte auf den Bildschirm des Schreibers.
// Jeder Effekt kostet Punkte, die vom eigenen Punktestand abgehen.
// voll = alles, sanft = ohne Flackern, aus = gar nicht. Der Server bremst, damit es nervt, aber nicht blockiert.
export const NERV_MODI = { voll: 'An, mit Flackern', sanft: 'An, ohne Flackern', aus: 'Aus' };
export const NERV = {
  preise: { troete: 1, tick: 1, fliege: 1, zettel: 1, beben: 2, rutsch: 2, fliehen: 2, spiegel: 3, flacker: 3 },
  blink: ['flacker'],   // nur bei "voll"
  cooldownMs: 1500,     // pro Rater
  abstandMs: 250,       // pro Raum: so oft kommt höchstens ein Effekt beim Schreiber an
  blinkPauseMs: 5000,   // pro Raum: Pause zwischen zwei Flacker-Effekten
};

export class GameError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const pick = (a) => a[randomInt(a.length)];
const shuffle = (a) => {
  a = a.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};
export const fill = (s, name) => setzeEin(s, name);
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9äöüß]/g, '');
const newId = () => randomBytes(6).toString('hex');
const newToken = () => randomBytes(24).toString('base64url');

/** Text bereinigen: Steuerzeichen raus, Leerraum zusammenfassen, kürzen. */
export function cleanText(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

export class Room {
  /**
   * @param {object} o
   * @param {string} o.code Raumcode
   * @param {() => string[]} [o.getAussagen] liefert die aktuell verfügbaren Aussagen (mit NAME)
   * @param {number} [o.graceMs] wie lange ein getrennter Spieler noch als "da" zählt
   * @param {() => void} [o.onChange] wird nach jeder Zustandsänderung aufgerufen
   * @param {(ev: object) => void} [o.onNerv] bekommt jeden erlaubten Nerv-Effekt (geht an alle im Raum)
   */
  constructor({ code, getAussagen = () => AUSSAGEN_START, graceMs = 15000, onChange = () => {}, onNerv = () => {} }) {
    this.code = code;
    this.getAussagen = getAussagen;
    this.graceMs = graceMs;
    this.onChange = onChange;
    this.onNerv = onNerv;
    this.nervAt = 0;
    this.blinkAt = 0;
    this.players = new Map(); // id -> Spieler, in Beitrittsreihenfolge
    this.hostId = null;
    this.phase = 'lobby'; // lobby | write | bluff | vote | reveal | end
    this.settings = { mode: 'mix', rounds: 8, fakes: true, nerv: 'voll' };
    this.round = 0;
    this.rd = null; // aktuelle Runde
    this.note = '';
    this.used = new Set();
    this.aussagen = [];
    this.lastActive = Date.now();
  }

  // ---------- Spieler ----------

  addPlayer(rawName) {
    const name = cleanText(rawName, LIMITS.name);
    if (!name) throw new GameError('Gib dir zuerst einen Namen.');
    const active = [...this.players.values()].filter((p) => !p.left);
    if (active.some((p) => p.name.toLowerCase() === name.toLowerCase()))
      throw new GameError(`Den Namen „${name}“ gibt es in diesem Raum schon.`, 409);
    if (active.length >= LIMITS.maxSpieler) throw new GameError('Der Raum ist voll (maximal 8 Spieler).', 409);
    if (FIGUREN.some((f) => f.toLowerCase() === name.toLowerCase()))
      throw new GameError('Dieser Name ist für eine Fantasiefigur reserviert. Nimm einen anderen.', 409);
    const p = {
      id: newId(), token: newToken(), name, color: this.players.size % 8,
      conns: 0, away: false, left: false, timer: null,
      inGame: false, score: 0, correct: 0, fooled: 0, written: 0, spent: 0, nervAt: 0,
    };
    this.players.set(p.id, p);
    if (!this.hostId) this.hostId = p.id;
    // Wer sich nie verbindet, gilt nach der Schonfrist als weg.
    this.#scheduleAway(p);
    this.touch();
    return p;
  }

  byToken(token) {
    if (typeof token !== 'string' || !token) return null;
    for (const p of this.players.values()) if (!p.left && p.token === token) return p;
    return null;
  }

  connect(p) {
    p.conns++;
    clearTimeout(p.timer); p.timer = null;
    if (p.away) { p.away = false; this.#advance(); }
    this.touch();
  }

  disconnect(p) {
    p.conns = Math.max(0, p.conns - 1);
    if (p.conns === 0) this.#scheduleAway(p);
  }

  #scheduleAway(p) {
    clearTimeout(p.timer);
    p.timer = setTimeout(() => { p.timer = null; if (p.conns === 0) this.setAway(p.id); }, this.graceMs);
    p.timer.unref?.();
  }

  /** Spieler als abwesend markieren (Verbindung weg und Schonfrist vorbei). */
  setAway(id) {
    const p = this.players.get(id);
    if (!p || p.away) return;
    p.away = true;
    if (this.phase === 'lobby') this.players.delete(id);
    this.#advance();
    this.touch();
  }

  leave(p) {
    clearTimeout(p.timer);
    if (this.phase === 'lobby') this.players.delete(p.id);
    else { p.left = true; p.away = true; p.token = null; }
    this.#advance();
    this.touch();
  }

  present(p) { return !!p && !p.away && !p.left; }
  get presentPlayers() { return [...this.players.values()].filter((p) => this.present(p)); }
  get hasConnections() { return [...this.players.values()].some((p) => p.conns > 0); }

  // ---------- Aktionen ----------

  action(p, a) {
    if (!a || typeof a !== 'object') throw new GameError('Ungültige Aktion.');
    const host = p.id === this.hostId;
    const needHost = () => { if (!host) throw new GameError('Das darf nur der Host.', 403); };
    switch (a.type) {
      case 'settings': needHost(); this.#settings(a); break;
      case 'start': needHost(); this.#start(); break;
      case 'answer': this.#answer(p, a.text); break;
      case 'bluff': this.#bluff(p, a.text); break;
      case 'pass': this.#bluff(p, ''); break;
      case 'vote': this.#vote(p, a.index); break;
      case 'skip': needHost(); this.#skip(); break;
      case 'next': needHost(); if (this.phase !== 'reveal') throw new GameError('Gerade nicht möglich.'); this.#newRound(false); break;
      case 'again': needHost(); if (this.phase !== 'end') throw new GameError('Gerade nicht möglich.'); this.#toLobby(); break;
      case 'leave': this.leave(p); return;
      case 'nerv': this.#nerv(p, a.kind); return; // ändert den Zustand nicht
      default: throw new GameError('Unbekannte Aktion.');
    }
    this.#advance();
    this.touch();
  }

  #toLobby() {
    this.phase = 'lobby'; this.note = ''; this.rd = null;
    for (const p of [...this.players.values()]) if (p.away || p.left) { clearTimeout(p.timer); this.players.delete(p.id); }
  }

  #settings({ mode, rounds, fakes, nerv }) {
    if (this.phase !== 'lobby') throw new GameError('Einstellungen gehen nur in der Lobby.');
    if (mode !== undefined) { if (!MODI[mode]) throw new GameError('Unbekannter Modus.'); this.settings.mode = mode; }
    if (rounds !== undefined) {
      const r = Number(rounds);
      if (!Number.isInteger(r) || r < LIMITS.minRunden || r > LIMITS.maxRunden) throw new GameError('Rundenzahl muss zwischen 4 und 20 liegen.');
      this.settings.rounds = r;
    }
    if (fakes !== undefined) this.settings.fakes = !!fakes;
    if (nerv !== undefined) { if (!NERV_MODI[nerv]) throw new GameError('Unbekannte Nerv-Einstellung.'); this.settings.nerv = nerv; }
  }

  #nerv(p, kind) {
    if (this.phase !== 'write' || !this.#isGuesser(p) || !this.present(p)) throw new GameError('Gerade nicht möglich.');
    const mode = this.settings.nerv;
    if (mode === 'aus') throw new GameError('Nerven ist in diesem Raum ausgeschaltet.', 403);
    const preis = Object.hasOwn(NERV.preise, kind) ? NERV.preise[kind] : 0;
    if (!preis) throw new GameError('Diesen Effekt gibt es nicht.');
    const blink = NERV.blink.includes(kind);
    if (blink && mode !== 'voll') throw new GameError('Flackern ist in diesem Raum ausgeschaltet.', 403);
    if (p.score < preis) throw new GameError(`Dafür fehlen dir Punkte (kostet ${preis}, du hast ${p.score}).`, 402);
    const now = Date.now();
    if (now - p.nervAt < NERV.cooldownMs) throw new GameError('Nicht so hastig, gleich wieder.', 429);
    if (now - this.nervAt < NERV.abstandMs) throw new GameError('Moment, der wird gerade schon genervt.', 429);
    if (blink && now - this.blinkAt < NERV.blinkPauseMs) throw new GameError('Gerade hat es erst geflackert.', 429);
    p.nervAt = now; this.nervAt = now;
    if (blink) this.blinkAt = now;
    p.score -= preis; p.spent += preis;
    this.onNerv({ kind, from: p.name, color: p.color, round: this.rd.id, preis });
    this.touch(); // Punktestand hat sich geändert
  }

  #start() {
    if (this.phase !== 'lobby') throw new GameError('Das Spiel läuft schon.');
    const ps = this.presentPlayers;
    if (ps.length < LIMITS.minSpieler) throw new GameError('Es braucht mindestens 2 Spieler.');
    for (const p of this.players.values()) {
      Object.assign(p, { inGame: this.present(p), score: 0, correct: 0, fooled: 0, written: 0, spent: 0 });
    }
    this.aussagen = this.#loadAussagen();
    this.used = new Set();
    this.round = 0;
    this.note = '';
    this.#newRound(false);
  }

  #loadAussagen() {
    let list = [];
    try { list = this.getAussagen() || []; } catch { list = []; }
    list = [...new Set(list.filter((s) => typeof s === 'string' && hatPlatzhalter(s)))];
    return list.length >= 8 ? list : [...new Set([...list, ...AUSSAGEN_START])];
  }

  #newRound(redo) {
    if (!redo) this.round++;
    if (this.round > this.settings.rounds) { this.phase = 'end'; this.rd = null; return; }
    for (const p of this.presentPlayers) p.inGame = true; // Nachzügler steigen jetzt ein
    const av = this.presentPlayers.filter((p) => p.inGame);
    if (av.length < LIMITS.minSpieler) {
      this.#toLobby();
      this.note = 'Zu wenige Spieler im Raum, die Partie wurde angehalten.';
      return;
    }
    // Schreiber: wer am wenigsten geschrieben hat, bei Gleichstand Zufall.
    const minW = Math.min(...av.map((p) => p.written));
    const writer = pick(av.filter((p) => p.written === minW));
    writer.written++;

    const mode = this.settings.mode;
    const others = av.filter((p) => p !== writer).map((p) => p.name);
    const useFakes = this.settings.fakes || (mode === 'n' && others.length < 3);
    const fakes = useFakes ? shuffle(FIGUREN).slice(0, 3) : [];
    const target = pick(others.concat(fakes.slice(0, others.length <= 2 ? 2 : 1)));
    let names = shuffle(others.concat(fakes)).slice(0, 7);
    if (!names.includes(target)) names[0] = target;
    names = shuffle(names);

    if (this.used.size >= this.aussagen.length - 5) this.used.clear();
    const free = this.aussagen.filter((s) => !this.used.has(s));
    const statement = pick(free.length ? free : this.aussagen);
    this.used.add(statement);

    const m = mode === 's' || names.length < 3 ? 's' : mode === 'n' ? 'n' : (randomInt(2) ? 'n' : 's');
    this.rd = {
      id: newId(), writerId: writer.id, target, statement, m, names,
      answer: '', bluffs: new Map(), votes: new Map(), options: [], result: null,
    };
    this.phase = 'write';
    this.note = '';
  }

  #answer(p, text) {
    if (this.phase !== 'write' || p.id !== this.rd.writerId) throw new GameError('Gerade nicht möglich.');
    const a = cleanText(text, LIMITS.antwort);
    if (!a) throw new GameError('Schreib zuerst eine Antwort.');
    this.rd.answer = a;
    if (this.rd.m === 'n') {
      this.rd.options = this.rd.names.map((n) => ({ text: n, author: n === this.rd.target ? '*' : '' }));
      this.phase = 'vote';
    } else this.phase = 'bluff';
  }

  #isGuesser(p) { return p.inGame && this.rd && p.id !== this.rd.writerId; }

  #bluff(p, text) {
    if (this.phase !== 'bluff' || !this.#isGuesser(p)) throw new GameError('Gerade nicht möglich.');
    if (this.rd.bluffs.has(p.id)) throw new GameError('Du hast schon abgeschickt.');
    this.rd.bluffs.set(p.id, cleanText(text, LIMITS.bluff));
  }

  #vote(p, index) {
    if (this.phase !== 'vote' || !this.#isGuesser(p)) throw new GameError('Gerade nicht möglich.');
    if (this.rd.votes.has(p.id)) throw new GameError('Du hast schon getippt.');
    const i = Number(index), o = this.rd.options[i];
    if (!Number.isInteger(i) || !o) throw new GameError('Diese Antwort gibt es nicht.');
    if (o.author === p.id) throw new GameError('Den eigenen Bluff kannst du nicht wählen.');
    this.rd.votes.set(p.id, i);
  }

  #skip() {
    if (this.phase === 'write') this.#newRound(true);
    else if (this.phase === 'bluff') this.#toVote();
    else if (this.phase === 'vote') this.#toReveal();
    else throw new GameError('Gerade gibt es nichts zu überspringen.');
  }

  #toVote() {
    const rd = this.rd, real = fill(rd.statement, rd.target);
    const seen = new Set([norm(real)]), o = [{ text: real, author: '*' }];
    for (const p of this.players.values()) {
      const b = rd.bluffs.get(p.id);
      if (!b) continue;
      const t = fill(b, rd.target), k = norm(t);
      if (!k || seen.has(k)) continue;
      seen.add(k); o.push({ text: t, author: p.id });
    }
    // Köder-Aussagen vom Spiel, damit es immer mindestens 4 Möglichkeiten gibt.
    const pool = shuffle(this.aussagen.filter((s) => s !== rd.statement));
    while (o.length < 4 && pool.length) {
      const t = fill(pool.pop(), rd.target);
      if (!seen.has(norm(t))) { seen.add(norm(t)); o.push({ text: t, author: '' }); }
    }
    rd.options = shuffle(o);
    this.phase = 'vote';
  }

  #toReveal() {
    const rd = this.rd, points = new Map();
    const add = (p, x) => { if (!p) return; p.score += x; points.set(p.id, (points.get(p.id) || 0) + x); };
    let right = 0, voters = 0;
    for (const [pid, i] of rd.votes) {
      const p = this.players.get(pid), o = rd.options[i];
      if (!p || !o || o.author === pid) continue;
      voters++;
      if (o.author === '*') { right++; p.correct++; add(p, 2); }
      else if (o.author) { const b = this.players.get(o.author); if (b) { b.fooled++; add(b, 1); } }
    }
    const writer = this.players.get(rd.writerId);
    if ((voters > 1 && right > 0 && right < voters) || (voters === 1 && right === 1)) add(writer, voters > 1 ? 3 : 2);
    rd.result = { points, right, voters };
    this.phase = 'reveal';
  }

  /** Automatisch weiterschalten, wenn alle Anwesenden fertig sind; Host neu bestimmen. */
  #advance() {
    if (!this.present(this.players.get(this.hostId))) {
      const next = this.presentPlayers[0];
      if (next) this.hostId = next.id;
      else if (!this.players.has(this.hostId)) this.hostId = [...this.players.values()].find((p) => !p.left)?.id ?? null;
    }
    const rd = this.rd;
    if (!rd) return;
    const guessers = this.presentPlayers.filter((p) => this.#isGuesser(p));
    if (this.phase === 'write' && !this.present(this.players.get(rd.writerId))) this.#newRound(true);
    else if (this.phase === 'bluff' && guessers.length && guessers.every((p) => rd.bluffs.has(p.id))) this.#toVote();
    else if (this.phase === 'vote' && guessers.length && guessers.every((p) => rd.votes.has(p.id))) this.#toReveal();
  }

  touch() { this.lastActive = Date.now(); this.onChange(); }

  dispose() { for (const p of this.players.values()) clearTimeout(p.timer); }

  // ---------- Gefilterte Sicht pro Spieler ----------

  #done(p) {
    const rd = this.rd;
    if (!rd) return false;
    if (this.phase === 'write') return p.id === rd.writerId && !!rd.answer;
    if (this.phase === 'bluff') return rd.bluffs.has(p.id);
    if (this.phase === 'vote') return rd.votes.has(p.id);
    return false;
  }

  view(id) {
    const me = this.players.get(id);
    if (!me) return null;
    const rd = this.rd, inRound = !!rd && ['write', 'bluff', 'vote', 'reveal'].includes(this.phase);
    const v = {
      code: this.code, phase: this.phase, note: this.note,
      me: { id: me.id, name: me.name }, isHost: me.id === this.hostId,
      settings: { ...this.settings }, round: this.round, rounds: this.settings.rounds,
      players: [...this.players.values()].filter((p) => !p.left).map((p) => ({
        id: p.id, name: p.name, color: p.color, away: p.away, host: p.id === this.hostId,
        score: this.phase === 'lobby' ? null : p.score,
        writer: inRound && rd.writerId === p.id, done: this.#done(p),
        waiting: inRound && !p.inGame,
      })),
    };
    if (!inRound) {
      if (this.phase === 'end') v.end = this.#endView();
      return v;
    }
    const writer = this.players.get(rd.writerId);
    const role = me.id === rd.writerId ? 'w' : me.inGame ? 'g' : 'x';
    const need = this.phase === 'write' ? [writer] : this.presentPlayers.filter((p) => this.#isGuesser(p));
    v.progress = this.phase === 'reveal' ? null : { done: need.filter((p) => p && this.#done(p)).length, need: need.length };
    const r = v.r = { id: rd.id, role, mode: rd.m, writer: writer?.name ?? '?' };

    if (this.phase === 'write') {
      if (role === 'w') Object.assign(r, { statement: rd.statement, target: rd.target, answer: rd.answer || null });
    } else if (this.phase === 'bluff') {
      r.answer = rd.answer;
      if (role === 'g') Object.assign(r, { target: rd.target, myBluff: rd.bluffs.has(me.id) ? rd.bluffs.get(me.id) : null });
    } else if (this.phase === 'vote') {
      r.answer = rd.answer;
      if (role !== 'x') {
        if (rd.m === 'n') r.statement = rd.statement; // Name bleibt verborgen
        else r.target = rd.target;
        r.options = rd.options.map((o) => ({
          text: o.text, mine: o.author === me.id, real: role === 'w' && o.author === '*',
        }));
        r.myVote = rd.votes.has(me.id) ? rd.votes.get(me.id) : null;
      }
    } else if (this.phase === 'reveal') {
      const res = rd.result;
      Object.assign(r, {
        statement: rd.statement, target: rd.target, answer: rd.answer, last: this.round >= this.settings.rounds,
        options: rd.options.map((o, i) => ({
          text: o.text,
          kind: o.author === '*' ? 'real' : o.author ? 'bluff' : rd.m === 'n' ? 'name' : 'decoy',
          author: o.author && o.author !== '*' ? this.players.get(o.author)?.name ?? '?' : null,
          voters: [...rd.votes].filter(([, x]) => x === i).map(([pid]) => this.players.get(pid)?.name).filter(Boolean),
        })),
        points: [...res.points].map(([pid, x]) => [this.players.get(pid)?.name ?? '?', x]).sort((a, b) => b[1] - a[1]),
        writerPoints: res.points.get(rd.writerId) || 0, right: res.right, voters: res.voters,
      });
    }
    return v;
  }

  #endView() {
    const ps = [...this.players.values()].filter((p) => p.inGame || p.score > 0);
    const rank = ps.slice().sort((a, b) => b.score - a.score).map((p) => ({ name: p.name, score: p.score, correct: p.correct, fooled: p.fooled, spent: p.spent }));
    const best = (k) => { const t = rank.slice().sort((a, b) => b[k] - a[k])[0]; return t && t[k] > 0 ? { name: t.name, n: t[k] } : null; };
    return { rank, mindreader: best('correct'), bluffer: best('fooled'), nervensaege: best('spent') };
  }
}

export function newRoomCode(taken) {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  for (let i = 0; i < 1000; i++) {
    const c = Array.from({ length: 4 }, () => abc[randomInt(abc.length)]).join('');
    if (!taken.has(c)) return c;
  }
  throw new GameError('Gerade sind zu viele Räume offen.', 503);
}
