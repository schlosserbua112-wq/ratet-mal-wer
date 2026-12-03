import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { createKatalog, handleKatalog, pruefe, normalisiere } from '../server/katalog.js';
import { AUSSAGEN } from '../server/aussagen.js';
import { schreibeXlsx, leseXlsx } from '../server/xlsx.js';
import { setzeEin } from '../server/platzhalter.js';

const tmp = () => mkdtemp(join(tmpdir(), 'katalog-'));

test('eingebaute Aussagen haben genau einen Platzhalter NAME und keine Duplikate', () => {
  assert.ok(AUSSAGEN.length >= 150);
  for (const a of AUSSAGEN) { assert.equal(pruefe(a), null, a); assert.ok(a.includes('NAME'), a); assert.ok(!a.includes('___'), a); }
  assert.equal(new Set(AUSSAGEN).size, AUSSAGEN.length);
});

test('Platzhalter: NAME, alte Schreibweisen und Einsetzen', () => {
  assert.equal(normalisiere('Das isst ___ gern'), 'Das isst NAME gern');
  assert.equal(normalisiere('Das isst {NAME} gern'), 'Das isst NAME gern');
  assert.equal(normalisiere('Das isst [name] gern'), 'Das isst NAME gern');
  assert.equal(setzeEin('Das ist die Mutter von NAME.', 'Jonas'), 'Das ist die Mutter von Jonas.');
  assert.equal(setzeEin('NAMEs Lieblingsessen', 'Jonas'), 'Jonass Lieblingsessen');
  assert.match(pruefe('Das sind die NAMEN der Spieler'), /braucht NAME/); // NAMEN zählt nicht
  assert.equal(pruefe('Der Name von NAME ist peinlich'), null); // "Name" normal geschrieben stört nicht
});

test('pruefe lehnt ungültige Aussagen ab', () => {
  assert.match(pruefe('Ohne Platzhalter hier'), /NAME/);
  assert.match(pruefe('NAME und NAME zusammen'), /nur einmal/);
  assert.match(pruefe('NAME ok'), /kurz/);
  assert.match(pruefe('x'.repeat(150) + ' NAME'), /lang/);
});

test('erster Start füllt die Datei mit den eingebauten Aussagen', async () => {
  const datei = join(await tmp(), 'sub', 'katalog.json');
  const k = await createKatalog({ datei });
  assert.equal(k.alle().length, AUSSAGEN.length);
  const json = JSON.parse(await readFile(datei, 'utf8'));
  assert.equal(json.version, 2);
  assert.equal(json.aussagen.length, AUSSAGEN.length);
});

test('Version 1 wird übernommen: eigene Aussagen bleiben, ___ wird zu NAME', async () => {
  const dir = await tmp(), datei = join(dir, 'katalog.json');
  await writeFile(datei, JSON.stringify({ version: 1, aussagen: [{ id: 'a1', text: 'Das hortet ___ im Keller', von: 'Vale', erstellt: '2026-12-03T18:00:00.000Z' }] }));
  const k = await createKatalog({ datei });
  assert.equal(k.alle().length, AUSSAGEN.length + 1);
  const eigen = k.liste().find((a) => a.id === 'a1');
  assert.equal(eigen.text, 'Das hortet NAME im Keller');
  assert.equal(eigen.von, 'Vale');
  assert.ok((await readdir(dir)).includes('katalog.json.v1-sicherung'));
  assert.equal(JSON.parse(await readFile(datei, 'utf8')).version, 2);
});

test('hinzufügen, bearbeiten, löschen bleibt nach Neustart erhalten', async () => {
  const datei = join(await tmp(), 'katalog.json');
  const k = await createKatalog({ datei });
  const a = await k.hinzufuegen('  Das  hortet ___ im Keller ', 'Vale');
  assert.equal(a.text, 'Das hortet NAME im Keller');
  await assert.rejects(k.hinzufuegen('das hortet NAME im keller!'), /gibt es schon/);
  await assert.rejects(k.hinzufuegen(AUSSAGEN[0]), /gibt es schon/);

  const erste = k.liste()[0];
  const b = await k.bearbeiten(erste.id, 'Das kann NAME besser als alle anderen');
  assert.ok(b.geaendert);
  await assert.rejects(k.bearbeiten(erste.id, 'ohne Platzhalter'), /NAME/);
  await assert.rejects(k.bearbeiten(erste.id, 'Das hortet NAME im Keller'), /gibt es schon/);
  await assert.rejects(k.bearbeiten('gibtsnicht', 'Das hortet NAME im Schrank'), /nicht/);
  assert.equal(await k.entfernen(k.liste()[1].id), true);

  const k2 = await createKatalog({ datei });
  assert.equal(k2.alle().length, AUSSAGEN.length);
  assert.equal(k2.liste()[0].text, 'Das kann NAME besser als alle anderen');
  assert.ok(k2.alle().includes('Das hortet NAME im Keller'));
});

test('parallele Schreibzugriffe gehen nicht verloren', async () => {
  const datei = join(await tmp(), 'katalog.json');
  const k = await createKatalog({ datei });
  await Promise.all(Array.from({ length: 20 }, (_, i) => k.hinzufuegen(`Das ist Nummer ${i} von NAME`)));
  assert.equal((await createKatalog({ datei })).alle().length, AUSSAGEN.length + 20);
});

test('kaputte Datei wird gesichert statt überschrieben', async () => {
  const dir = await tmp(), datei = join(dir, 'katalog.json');
  await writeFile(datei, '{kaputt');
  const k = await createKatalog({ datei });
  assert.equal(k.alle().length, AUSSAGEN.length);
  assert.ok((await readdir(dir)).some((f) => f.startsWith('katalog.json.kaputt-')));
});

test('Excel: Export und wieder Einlesen ergibt denselben Katalog', async () => {
  const k = await createKatalog({ datei: join(await tmp(), 'katalog.json') });
  await k.hinzufuegen('Sonderzeichen & <Tags> "Zitat" für NAME', 'Vale');
  const zeilen = leseXlsx(k.exportXlsx());
  assert.deepEqual(zeilen[0].slice(0, 2), ['Aussage (NAME = Spielername)', 'Von']);
  assert.equal(zeilen.length, k.alle().length + 1);
  assert.ok(zeilen.some((z) => z[0] === 'Sonderzeichen & <Tags> "Zitat" für NAME' && z[1] === 'Vale'));
  const r = await k.importXlsx(k.exportXlsx());
  assert.deepEqual([r.neu, r.geaendert, r.entfernt], [0, 0, 0]);
});

test('Excel-Import ersetzen: ändern, löschen, neu, Fehler melden, Sicherung', async () => {
  const dir = await tmp();
  const k = await createKatalog({ datei: join(dir, 'katalog.json') });
  const [a, b] = k.liste();
  const xlsx = schreibeXlsx([
    ['Aussage', 'Von', 'ID'],
    [a.text + ' und mehr', '', a.id],                // geändert
    [b.text, 'Jonas', ''],                            // ohne ID, aber gleicher Text → behalten
    ['Ganz neu mit ___ drin', 'Vale', ''],            // neu, ___ wird NAME
    ['Kein Platzhalter', '', ''],                     // abgelehnt
    ['Ganz neu mit NAME drin', '', ''],               // doppelt
  ]);
  const r = await k.importXlsx(xlsx, 'ersetzen');
  assert.equal(r.neu, 1);
  assert.equal(r.geaendert, 2); // a: Text, b: Von
  assert.equal(r.entfernt, AUSSAGEN.length - 2);
  assert.deepEqual(r.abgelehnt.map((x) => x.zeile), [5, 6]);
  assert.deepEqual(k.alle(), [a.text + ' und mehr', b.text, 'Ganz neu mit NAME drin']);
  assert.equal(k.liste()[0].id, a.id);
  assert.ok((await readdir(dir)).some((f) => f.startsWith('katalog.json.vor-import-')));
});

test('Excel-Import ergänzen und Schutz vor leerer Tabelle', async () => {
  const k = await createKatalog({ datei: join(await tmp(), 'katalog.json') });
  const r = await k.importXlsx(schreibeXlsx([['Frage'], [AUSSAGEN[0]], ['Neu für NAME aus Excel']]), 'ergaenzen');
  assert.equal(r.neu, 1);
  assert.equal(k.alle().length, AUSSAGEN.length + 1);
  await assert.rejects(k.importXlsx(schreibeXlsx([['Aussage'], ['ungültig']]), 'ersetzen'), /keine gültige/);
  await assert.rejects(k.importXlsx(Buffer.from('kein excel')), /keine gültige Excel/);
  assert.equal(k.alle().length, AUSSAGEN.length + 1);
});

test('Excel ohne Überschrift: Spalte A wird gelesen', async () => {
  const k = await createKatalog({ datei: join(await tmp(), 'katalog.json') });
  await k.importXlsx(schreibeXlsx([['Erste Aussage über NAME'], ['Zweite Aussage über NAME']]), 'ersetzen');
  assert.deepEqual(k.alle(), ['Erste Aussage über NAME', 'Zweite Aussage über NAME']);
});

async function server(k, passwort = '') {
  const s = http.createServer(async (req, res) => {
    if (await handleKatalog(req, res, k, { passwort })) return;
    res.writeHead(404); res.end();
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${s.address().port}`, close: () => s.close() };
}

test('HTTP: alle Katalog-Routen', async () => {
  const k = await createKatalog({ datei: join(await tmp(), 'katalog.json') });
  const { url, close } = await server(k);
  const json = (method, path, body) => fetch(url + path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    let r = await fetch(`${url}/api/katalog`);
    assert.equal((await r.json()).aussagen.length, AUSSAGEN.length);

    r = await json('POST', '/api/katalog', { text: 'Das flüstert NAME dem Router zu', von: 'Jonas' });
    assert.equal(r.status, 201);
    const { aussage } = await r.json();
    assert.equal((await json('POST', '/api/katalog', { text: 'Das flüstert NAME dem Router zu' })).status, 409);
    r = await json('POST', '/api/katalog', { text: 'kein Platzhalter drin' });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /NAME/);

    r = await json('PUT', `/api/katalog/${aussage.id}`, { text: 'Das flüstert NAME dem Switch zu' });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).aussage.text, 'Das flüstert NAME dem Switch zu');
    assert.equal((await fetch(`${url}/api/katalog/${aussage.id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await fetch(`${url}/api/katalog/${aussage.id}`, { method: 'DELETE' })).status, 404);

    r = await fetch(`${url}/api/katalog/export.xlsx`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /spreadsheetml/);
    assert.match(r.headers.get('content-disposition'), /fragenkatalog-.*\.xlsx/);
    const buf = Buffer.from(await r.arrayBuffer());
    assert.equal(leseXlsx(buf).length, AUSSAGEN.length + 1);

    const neu = schreibeXlsx([['Aussage'], ['Nur noch NAME hier drin']]);
    r = await fetch(`${url}/api/katalog/import?modus=ersetzen`, { method: 'POST', body: neu });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).anzahl, 1);
    assert.deepEqual(k.alle(), ['Nur noch NAME hier drin']);
    assert.equal((await fetch(`${url}/api/anderes`)).status, 404);
  } finally { close(); }
});

test('HTTP: Passwort schützt Bearbeiten, Löschen und Import, nicht Hinzufügen', async () => {
  const k = await createKatalog({ datei: join(await tmp(), 'katalog.json') });
  const { url, close } = await server(k, 'geheim');
  const id = k.liste()[0].id;
  const put = (pw) => fetch(`${url}/api/katalog/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json', ...(pw ? { 'X-Katalog-Passwort': pw } : {}) }, body: JSON.stringify({ text: 'Neu formuliert für NAME' }) });
  try {
    assert.equal((await (await fetch(`${url}/api/katalog`)).json()).geschuetzt, true);
    assert.equal((await put()).status, 403);
    assert.equal((await put('falsch')).status, 403);
    assert.equal((await put('geheim')).status, 200);
    assert.equal((await fetch(`${url}/api/katalog/${id}`, { method: 'DELETE' })).status, 403);
    assert.equal((await fetch(`${url}/api/katalog/import`, { method: 'POST', body: schreibeXlsx([['Aussage'], ['Alles weg außer NAME']]) })).status, 403);
    const r = await fetch(`${url}/api/katalog`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Ohne Passwort für NAME' }) });
    assert.equal(r.status, 201);
  } finally { close(); }
});
