// Minimales Lesen und Schreiben von Excel-Dateien (.xlsx) ohne Abhängigkeiten.
// Eine .xlsx ist ein ZIP-Archiv mit XML-Dateien. Geschrieben wird eine Tabelle
// mit einem Blatt, gelesen wird das erste Blatt einer beliebigen .xlsx
// (Excel, LibreOffice, Google Tabellen, Numbers).

import { deflateRawSync, inflateRawSync, crc32 } from 'node:zlib';

const MAX_ENTPACKT = 30 * 1024 * 1024; // Schutz vor ZIP-Bomben

// ---------------------------------------------------------------- ZIP

function zip(dateien) {
  const lokal = [], zentral = [];
  let offset = 0;
  for (const [name, inhalt] of dateien) {
    const daten = Buffer.from(inhalt, 'utf8');
    const gepackt = deflateRawSync(daten);
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(daten) >>> 0;
    const kopf = Buffer.alloc(30);
    kopf.writeUInt32LE(0x04034b50, 0);
    kopf.writeUInt16LE(20, 4);       // Version
    kopf.writeUInt16LE(0x0800, 6);   // UTF-8-Namen
    kopf.writeUInt16LE(8, 8);        // Deflate
    kopf.writeUInt16LE(0, 10);       // Zeit
    kopf.writeUInt16LE(0x21, 12);    // Datum 1980-01-01
    kopf.writeUInt32LE(crc, 14);
    kopf.writeUInt32LE(gepackt.length, 18);
    kopf.writeUInt32LE(daten.length, 22);
    kopf.writeUInt16LE(nameBuf.length, 26);
    kopf.writeUInt16LE(0, 28);
    lokal.push(kopf, nameBuf, gepackt);

    const z = Buffer.alloc(46);
    z.writeUInt32LE(0x02014b50, 0);
    z.writeUInt16LE(20, 4);
    z.writeUInt16LE(20, 6);
    z.writeUInt16LE(0x0800, 8);
    z.writeUInt16LE(8, 10);
    z.writeUInt16LE(0, 12);
    z.writeUInt16LE(0x21, 14);
    z.writeUInt32LE(crc, 16);
    z.writeUInt32LE(gepackt.length, 20);
    z.writeUInt32LE(daten.length, 24);
    z.writeUInt16LE(nameBuf.length, 28);
    z.writeUInt32LE(offset, 42);
    zentral.push(z, nameBuf);
    offset += 30 + nameBuf.length + gepackt.length;
  }
  const zBuf = Buffer.concat(zentral);
  const ende = Buffer.alloc(22);
  ende.writeUInt32LE(0x06054b50, 0);
  ende.writeUInt16LE(dateien.length, 8);
  ende.writeUInt16LE(dateien.length, 10);
  ende.writeUInt32LE(zBuf.length, 12);
  ende.writeUInt32LE(offset, 16);
  return Buffer.concat([...lokal, zBuf, ende]);
}

function unzip(buf) {
  const fehler = () => new Error('Das ist keine gültige Excel-Datei (.xlsx).');
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw fehler();
  const anzahl = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const dateien = new Map();
  let summe = 0;
  for (let n = 0; n < anzahl; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw fehler();
    const methode = buf.readUInt16LE(p + 10);
    const gepacktLen = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), kommLen = buf.readUInt16LE(p + 32);
    const lokalOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + kommLen;
    if (!/\.(xml|rels)$/i.test(name)) continue;
    if (lokalOffset + 30 > buf.length || buf.readUInt32LE(lokalOffset) !== 0x04034b50) throw fehler();
    const start = lokalOffset + 30 + buf.readUInt16LE(lokalOffset + 26) + buf.readUInt16LE(lokalOffset + 28);
    const roh = buf.subarray(start, start + gepacktLen);
    let daten;
    if (methode === 0) daten = roh;
    else if (methode === 8) {
      try { daten = inflateRawSync(roh, { maxOutputLength: MAX_ENTPACKT }); } catch { throw fehler(); }
    } else throw fehler();
    summe += daten.length;
    if (summe > MAX_ENTPACKT) throw new Error('Die Excel-Datei ist zu groß.');
    dateien.set(name.replace(/^\/+/, ''), daten.toString('utf8'));
  }
  return dateien;
}

// ---------------------------------------------------------------- XML

const escXml = (s) => String(s)
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function entXml(s) {
  return s
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) => {
      const l = e.toLowerCase();
      if (l === 'amp') return '&'; if (l === 'lt') return '<'; if (l === 'gt') return '>';
      if (l === 'quot') return '"'; if (l === 'apos') return "'";
      const cp = l.startsWith('#x') ? parseInt(l.slice(2), 16) : parseInt(l.slice(1), 10);
      try { return String.fromCodePoint(cp); } catch { return ''; }
    })
    .replace(/_x([0-9a-f]{4})_/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

/** Text aus <t>-Elementen (auch formatierter Text in mehreren Stücken), ohne Lautschrift. */
function textAus(xml) {
  let t = '';
  xml = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  for (const m of xml.matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)) t += entXml(m[1] || '');
  return t;
}

const spalteNr = (ref) => {
  const b = /^([A-Z]+)/.exec(ref || '');
  if (!b) return -1;
  let n = 0;
  for (const c of b[1]) n = n * 26 + (c.charCodeAt(0) - 64);
  return n - 1;
};
const spalteName = (i) => { let s = ''; i++; while (i > 0) { const r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); } return s; };

// ---------------------------------------------------------------- Schreiben

/**
 * Erzeugt eine .xlsx mit einem Blatt.
 * @param {string[][]} zeilen erste Zeile = Überschriften (fett, fixiert, mit Filter)
 * @param {{blatt?: string, breiten?: number[]}} [o]
 */
export function schreibeXlsx(zeilen, { blatt = 'Tabelle1', breiten = [] } = {}) {
  const spalten = Math.max(1, ...zeilen.map((z) => z.length));
  const letzte = spalteName(spalten - 1) + Math.max(1, zeilen.length);
  const rows = zeilen.map((z, r) =>
    `<row r="${r + 1}">` + z.map((wert, c) => {
      const ref = spalteName(c) + (r + 1), s = r === 0 ? ' s="1"' : ' s="2"';
      if (wert === null || wert === undefined || wert === '') return `<c r="${ref}"${s}/>`;
      return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${escXml(wert)}</t></is></c>`;
    }).join('') + '</row>').join('');
  const cols = breiten.length ? '<cols>' + breiten.map((b, i) => `<col min="${i + 1}" max="${i + 1}" width="${b}" customWidth="1"/>`).join('') + '</cols>' : '';
  const sheet = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    + cols + `<sheetData>${rows}</sheetData>`
    + (zeilen.length ? `<autoFilter ref="A1:${letzte}"/>` : '')
    + '</worksheet>';
  const styles = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
    + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
    + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
    + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
    + '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf></cellXfs>'
    + '<cellStyles count="1"><cellStyle name="Standard" xfId="0" builtinId="0"/></cellStyles>'
    + '</styleSheet>';
  return zip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
      + '</Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + `<sheets><sheet name="${escXml(blatt.slice(0, 31))}" sheetId="1" r:id="rId1"/></sheets>`
      + (zeilen.length ? `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${escXml(blatt.slice(0, 31))}'!$A$1:$${spalteName(spalten - 1)}$${zeilen.length}</definedName></definedNames>` : '')
      + '</workbook>'],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
    ['xl/worksheets/sheet1.xml', sheet],
    ['xl/styles.xml', styles],
  ]);
}

// ---------------------------------------------------------------- Lesen

/**
 * Liest das erste Blatt einer .xlsx als Liste von Zeilen (Arrays von Strings).
 * Leere Zeilen werden ausgelassen; jede Zeile trägt ihre Excel-Zeilennummer in .nr.
 */
export function leseXlsx(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('Das ist keine gültige Excel-Datei (.xlsx).');
  // Namespace-Präfixe (x:row, x:c …) entfernen, die manche Programme schreiben.
  const ohnePraefix = (s) => s && s.replace(/<(\/?)[A-Za-z_][\w.-]*:/g, '<$1');
  const dateien = unzip(buf);
  const datei = (n) => ohnePraefix(dateien.get(n));

  // Erstes Blatt über workbook.xml und dessen Beziehungen finden.
  let pfad = 'xl/worksheets/sheet1.xml';
  const wb = datei('xl/workbook.xml'), rels = datei('xl/_rels/workbook.xml.rels');
  if (wb && rels) {
    const erstes = /<sheet\b[^>]*\b(?:r:)?id="([^"]+)"/.exec(dateien.get('xl/workbook.xml'));
    if (erstes) {
      const rel = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((r) => r.includes(`Id="${erstes[1]}"`));
      const ziel = rel && /Target="([^"]+)"/.exec(rel);
      if (ziel) pfad = ziel[1].startsWith('/') ? ziel[1].slice(1) : 'xl/' + ziel[1].replace(/^\.\//, '');
    }
  }
  const sheet = datei(pfad) || datei('xl/worksheets/sheet1.xml');
  if (!sheet) throw new Error('In der Excel-Datei wurde kein Tabellenblatt gefunden.');

  const shared = [];
  const ss = datei('xl/sharedStrings.xml');
  if (ss) for (const m of ss.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g)) shared.push(textAus(m[1] || ''));

  const zeilen = [];
  let autoNr = 0;
  for (const rm of sheet.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rAttr = /\br="(\d+)"/.exec(rm[1]);
    const nr = rAttr ? Number(rAttr[1]) : autoNr + 1;
    autoNr = nr;
    const zeile = [];
    let spalte = -1;
    for (const cm of (rm[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attr = cm[1], inhalt = cm[2] || '';
      const ref = /\br="([A-Z]+)\d*"/.exec(attr);
      spalte = ref ? spalteNr(ref[1]) : spalte + 1;
      const typ = (/\bt="([^"]+)"/.exec(attr) || [])[1];
      let wert = '';
      if (typ === 'inlineStr') wert = textAus((/<is\b[^>]*>([\s\S]*?)<\/is>/.exec(inhalt) || [])[1] || '');
      else {
        const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inhalt);
        const roh = v ? entXml(v[1]) : '';
        if (typ === 's') wert = shared[Number(roh)] ?? '';
        else if (typ === 'b') wert = roh === '1' ? 'WAHR' : 'FALSCH';
        else wert = roh;
      }
      zeile[spalte] = wert;
    }
    for (let i = 0; i < zeile.length; i++) if (zeile[i] === undefined) zeile[i] = '';
    if (zeile.some((w) => String(w).trim())) { zeile.nr = nr; zeilen.push(zeile); }
  }
  return zeilen;
}
