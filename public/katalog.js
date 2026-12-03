// Seite „Fragenkatalog“: alle Aussagen ansehen, bearbeiten, löschen, hinzufügen,
// als Excel herunterladen und wieder hochladen.

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NAME_RE = /(?<!\p{L})NAME(?!\p{Lu})|_{2,}/u;

let aussagen = [];
let geschuetzt = false;
const geaendert = new Set(); // IDs, die gerade neu oder bearbeitet sind (Markierung)

// Passwort und Name merken (nur in diesem Browser).
let LS = {};
try { LS = JSON.parse(localStorage.getItem('rmw-katalog') || '{}') || {}; } catch {}
const saveLS = () => { try { localStorage.setItem('rmw-katalog', JSON.stringify(LS)); } catch {} };
try { const n = JSON.parse(localStorage.getItem('rmw') || '{}').n; if (n && !LS.von) LS.von = n; } catch {}

async function api(method, path, body, isFile = false) {
  const headers = {};
  if (LS.pw) headers['X-Katalog-Passwort'] = LS.pw;
  if (body !== undefined && !isFile) headers['Content-Type'] = 'application/json';
  if (isFile) headers['Content-Type'] = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  let res;
  try { res = await fetch(path, { method, headers, body: body === undefined ? undefined : isFile ? body : JSON.stringify(body) }); }
  catch { throw new Error('Keine Verbindung zum Server.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(data.error || 'Fehler ' + res.status);
    e.status = res.status;
    if (res.status === 403) $('#pw-panel').hidden = false;
    throw e;
  }
  return data;
}

function zeige(el, text, ok) {
  el.hidden = !text;
  el.className = ok ? 'ok-msg' : 'err';
  el.textContent = text;
}

// ---------- Liste ----------
function itemHtml(a) {
  return `<li class="kat-item${geaendert.has(a.id) ? ' neu' : ''}" data-id="${esc(a.id)}">
    <input value="${esc(a.text)}" maxlength="140" aria-label="Aussage bearbeiten">
    <small title="${esc(a.von ? 'von ' + a.von : '')}">${esc(a.von || '')}</small>
    <button class="ghost" data-act="save" hidden>Speichern</button>
    <button class="del" data-act="del" title="Löschen" aria-label="Aussage löschen">✕</button></li>`;
}

function renderListe() {
  const q = $('#suche').value.trim().toLowerCase();
  const treffer = q ? aussagen.filter((a) => a.text.toLowerCase().includes(q) || (a.von || '').toLowerCase().includes(q)) : aussagen;
  // Neueste oben.
  $('#liste').innerHTML = treffer.slice().reverse().map(itemHtml).join('');
  $('#anzahl').textContent = q
    ? `${treffer.length} von ${aussagen.length} Aussagen gefunden.`
    : `${aussagen.length} Aussagen im Katalog.${geschuetzt ? ' Bearbeiten und Löschen brauchen das Katalog-Passwort.' : ''}`;
}

async function laden() {
  try {
    const d = await api('GET', '/api/katalog');
    aussagen = d.aussagen;
    geschuetzt = d.geschuetzt;
    $('#pw-panel').hidden = !geschuetzt;
    renderListe();
  } catch (e) {
    $('#anzahl').textContent = e.status === 503 ? 'Der Fragenkatalog ist auf diesem Server nicht aktiv.' : e.message;
  }
}

async function speichere(li) {
  const id = li.dataset.id, input = li.querySelector('input'), a = aussagen.find((x) => x.id === id);
  if (!a || input.value.trim() === a.text) { li.querySelector('[data-act=save]').hidden = true; li.classList.remove('bad'); return; }
  try {
    const { aussage } = await api('PUT', '/api/katalog/' + encodeURIComponent(id), { text: input.value });
    Object.assign(a, aussage);
    input.value = aussage.text;
    li.querySelector('[data-act=save]').hidden = true;
    li.classList.remove('bad'); li.classList.add('ok');
    li.title = '';
    setTimeout(() => li.classList.remove('ok'), 1200);
  } catch (e) {
    li.classList.add('bad');
    li.title = e.message;
    alert(e.message);
  }
}

$('#liste').addEventListener('input', (e) => {
  const li = e.target.closest('.kat-item'); if (!li) return;
  const a = aussagen.find((x) => x.id === li.dataset.id);
  li.querySelector('[data-act=save]').hidden = !a || e.target.value.trim() === a.text;
});
$('#liste').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('.kat-item input')) { e.preventDefault(); speichere(e.target.closest('.kat-item')); }
  if (e.key === 'Escape' && e.target.matches('.kat-item input')) {
    const li = e.target.closest('.kat-item'), a = aussagen.find((x) => x.id === li.dataset.id);
    if (a) { e.target.value = a.text; li.querySelector('[data-act=save]').hidden = true; li.classList.remove('bad'); }
  }
});
$('#liste').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const li = b.closest('.kat-item');
  if (b.dataset.act === 'save') return speichere(li);
  if (b.dataset.act === 'del') {
    const a = aussagen.find((x) => x.id === li.dataset.id);
    if (!a || !confirm(`Diese Aussage löschen?\n\n„${a.text}“`)) return;
    try {
      await api('DELETE', '/api/katalog/' + encodeURIComponent(a.id));
      aussagen = aussagen.filter((x) => x !== a);
      renderListe();
    } catch (err) { alert(err.message); }
  }
});
$('#suche').addEventListener('input', renderListe);

// ---------- Neue Aussage ----------
const neu = $('#neu'), von = $('#von');
von.value = LS.von || '';
async function hinzufuegen() {
  const text = neu.value.trim();
  if (!text) return;
  if (!NAME_RE.test(text)) return zeige($('#neu-msg'), 'Die Aussage braucht NAME als Platzhalter für den Spielernamen.');
  LS.von = von.value.trim(); saveLS();
  $('#neu-add').disabled = true;
  try {
    const { aussage } = await api('POST', '/api/katalog', { text, von: von.value });
    aussagen.push(aussage);
    geaendert.add(aussage.id);
    neu.value = '';
    $('#suche').value = '';
    renderListe();
    zeige($('#neu-msg'), 'Gespeichert! Steht jetzt ganz oben in der Liste.', true);
    neu.focus();
  } catch (e) { zeige($('#neu-msg'), e.message); }
  $('#neu-add').disabled = false;
}
$('#neu-add').addEventListener('click', hinzufuegen);
neu.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); hinzufuegen(); } });
neu.addEventListener('input', () => { $('#neu-msg').hidden = true; });
$('#neu-name').addEventListener('click', () => {
  const p = neu.selectionStart ?? neu.value.length, q = neu.selectionEnd ?? p;
  const pad = (p > 0 && neu.value[p - 1] !== ' ' ? ' ' : '') + 'NAME' + (neu.value[q] === ' ' ? '' : ' ');
  neu.setRangeText(pad, p, q, 'end');
  neu.focus();
});

// ---------- Passwort ----------
const pw = $('#pw');
pw.value = LS.pw || '';
pw.addEventListener('change', () => { LS.pw = pw.value; saveLS(); });

// ---------- Excel-Import ----------
const up = $('#up'), modus = $('#modus');
modus.addEventListener('change', () => {
  $('#modus-hint').textContent = modus.value === 'ersetzen'
    ? 'Beim Ersetzen fehlen danach alle Aussagen, die nicht in der Tabelle stehen. Der alte Stand wird auf dem Server gesichert.'
    : 'Beim Ergänzen kommen nur Aussagen dazu, die es noch nicht gibt. Nichts wird gelöscht oder geändert.';
});
$('#up-btn').addEventListener('click', () => up.click());
up.addEventListener('change', async () => {
  const f = up.files && up.files[0];
  up.value = '';
  if (!f) return;
  const box = $('#up-msg');
  if (modus.value === 'ersetzen' && !confirm(`„${f.name}“ hochladen und den Katalog damit ersetzen?\nAussagen, die nicht in der Tabelle stehen, werden entfernt.`)) return;
  box.hidden = false; box.className = 'hint'; box.textContent = 'Lade hoch …';
  $('#up-btn').disabled = true;
  try {
    const r = await api('POST', '/api/katalog/import?modus=' + modus.value, f, true);
    const teile = [`${r.neu} neu`, `${r.geaendert} geändert`];
    if (modus.value === 'ersetzen') teile.push(`${r.entfernt} entfernt`, `${r.unveraendert} unverändert`);
    let html = `<p class="ok-msg">Fertig: ${esc(teile.join(', '))}. Jetzt ${r.anzahl} Aussagen im Katalog.</p>`;
    if (r.abgelehnt.length) {
      html += `<p class="err">${r.abgelehnt.length} Zeile${r.abgelehnt.length === 1 ? '' : 'n'} übersprungen:</p><ul class="kat-report">`
        + r.abgelehnt.map((x) => `<li>Zeile ${x.zeile}: ${esc(x.grund)} <i>${esc(x.text)}</i></li>`).join('') + '</ul>';
    }
    box.className = ''; box.innerHTML = html;
    geaendert.clear();
    await laden();
  } catch (e) {
    box.className = 'err'; box.textContent = e.message;
  }
  $('#up-btn').disabled = false;
});

laden();
