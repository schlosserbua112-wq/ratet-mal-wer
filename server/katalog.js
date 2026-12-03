// Fragenkatalog: alle Aussagen des Spiels, dauerhaft gespeichert in einer
// JSON-Datei (Standard: /data/katalog.json). Beim ersten Start wird die Datei mit
// den eingebauten Aussagen gefüllt, danach ist jede Aussage bearbeitbar.
//
// Dateiformat (Version 2):
//   { "version": 2, "aussagen": [ { "id", "text", "von", "erstellt", "geaendert"? } ] }
// Version 1 (nur eigene Aussagen, Platzhalter ___) wird beim Laden übernommen.

import { readFile, writeFile, rename, mkdir, copyFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID, timingSafeEqual, createHash } from 'node:crypto';
import { AUSSAGEN } from './aussagen.js';
import { PLATZHALTER, zaehlePlatzhalter, vereinheitliche, PLATZHALTER_RE } from './platzhalter.js';
import { schreibeXlsx, leseXlsx } from './xlsx.js';

export const MIN_LAENGE = 10;
export const MAX_LAENGE = 140;
export const MAX_AUSSAGEN = 5000;
const MAX_NAME = 24;
const MAX_UPLOAD = 5 * 1024 * 1024;
const XLSX_TYP = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Text vereinheitlichen: Steuerzeichen raus, Leerzeichen zusammenfassen, Platzhalter auf NAME bringen. */
export function normalisiere(text) {
  return vereinheitliche(String(text ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/** Für den Duplikat-Vergleich: Groß/Klein, Satzzeichen am Ende und Leerzeichen ignorieren. */
function vergleichsform(text) {
  return normalisiere(text).toLowerCase().replace(/[.!?…\s]+$/u, '');
}

/** Prüft eine (schon normalisierte oder rohe) Aussage. Gibt eine Fehlermeldung zurück oder null. */
export function pruefe(text) {
  const t = normalisiere(text);
  if (!t) return 'Bitte gib eine Aussage ein.';
  const anzahl = zaehlePlatzhalter(t);
  if (anzahl === 0) return `Die Aussage braucht ${PLATZHALTER} als Platzhalter für den Spielernamen.`;
  if (anzahl > 1) return `Bitte nur einmal ${PLATZHALTER} verwenden.`;
  if (t.length < MIN_LAENGE) return `Die Aussage ist zu kurz (mindestens ${MIN_LAENGE} Zeichen).`;
  if (t.length > MAX_LAENGE) return `Die Aussage ist zu lang (höchstens ${MAX_LAENGE} Zeichen).`;
  if (t.replace(PLATZHALTER_RE, '').replace(/[^\p{L}]/gu, '').length < 3) return 'Da fehlt noch etwas Text um den Platzhalter.';
  return null;
}

export class KatalogFehler extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const jetzt = () => new Date().toISOString();
const eintrag = (text, von = '', erstellt = jetzt(), id = randomUUID()) =>
  ({ id: String(id), text: normalisiere(text), von: normalisiere(von).slice(0, MAX_NAME), erstellt });

/**
 * Erzeugt den Katalog. Die Datei wird beim Start einmal gelesen und danach im Speicher gehalten.
 * Schreibzugriffe laufen nacheinander und atomar (tmp-Datei + rename).
 */
export async function createKatalog({ datei = process.env.KATALOG_DATEI || '/data/katalog.json', eingebaut = AUSSAGEN } = {}) {
  let aussagen = null;
  let mussSpeichern = false;
  try {
    const roh = JSON.parse(await readFile(datei, 'utf8'));
    const liste = Array.isArray(roh) ? roh : roh?.aussagen;
    if (!Array.isArray(liste)) throw new Error('Kein Feld "aussagen".');
    const gesehen = new Set();
    aussagen = [];
    for (const a of liste.map((x) => (typeof x === 'string' ? { text: x } : x))) {
      if (!a || typeof a.text !== 'string' || pruefe(a.text)) continue;
      const e = eintrag(a.text, a.von || '', a.erstellt || jetzt(), a.id || randomUUID());
      if (a.geaendert) e.geaendert = a.geaendert;
      if (gesehen.has(vergleichsform(e.text))) continue;
      gesehen.add(vergleichsform(e.text));
      aussagen.push(e);
    }
    // Version 1 enthielt nur die eigenen Aussagen: eingebaute davor setzen.
    if (Array.isArray(roh) || (roh.version ?? 1) < 2) {
      const alt = aussagen;
      aussagen = eingebaut.filter((t) => !gesehen.has(vergleichsform(t))).map((t) => eintrag(t));
      aussagen.push(...alt);
      mussSpeichern = true;
      try { await copyFile(datei, `${datei}.v1-sicherung`); } catch {}
    }
  } catch (err) {
    if (err.code !== 'ENOENT') {
      // Kaputte Datei nicht überschreiben, sondern sichern und mit den eingebauten weitermachen.
      console.error(`[katalog] ${datei} konnte nicht gelesen werden:`, err.message);
      try { await rename(datei, `${datei}.kaputt-${Date.now()}`); } catch {}
    }
    aussagen = null;
  }
  if (!aussagen) {
    aussagen = eingebaut.map((t) => eintrag(t));
    mussSpeichern = true;
  }

  let schreibKette = Promise.resolve();
  function speichern() {
    const inhalt = JSON.stringify({ version: 2, aussagen }, null, 2) + '\n';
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

  /** Ändert den Zustand, speichert und rollt bei Fehlern zurück. */
  async function aendere(neu) {
    const vorher = aussagen;
    aussagen = neu;
    try {
      await speichern();
    } catch (err) {
      aussagen = vorher;
      console.error('[katalog] Speichern fehlgeschlagen:', err.message);
      throw new KatalogFehler('Speichern fehlgeschlagen.', 500);
    }
  }

  const istDoppelt = (text, ohneId) => {
    const v = vergleichsform(text);
    return aussagen.some((a) => a.id !== ohneId && vergleichsform(a.text) === v);
  };

  if (mussSpeichern) {
    try { await speichern(); } catch (err) { console.error('[katalog] Erstes Speichern fehlgeschlagen:', err.message); }
  }

  return {
    datei,
    /** Alle spielbaren Aussagen als Strings. */
    alle: () => aussagen.map((a) => a.text),
    liste: () => aussagen.map((a) => ({ ...a })),

    async hinzufuegen(text, von = '') {
      const fehler = pruefe(text);
      if (fehler) throw new KatalogFehler(fehler);
      const e = eintrag(text, von);
      if (istDoppelt(e.text)) throw new KatalogFehler('Diese Aussage gibt es schon.', 409);
      if (aussagen.length >= MAX_AUSSAGEN) throw new KatalogFehler('Der Katalog ist voll.', 507);
      await aendere([...aussagen, e]);
      return { ...e };
    },

    async bearbeiten(id, text) {
      const alt = aussagen.find((a) => a.id === id);
      if (!alt) throw new KatalogFehler('Diese Aussage gibt es nicht (mehr).', 404);
      const fehler = pruefe(text);
      if (fehler) throw new KatalogFehler(fehler);
      const t = normalisiere(text);
      if (istDoppelt(t, id)) throw new KatalogFehler('Diese Aussage gibt es schon.', 409);
      const neu = { ...alt, text: t, geaendert: jetzt() };
      await aendere(aussagen.map((a) => (a.id === id ? neu : a)));
      return { ...neu };
    },

    async entfernen(id) {
      if (!aussagen.some((a) => a.id === id)) return false;
      await aendere(aussagen.filter((a) => a.id !== id));
      return true;
    },

    /** Excel-Datei mit allen Aussagen. */
    exportXlsx() {
      return schreibeXlsx(
        [['Aussage (NAME = Spielername)', 'Von', 'ID'], ...aussagen.map((a) => [a.text, a.von, a.id])],
        { blatt: 'Fragenkatalog', breiten: [90, 18, 38] },
      );
    },

    /**
     * Liest eine Excel-Datei ein.
     * modus "ersetzen": die Tabelle ist danach der komplette Katalog (vorher wird gesichert).
     * modus "ergaenzen": nur neue Aussagen werden angehängt.
     */
    async importXlsx(buf, modus = 'ersetzen') {
      let zeilen;
      try { zeilen = leseXlsx(buf); } catch (err) { throw new KatalogFehler(err.message); }
      if (!zeilen.length) throw new KatalogFehler('Die Tabelle ist leer.');

      // Spalten über die Überschriften finden, sonst A = Aussage, B = Von, C = ID.
      let sp = { text: 0, von: 1, id: 2 };
      const kopf = zeilen[0].map((w) => String(w).trim().toLowerCase());
      const finde = (re) => kopf.findIndex((w) => re.test(w));
      const tSp = finde(/^(aussage|frage|text|satz)/);
      if (tSp >= 0) {
        const v = finde(/^(von|autor|eingereicht)/), i = finde(/^id$/);
        sp = { text: tSp, von: v, id: i };
        zeilen = zeilen.slice(1);
      }

      const alteNachId = new Map(aussagen.map((a) => [a.id, a]));
      const alteNachText = new Map(aussagen.map((a) => [vergleichsform(a.text), a]));
      const basis = modus === 'ergaenzen' ? aussagen.slice() : [];
      const gesehen = new Set(basis.map((a) => vergleichsform(a.text)));
      const abgelehnt = [];
      let neu = 0, geaendert = 0, gleich = 0;
      const ergebnis = basis;
      for (const z of zeilen) {
        const roh = String(z[sp.text] ?? '');
        if (!roh.trim()) continue;
        const fehler = pruefe(roh);
        if (fehler) { abgelehnt.push({ zeile: z.nr, text: roh.slice(0, 200), grund: fehler }); continue; }
        const t = normalisiere(roh);
        if (gesehen.has(vergleichsform(t))) { abgelehnt.push({ zeile: z.nr, text: t, grund: 'Doppelt.' }); continue; }
        gesehen.add(vergleichsform(t));
        const von = sp.von >= 0 ? String(z[sp.von] ?? '') : '';
        const id = sp.id >= 0 ? String(z[sp.id] ?? '').trim() : '';
        let alt = null;
        if (modus === 'ersetzen') {
          alt = (id && alteNachId.get(id)) || alteNachText.get(vergleichsform(t)) || null;
          if (alt && !alteNachId.has(alt.id)) alt = null; // schon von einer anderen Zeile übernommen
        }
        if (alt) {
          alteNachId.delete(alt.id);
          const e = { ...alt, text: t, von: normalisiere(von).slice(0, MAX_NAME) };
          if (e.text !== alt.text || e.von !== alt.von) { e.geaendert = jetzt(); geaendert++; } else gleich++;
          ergebnis.push(e);
        } else {
          ergebnis.push(eintrag(t, von));
          neu++;
        }
        if (ergebnis.length > MAX_AUSSAGEN) throw new KatalogFehler(`Höchstens ${MAX_AUSSAGEN} Aussagen erlaubt.`);
      }
      const entfernt = modus === 'ersetzen' ? aussagen.length - geaendert - gleich : 0;
      if (modus === 'ersetzen' && ergebnis.length < 1) {
        throw new KatalogFehler('In der Tabelle ist keine gültige Aussage. Der Katalog bleibt unverändert.');
      }
      if (neu || geaendert || entfernt) {
        if (modus === 'ersetzen') { try { await copyFile(datei, `${datei}.vor-import-${Date.now()}`); } catch {} }
        await aendere(ergebnis);
      }
      return { neu, geaendert, entfernt, unveraendert: gleich, abgelehnt, anzahl: aussagen.length };
    },
  };
}

// ---------------------------------------------------------------- HTTP

function sendeJson(res, status, daten, headers = {}) {
  const body = JSON.stringify(daten);
  res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

async function leseRoh(req, limit) {
  let groesse = 0;
  const teile = [];
  for await (const teil of req) {
    groesse += teil.length;
    if (groesse > limit) throw new KatalogFehler('Die Datei ist zu groß.', 413);
    teile.push(teil);
  }
  return Buffer.concat(teile);
}

async function leseJson(req) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) throw new KatalogFehler('Erwarte JSON.', 415);
  try {
    const v = JSON.parse((await leseRoh(req, 4096)).toString('utf8') || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch (err) {
    if (err instanceof KatalogFehler) throw err;
    throw new KatalogFehler('Ungültiges JSON.');
  }
}

// Einfache Bremse gegen Spam: höchstens 30 Änderungen pro Minute und IP.
const zuletzt = new Map();
function zuSchnell(ip) {
  const t = Date.now();
  const liste = (zuletzt.get(ip) || []).filter((x) => t - x < 60_000);
  liste.push(t);
  zuletzt.set(ip, liste);
  if (zuletzt.size > 1000) for (const [k, v] of zuletzt) if (!v.some((x) => t - x < 60_000)) zuletzt.delete(k);
  return liste.length > 30;
}

const hash = (s) => createHash('sha256').update(String(s)).digest();
function passwortOk(req, passwort) {
  if (!passwort) return true;
  return timingSafeEqual(hash(req.headers['x-katalog-passwort'] || ''), hash(passwort));
}

/**
 * HTTP-Routen für den Katalog:
 *   GET    /api/katalog              → { aussagen: [...], regeln, geschuetzt }
 *   POST   /api/katalog              ← { text, von }  → 201 { aussage, anzahl }
 *   PUT    /api/katalog/:id          ← { text }       → { aussage }          (Passwort*)
 *   DELETE /api/katalog/:id                           → { ok, anzahl }       (Passwort*)
 *   GET    /api/katalog/export.xlsx                   → Excel-Datei
 *   POST   /api/katalog/import?modus=ersetzen|ergaenzen  ← .xlsx-Datei      (Passwort*)
 * * nur wenn ein Passwort gesetzt ist (Header X-Katalog-Passwort).
 * Fehler kommen als { error }. Gibt true zurück, wenn die Anfrage behandelt wurde.
 */
export async function handleKatalog(req, res, katalog, {
  ip = req.socket?.remoteAddress || '',
  headers = {},
  passwort = process.env.KATALOG_PASSWORT || '',
} = {}) {
  const url = new URL(req.url, 'http://x');
  const pfad = url.pathname;
  if (pfad !== '/api/katalog' && !pfad.startsWith('/api/katalog/')) return false;
  const rest = pfad.slice('/api/katalog'.length);

  const schreibend = (geschuetzt) => {
    if (zuSchnell(ip)) throw new KatalogFehler('Langsam! Bitte kurz warten.', 429);
    if (geschuetzt && !passwortOk(req, passwort)) throw new KatalogFehler('Falsches oder fehlendes Katalog-Passwort.', 403);
  };

  try {
    if (rest === '' && req.method === 'GET') {
      sendeJson(res, 200, {
        aussagen: katalog.liste(),
        regeln: { platzhalter: PLATZHALTER, min: MIN_LAENGE, max: MAX_LAENGE },
        geschuetzt: !!passwort,
      }, headers);
      return true;
    }
    if (rest === '' && req.method === 'POST') {
      schreibend(false);
      const { text, von } = await leseJson(req);
      const aussage = await katalog.hinzufuegen(text, von);
      sendeJson(res, 201, { aussage, anzahl: katalog.alle().length }, headers);
      return true;
    }
    if (rest === '/export.xlsx' && (req.method === 'GET' || req.method === 'HEAD')) {
      const buf = katalog.exportXlsx();
      const tag = new Date().toISOString().slice(0, 10);
      res.writeHead(200, {
        ...headers,
        'Content-Type': XLSX_TYP,
        'Content-Disposition': `attachment; filename="fragenkatalog-${tag}.xlsx"`,
        'Content-Length': buf.length,
        'Cache-Control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : buf);
      return true;
    }
    if (rest === '/import' && req.method === 'POST') {
      schreibend(true);
      const modus = url.searchParams.get('modus') === 'ergaenzen' ? 'ergaenzen' : 'ersetzen';
      const buf = await leseRoh(req, MAX_UPLOAD);
      const ergebnis = await katalog.importXlsx(buf, modus);
      sendeJson(res, 200, ergebnis, headers);
      return true;
    }
    const m = /^\/([\w-]{1,64})$/.exec(rest);
    if (m && req.method === 'PUT') {
      schreibend(true);
      const { text } = await leseJson(req);
      sendeJson(res, 200, { aussage: await katalog.bearbeiten(m[1], text) }, headers);
      return true;
    }
    if (m && req.method === 'DELETE') {
      schreibend(true);
      if (!(await katalog.entfernen(m[1]))) throw new KatalogFehler('Diese Aussage gibt es nicht (mehr).', 404);
      sendeJson(res, 200, { ok: true, anzahl: katalog.alle().length }, headers);
      return true;
    }
    throw new KatalogFehler('Nicht gefunden.', 404);
  } catch (err) {
    const bekannt = err instanceof KatalogFehler;
    if (!bekannt) console.error('[katalog]', err);
    if (!res.headersSent) sendeJson(res, bekannt ? err.status : 500, { error: bekannt ? err.message : 'Interner Fehler.' }, headers);
    else res.end();
    return true;
  }
}
