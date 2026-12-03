// Fragenkatalog: eingebaute Aussagen plus eigene Aussagen der Spieler,
// dauerhaft gespeichert in einer JSON-Datei (Standard: /data/katalog.json).
//
// Dateiformat:
//   { "version": 1, "aussagen": [ { "id", "text", "von", "erstellt" } ] }

import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AUSSAGEN, PLATZHALTER } from './aussagen.js';

export const MIN_LAENGE = 10;
export const MAX_LAENGE = 140;
export const MAX_EIGENE = 2000;
const MAX_NAME = 24;

/** Text vereinheitlichen: Leerzeichen zusammenfassen, Platzhalter-Varianten auf ___ bringen. */
export function normalisiere(text) {
  return String(text ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/_{2,}/g, PLATZHALTER) // __ oder _____ → ___
    .replace(/\s+/g, ' ')
    .trim();
}

/** Für den Duplikat-Vergleich: Groß/Klein, Satzzeichen am Ende und Leerzeichen ignorieren. */
function vergleichsform(text) {
  return normalisiere(text).toLowerCase().replace(/[.!?…\s]+$/u, '').replace(/\s+/g, ' ');
}

/** Prüft eine Aussage. Gibt eine deutsche Fehlermeldung zurück oder null, wenn alles passt. */
export function pruefe(text) {
  const t = normalisiere(text);
  if (!t) return 'Bitte gib eine Aussage ein.';
  const anzahl = t.split(PLATZHALTER).length - 1;
  if (anzahl === 0) return `Die Aussage braucht den Platzhalter ${PLATZHALTER} für den Namen.`;
  if (anzahl > 1) return `Bitte nur einmal ${PLATZHALTER} verwenden.`;
  if (t.length < MIN_LAENGE) return `Die Aussage ist zu kurz (mindestens ${MIN_LAENGE} Zeichen).`;
  if (t.length > MAX_LAENGE) return `Die Aussage ist zu lang (höchstens ${MAX_LAENGE} Zeichen).`;
  if (t.replace(PLATZHALTER, '').replace(/[^\p{L}]/gu, '').length < 3) return 'Da fehlt noch etwas Text um den Platzhalter.';
  return null;
}

export class KatalogFehler extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/**
 * Erzeugt den Katalog. Die Datei wird beim Start einmal gelesen und danach im Speicher gehalten.
 * Schreibzugriffe laufen nacheinander und atomar (tmp-Datei + rename).
 */
export async function createKatalog({ datei = process.env.KATALOG_DATEI || '/data/katalog.json', eingebaut = AUSSAGEN } = {}) {
  let eigene = [];
  try {
    const roh = JSON.parse(await readFile(datei, 'utf8'));
    const liste = Array.isArray(roh) ? roh : roh?.aussagen;
    if (Array.isArray(liste)) {
      eigene = liste
        .map((a) => (typeof a === 'string' ? { text: a } : a))
        .filter((a) => a && typeof a.text === 'string' && !pruefe(a.text))
        .map((a) => ({
          id: String(a.id || randomUUID()),
          text: normalisiere(a.text),
          von: String(a.von || '').slice(0, MAX_NAME),
          erstellt: a.erstellt || new Date().toISOString(),
        }));
    }
  } catch (err) {
    if (err.code !== 'ENOENT') {
      // Kaputte Datei nicht überschreiben, sondern sichern und leer weitermachen.
      console.error(`[katalog] ${datei} konnte nicht gelesen werden:`, err.message);
      try { await rename(datei, `${datei}.kaputt-${Date.now()}`); } catch {}
    }
  }

  let schreibKette = Promise.resolve();
  function speichern() {
    const inhalt = JSON.stringify({ version: 1, aussagen: eigene }, null, 2) + '\n';
    const tmp = `${datei}.${process.pid}.tmp`;
    schreibKette = schreibKette
      .catch(() => {})
      .then(async () => {
        await mkdir(dirname(datei), { recursive: true });
        await writeFile(tmp, inhalt, 'utf8');
        await rename(tmp, datei);
      });
    return schreibKette;
  }

  const bekannt = () => new Set([...eingebaut, ...eigene.map((a) => a.text)].map(vergleichsform));

  return {
    datei,
    /** Alle spielbaren Aussagen als Strings (eingebaut + eigene). */
    alle: () => [...eingebaut, ...eigene.map((a) => a.text)],
    eingebaut: () => [...eingebaut],
    eigene: () => eigene.map((a) => ({ ...a })),
    async hinzufuegen(text, von = '') {
      const fehler = pruefe(text);
      if (fehler) throw new KatalogFehler(fehler);
      const t = normalisiere(text);
      if (bekannt().has(vergleichsform(t))) throw new KatalogFehler('Diese Aussage gibt es schon.', 409);
      if (eigene.length >= MAX_EIGENE) throw new KatalogFehler('Der Katalog ist voll.', 507);
      const eintrag = { id: randomUUID(), text: t, von: normalisiere(von).slice(0, MAX_NAME), erstellt: new Date().toISOString() };
      eigene.push(eintrag);
      try {
        await speichern();
      } catch (err) {
        eigene = eigene.filter((a) => a !== eintrag);
        console.error('[katalog] Speichern fehlgeschlagen:', err.message);
        throw new KatalogFehler('Speichern fehlgeschlagen.', 500);
      }
      return { ...eintrag };
    },
    async entfernen(id) {
      const vorher = eigene;
      eigene = eigene.filter((a) => a.id !== id);
      if (eigene.length === vorher.length) return false;
      try {
        await speichern();
      } catch (err) {
        eigene = vorher;
        throw new KatalogFehler('Speichern fehlgeschlagen.', 500);
      }
      return true;
    },
  };
}

function sendeJson(res, status, daten, headers = {}) {
  const body = JSON.stringify(daten);
  res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

async function leseBody(req, limit = 4096) {
  let groesse = 0;
  const teile = [];
  for await (const teil of req) {
    groesse += teil.length;
    if (groesse > limit) throw new KatalogFehler('Anfrage zu groß.', 413);
    teile.push(teil);
  }
  try {
    return JSON.parse(Buffer.concat(teile).toString('utf8') || '{}');
  } catch {
    throw new KatalogFehler('Ungültiges JSON.');
  }
}

// Einfache Bremse gegen Spam: höchstens 20 neue Aussagen pro Minute und IP.
const zuletzt = new Map();
function zuSchnell(ip) {
  const jetzt = Date.now();
  const liste = (zuletzt.get(ip) || []).filter((t) => jetzt - t < 60_000);
  liste.push(jetzt);
  zuletzt.set(ip, liste);
  if (zuletzt.size > 1000) for (const [k, v] of zuletzt) if (!v.some((t) => jetzt - t < 60_000)) zuletzt.delete(k);
  return liste.length > 20;
}

/**
 * HTTP-Routen für den Katalog:
 *   GET  /api/katalog  → { eingebaut: number, eigene: [{id,text,von,erstellt}], regeln: {...} }
 *   POST /api/katalog  ← { text, von }  → 201 { aussage, anzahl }
 * Fehler kommen als { error } zurück (wie beim Rest der API).
 * Optionen: ip (Client-IP für das Spam-Limit), headers (zusätzliche Antwort-Header).
 * Gibt true zurück, wenn die Anfrage behandelt wurde.
 */
export async function handleKatalog(req, res, katalog, { ip = req.socket?.remoteAddress || '', headers = {} } = {}) {
  const pfad = new URL(req.url, 'http://x').pathname;
  if (pfad !== '/api/katalog') return false;

  try {
    if (req.method === 'GET') {
      sendeJson(res, 200, {
        eingebaut: katalog.eingebaut().length,
        eigene: katalog.eigene(),
        regeln: { platzhalter: PLATZHALTER, min: MIN_LAENGE, max: MAX_LAENGE },
      }, headers);
      return true;
    }
    if (req.method === 'POST') {
      if (zuSchnell(ip)) throw new KatalogFehler('Langsam! Bitte kurz warten.', 429);
      const { text, von } = await leseBody(req);
      const aussage = await katalog.hinzufuegen(text, von);
      sendeJson(res, 201, { aussage, anzahl: katalog.alle().length }, headers);
      return true;
    }
    res.writeHead(405, { ...headers, Allow: 'GET, POST' });
    res.end();
    return true;
  } catch (err) {
    const status = err instanceof KatalogFehler ? err.status : 500;
    if (status === 500 && !(err instanceof KatalogFehler)) console.error('[katalog]', err);
    sendeJson(res, status, { error: err instanceof KatalogFehler ? err.message : 'Interner Fehler.' }, headers);
    return true;
  }
}
