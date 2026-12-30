const { E, rpc, assetBytes } = require('./_lib');
const O = require('./_ordner');

const TOKEN = () => E.BEEKEEPER_TOKEN || E.BEEKEEPER_API_TOKEN || '';
const BASE = () => String(E.BEEKEEPER_URL || '').replace(/\/+$/, '').replace(/^(?!https?:\/\/)/, 'https://');
const MEMBERS = () => String(E.BEEKEEPER_MEMBERS || '').split(/[\s,;]+/).filter(Boolean);
const LANGS = ['de', 'en', 'it', 'es', 'pt'];
const LANGNAME = { de: 'Deutsch', en: 'English', it: 'Italiano', es: 'Español', pt: 'Português' };

async function call(method, path, opt = {}) {
  const headers = { Authorization: 'Token ' + TOKEN(), Accept: /^\/api\/2\/chats/.test(path) ? 'application/json, application/vnd.io.beekeeper.chats+json;version=1' : 'application/json' };
  let body;
  if (opt.json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(opt.json); }
  if (opt.form) body = opt.form;
  const r = await fetch(BASE() + path, { method, headers, body });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch (e) {}
  return { status: r.status, ok: r.status >= 200 && r.status < 300, text, json };
}
const avatarOf = u => { const a = u.avatar || u.avatar_url || u.profile_picture || u.picture || u.photo || ''; return typeof a === 'string' ? a : (a && (a.url || a.large || a.medium || a.small)) || ''; };
const nameOf = u => [u.firstname || u.first_name, u.lastname || u.last_name].filter(Boolean).join(' ') || u.display_name || u.name || '';
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z\s-]/g, ' ').split(/[\s-]+/).filter(Boolean);
async function allUsers() {
  const out = [], seen = new Set();
  for (let page = 0; page < 10; page++) {
    const r = await call('GET', '/api/2/users?limit=200&offset=' + page * 200);
    if (!r.ok) { if (page === 0) throw new Error('Benutzerliste nicht lesbar (Status ' + r.status + ')'); break; }
    const arr = Array.isArray(r.json) ? r.json : (r.json && (r.json.users || r.json.items || r.json.results || r.json.data)) || [];
    let neu = 0; arr.forEach(u => { const id = u.id || u.user_id || u.userid; if (id && !seen.has(String(id))) { seen.add(String(id)); neu++; out.push({ id, name: nameOf(u), avatar: avatarOf(u) }); } });
    if (arr.length < 200 || !neu) break;
  }
  return out;
}
function matchUser(users, name) {
  const t = norm(name); if (!t.length) return null;
  const full = t.join(' '), cand = users.map(u => ({ u, n: norm(u.name) }));
  let hit = cand.filter(c => c.n.join(' ') === full);
  if (hit.length !== 1) hit = cand.filter(c => t.every(w => c.n.includes(w)));
  if (hit.length !== 1 && t.length > 1) hit = cand.filter(c => c.n.includes(t[0]) && c.n.includes(t[t.length - 1]));
  return hit.length === 1 ? hit[0].u : null;
}
async function profileAvatar(id) { const r = await call('GET', '/api/2/profiles/' + encodeURIComponent(id)); return r.ok && r.json ? avatarOf(r.json.user || r.json) : ''; }
const short = r => String(r.text || '').replace(/\s+/g, ' ').slice(0, 300);
const fail = (res, error, extra) => res.status(200).json(Object.assign({ ok: false, error }, extra || {}));

async function uploadPdf(name, buf) {
  const fd = new FormData();
  fd.append('file', new Blob([buf], { type: 'application/pdf' }), name);
  return call('POST', '/api/2/files', { form: fd });
}

module.exports = async (b, res) => {
  try {
    if (!TOKEN()) return fail(res, 'Kein Beekeeper-Token in Vercel hinterlegt (BEEKEEPER_TOKEN)');
    if (!E.BEEKEEPER_URL) return fail(res, 'Keine Beekeeper-Adresse in Vercel hinterlegt (BEEKEEPER_URL, z. B. https://firma.beekeeper.io)');
    const act = b.action;

    if (act === 'test') {
      const r = await call('GET', '/api/2/users?limit=1');
      const isJson = r.json !== null;
      if (r.ok && !isJson) return res.status(200).json({ ok: false, members: MEMBERS().length, error: 'BEEKEEPER_URL ist falsch: die Adresse liefert eine Webseite statt der API. Richtig ist https://clean-service.ch.beekeeper.io', status: r.status, antwort: short(r) });
      return res.status(200).json({ ok: r.ok, members: MEMBERS().length, error: r.ok ? undefined : (r.status === 401 || r.status === 403 ? 'Beekeeper lehnt den Token ab' : 'Beekeeper antwortet mit Status ' + r.status), status: r.status, antwort: short(r) });
    }

    if (act === 'users') {
      const r = await call('GET', '/api/2/users?limit=200');
      if (!r.ok) return fail(res, 'Benutzerliste nicht lesbar (Status ' + r.status + ')', { antwort: short(r) });
      const arr = Array.isArray(r.json) ? r.json : (r.json && (r.json.users || r.json.items || r.json.results || r.json.data)) || [];
      const q = String(b.q || '').toLowerCase();
      const list = arr.map(u => ({ id: u.id || u.user_id || u.userid, name: nameOf(u), avatar: avatarOf(u), username: u.username || u.email || '' })).filter(u => u.id && (!q || (u.name + ' ' + u.username).toLowerCase().includes(q)));
      return res.status(200).json({ ok: true, users: list.slice(0, 50) });
    }

    if (act === 'upload') {
      const nr = O.safeNr(b.nr), lang = String(b.lang || '');
      if (!nr || !LANGS.includes(lang)) return fail(res, 'Angaben fehlen');
      /* Hotelservice: das PDF wurde auf dem Server erstellt (api/pdf, htmlStash) und liegt als tmp-Ablage bereit */
      if (b.stash) { if (!/^tmp-[\w\-]+$/.test(b.stash)) return fail(res, 'Ablage ungültig'); const a = await assetBytes(b.stash); if (!a) return fail(res, 'PDF nicht gefunden'); const CH = 600000, tot = Math.max(1, Math.ceil(a.b64.length / CH)); for (let i = 0; i < tot; i++) await rpc('api_asset_put', { p_name: 'bk-lv-' + nr + '-' + lang, p_ctype: 'application/pdf', p_idx: i, p_total: tot, p_b64: a.b64.slice(i * CH, (i + 1) * CH) }); return res.status(200).json({ ok: true }); }
      await rpc('api_asset_put', { p_name: 'bk-lv-' + nr + '-' + lang, p_ctype: 'application/pdf', p_idx: +b.idx || 0, p_total: +b.total || 1, p_b64: b.b64 });
      return res.status(200).json({ ok: true });
    }

    if (act === 'chat') {
      const nr = O.safeNr(b.nr), firma = String(b.firma || '').trim();
      if (!nr || !firma) return fail(res, 'Offertnummer und Firma fehlen');
      /* Hotelservice hat ein eigenes Chat-Team: aus den Hotel-Einstellungen (b.members) oder BEEKEEPER_MEMBERS_HOTEL */
      const hotel = b.team === 'hotel', own = hotel ? (Array.isArray(b.members) ? b.members : []).map(x => String(x || '').trim()).filter(x => /^[\w\-]{6,80}$/.test(x)).slice(0, 30) : [];
      const mem = hotel ? (own.length ? own : String(E.BEEKEEPER_MEMBERS_HOTEL || '').split(/[\s,;]+/).filter(Boolean)) : MEMBERS();
      if (!mem.length) return fail(res, hotel ? 'Kein Chat-Team für den Hotelservice hinterlegt. Bitte in den Hotel-Einstellungen unter «Beekeeper-Chat» die Mitglieder wählen.' : 'Keine Chat-Mitglieder hinterlegt (BEEKEEPER_MEMBERS in Vercel: Benutzer-IDs, durch Komma getrennt)');
      /* Objektleitung der Offerte (z. B. Diogo Pereira): kommt zusätzlich zum festen Team in den Chat. Das Konto wird über den Namen gesucht; fehlt es, entsteht der Chat trotzdem und der Hinweis steht bei den Fehlern. */
      let olNote = '', olAdded = '';
      const olName = hotel ? '' : String(b.ol || '').trim().slice(0, 80);
      if (olName) {
        try { const u = matchUser(await allUsers(), olName);
          if (!u) olNote = 'Objektleitung «' + olName + '» wurde in Beekeeper nicht eindeutig gefunden und ist nicht im Chat';
          else if (!mem.map(String).includes(String(u.id))) { mem.push(String(u.id)); olAdded = u.name || olName; }
        } catch (e) { olNote = 'Objektleitung «' + olName + '» konnte nicht gesucht werden (' + String(e.message || e).slice(0, 100) + ') und ist nicht im Chat'; }
      }
      const title = (firma + ' – ' + nr).slice(0, 100);
      const desc = String(b.objekt || '').slice(0, 300);
      const c = await call('POST', '/api/2/chats/groups', { json: { title, description: desc || undefined, members: mem.map(id => ({ user_id: id, role: 'ADMIN' })) } });
      // Antwortform von Beekeeper ist nicht fest: Chat-ID in gängigen Feldern und verschachtelt suchen
      const findId = (j, d = 0) => {
        if (!j || typeof j !== 'object' || d > 3) return null;
        for (const k of ['id', 'chat_id', 'chatId', 'conversation_id', 'group_id', 'groupId']) if (j[k] != null && j[k] !== '' && typeof j[k] !== 'object') return j[k];
        for (const k of ['chat', 'group', 'conversation', 'data', 'result', 'item']) { const r = findId(j[k], d + 1); if (r != null) return r; }
        return null;
      };
      const chatId = findId(c.json);
      if (c.ok && c.json === null) return fail(res, 'BEEKEEPER_URL ist falsch: Beekeeper liefert eine Webseite statt der API. Richtig ist https://clean-service.ch.beekeeper.io');
      if (!c.ok || !chatId) return fail(res, 'Gruppenchat konnte nicht erstellt werden (Status ' + c.status + '): ' + short(c), { antwort: short(c) });
      const sent = [], errors = olNote ? [olNote] : [];
      const intro = String(b.text || '').slice(0, 2000);
      if (intro) { const m = await call('POST', '/api/2/chats/groups/' + encodeURIComponent(chatId) + '/messages', { json: { body: intro } }); if (!m.ok) errors.push('Begrüssung: ' + m.status + ' ' + short(m)); }
      for (const lang of LANGS) {
        const a = await assetBytes('bk-lv-' + nr + '-' + lang);
        if (!a) { errors.push(lang + ': PDF fehlt'); continue; }
        const fname = 'Leistungsverzeichnis_' + nr + '_' + lang.toUpperCase() + '.pdf';
        const u = await uploadPdf(fname, a.buf);
        if (!u.ok || !u.json) { errors.push(lang + ': Upload ' + u.status + ' ' + short(u)); continue; }
        const m = await call('POST', '/api/2/chats/groups/' + encodeURIComponent(chatId) + '/messages', { json: { body: 'Leistungsverzeichnis ' + LANGNAME[lang], attachment: u.json } });
        if (m.ok) sent.push(lang); else errors.push(lang + ': Nachricht ' + m.status + ' ' + short(m));
      }
      return res.status(200).json({ ok: true, chatId, title, sent, errors, partial: errors.length > 0, olAdded });
    }

    /* Vakanzen: Bewerberinnen den Beekeeper-Konten zuordnen (Name → Konto + Profilbild) */
    if (act === 'match') {
      const names = (Array.isArray(b.names) ? b.names : []).slice(0, 40);
      const users = await allUsers();
      const out = [];
      for (const n of names) { const u = matchUser(users, n); if (u && !u.avatar) u.avatar = await profileAvatar(u.id).catch(() => ''); out.push(u ? { id: u.id, name: u.name, avatar: u.avatar } : null); }
      return res.status(200).json({ ok: true, users: out });
    }

    /* Vakanzen: ausgewählte Raumpflegerin in den Kunden-Gruppenchat aufnehmen und Startnachricht senden */
    if (act === 'addMember') {
      const chat = encodeURIComponent(String(b.chatId || '')); let uid = String(b.userId || '');
      /* statt der Konto-ID geht auch der Name (z. B. neue Objektleitung nach einer Übergabe) */
      if (!uid && b.name) { const u = matchUser(await allUsers(), String(b.name).slice(0, 80)); if (!u) return fail(res, '«' + String(b.name).slice(0, 80) + '» wurde in Beekeeper nicht eindeutig gefunden'); uid = String(u.id); }
      if (!chat || !uid) return fail(res, 'Chat oder Person fehlt');
      const tries = [
        () => call('PUT', '/api/2/chats/groups/' + chat + '/members/' + encodeURIComponent(uid), { json: { role: 'MEMBER' } }),
        () => call('POST', '/api/2/chats/groups/' + chat + '/members', { json: { user_id: uid, role: 'MEMBER' } }),
        () => call('POST', '/api/2/chats/groups/' + chat + '/members', { json: { members: [{ user_id: uid, role: 'MEMBER' }] } }),
      ];
      let added = null, last = null;
      for (const t of tries) { const r = await t(); last = r; if (r.ok) { added = r; break; } if (r.status === 401 || r.status === 403) break; }
      if (!added) return fail(res, 'Person konnte nicht zum Gruppenchat hinzugefügt werden (Status ' + (last && last.status) + '): ' + short(last || {}));
      if (b.text) { const m = await call('POST', '/api/2/chats/groups/' + chat + '/messages', { json: { body: String(b.text).slice(0, 2000) } }); if (!m.ok) return res.status(200).json({ ok: true, warn: 'Hinzugefügt, Nachricht aber nicht gesendet (' + m.status + ')' }); }
      return res.status(200).json({ ok: true });
    }

    /* Anpassungsvertrag: bestehenden Kunden-Gruppenchat suchen (Name) oder prüfen (ID oder Link). Beekeeper kennt je nach Version andere Listen-Adressen, darum mehrere Versuche. */
    if (act === 'chatFind') {
      const q = String(b.q || '').trim(); if (q.length < 2) return fail(res, 'Bitte mindestens zwei Buchstaben eingeben');
      const r = await findChats(q);
      return res.status(200).json({ ok: true, chats: r.chats.slice(0, 20), via: r.via, tried: r.tried });
    }
    if (act === 'chatAuto') { const a = await autoChat({ nr: b.nr, firma: b.firma }); return res.status(200).json({ ok: true, chat: a.chat, why: a.why }); }
    if (act === 'chatCheck') {
      const id = chatIdOf(b.chatId); if (!id) return fail(res, 'Chat-ID oder Link fehlt');
      const g = await call('GET', '/api/2/chats/groups/' + encodeURIComponent(id));
      if (!g.ok || !g.json) return fail(res, g.status === 404 ? 'Diesen Chat gibt es nicht, oder das Tool ist dort nicht Mitglied.' : 'Chat nicht lesbar (Status ' + g.status + '): ' + short(g));
      const j = g.json.chat || g.json.group || g.json;
      return res.status(200).json({ ok: true, chat: { id, title: j.title || j.name || '' } });
    }

    /* Startgespräch: Beschreibung des Kunden-Gruppenchats setzen (max. 300 Zeichen) */
    if (act === 'desc') {
      const chat = encodeURIComponent(String(b.chatId || '')), d = String(b.description || '').slice(0, 300);
      if (!chat || !d) return fail(res, 'Chat oder Beschreibung fehlt');
      const tries = [() => call('PATCH', '/api/2/chats/groups/' + chat, { json: { description: d } })];
      /* PUT ersetzt den ganzen Chat: nur wenn der Titel bekannt ist, sonst ginge er verloren */
      if (b.title) tries.push(() => call('PUT', '/api/2/chats/groups/' + chat, { json: { description: d, title: String(b.title) } }));
      let last = null, lied = false;
      for (const t of tries) { const r = await t(); last = r;
        if (r.ok) { const j = r.json && (r.json.chat || r.json.group || r.json), back = j && typeof j.description === 'string' ? j.description : null;
          /* Beekeeper meldet «ok», hat aber einen anderen Text gespeichert: als Fehler behandeln */
          if (back !== null && back.trim() !== d.trim()) { lied = true; last = { status: 200, json: null, text: 'Beekeeper hat den Text nicht übernommen' }; continue; }
          return res.status(200).json({ ok: true, verified: back !== null, title: (j && (j.title || j.name)) || '' }); }
        if (r.status === 401 || r.status === 403) break; }
      if (lied) return fail(res, 'Beekeeper hat den Text nicht übernommen (meldet Erfolg, zeigt aber einen anderen Text)');
      return fail(res, (last && (last.status === 401 || last.status === 403 || last.status === 404) ? 'Das Tool ist in diesem Chat nicht Mitglied oder nicht Admin' : 'Beschreibung nicht gesetzt') + ' (Status ' + (last && last.status) + '): ' + short(last || {}));
    }

    /* Prüfung ohne sichtbare Änderung: aktuelle Beschreibung lesen und unverändert zurückschreiben */
    if (act === 'descCheck') {
      const chat = encodeURIComponent(String(b.chatId || ''));
      const g = await call('GET', '/api/2/chats/groups/' + chat);
      if (!g.ok || !g.json) return fail(res, 'Chat nicht lesbar (Status ' + g.status + '): ' + short(g));
      const j = g.json.chat || g.json.group || g.json, cur = typeof j.description === 'string' ? j.description : null;
      if (cur === null) return res.status(200).json({ ok: false, error: 'Beekeeper liefert kein Feld «description»', keys: Object.keys(j).slice(0, 30) });
      for (const m of ['PUT', 'PATCH']) { const r = await call(m, '/api/2/chats/groups/' + chat, { json: { description: cur } }); if (r.ok) return res.status(200).json({ ok: true, via: m, len: cur.length }); if (r.status === 401 || r.status === 403) return fail(res, 'Beekeeper verweigert das Ändern (Status ' + r.status + ')'); }
      return fail(res, 'Ändern nicht möglich');
    }

    /* Vakanzen: Absage als Einzelnachricht (Ersatzweg: kleiner Chat nur mit dieser Person) */
    if (act === 'dm') {
      const uid = String(b.userId || ''), text = String(b.text || '').slice(0, 2000);
      if (!uid || !text) return fail(res, 'Person oder Text fehlt');
      const d = await call('POST', '/api/2/chats/users/' + encodeURIComponent(uid) + '/messages', { json: { body: text } });
      if (d.ok) return res.status(200).json({ ok: true, via: 'direct' });
      if (d.status === 401 || d.status === 403) return fail(res, 'Beekeeper erlaubt keine Einzelnachrichten mit diesem Token (Status ' + d.status + ')');
      const c = await call('POST', '/api/2/chats/groups', { json: { title: 'Clean Service – Bewerbung', members: [{ user_id: uid, role: 'MEMBER' }] } });
      const cid = c.json && (c.json.id || c.json.chat_id || (c.json.chat && c.json.chat.id));
      if (!c.ok || !cid) return fail(res, 'Absage nicht zustellbar (Status ' + d.status + ' / ' + c.status + '): ' + short(c));
      const m = await call('POST', '/api/2/chats/groups/' + encodeURIComponent(cid) + '/messages', { json: { body: text } });
      return m.ok ? res.status(200).json({ ok: true, via: 'chat' }) : fail(res, 'Absage nicht gesendet (Status ' + m.status + ')');
    }

    return fail(res, 'Unbekannte Aktion');
  } catch (e) { return fail(res, 'Fehler: ' + (e && e.message)); }
};

/* ---------- Anpassungsvertrag: Kundenchat finden und Dokumente hineinsenden ---------- */
/* Aus einer ID oder einem Beekeeper-Link die Chat-ID lesen (letzter Abschnitt, der wie eine ID aussieht) */
function chatIdOf(v) {
  const s = String(v || '').trim(); if (!s) return '';
  if (/^[\w\-]{6,80}$/.test(s) && !/^https?:/i.test(s)) return s;
  const parts = s.split(/[/?#&=]+/).filter(Boolean).reverse();
  return parts.find(p => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(p)) || parts.find(p => /^\d{3,}$/.test(p)) || '';
}
const listOf = j => Array.isArray(j) ? j : (j && (j.chats || j.groups || j.conversations || j.items || j.results || j.data)) || [];
async function findChats(q) {
  const words = norm(q), hit = t => { const n = norm(t).join(' '); return words.every(w => n.includes(w)); };
  const enc = encodeURIComponent(q), tried = [];
  const paths = ['/api/2/chats/groups?limit=200&query=' + enc, '/api/2/chats/groups?limit=200&title=' + enc, '/api/2/chats/groups?limit=200', '/api/2/chats?limit=200&query=' + enc, '/api/2/chats?limit=200', '/api/2/conversations?limit=200'];
  for (const p of paths) {
    const r = await call('GET', p); tried.push(p.split('?')[0] + ' → ' + r.status);
    if (r.status === 401 || r.status === 403) break;
    if (!r.ok || r.json === null) continue;
    const chats = listOf(r.json).map(c => { const x = c.chat || c.group || c; return { id: x.id || x.chat_id || x.conversation_id || '', title: x.title || x.name || '', n: x.member_count || (Array.isArray(x.members) ? x.members.length : undefined) }; }).filter(c => c.id && c.title && hit(c.title));
    if (chats.length) return { chats, via: p.split('?')[0], tried };
  }
  return { chats: [], via: '', tried };
}
/* Text und PDF-Dateien in einen bestehenden Gruppenchat senden. files: [{ name, buf, label }] */
async function sendToChat(chatId, text, files) {
  const chat = encodeURIComponent(String(chatId || '')), sent = [], errors = [];
  if (!TOKEN() || !E.BEEKEEPER_URL) return { sent, errors: ['Beekeeper ist nicht eingerichtet'] };
  if (!chat) return { sent, errors: ['Kein Kundenchat hinterlegt'] };
  /* Der Text kann aus mehreren Nachrichten bestehen (Trenner @@NEXT@@, z. B. je Sprache eine): jede geht einzeln raus. In «sent» zählt der Text als ein Eintrag. */
  const parts = String(text || '').split(/\n?@@NEXT@@\n?/).map(x => x.trim()).filter(Boolean); let tOk = parts.length > 0;
  for (const part of parts) { const m = await call('POST', '/api/2/chats/groups/' + chat + '/messages', { json: { body: part.slice(0, 4000) } }); if (!m.ok) { tOk = false; errors.push('Nachricht: ' + m.status + ' ' + short(m)); if (m.status === 401 || m.status === 403 || m.status === 404) return { sent, errors }; } }
  if (tOk) sent.push('text');
  for (const f of files || []) {
    const u = await uploadPdf(f.name, f.buf);
    if (!u.ok || !u.json) { errors.push(f.label + ': Upload ' + u.status + ' ' + short(u)); continue; }
    const m = await call('POST', '/api/2/chats/groups/' + chat + '/messages', { json: { body: f.label, attachment: u.json } });
    if (m.ok) sent.push(f.label); else errors.push(f.label + ': Nachricht ' + m.status + ' ' + short(m));
  }
  return { sent, errors };
}
/* Kundenchat automatisch finden: über den Firmennamen (ohne Rechtsform). Nur ein eindeutiger Treffer zählt; bei mehreren entscheidet die Objektnummer im Chat-Titel.
   Lieber kein Chat als der falsche: Bei 0 oder mehreren Treffern ohne klare Zuordnung gibt es keinen Chat und einen Grund. */
async function autoChat({ nr, firma }) {
  if (!TOKEN() || !E.BEEKEEPER_URL) return { chat: null, why: 'Beekeeper ist nicht eingerichtet' };
  const core = String(firma || '').replace(/\b(AG|GmbH|SA|S\.A\.|Sàrl|Sarl|KlG|KG|Genossenschaft|Stiftung|Verein|Inc\.?|Ltd\.?)\b/gi, ' ').replace(/[&+]/g, ' ').replace(/\s+/g, ' ').trim();
  if (norm(core).join('').length < 3) return { chat: null, why: 'Kein Firmenname für die Suche' };
  let r; try { r = await findChats(core); } catch (e) { return { chat: null, why: 'Suche fehlgeschlagen: ' + String(e.message || e).slice(0, 120) }; }
  const c = r.chats || [], n = String(nr || '').trim(), hasNr = t => n.length >= 3 && new RegExp('(^|[^0-9A-Za-z])' + n.replace(/[^\w]/g, '\\$&') + '($|[^0-9A-Za-z])').test(String(t || ''));
  const pick = x => ({ chat: { id: String(x.id), title: String(x.title || ''), auto: true }, why: '' });
  if (c.length === 1) return pick(c[0]);
  if (c.length > 1) { const byNr = c.filter(x => hasNr(x.title)); if (byNr.length === 1) return pick(byNr[0]); return { chat: null, why: c.length + ' Chats passen zu «' + core + '», keiner eindeutig' }; }
  return { chat: null, why: 'Kein Chat mit «' + core + '» im Titel gefunden (das Tool sieht nur Chats, in denen es Mitglied ist)' };
}
module.exports.autoChat = autoChat;
module.exports.sendToChat = sendToChat;
module.exports.chatIdOf = chatIdOf;
