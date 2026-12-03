// HTTP-Server für "Petze": statische Dateien, JSON-API per POST
// und Server-Sent Events für Live-Updates. Keine Abhängigkeiten, Node 22.

import http from 'node:http';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Room, GameError, newRoomCode } from './game.js';
import { AUSSAGEN } from './aussagen.js';
import { createKatalog, handleKatalog } from './katalog.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = join(ROOT, 'public');
const MAX_BODY = 4096;
const MAX_ROOMS = Number(process.env.MAX_ROOMS) || 200;
const ROOM_IDLE_MS = (Number(process.env.ROOM_IDLE_MINUTES) || 120) * 60_000;
const TRUST_PROXY = process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true';

// ---------- Aussagen / Fragenkatalog ----------
// Eingebaute Aussagen stehen in aussagen.js. Eigene Aussagen der Spieler verwaltet
// der Katalog (katalog.js) und speichert sie in /data/katalog.json (KATALOG_DATEI).
// Ohne Katalog (z. B. in Tests) gelten nur die eingebauten Aussagen.

// ---------- Statische Dateien (beim Start in den Speicher geladen) ----------
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
};
function loadStatic(dir, out = new Map()) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) loadStatic(full, out);
    else if (TYPES[extname(name)]) out.set('/' + relative(PUBLIC, full).split(sep).join('/'), { body: readFileSync(full), type: TYPES[extname(name)] });
  }
  return out;
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

// ---------- Hilfsfunktionen ----------
function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return reject(new GameError('Erwarte JSON.', 415));
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new GameError('Anfrage zu groß.', 413)); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); resolve(v && typeof v === 'object' ? v : {}); }
      catch { reject(new GameError('Ungültiges JSON.')); }
    });
    req.on('error', reject);
  });
}

const bearer = (req) => (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
const clientIp = (req) => (TRUST_PROXY && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '?';

// Einfaches Limit für neue Räume / Beitritte pro IP (Schutz vor Spam).
const hits = new Map();
function rateLimit(req, max = 30, windowMs = 60_000) {
  const ip = clientIp(req), now = Date.now();
  const h = hits.get(ip) || { n: 0, t: now };
  if (now - h.t > windowMs) { h.n = 0; h.t = now; }
  h.n++; hits.set(ip, h);
  if (h.n > max) throw new GameError('Zu viele Anfragen, warte kurz.', 429);
}

// ---------- Räume und Live-Verbindungen ----------
export function createApp({ graceMs = 15000, katalog = null } = {}) {
  const getAussagen = katalog ? () => katalog.alle() : () => AUSSAGEN;
  const files = loadStatic(PUBLIC);
  const rooms = new Map(); // code -> { room, streams: Set<{res, playerId}> , pending }

  function broadcast(entry) {
    if (entry.pending) return;
    entry.pending = true;
    queueMicrotask(() => {
      entry.pending = false;
      for (const s of entry.streams) {
        const v = entry.room.view(s.playerId);
        if (!v) { s.res.write('event: gone\ndata: {}\n\n'); s.res.end(); continue; }
        s.res.write(`data: ${JSON.stringify(v)}\n\n`);
      }
    });
  }

  function createRoom() {
    if (rooms.size >= MAX_ROOMS) throw new GameError('Gerade sind zu viele Räume offen.', 503);
    const code = newRoomCode(new Set(rooms.keys()));
    const entry = { streams: new Set(), pending: false };
    entry.room = new Room({
      code, getAussagen, graceMs, onChange: () => broadcast(entry),
      // Nerv-Effekte gehen als eigenes Event an alle im Raum; der Client entscheidet, ob er gemeint ist.
      onNerv: (ev) => { const d = `event: nerv\ndata: ${JSON.stringify(ev)}\n\n`; for (const s of entry.streams) s.res.write(d); },
    });
    rooms.set(code, entry);
    return entry;
  }

  function getRoom(code) {
    const e = rooms.get(String(code || '').toUpperCase());
    if (!e) throw new GameError('Diesen Raum gibt es nicht (mehr). Prüfe den Code.', 404);
    return e;
  }

  function auth(entry, token) {
    const p = entry.room.byToken(token);
    if (!p) throw new GameError('Du bist in diesem Raum nicht (mehr) angemeldet.', 401);
    return p;
  }

  // Aufräumen: leere, lange inaktive Räume löschen; Keepalive für SSE.
  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [code, e] of rooms) {
      if (!e.streams.size && !e.room.hasConnections && now - e.room.lastActive > ROOM_IDLE_MS) { e.room.dispose(); rooms.delete(code); }
    }
    for (const [ip, h] of hits) if (now - h.t > 120_000) hits.delete(ip);
  }, 60_000);
  const pinger = setInterval(() => {
    for (const e of rooms.values()) for (const s of e.streams) s.res.write(': ping\n\n');
  }, 20_000);
  sweeper.unref(); pinger.unref();

  function openStream(req, res, entry, p) {
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no', // nginx: nicht puffern
    });
    res.write('retry: 2000\n\n');
    const s = { res, playerId: p.id };
    entry.streams.add(s);
    entry.room.connect(p);
    res.write(`data: ${JSON.stringify(entry.room.view(p.id))}\n\n`);
    req.on('close', () => {
      entry.streams.delete(s);
      if (entry.room.players.get(p.id) === p) entry.room.disconnect(p);
    });
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const path = url.pathname;

    // Fragenkatalog: /api/katalog …
    if (path === '/api/katalog' || path.startsWith('/api/katalog/')) {
      if (!katalog) return sendJson(res, 503, { error: 'Der Fragenkatalog ist nicht aktiv.' });
      return void (await handleKatalog(req, res, katalog, { ip: clientIp(req), headers: SECURITY_HEADERS }));
    }

    if (path === '/healthz') return sendJson(res, 200, { ok: true, rooms: rooms.size });

    if (path.startsWith('/api/')) {
      try {
        // POST /api/rooms  {name}  -> neuen Raum eröffnen
        if (path === '/api/rooms' && req.method === 'POST') {
          rateLimit(req);
          const { name } = await readJson(req);
          const entry = createRoom();
          let p;
          try { p = entry.room.addPlayer(name); } catch (e) { entry.room.dispose(); rooms.delete(entry.room.code); throw e; }
          return sendJson(res, 201, { code: entry.room.code, token: p.token, id: p.id, name: p.name });
        }
        const m = path.match(/^\/api\/rooms\/([A-Za-z]{4})\/(join|resume|events|action)$/);
        if (!m) throw new GameError('Nicht gefunden.', 404);
        const entry = getRoom(m[1]);
        const what = m[2];

        if (what === 'events' && req.method === 'GET') {
          const p = auth(entry, url.searchParams.get('token'));
          return openStream(req, res, entry, p);
        }
        if (req.method !== 'POST') throw new GameError('Methode nicht erlaubt.', 405);
        if (what === 'join') {
          rateLimit(req);
          const { name } = await readJson(req);
          const p = entry.room.addPlayer(name);
          return sendJson(res, 201, { code: entry.room.code, token: p.token, id: p.id, name: p.name });
        }
        const p = auth(entry, bearer(req));
        if (what === 'resume') return sendJson(res, 200, { code: entry.room.code, id: p.id, name: p.name });
        // what === 'action'
        const body = await readJson(req);
        entry.room.action(p, body);
        return sendJson(res, 200, { ok: true });
      } catch (e) {
        if (e instanceof GameError) return sendJson(res, e.status, { error: e.message });
        console.error(e);
        return sendJson(res, 500, { error: 'Interner Fehler.' });
      }
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Methode nicht erlaubt.' });
    const f = files.get(path === '/' ? '/index.html' : path === '/katalog' ? '/katalog.html' : path);
    if (!f) return sendJson(res, 404, { error: 'Nicht gefunden.' });
    res.writeHead(200, {
      ...SECURITY_HEADERS, 'Content-Type': f.type, 'Content-Length': f.body.length,
      'Cache-Control': f.type.startsWith('text/html') ? 'no-cache' : 'public, max-age=300',
    });
    res.end(req.method === 'HEAD' ? undefined : f.body);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => { console.error(e); if (!res.headersSent) sendJson(res, 500, { error: 'Interner Fehler.' }); else res.end(); });
  });
  server.on('close', () => {
    clearInterval(sweeper); clearInterval(pinger);
    for (const e of rooms.values()) { e.room.dispose(); for (const s of e.streams) s.res.end(); }
  });
  server.closeStreams = () => { for (const e of rooms.values()) for (const s of e.streams) s.res.end(); };
  server.rooms = rooms;
  return server;
}

// Direkt gestartet: auf PORT lauschen.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '0.0.0.0';
  const katalog = await createKatalog();
  console.log(`Fragenkatalog: ${katalog.alle().length} Aussagen (${katalog.datei})${process.env.KATALOG_PASSWORT ? ', Bearbeiten mit Passwort' : ''}`);
  const server = createApp({ katalog });
  server.listen(port, host, () => console.log(`Petze läuft auf http://${host}:${port}`));
  const stop = () => { console.log('Fahre herunter …'); server.closeStreams(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
