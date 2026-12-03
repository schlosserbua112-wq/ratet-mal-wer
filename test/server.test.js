import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/index.js';

async function start() {
  const server = createApp({ graceMs: 60_000 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base, stop: () => new Promise((r) => { server.closeStreams(); server.close(r); }) };
}

const post = async (base, path, body, token) => {
  const res = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
};

// Liest Server-Sent Events und gibt jeweils den neuesten Zustand zurück.
function stream(base, code, token) {
  const ctrl = new AbortController();
  const s = { last: null, nerv: [], waiters: [], close: () => ctrl.abort() };
  fetch(`${base}/api/rooms/${code}/events?token=${token}`, { signal: ctrl.signal }).then(async (res) => {
    s.status = res.status;
    const dec = new TextDecoder(); let buf = '';
    try {
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const ev = buf.slice(0, i); buf = buf.slice(i + 2);
          const data = ev.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
          if (!data) continue;
          if (ev.split('\n').includes('event: nerv')) { s.nerv.push(JSON.parse(data)); continue; }
          s.last = JSON.parse(data);
          s.waiters = s.waiters.filter((w) => !w(s.last));
        }
      }
    } catch {}
  });
  s.until = (fn) => new Promise((resolve, reject) => {
    if (s.last && fn(s.last)) return resolve(s.last);
    const t = setTimeout(() => reject(new Error('Timeout')), 3000);
    s.waiters.push((v) => (fn(v) ? (clearTimeout(t), resolve(v), true) : false));
  });
  return s;
}

test('HTTP: statische Seite und Sicherheits-Header', async () => {
  const { base, stop } = await start();
  const res = await fetch(base + '/');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  assert.match(await res.text(), /Petze/);
  assert.equal((await fetch(base + '/../package.json')).status, 404);
  assert.equal((await fetch(base + '/healthz')).status, 200);
  await stop();
});

test('HTTP: Fehlerfälle', async () => {
  const { base, stop } = await start();
  assert.equal((await post(base, '/api/rooms/ZZZZ/join', { name: 'x' })).status, 404);
  assert.equal((await post(base, '/api/rooms', { name: '' })).status, 400);
  const { data } = await post(base, '/api/rooms', { name: 'Anna' });
  assert.equal((await post(base, `/api/rooms/${data.code}/join`, { name: 'anna' })).status, 409);
  assert.equal((await post(base, `/api/rooms/${data.code}/action`, { type: 'start' }, 'falsch')).status, 401);
  assert.equal((await post(base, `/api/rooms/${data.code}/resume`, {}, data.token)).status, 200);
  const big = await fetch(`${base}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x'.repeat(10000) }) }).catch(() => ({ status: 413 }));
  assert.equal(big.status, 413);
  await stop();
});

test('HTTP + SSE: ganze Runde mit drei Spielern und Reconnect', async () => {
  const { server, base, stop } = await start();
  const a = (await post(base, '/api/rooms', { name: 'Anna' })).data;
  const code = a.code.toLowerCase(); // Code ist unabhängig von Groß-/Kleinschreibung
  const b = (await post(base, `/api/rooms/${code}/join`, { name: 'Ben' })).data;
  const c = (await post(base, `/api/rooms/${code}/join`, { name: 'Cem' })).data;
  const S = { [a.id]: stream(base, a.code, a.token), [b.id]: stream(base, a.code, b.token), [c.id]: stream(base, a.code, c.token) };
  const tok = { [a.id]: a.token, [b.id]: b.token, [c.id]: c.token };
  await S[a.id].until((v) => v.players.length === 3);

  assert.equal((await post(base, `/api/rooms/${a.code}/action`, { type: 'start' }, b.token)).status, 403);
  await post(base, `/api/rooms/${a.code}/action`, { type: 'settings', mode: 's', rounds: 4 }, a.token);
  await post(base, `/api/rooms/${a.code}/action`, { type: 'start' }, a.token);
  const v = await S[a.id].until((x) => x.phase === 'write');
  const wid = v.players.find((p) => p.writer).id;
  const gids = Object.keys(S).filter((id) => id !== wid);
  const wv = await S[wid].until((x) => x.phase === 'write');
  assert.ok(wv.r.statement.includes('NAME'));
  const gv = await S[gids[0]].until((x) => x.phase === 'write');
  assert.equal(gv.r.statement, undefined);

  // Reconnect: Stream eines Raters schließen und neu öffnen
  S[gids[1]].close();
  S[gids[1]] = stream(base, a.code, tok[gids[1]]);
  await S[gids[1]].until((x) => x.phase === 'write');

  // Nerven: ohne Punkte 402, mit Punkten kommt das Event bei allen an
  let nr = await post(base, `/api/rooms/${a.code}/action`, { type: 'nerv', kind: 'troete' }, tok[gids[0]]);
  assert.equal(nr.status, 402);
  server.rooms.get(a.code).room.players.get(gids[0]).score = 2;
  nr = await post(base, `/api/rooms/${a.code}/action`, { type: 'nerv', kind: 'troete' }, tok[gids[0]]);
  assert.equal(nr.status, 200);
  await S[gids[0]].until((x) => x.players.find((p) => p.id === gids[0]).score === 1);
  for (let i = 0; i < 50 && !S[wid].nerv.length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(S[wid].nerv[0].kind, 'troete');

  await post(base, `/api/rooms/${a.code}/action`, { type: 'answer', text: 'Im Dunkeln den Kühlschrank finden' }, tok[wid]);
  await S[gids[0]].until((x) => x.phase === 'bluff');
  await post(base, `/api/rooms/${a.code}/action`, { type: 'bluff', text: 'Das macht ___ jeden Morgen' }, tok[gids[0]]);
  await post(base, `/api/rooms/${a.code}/action`, { type: 'pass' }, tok[gids[1]]);
  const vv = await S[gids[1]].until((x) => x.phase === 'vote');
  assert.ok(vv.r.options.length >= 4);
  for (const g of gids) {
    const own = (await S[g].until((x) => x.phase === 'vote')).r.options.findIndex((o) => !o.mine);
    assert.equal((await post(base, `/api/rooms/${a.code}/action`, { type: 'vote', index: own }, tok[g])).status, 200);
  }
  const rv = await S[wid].until((x) => x.phase === 'reveal');
  assert.equal(rv.r.options.filter((o) => o.kind === 'real').length, 1);
  assert.equal(rv.r.options.filter((o) => o.kind === 'bluff').length, 1);

  for (const s of Object.values(S)) s.close();
  await stop();
});

test('HTTP: Fragenkatalog über createApp', async () => {
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createKatalog } = await import('../server/katalog.js');
  const katalog = await createKatalog({ datei: join(await mkdtemp(join(tmpdir(), 'rmw-')), 'katalog.json') });
  const server = createApp({ graceMs: 60_000, katalog });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const g = await fetch(base + '/api/katalog');
    assert.equal(g.status, 200);
    assert.match(g.headers.get('content-security-policy'), /default-src/);
    let r = await post(base, '/api/katalog', { text: 'Das sammelt NAME in Gläsern', von: 'Vale' });
    assert.equal(r.status, 201);
    assert.ok(katalog.alle().includes('Das sammelt NAME in Gläsern'));
    assert.equal((await fetch(base + '/api/katalog/export.xlsx')).status, 200);
    assert.equal((await fetch(base + '/katalog')).status, 200);
    r = await post(base, '/api/katalog', { text: 'ohne Platzhalter' });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /NAME/);
  } finally {
    await new Promise((r) => { server.closeStreams(); server.close(r); });
  }
});

test('HTTP: ohne Katalog meldet /api/katalog 503', async () => {
  const { base, stop } = await start();
  assert.equal((await fetch(base + '/api/katalog')).status, 503);
  await stop();
});
