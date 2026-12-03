import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room, GameError } from '../server/game.js';

function setup(names = ['Anna', 'Ben', 'Cem'], settings = {}) {
  const room = new Room({ code: 'TEST', graceMs: 60_000 });
  const ps = names.map((n) => room.addPlayer(n));
  ps.forEach((p) => room.connect(p));
  room.action(ps[0], { type: 'settings', ...settings });
  return { room, ps, by: (id) => ps.find((p) => p.id === id) };
}
const cleanup = (room) => room.dispose();

test('Namen: doppelt, leer, voll, Fantasiefigur', () => {
  const room = new Room({ code: 'TEST' });
  room.addPlayer('Anna');
  assert.throws(() => room.addPlayer('anna'), GameError);
  assert.throws(() => room.addPlayer('   '), GameError);
  assert.throws(() => room.addPlayer('Oma Gerda'), GameError);
  for (let i = 2; i <= 8; i++) room.addPlayer('P' + i);
  assert.throws(() => room.addPlayer('Neun'), /voll/);
  cleanup(room);
});

test('Nur der Host darf starten, mindestens 2 Spieler', () => {
  const { room, ps } = setup(['Anna']);
  assert.throws(() => room.action(ps[0], { type: 'start' }), /mindestens 2/);
  const b = room.addPlayer('Ben'); room.connect(b);
  assert.throws(() => room.action(b, { type: 'start' }), /Host/);
  room.action(ps[0], { type: 'start' });
  assert.equal(room.phase, 'write');
  cleanup(room);
});

test('Modus "Aussage raten": Bluffs, Abstimmung, Punkte, gefilterte Sicht', () => {
  const { room, ps, by } = setup(['Anna', 'Ben', 'Cem'], { mode: 's', fakes: false });
  room.action(ps[0], { type: 'start' });
  const rd = room.rd, w = by(rd.writerId), g = ps.filter((p) => p !== w);
  // Rater sehen in der Schreibphase weder Aussage noch Ziel
  const gv = room.view(g[0].id);
  assert.equal(gv.r.statement, undefined); assert.equal(gv.r.target, undefined);
  assert.equal(room.view(w.id).r.statement, rd.statement);
  room.action(w, { type: 'answer', text: 'Im Dunkeln den Kühlschrank finden' });
  assert.equal(room.phase, 'bluff');
  assert.equal(room.view(g[0].id).r.statement, undefined);
  room.action(g[0], { type: 'bluff', text: 'Darin ist ___ ganz schlecht' });
  room.action(g[1], { type: 'pass' });
  assert.equal(room.phase, 'vote');
  assert.ok(rd.options.length >= 4, 'immer mindestens 4 Möglichkeiten');
  const v0 = room.view(g[0].id), v1 = room.view(g[1].id);
  assert.equal(v0.r.statement, undefined, 'echte Aussage wird nicht verraten');
  assert.ok(v0.r.options.every((o) => o.real === false));
  assert.equal(v0.r.options.filter((o) => o.mine).length, 1);
  assert.equal(room.view(w.id).r.options.filter((o) => o.real).length, 1);
  const real = rd.options.findIndex((o) => o.author === '*');
  const bluff = rd.options.findIndex((o) => o.author === g[0].id);
  assert.throws(() => room.action(g[0], { type: 'vote', index: bluff }), /eigenen Bluff/);
  room.action(g[0], { type: 'vote', index: real });
  room.action(g[1], { type: 'vote', index: bluff });
  assert.equal(room.phase, 'reveal');
  // g0: +2 richtig, +1 weil g1 auf den Bluff reinfiel; Schreiber +3 (manche, nicht alle)
  assert.equal(g[0].score, 3); assert.equal(g[1].score, 0); assert.equal(w.score, 3);
  assert.equal(v1.r.myVote, null);
  const rv = room.view(g[1].id).r;
  assert.equal(rv.options.find((o) => o.kind === 'bluff').author, g[0].name);
  cleanup(room);
});

test('Modus "Person raten": Name bleibt verborgen, Optionen sind Namen', () => {
  const { room, ps, by } = setup(['Anna', 'Ben', 'Cem', 'Dora'], { mode: 'n', fakes: true });
  room.action(ps[0], { type: 'start' });
  const rd = room.rd, w = by(rd.writerId), g = ps.filter((p) => p !== w);
  assert.equal(rd.m, 'n');
  room.action(w, { type: 'answer', text: 'Pizza Hawaii' });
  assert.equal(room.phase, 'vote');
  const v = room.view(g[0].id);
  assert.equal(v.r.target, undefined);
  assert.equal(v.r.statement, rd.statement);
  assert.ok(!JSON.stringify(v).includes('"real":true'));
  assert.ok(!v.r.options.some((o) => o.text === w.name), 'Schreiber steht nicht zur Wahl');
  const real = rd.options.findIndex((o) => o.author === '*');
  room.action(g[0], { type: 'vote', index: real });
  room.action(g[1], { type: 'vote', index: real });
  room.action(g[2], { type: 'vote', index: real });
  assert.equal(room.phase, 'reveal');
  assert.equal(w.score, 0, 'alle richtig = zu offensichtlich');
  assert.equal(g[0].score, 2);
  cleanup(room);
});

test('Zu zweit im Modus "Person raten" kommen Fantasiefiguren dazu', () => {
  const { room, ps } = setup(['Anna', 'Ben'], { mode: 'n', fakes: false });
  room.action(ps[0], { type: 'start' });
  assert.equal(room.rd.m, 'n');
  assert.ok(room.rd.names.length >= 3);
  cleanup(room);
});

test('Zu zweit mit Bluffs: genug Köder-Aussagen, Schreiber +2 bei einem richtigen Rater', () => {
  const { room, ps, by } = setup(['Anna', 'Ben'], { mode: 's', fakes: false });
  room.action(ps[0], { type: 'start' });
  const w = by(room.rd.writerId), g = ps.find((p) => p !== w);
  room.action(w, { type: 'answer', text: 'x' });
  room.action(g, { type: 'pass' });
  assert.ok(room.rd.options.length >= 4);
  room.action(g, { type: 'vote', index: room.rd.options.findIndex((o) => o.author === '*') });
  assert.equal(w.score, 2); assert.equal(g.score, 2);
  cleanup(room);
});

test('Schreiber reihum, Endergebnis mit Titeln, neue Partie', () => {
  const { room, ps, by } = setup(['Anna', 'Ben', 'Cem'], { mode: 's', rounds: 6 });
  room.action(ps[0], { type: 'start' });
  for (let r = 0; r < 6; r++) {
    const w = by(room.rd.writerId);
    room.action(w, { type: 'answer', text: 'Antwort ' + r });
    for (const p of ps) if (p !== w) room.action(p, { type: 'pass' });
    for (const p of ps) if (p !== w) room.action(p, { type: 'vote', index: room.rd.options.findIndex((o) => o.author === '*') });
    room.action(ps[0].id === room.hostId ? ps[0] : by(room.hostId), { type: 'next' });
  }
  assert.equal(room.phase, 'end');
  assert.deepEqual(ps.map((p) => p.written), [2, 2, 2]);
  const end = room.view(ps[1].id).end;
  assert.equal(end.rank.length, 3);
  assert.ok(end.mindreader);
  room.action(ps[0], { type: 'again' });
  assert.equal(room.phase, 'lobby');
  cleanup(room);
});

test('Schreiber verschwindet: Runde wird neu ausgelost; Host wandert weiter', () => {
  const { room, ps, by } = setup(['Anna', 'Ben', 'Cem'], { mode: 's' });
  room.action(ps[0], { type: 'start' });
  const w = by(room.rd.writerId), id = room.rd.id;
  room.setAway(w.id);
  assert.equal(room.phase, 'write');
  assert.notEqual(room.rd.id, id);
  assert.notEqual(room.rd.writerId, w.id);
  room.setAway(ps[0].id === w.id ? ps[1].id : ps[0].id);
  // nur noch einer da -> Host ist der Verbliebene
  assert.ok(room.present(room.players.get(room.hostId)));
  cleanup(room);
});

test('Nicht warten: Host überspringt fehlende Bluffs und Stimmen', () => {
  const { room, ps, by } = setup(['Anna', 'Ben', 'Cem'], { mode: 's' });
  room.action(ps[0], { type: 'start' });
  const w = by(room.rd.writerId), host = by(room.hostId);
  room.action(w, { type: 'answer', text: 'abc' });
  room.action(host, { type: 'skip' });
  assert.equal(room.phase, 'vote');
  room.action(host, { type: 'skip' });
  assert.equal(room.phase, 'reveal');
  cleanup(room);
});

test('Nachzügler steigt erst in der nächsten Runde ein', () => {
  const { room, ps, by } = setup(['Anna', 'Ben'], { mode: 's' });
  room.action(ps[0], { type: 'start' });
  const c = room.addPlayer('Cem'); room.connect(c);
  assert.equal(room.view(c.id).r.role, 'x');
  const w = by(room.rd.writerId), g = ps.find((p) => p !== w);
  room.action(w, { type: 'answer', text: 'abc' });
  room.action(g, { type: 'pass' });
  assert.equal(room.phase, 'vote', 'Zuschauer blockiert nicht');
  room.action(g, { type: 'vote', index: 0 });
  room.action(by(room.hostId), { type: 'next' });
  assert.ok(c.inGame);
  cleanup(room);
});

test('Eigene Aussagenquelle wird beim Start genutzt', () => {
  const own = Array.from({ length: 10 }, (_, i) => `Eigene Aussage ${i} über ___`);
  const room = new Room({ code: 'TEST', getAussagen: () => own });
  const a = room.addPlayer('Anna'), b = room.addPlayer('Ben');
  room.connect(a); room.connect(b);
  room.action(a, { type: 'start' });
  assert.ok(own.includes(room.rd.statement));
  cleanup(room);
});

test('Schreiber nerven: nur Rater in der Schreibphase, kostet Punkte, Pause, Einstellung', async () => {
  const evs = [];
  const room = new Room({ code: 'TEST', graceMs: 60_000, onNerv: (e) => evs.push(e) });
  const ps = ['Anna', 'Ben', 'Cem'].map((n) => room.addPlayer(n));
  ps.forEach((p) => room.connect(p));
  assert.throws(() => room.action(ps[1], { type: 'nerv', kind: 'troete' }), /nicht möglich/, 'nicht in der Lobby');
  room.action(ps[0], { type: 'start' });
  const w = ps.find((p) => p.id === room.rd.writerId), [g, h] = ps.filter((p) => p !== w);
  assert.throws(() => room.action(w, { type: 'nerv', kind: 'troete' }), /nicht möglich/, 'Schreiber nervt sich nicht selbst');
  assert.throws(() => room.action(g, { type: 'nerv', kind: 'troete' }), /fehlen dir Punkte/, 'ohne Punkte geht nichts');
  g.score = 5; h.score = 1;
  assert.throws(() => room.action(g, { type: 'nerv', kind: 'gibtsnicht' }), /gibt es nicht/);
  assert.throws(() => room.action(g, { type: 'nerv', kind: 'constructor' }), /gibt es nicht/);
  room.action(g, { type: 'nerv', kind: 'flacker' });
  assert.equal(g.score, 2); assert.equal(g.spent, 3);
  assert.deepEqual(evs.map((e) => [e.kind, e.from, e.round, e.preis]), [['flacker', g.name, room.rd.id, 3]]);
  assert.throws(() => room.action(g, { type: 'nerv', kind: 'troete' }), (e) => e.status === 429, 'Pause pro Spieler');
  assert.throws(() => room.action(h, { type: 'nerv', kind: 'spiegel' }), /fehlen/);
  await new Promise((r) => setTimeout(r, 300));
  room.action(h, { type: 'nerv', kind: 'troete' });
  assert.equal(h.score, 0);
  assert.equal(evs.length, 2);
  // Host stellt in der nächsten Lobby auf "ohne Flackern" und "aus"
  room.action(ps[0], { type: 'skip' });
  room.phase = 'lobby'; room.rd = null;
  room.action(room.players.get(room.hostId), { type: 'settings', nerv: 'sanft' });
  assert.throws(() => room.action(room.players.get(room.hostId), { type: 'settings', nerv: 'x' }), /Nerv-Einstellung/);
  room.action(room.players.get(room.hostId), { type: 'start' });
  const g2 = ps.find((p) => p.id !== room.rd.writerId);
  g2.score = 9; g2.nervAt = 0; room.nervAt = 0;
  assert.throws(() => room.action(g2, { type: 'nerv', kind: 'flacker' }), /Flackern ist .* aus/);
  room.action(g2, { type: 'nerv', kind: 'beben' });
  assert.equal(g2.score, 7);
  room.phase = 'lobby'; room.rd = null;
  room.action(room.players.get(room.hostId), { type: 'settings', nerv: 'aus' });
  room.action(room.players.get(room.hostId), { type: 'start' });
  const g3 = ps.find((p) => p.id !== room.rd.writerId); g3.score = 9; g3.nervAt = 0;
  assert.throws(() => room.action(g3, { type: 'nerv', kind: 'troete' }), /ausgeschaltet/);
  cleanup(room);
});
