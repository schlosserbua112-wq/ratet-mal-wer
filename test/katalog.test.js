import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { createKatalog, handleKatalog, pruefe } from '../server/katalog.js';
import { AUSSAGEN } from '../server/aussagen.js';

const tmp = () => mkdtemp(join(tmpdir(), 'katalog-'));

test('eingebaute Aussagen haben genau einen Platzhalter und keine Duplikate', () => {
  assert.ok(AUSSAGEN.length >= 100);
  for (const a of AUSSAGEN) assert.equal(pruefe(a), null, a);
  assert.equal(new Set(AUSSAGEN).size, AUSSAGEN.length);
});

test('pruefe lehnt ungültige Aussagen ab', () => {
  assert.match(pruefe('Ohne Platzhalter hier'), /Platzhalter/);
  assert.match(pruefe('___ und ___ zusammen'), /nur einmal/);
  assert.match(pruefe('___ ok'), /kurz/);
  assert.match(pruefe('x'.repeat(150) + ' ___'), /lang/);
  assert.equal(pruefe('Das isst ____ zum Frühstück'), null); // vier Unterstriche zählen auch
});

test('hinzufügen speichert dauerhaft und lädt wieder', async () => {
  const datei = join(await tmp(), 'sub', 'katalog.json');
  const k = await createKatalog({ datei });
  const vorher = k.alle().length;
  const a = await k.hinzufuegen('  Das  hortet ___ im Keller ', 'Vale');
  assert.equal(a.text, 'Das hortet ___ im Keller');
  assert.equal(k.alle().length, vorher + 1);
  const json = JSON.parse(await readFile(datei, 'utf8'));
  assert.equal(json.version, 1);
  assert.equal(json.aussagen[0].von, 'Vale');

  const k2 = await createKatalog({ datei });
  assert.deepEqual(k2.eigene().map((x) => x.text), ['Das hortet ___ im Keller']);
  await assert.rejects(k2.hinzufuegen('das hortet ___ im keller!'), /gibt es schon/);
  await assert.rejects(k2.hinzufuegen(AUSSAGEN[0]), /gibt es schon/);
  assert.equal(await k2.entfernen(a.id), true);
  assert.equal((await createKatalog({ datei })).eigene().length, 0);
});

test('parallele Schreibzugriffe gehen nicht verloren', async () => {
  const datei = join(await tmp(), 'katalog.json');
  const k = await createKatalog({ datei });
  await Promise.all(Array.from({ length: 20 }, (_, i) => k.hinzufuegen(`Das ist Nummer ${i} von ___`)));
  assert.equal((await createKatalog({ datei })).eigene().length, 20);
});

test('kaputte Datei wird gesichert statt überschrieben', async () => {
  const datei = join(await tmp(), 'katalog.json');
  await writeFile(datei, '{kaputt');
  const k = await createKatalog({ datei });
  assert.equal(k.eigene().length, 0);
});

test('HTTP: GET und POST /api/katalog', async () => {
  const k = await createKatalog({ datei: join(await tmp(), 'katalog.json') });
  const server = http.createServer(async (req, res) => {
    if (await handleKatalog(req, res, k)) return;
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    let r = await fetch(`${url}/api/katalog`);
    assert.equal(r.status, 200);
    assert.equal((await r.json()).eingebaut, AUSSAGEN.length);

    const post = (body) => fetch(`${url}/api/katalog`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    r = await post({ text: 'Das flüstert ___ dem Router zu', von: 'Jonas' });
    assert.equal(r.status, 201);
    assert.equal((await r.json()).anzahl, AUSSAGEN.length + 1);
    r = await post({ text: 'Das flüstert ___ dem Router zu' });
    assert.equal(r.status, 409);
    r = await post({ text: 'kein Platzhalter drin' });
    assert.equal(r.status, 400);
    assert.match((await r.json()).fehler, /Platzhalter/);
    r = await fetch(`${url}/api/anderes`);
    assert.equal(r.status, 404);
  } finally {
    server.close();
  }
});
