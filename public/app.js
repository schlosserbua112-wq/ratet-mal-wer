// Client für "Petze". Der Server hält die Spiellogik;
// hier wird nur angezeigt, was per Server-Sent Events ankommt, und Eingaben per POST geschickt.

import { ARTEN, COOLDOWN_MS, audio, init as nervInit, spiele, stopAll as nervStop, meldung } from './nerv.js';

const MD = { s: 'Aussage raten (mit Bluffs)', n: 'Person raten', mix: 'Gemischt' };
const MDH = {
  s: 'Ihr seht Antwort und Namen, erfindet falsche Aussagen und sucht die echte.',
  n: 'Ihr seht Aussage und Antwort und ratet, um wen es geht. Zu zweit kommen automatisch Fantasiefiguren dazu.',
  mix: 'Jede Runde entscheidet der Zufall, ob die Aussage oder die Person geraten wird.',
};
const NV = { voll: 'An, mit Flackern', sanft: 'An, ohne Flackern', aus: 'Aus' };
const NVH = { voll: 'an', sanft: 'an, ohne Flackern', aus: 'aus' };
const ROUNDS = Array.from({ length: 17 }, (_, i) => i + 4);
const SESSION_MAX_AGE = 12 * 3600_000;

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Platzhalter für den Spielernamen: NAME (alte Aussagen nutzen noch ___).
const NAME_RE = /(?<!\p{L})NAME(?!\p{Lu})|_{2,}/u;
const stmt = (s, rep) => String(s).split(NAME_RE).map(esc).join(rep);
const fill = (s, n) => String(s).replace(new RegExp(NAME_RE.source, 'gu'), () => n);
const quote = (s) => '»' + esc(s) + '«';

// ---------- lokaler Speicher (Name, Sitzung für Reconnect) ----------
let LS = {};
try { LS = JSON.parse(localStorage.getItem('rmw') || '{}') || {}; } catch { LS = {}; }
const saveLS = () => { try { localStorage.setItem('rmw', JSON.stringify(LS)); } catch {} };

let pre = '';
try { const h = location.hash.slice(1); if (/^[a-z]{4}$/i.test(h)) pre = h.toUpperCase(); } catch {}

// ---------- Zustand ----------
let sess = null;  // { code, token }
let S = null;     // letzte Sicht vom Server
let es = null;    // EventSource
let err = '';
let busy = false;
let lastKey = '';
let retryTimer = null;
let nervCool = 0; // bis wann die Nerv-Knöpfe gesperrt sind

// Fragenkatalog (eigene Aussagen, in der Lobby)
const KA = { draft: '', msg: '', ok: false, busy: false, info: null, loading: false };

// ---------- Server ----------
async function api(path, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  let res;
  try { res = await fetch(path, { method: 'POST', headers, body: JSON.stringify(body || {}) }); }
  catch { const e = new Error('Keine Verbindung zum Server.'); e.status = 0; throw e; }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || 'Fehler ' + res.status); e.status = res.status; throw e; }
  return data;
}

function act(type, extra = {}) {
  if (!sess) return;
  api(`/api/rooms/${sess.code}/action`, { type, ...extra }, sess.token)
    .then(() => { if (err) { err = ''; redraw(); } })
    .catch((e) => {
      if (e.status === 401 || e.status === 404) return dropSession(e.message);
      err = e.message; redraw();
    });
}

function connect() {
  clearTimeout(retryTimer);
  if (es) es.close();
  const url = `/api/rooms/${sess.code}/events?token=${encodeURIComponent(sess.token)}`;
  es = new EventSource(url);
  es.onopen = () => { $('#conn').hidden = true; };
  es.onmessage = (ev) => {
    try { S = JSON.parse(ev.data); } catch { return; }
    $('#conn').hidden = true;
    render();
  };
  es.addEventListener('nerv', (ev) => { try { nervEvent(JSON.parse(ev.data)); } catch {} });
  es.addEventListener('gone', () => dropSession('Du bist nicht mehr in diesem Raum.'));
  es.onerror = () => {
    $('#conn').hidden = false;
    if (es.readyState !== EventSource.CLOSED) return; // Browser verbindet selbst neu
    // Verbindung endgültig zu: prüfen, ob es Raum und Platz noch gibt.
    retryTimer = setTimeout(async () => {
      try { await api(`/api/rooms/${sess.code}/resume`, {}, sess.token); connect(); }
      catch (e) { if (e.status === 401 || e.status === 404) dropSession(e.message); else connect(); }
    }, 2000);
  };
}

function startSession(code, token) {
  sess = { code, token };
  LS.s = { code, token, t: Date.now() };
  saveLS();
  try { history.replaceState(null, '', '#' + code.toLowerCase()); } catch {}
  err = '';
  connect();
}

function dropSession(msg) {
  if (es) es.close();
  es = null; sess = null; S = null;
  clearTimeout(retryTimer);
  delete LS.s; saveLS();
  $('#conn').hidden = true;
  err = msg || '';
  redraw();
}

async function go(create) {
  if (busy) return;
  const n = ($('#nm').value || '').trim().replace(/\s+/g, ' ').slice(0, 14);
  const c = create ? '' : ($('#cd').value || '').trim().toUpperCase();
  if (!n) { err = 'Gib dir zuerst einen Namen.'; return redraw(); }
  if (!create && !/^[A-Z]{4}$/.test(c)) { err = 'Der Raumcode hat 4 Buchstaben.'; return redraw(); }
  LS.n = n; saveLS();
  busy = true; err = 'Verbinde …'; redraw();
  try {
    const r = await api(create ? '/api/rooms' : `/api/rooms/${c}/join`, { name: n });
    startSession(r.code, r.token);
  } catch (e) { err = e.message; }
  busy = false; redraw();
}

function leave() {
  if (!sess) return;
  if (!confirm('Raum wirklich verlassen? Deine Punkte bleiben dann hier.')) return;
  act('leave');
  dropSession('');
  try { history.replaceState(null, '', location.pathname); } catch {}
  pre = '';
}

// ---------- Ansichten ----------
const card = (label, title, body = '', cls = '') => `<div class="qc"><div class="qh">${label}</div><h2${cls ? ` class="${cls}"` : ''}>${title}</h2>${body}</div>`;
const errBox = () => (err ? `<p class="err">${esc(err)}</p>` : '');

function startView() {
  return card('Partyspiel für 2 bis 8', 'Wer schreibt was über wen?', '<p class="hint">Einer bekommt heimlich eine Aussage über einen Mitspieler und schreibt eine Antwort. Die anderen sehen nur die Hälfte und müssen den Rest erraten oder mit Bluffs alle reinlegen.</p>') +
  `<div class="panel"><label class="f">Dein Name<input id="nm" maxlength="14" autocomplete="nickname" value="${esc(LS.n || '')}" placeholder="z. B. Jonas"></label>
  ${pre ? '' : '<button data-act="new">Neues Spiel eröffnen</button><div class="or">oder mit Code beitreten</div>'}
  <div class="row"><input id="cd" maxlength="4" placeholder="ABCD" value="${esc(pre)}" autocapitalize="characters" aria-label="Raumcode"><button class="${pre ? '' : 'ghost'}" data-act="join">Beitreten</button></div>
  ${pre ? '<button class="ghost" data-act="new">Lieber ein neues Spiel eröffnen</button>' : ''}
  ${errBox()}</div>
  <div class="how"><div><b>Schreiben</b>Ein zufälliger Spieler sieht z. B. „Das kannst du besser als Jonas“ und schreibt eine Antwort.</div>
  <div><b>Bluffen</b>Die anderen sehen Antwort und Namen und erfinden falsche Aussagen, die passen könnten.</div>
  <div><b>Raten</b>Wer die echte Aussage findet, punktet. Wer andere reinlegt, auch. Im Modus „Person raten“ geht es stattdessen darum, wer gemeint war.</div></div>
  <p class="foot"><a href="/katalog">Fragenkatalog ansehen und bearbeiten</a></p>`;
}

function lobbyView() {
  const n = S.players.filter((p) => !p.away).length, host = S.players.find((p) => p.host), st = S.settings;
  const link = location.origin + location.pathname + '#' + S.code.toLowerCase();
  return card('Raumcode', esc(S.code), `<p class="hint">Alle öffnen den Link oder geben auf dieser Seite den Code ein. ${n === 1 ? 'Bisher bist nur du da.' : n + ' Spieler sind da.'}</p>`, 'code') +
  `<div class="panel"><div class="share"><code id="link">${esc(link)}</code><button class="ghost" data-act="copy">Link kopieren</button></div></div>` +
  (S.isHost
    ? `<div class="panel"><label class="f">Spielmodus<select id="md">${Object.entries(MD).map(([k, v]) => `<option value="${k}"${k === st.mode ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
      <p class="hint">${MDH[st.mode]}</p>
      <label class="f">Runden<select id="rn">${ROUNDS.map((x) => `<option${x === st.rounds ? ' selected' : ''}>${x}</option>`).join('')}</select></label>
      <label class="ck"><input type="checkbox" id="fk"${st.fakes ? ' checked' : ''}><span>Promis und Fantasiefiguren als Ziele<small>Dann kann es auch um „Toaster-Toni“ oder „Oma Gerda“ gehen. Zu zweit sorgt das für mehr Abwechslung.</small></span></label>
      <label class="f">Schreiber nerven<select id="nv">${Object.entries(NV).map(([k, v]) => `<option value="${k}"${k === st.nerv ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
      <p class="hint">Während einer schreibt, können die anderen ihn mit Tröte, Fliegen, Klebezetteln, Erdbeben und mehr stören. Jeder Störeffekt kostet 1 bis 3 eigene Punkte.${st.nerv === 'voll' ? ' Mit Flackern blinkt der Bildschirm kurz (2-mal pro Sekunde). Wer darauf empfindlich reagiert: „ohne Flackern“ wählen.' : ''}</p>
      <button data-act="start"${n < 2 ? ' disabled' : ''}>${n < 2 ? 'Warte auf Mitspieler …' : 'Spiel starten'}</button></div>`
    : `<div class="panel"><p>Warte, bis ${esc(host ? host.name : 'der Host')} das Spiel startet …</p><p class="hint">${MD[st.mode]} · ${st.rounds} Runden · Fantasiefiguren ${st.fakes ? 'an' : 'aus'} · Schreiber nerven ${NVH[st.nerv] || 'an'}</p><p class="hint">${MDH[st.mode]}</p></div>`) +
  katalogPanel() +
  (S.note ? `<p class="err">${esc(S.note)}</p>` : '');
}

// ---------- Fragenkatalog ----------
function katalogCount() {
  if (!KA.info) return KA.loading ? 'Lade Katalog …' : '';
  return `Im Katalog: ${KA.info.aussagen.length} Aussagen.`;
}
function katalogPreview() {
  const t = KA.draft.trim();
  if (!NAME_RE.test(t)) return 'Schreib NAME an die Stelle, wo später der Spielername steht.';
  return 'Vorschau: ' + stmt(t, `<mark>${esc((S && S.me && S.me.name) || 'Jonas')}</mark>`);
}
function katalogPanel() {
  if (!KA.info && !KA.loading) loadKatalog();
  return `<div class="panel ka"><label class="f">Eigene Aussage hinzufügen
    <div class="row"><input id="ka" maxlength="140" placeholder="z. B. Das hortet NAME unter dem Bett" value="${esc(KA.draft)}" autocomplete="off"><button class="ghost" data-act="ka-gap" title="Platzhalter einfügen" aria-label="Platzhalter NAME einfügen">NAME</button></div></label>
    <p class="hint" id="kap">${katalogPreview()}</p>
    <button class="ghost" data-act="ka-add"${KA.busy ? ' disabled' : ''}>Zum Katalog hinzufügen</button>
    <p id="kam" class="${KA.ok ? 'hint ok' : 'err'}"${KA.msg ? '' : ' hidden'}>${esc(KA.msg)}</p>
    <p class="hint"><span id="kan">${esc(katalogCount())}</span> <a href="/katalog" target="_blank" rel="noopener">Alle Aussagen ansehen und bearbeiten, Excel-Export und -Import</a></p></div>`;
}
// Nur die Katalog-Zeilen aktualisieren, damit das Eingabefeld nicht neu gebaut wird.
function updateKatalog() {
  const m = $('#kam'), n = $('#kan'), pv = $('#kap'), b = $('[data-act=ka-add]');
  if (m) { m.textContent = KA.msg; m.hidden = !KA.msg; m.className = KA.ok ? 'hint ok' : 'err'; }
  if (n) n.textContent = katalogCount();
  if (pv) pv.innerHTML = katalogPreview();
  if (b) b.disabled = KA.busy;
}
async function loadKatalog() {
  KA.loading = true;
  try {
    const res = await fetch('/api/katalog');
    if (res.ok) KA.info = await res.json();
  } catch {}
  KA.loading = false;
  updateKatalog();
}
async function addKatalog() {
  const text = KA.draft.trim();
  if (!text || KA.busy) return;
  KA.busy = true; KA.msg = ''; updateKatalog();
  try {
    const r = await api('/api/katalog', { text, von: (S && S.me && S.me.name) || LS.n || '' });
    KA.draft = ''; KA.ok = true; KA.msg = 'Gespeichert! Die Aussage kann ab dem nächsten Spielstart drankommen.';
    if (KA.info) KA.info.aussagen.push(r.aussage);
    const i = $('#ka'); if (i) { i.value = ''; i.focus(); }
  } catch (e) {
    KA.ok = false; KA.msg = e.message;
  }
  KA.busy = false;
  updateKatalog();
}

function gameView() {
  const r = S.r, L = `Runde ${S.round} von ${S.rounds}`;
  if (r.role === 'x' && S.phase !== 'reveal') return card(L, 'Gleich bist du dabei', '<p class="hint">Diese Runde läuft schon. Ab der nächsten spielst du mit.</p>');

  if (S.phase === 'write') {
    if (r.role === 'w' && !r.answer) return card(L + ' · Nur du siehst diese Karte', stmt(r.statement, `<mark>${esc(r.target)}</mark>`), '<p class="hint">Schreib eine Antwort, die dazu passt. Punkte gibt es nur, wenn manche richtig raten, aber nicht alle. Also nicht zu offensichtlich!</p>') +
      `<div class="panel"><textarea id="tx" maxlength="90" placeholder="Deine Antwort …"></textarea><button data-act="answer">Antwort abschicken</button>${errBox()}</div>`;
    if (r.role === 'w') return card(L, quote(r.answer), '<p class="hint">Abgeschickt. Gleich raten die anderen …</p>');
    return card(L + ' · Geheime Karte', `${esc(r.writer)} schreibt gerade …`, '<p class="hint">… eine Antwort auf eine geheime Aussage über jemanden. Gleich bist du dran.</p>') + nervPanel(r);
  }

  if (S.phase === 'bluff') {
    if (r.role === 'w') return card(L + ' · Deine Antwort', quote(r.answer), '<p class="hint">Die anderen erfinden jetzt falsche Aussagen, die zu deiner Antwort passen.</p>');
    if (r.myBluff === null) return card(`${L} · Antwort von ${esc(r.writer)}`, quote(r.answer), `<p class="hint">Es geht um <mark>${esc(r.target)}</mark>. Erfinde eine Aussage, die genauso gut passen könnte. Jeder, der darauf reinfällt, bringt dir einen Punkt.</p>`) +
      `<div class="panel"><input id="tx" maxlength="70" placeholder="z. B. Damit würde NAME angeben"><p class="hint">NAME wird automatisch durch „${esc(r.target)}“ ersetzt.</p><div class="row"><button data-act="bluff">Bluff abschicken</button><button class="ghost" data-act="pass">Ohne Bluff weiter</button></div>${errBox()}</div>`;
    return card(L + ' · Bluff gespeichert', r.myBluff ? esc(fill(r.myBluff, r.target)) : 'Diesmal ohne Bluff', '<p class="hint">Warte auf die anderen …</p>');
  }

  if (S.phase === 'vote') {
    const top = r.mode === 'n'
      ? card(`${L} · Antwort von ${esc(r.writer)}`, quote(r.answer), `<p class="hint">Die Aussage war: <b>${stmt(r.statement, '<mark>???</mark>')}</b>. Um wen ging es?</p>`)
      : card(`${L} · Antwort von ${esc(r.writer)} über ${esc(r.target)}`, quote(r.answer), '<p class="hint">Welche Aussage stand auf der Karte?</p>');
    const voted = r.myVote !== null;
    const opts = r.options.map((o, i) => {
      const t = esc(o.text);
      if (r.role === 'w') return `<div class="opt ro">${t}${o.real ? '<small>die echte</small>' : ''}</div>`;
      if (o.mine) return `<div class="opt ro">${t}<small>dein Bluff</small></div>`;
      return `<button class="opt${r.myVote === i ? ' sel' : ''}" data-act="vote" data-i="${i}"${voted ? ' disabled' : ''}>${t}</button>`;
    }).join('');
    return top + `<div class="opts">${opts}</div>` + (r.role === 'w' ? '<p class="muted">Du schaust zu, wie die anderen raten.</p>' : '') + errBox();
  }

  if (S.phase === 'reveal') return revealView();
  return '';
}

// ---------- Schreiber nerven ----------
function nervPanel(r) {
  const m = S.settings.nerv;
  if (m === 'aus' || r.role !== 'g') return '';
  const btns = ARTEN.filter((a) => m === 'voll' || !a.blink)
    .map((a) => `<button class="ghost nvb" data-act="nerv" data-k="${a.k}" data-p="${a.preis}" disabled><span class="nvi" aria-hidden="true">${a.icon}</span><span class="nvl">${a.label}</span><span class="nvc">${a.preis}</span></button>`).join('');
  return `<div class="panel nvp"><p><b>${esc(r.writer)} nerven</b> <span class="nv-konto"></span></p><p class="hint">Löse deine Punkte ein: Jeder Knopf schickt einen Störeffekt auf den Bildschirm von ${esc(r.writer)} und kostet so viele Punkte, wie dransteht.</p><div class="nv-grid">${btns}</div></div>`;
}

const meinePunkte = () => (S && S.players.find((p) => p.id === S.me.id)?.score) || 0;

// Knöpfe freigeben oder sperren (Pause, zu wenig Punkte), ohne die Seite neu zu bauen.
function nervKnoepfe() {
  const p = $('.nvp'); if (!p) return;
  const cool = Date.now() < nervCool, pts = meinePunkte();
  p.classList.toggle('cool', cool);
  const k = p.querySelector('.nv-konto'); if (k) k.textContent = `Du hast ${pts} ${pts === 1 ? 'Punkt' : 'Punkte'}`;
  p.querySelectorAll('.nvb').forEach((x) => { const arm = +x.dataset.p > pts; x.disabled = cool || arm; x.classList.toggle('arm', arm); });
}

function nervSperre(ms) {
  nervCool = Math.max(nervCool, Date.now() + ms);
  nervKnoepfe();
  setTimeout(nervKnoepfe, nervCool - Date.now() + 20);
}

function nerv(kind) {
  const a = ARTEN.find((x) => x.k === kind);
  if (!sess || !a || Date.now() < nervCool || a.preis > meinePunkte()) return;
  nervSperre(COOLDOWN_MS);
  api(`/api/rooms/${sess.code}/action`, { type: 'nerv', kind }, sess.token).catch((e) => {
    if (e.status === 429) { nervCool = 0; nervSperre(600); }
    meldung(e.message);
  });
}

const schreibtGerade = () => !!(S && S.phase === 'write' && S.r && S.r.role === 'w' && !S.r.answer);

function nervEvent(ev) {
  const a = ARTEN.find((x) => x.k === ev.kind);
  if (!a || !S || S.phase !== 'write' || !S.r || S.r.id !== ev.round) return;
  if (schreibtGerade()) {
    meldung(`${ev.from} nervt dich: ${a.icon} ${a.label}!`, true);
    spiele(ev.kind, ev.from, { blinken: S.settings.nerv === 'voll' });
  } else meldung(`${ev.from} → ${S.r.writer}: ${a.icon} ${a.label} (−${ev.preis || a.preis})`);
}

function revealView() {
  const r = S.r;
  const rows = r.options.map((o) => {
    const tag = o.kind === 'real' ? 'Die echte' : o.kind === 'bluff' ? 'Bluff von ' + o.author : o.kind === 'decoy' ? 'Köder vom Spiel' : '';
    return `<div class="rr${o.kind === 'real' ? ' real' : ''}"><b>${esc(o.text)}</b>${tag ? `<span class="tag">${esc(tag)}</span>` : ''}${o.voters.length ? `<div class="who">${o.voters.map((n) => `<span>${esc(n)}</span>`).join('')}</div>` : ''}</div>`;
  }).join('');
  const why = r.writerPoints ? `${r.writer} bekommt Punkte, weil die Antwort nicht zu leicht und nicht zu schwer war.`
    : r.voters > 1 && r.right === r.voters ? `Zu offensichtlich: Alle lagen richtig, deshalb gibt es keine Punkte für ${r.writer}.`
    : r.right === 0 && r.voters ? `Zu kryptisch: Niemand lag richtig, deshalb gibt es keine Punkte für ${r.writer}.` : '';
  return card(`Auflösung · Runde ${S.round} von ${S.rounds}`, stmt(r.statement, `<mark>${esc(r.target)}</mark>`), `<p class="ans">${quote(r.answer)} <span>von ${esc(r.writer)}</span></p>`) +
  `<div class="rv">${rows}</div><div class="panel"><div class="pts">${r.points.length ? r.points.map(([n, x]) => `<span>+${x} ${esc(n)}</span>`).join('') : '<p>Diese Runde gibt es keine Punkte.</p>'}</div>${why ? `<p class="hint">${esc(why)}</p>` : ''}
  ${S.isHost ? `<button data-act="next">${r.last ? 'Zum Endergebnis' : 'Nächste Runde'}</button>` : '<p class="hint">Der Host startet gleich die nächste Runde.</p>'}</div>`;
}

function endView() {
  const e = S.end, top = e.rank[0];
  const titles = [e.mindreader && `Gedankenleser: ${esc(e.mindreader.name)} (${e.mindreader.n}× richtig)`, e.bluffer && `Bluff-Profi: ${esc(e.bluffer.name)} (${e.bluffer.n} Leute reingelegt)`, e.nervensaege && `Nervensäge: ${esc(e.nervensaege.name)} (${e.nervensaege.n} Punkte verbraten)`].filter(Boolean).join(' · ');
  return card('Endergebnis', top ? esc(top.name) + ' gewinnt!' : 'Vorbei!', titles ? `<p class="hint">${titles}</p>` : '') +
  `<ol class="rank">${e.rank.map((p) => `<li><span>${esc(p.name)}</span><span>${p.score} Punkte</span></li>`).join('')}</ol>` +
  (S.isHost ? '<button data-act="again">Neue Partie</button>' : '<p class="muted">Der Host kann eine neue Partie starten.</p>');
}

function view() {
  if (!sess) return startView();
  if (!S) return card('Raum ' + esc(sess.code), 'Verbinde …', '<p class="hint">Einen Moment.</p>');
  if (S.phase === 'lobby') return lobbyView();
  if (S.phase === 'end') return endView();
  return gameView();
}

// ---------- Rendern ----------
function renderBar() {
  const b = $('#bar');
  if (!S || !sess) { b.innerHTML = ''; $('#rd').textContent = ''; return; }
  const inGame = S.phase !== 'lobby' && S.phase !== 'end';
  $('#rd').innerHTML = (inGame ? `Runde ${S.round} / ${S.rounds} · Raum ${esc(S.code)}` : 'Raum ' + esc(S.code)) + ' <button class="ghost small" data-act="leave" title="Raum verlassen" aria-label="Raum verlassen">✕</button>';
  b.innerHTML = S.players.map((p) => {
    const tags = [p.id === S.me.id ? 'du' : '', p.host ? 'Host' : '', p.writer ? 'schreibt' : '', p.waiting ? 'ab nächster Runde' : '', p.away ? 'weg' : ''].filter(Boolean).join(' · ');
    return `<div class="chip${p.done ? ' ok' : ''}${p.away ? ' away' : ''}"><span class="av c${p.color % 8}">${esc(p.name[0].toUpperCase())}</span><span><b>${esc(p.name)}</b>${tags ? `<small>${esc(tags)}</small>` : ''}</span>${p.score !== null ? `<em>${p.score}</em>` : ''}${p.done ? '<i>✓</i>' : ''}</div>`;
  }).join('');
}

function renderStatus() {
  const st = $('#st');
  if (!S || !S.progress) { st.innerHTML = ''; return; }
  st.innerHTML = `<span>${S.progress.done} von ${S.progress.need} fertig</span>` + (S.isHost ? '<button class="ghost" data-act="skip">Nicht warten, weiter</button>' : '');
}

function screenKey() {
  if (!sess || !S) return JSON.stringify([!!sess, err, pre]);
  const r = S.r || {};
  const lobby = S.phase === 'lobby' ? [S.settings, S.isHost, S.players.map((p) => p.name + p.away + p.host).join()] : null;
  return JSON.stringify([S.phase, S.note, S.isHost, r.id, r.role, r.answer, r.myBluff, r.myVote, lobby, S.end && S.end.rank.length, err]);
}

function render() {
  renderBar();
  const key = screenKey();
  if (key !== lastKey) {
    lastKey = key;
    const keepKa = document.activeElement && document.activeElement.id === 'ka';
    $('#main').innerHTML = view();
    const t = $('#tx'); if (t) t.focus();
    const k = keepKa && $('#ka'); if (k) { k.focus(); k.setSelectionRange(k.value.length, k.value.length); }
  }
  if (!schreibtGerade()) nervStop();
  nervKnoepfe();
  renderStatus();
}
function redraw() { lastKey = ''; render(); }

// ---------- Eingaben ----------
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled) return;
  const a = b.dataset.act;
  if (a === 'new' || a === 'join') return go(a === 'new');
  if (a === 'leave') return leave();
  if (a === 'copy') {
    const t = $('#link').textContent;
    navigator.clipboard?.writeText(t).then(() => { b.textContent = 'Kopiert!'; setTimeout(() => { b.textContent = 'Link kopieren'; }, 1500); }, () => {});
    return;
  }
  if (a === 'answer' || a === 'bluff') {
    const v = (($('#tx') || {}).value || '').trim();
    if (!v) return;
    return act(a, { text: v });
  }
  if (a === 'vote') return act('vote', { index: +b.dataset.i });
  if (a === 'nerv') return nerv(b.dataset.k);
  if (a === 'ka-add') return addKatalog();
  if (a === 'ka-gap') {
    const i = $('#ka'); if (!i) return;
    const p = i.selectionStart ?? i.value.length, q = i.selectionEnd ?? p;
    const pad = (p > 0 && i.value[p - 1] !== ' ' ? ' ' : '') + 'NAME' + (i.value[q] === ' ' ? '' : ' ');
    i.setRangeText(pad, p, q, 'end'); i.focus();
    KA.draft = i.value; updateKatalog();
    return;
  }
  if (['start', 'skip', 'next', 'again', 'pass'].includes(a)) return act(a);
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.shiftKey) return;
  const id = e.target.id;
  if (id === 'nm' || id === 'cd') { e.preventDefault(); go(id === 'nm' && !$('#cd').value.trim()); }
  else if (id === 'ka') { e.preventDefault(); addKatalog(); }
  else if (id === 'tx') { e.preventDefault(); const b = document.querySelector('[data-act=answer],[data-act=bluff]'); if (b) b.click(); }
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'ka') { KA.draft = e.target.value; if (KA.msg && !KA.busy) KA.msg = ''; updateKatalog(); }
});

document.addEventListener('change', (e) => {
  if (!S || !S.isHost || S.phase !== 'lobby') return;
  if (e.target.id === 'md') act('settings', { mode: e.target.value });
  if (e.target.id === 'rn') act('settings', { rounds: +e.target.value });
  if (e.target.id === 'fk') act('settings', { fakes: e.target.checked });
  if (e.target.id === 'nv') act('settings', { nerv: e.target.value });
});

window.addEventListener('hashchange', () => {
  const h = location.hash.slice(1).toUpperCase();
  if (!sess && /^[A-Z]{4}$/.test(h)) { pre = h; redraw(); }
});

// Töne dürfen erst nach einer Eingabe starten, deshalb Audio beim ersten Tippen freischalten.
for (const t of ['pointerdown', 'keydown', 'touchend']) document.addEventListener(t, audio, { passive: true });
nervInit(schreibtGerade);

// ---------- Start: alte Sitzung wieder aufnehmen ----------
(async () => {
  render();
  const s = LS.s;
  if (s && s.code && s.token && Date.now() - (s.t || 0) < SESSION_MAX_AGE && (!pre || pre === s.code)) {
    try { await api(`/api/rooms/${s.code}/resume`, {}, s.token); startSession(s.code, s.token); }
    catch (e) { if (e.status === 401 || e.status === 404) { delete LS.s; saveLS(); } }
    redraw();
  }
})();
