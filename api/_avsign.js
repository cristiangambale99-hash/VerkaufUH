/* Anpassungsvertrag online unterzeichnen.
   Ablauf: Die App legt beim Versand den Vertrag (PDF), das Leistungsverzeichnis ohne Preise in DE/ES/PT und eine
   Kurzfassung ab (avs-<key>, key = av-<Objekt-ID>) und setzt den Knopf in die Mail. Der Kunde öffnet /a/<key>-<schlüssel>,
   prüft die Änderungen und unterschreibt. Danach: unterschriebener Vertrag an Kunde und unterhalt@, Status im
   Verkaufstool «Unterschrieben», und das angepasste Leistungsverzeichnis geht mit einer Info in den Kundenchat (Beekeeper). */
const crypto = require('crypto');
const { rpc, assetBytes, sendMail, E } = require('./_lib');
const O = require('./_ordner');
const A = require('./_annahme');

const esc = O.esc;
const okKey = k => /^av-[\w\-]{3,60}$/.test(String(k || '')) ? String(k) : '';
const urlOf = key => O.base() + '/a/' + A.idOf(key);
async function getJson(name) { try { const a = await assetBytes(name); return a ? JSON.parse(a.buf.toString('utf8')) : null; } catch (e) { return null; } }
const putJson = (name, obj) => O.putAsset(name, 'application/json', Buffer.from(JSON.stringify(obj)));
const PARTS = ['pdf', 'lv-de', 'lv-es', 'lv-pt', 'signed'];   /* signed: unterschriebener Vertrag, den das Admin-Team von Hand hochlädt */
const LVNAME = { de: 'Deutsch', es: 'Español', pt: 'Português' };
const chf = n => (Math.round((+n || 0) * 100) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, "'");
const isMail = x => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x || '');
function nowTxt() {
  const p = {}; new Intl.DateTimeFormat('de-CH', { timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date()).forEach(x => { p[x.type] = x.value; });
  return { day: `${p.year}-${p.month}-${p.day}`, txt: `${p.day}.${p.month}.${p.year}, ${p.hour}:${p.minute} Uhr` };
}

/* ---------- Aktionen der App (angemeldet) ---------- */
async function priv(b, res) {
  const key = okKey(b.key); if (!key) return res.status(400).json({ error: 'key' });
  if (b.avs === 'up') {
    if (!PARTS.includes(b.part) || !b.b64) return res.status(400).json({ error: 'part' });
    await rpc('api_asset_put', { p_name: 'avs-' + b.part + '-' + key, p_ctype: 'application/pdf', p_idx: +b.idx || 0, p_total: +b.total || 1, p_b64: b.b64 });
    return res.status(200).json({ ok: true });
  }
  if (b.avs === 'put') {
    const s = b.snap; if (!s || typeof s !== 'object') return res.status(400).json({ error: 'snap' });
    s.key = key; s.updated = new Date().toISOString();
    await putJson('avs-' + key, s);
    /* Neuer Versand nach einer Änderung: eine frühere Unterschrift gilt nicht für den neuen Stand */
    if (b.reset) { for (const n of ['avs-res-', 'avs-signed-', 'avs-part-']) { try { await rpc('api_asset_del', { p_name: n + key }); } catch (e) {} } }
    return res.status(200).json({ ok: true, url: urlOf(key), done: !!(await getJson('avs-res-' + key)) });
  }
  if (b.avs === 'chat') { const s = await getJson('avs-' + key); if (s) { s.chat = b.chat && b.chat.id ? { id: String(b.chat.id), title: String(b.chat.title || '') } : null; if (typeof b.bkText === 'string' && b.bkText.trim()) s.bkText = b.bkText.slice(0, 13000); await putJson('avs-' + key, s); } return res.status(200).json({ ok: true, snap: !!s }); }
  /* Team nachträglich im Kundenchat informieren (angemeldet, auf Knopfdruck): Info und die drei Leistungsverzeichnisse, die die App vorher frisch hochlädt */
  if (b.avs === 'inform') {
    const s = (await getJson('avs-' + key)) || {}, chat = b.chat && b.chat.id ? { id: String(b.chat.id), title: String(b.chat.title || '') } : null;
    const cs = { chat, objId: s.objId || String(b.objId || '').replace(/[^\w\-]/g, ''), firma: s.firma || String(b.firma || '').slice(0, 160), bkText: typeof b.bkText === 'string' && b.bkText.trim() ? b.bkText.slice(0, 13000) : s.bkText || '', nr: s.nr || String(b.nr || '').slice(0, 40) };
    const bk = await chatSend(cs, key, nowTxt().day);
    if (s.objId && cs.chat && cs.chat.id) { s.chat = cs.chat; try { await putJson('avs-' + key, s); } catch (e) {} }
    return res.status(200).json({ ok: true, bk, chat: (cs.chat && cs.chat.id && cs.chat) || null });
  }
  if (b.avs === 'manual') return manual(b, key, res);
  if (b.avs === 'res') { const r = await getJson('avs-res-' + key); if (r) delete r.sig; return res.status(200).json({ res: r || null, url: urlOf(key) }); }
  res.status(400).json({ error: 'Aktion unbekannt' });
}

/* Info an das Team und Leistungsverzeichnis ohne Preise (DE, ES, PT) in den Kundenchat */
/* Kundenchat bestimmen, ohne dass ihn jemand suchen muss: 1. beim Vertrag hinterlegt, 2. Gruppenchat des Objekts aus dem Verkaufstool, 3. automatische Suche über den Firmennamen */
async function chatOf(s) {
  if (s.chat && s.chat.id) return { chat: s.chat, why: '' };
  let firma = s.firma || '', nr = s.nr || '';
  try { const o = s.objId ? await rpc('api_doc_get', { p_path: 'objects/' + s.objId }) : null;
    if (o && o.bk && o.bk.chatId) return { chat: { id: String(o.bk.chatId), title: String(o.bk.title || ''), auto: true }, why: '' };
    if (o && !firma && o.customerId) { const c = await rpc('api_doc_get', { p_path: 'customers/' + o.customerId }); firma = (c && c.firma) || ''; }
    if (o && !nr) nr = o.nr || o.objNr || '';
  } catch (e) {}
  try { return await require('./_beekeeper').autoChat({ nr, firma }); } catch (e) { return { chat: null, why: String(e.message || e).slice(0, 160) }; }
}
async function chatSend(s, key, day) {
  let bk = { sent: [], errors: ['Kein Kundenchat hinterlegt'] };
  if (!(s.chat && s.chat.id)) { const a = await chatOf(s); if (a.chat) s.chat = a.chat; else bk.errors = ['Kein Kundenchat gefunden' + (a.why ? ': ' + a.why : '')]; }
  if (s.chat && s.chat.id) {
    try {
      const files = [];
      for (const l of ['de', 'es', 'pt']) { const a = await assetBytes('avs-lv-' + l + '-' + key); if (a) files.push({ name: 'Leistungsverzeichnis_' + (s.nr || key) + '_' + l.toUpperCase() + '.pdf', buf: a.buf, label: 'Leistungsverzeichnis ' + LVNAME[l] }); }
      bk = await require('./_beekeeper').sendToChat(s.chat.id, s.bkText || '', files);
      if (files.length < 3) bk.errors.push('Es lagen nur ' + files.length + ' von 3 Leistungsverzeichnissen bereit');
    } catch (e) { bk = { sent: [], errors: ['Beekeeper: ' + String(e.message || e).slice(0, 200)] }; }
  }
  bk.at = day; bk.chat = (s.chat && s.chat.title) || '';
  return bk;
}
const priceSameOf = s => !(+s.erweiterung) && !(Array.isArray(s.extras) && s.extras.some(x => +(x && x.b)));
const internTo = () => [E.MAIL_REPLY_TO ? String(E.MAIL_REPLY_TO).replace(/^.*<([^>]+)>.*$/, '$1') : 'unterhalt@clean-service.ch'].filter(isMail);

/* ---------- Von Hand erfassen (angemeldet): Der Kunde hat den Vertrag als PDF per E-Mail oder auf Papier unterschrieben ----------
   Setzt das Ergebnis wie bei der Online-Unterschrift (der Link des Kunden zeigt danach «bereits unterzeichnet»), informiert auf Wunsch
   den Kundenchat und unterhalt@. Den Status im Verkaufstool schreibt die App selbst. Der Kunde erhält keine Mail. */
async function manual(b, key, res) {
  const s = await getJson('avs-' + key); if (!s) return res.status(404).json({ error: 'Zu diesem Vertrag liegt kein Versand zur Unterschrift vor.' });
  if (await getJson('avs-res-' + key)) return res.status(409).json({ error: 'Der Vertrag ist bereits als unterschrieben erfasst.' });
  const name = String(b.name || '').trim().slice(0, 160); if (name.length < 3) return res.status(400).json({ error: 'Bitte eintragen, wer unterschrieben hat.' });
  const now = nowTxt(), day = /^\d{4}-\d\d-\d\d$/.test(String(b.day || '')) && String(b.day) <= now.day ? String(b.day) : now.day, atTxt = day.split('-').reverse().join('.');
  const weg = b.weg === 'post' ? 'post' : 'mail', wegTxt = weg === 'post' ? 'per Post' : 'per E-Mail';
  let signedPdfBuf = null;
  if (b.pdf) { const a = await assetBytes('avs-signed-' + key); if (a && a.buf && a.buf.slice(0, 5).toString('latin1') === '%PDF-') signedPdfBuf = a.buf; else return res.status(400).json({ error: 'Das hochgeladene Dokument ist kein gültiges PDF.' }); }
  else { try { await rpc('api_asset_del', { p_name: 'avs-signed-' + key }); } catch (e) {} }
  const ref = 'HAND-' + crypto.createHash('sha256').update([key, name, day, Date.now()].join('|')).digest('hex').slice(0, 8).toUpperCase();
  await putJson('avs-res-' + key, { key, nr: s.nr, objId: s.objId, name, funktion: '', email: '', at: new Date().toISOString(), day, atTxt, ref, manual: true, weg });
  const signed = Object.assign({ at: day, atTxt, name, funktion: '', email: '', ref, manual: true, weg, tot: +s.tot || 0, vbTxt: s.vbTxt || '' }, signedPdfBuf ? { pdf: urlOf(key) + '/vertrag' } : {});
  const bk = b.chat ? await chatSend(s, key, now.day) : null;
  let mail = null;
  if (b.intern) {
    const priceSame = priceSameOf(s);
    const bkTxt = !b.chat ? 'Kundenchat: Das Team wurde nicht über das Tool informiert. Bitte bei Bedarf von Hand informieren.' : !(s.chat && s.chat.id) ? 'Kundenchat: Das Tool hat keinen eindeutigen Chat zu diesem Kunden gefunden' + (bk && bk.errors && bk.errors[0] ? ' (' + bk.errors[0] + ')' : '') + '. Bitte das Team von Hand informieren oder den Chat im Verkaufstool beim Vertrag wählen und «Jetzt an das Team senden» klicken.' : bk.errors.length ? `Kundenchat «${bk.chat}»: Nicht alles kam an. Bitte prüfen und das Team bei Bedarf von Hand informieren.\nFehler: ${bk.errors.join(' | ')}` : `Kundenchat «${bk.chat}»: Die Info an das Team und das Leistungsverzeichnis in Deutsch, Spanisch und Portugiesisch sind gesendet.`;
    const iText = `Guten Tag\n\nDer Anpassungsvertrag ${s.nr || ''} für ${s.firma || ''} liegt unterschrieben vor. Der Kunde hat ihn ${wegTxt} zurückgesendet, die Unterschrift wurde im Verkaufstool von Hand erfasst.${signedPdfBuf ? ' Der unterschriebene Vertrag ist angehängt.' : ''}\n\nUnterschrieben von: ${name}\nUnterschrieben am: ${atTxt}\nGültig ab: ${s.vbTxt || '–'}\n${priceSame ? 'Monatspauschale: CHF ' + chf(s.tot) + ' exkl. MwSt. (unverändert)' : 'Neue Monatspauschale: CHF ' + chf(s.tot) + ' exkl. MwSt.'}${s.aend ? '\n\nÄnderungen:\n' + s.aend : ''}\n\n${bkTxt}\n\nAufgabe für das Admin-Team Unterhaltsreinigung: ${priceSame ? 'Die Monatspauschale bleibt unverändert, für die Fakturierung ist in Aduna nichts anzupassen. Bitte die übrigen Änderungen aus dem Vertrag ab dem Gültigkeitsdatum in Aduna nachführen.' : 'Bitte die neue Monatspauschale ab dem Gültigkeitsdatum in Aduna für die Fakturierung anpassen.'}`;
    const att = signedPdfBuf ? [{ filename: 'Anpassungsvertrag_' + String(s.nr || key).replace(/[^\w\-]/g, '_') + '.pdf', content: signedPdfBuf.toString('base64') }] : undefined;
    try { await sendMail(Object.assign({ to: internTo(), subject: `Anpassungsvertrag unterzeichnet: ${s.nr || ''} · ${s.firma || ''}`, text: iText, kind: 'av-sign-intern', objectId: s.objId, lang: 'de', nocopy: true }, att ? { attachments: att } : {})); mail = true; } catch (e) { console.error('avsign manual mail', e && e.message); mail = false; }
  }
  res.status(200).json({ ok: true, signed, bk, mail, chat: (s.chat && s.chat.id && s.chat) || null });
}

/* ---------- Unterschriebenes PDF: Vertragsseite neu mit Unterschrift, dahinter die Beilagen unverändert ---------- */
/* r: eine Unterschrift oder bei zwei Unterzeichnern [erste, zweite] */
async function signedPdf(s, r, orig) {
  const RS = Array.isArray(r) ? r : [r]; r = RS[0];
  const nmOf = x => x.name + (x.funktion ? ', ' + x.funktion : ''), stOf = x => (RS.length > 1 ? 'Elektronisch am ' : 'Elektronisch unterzeichnet am ') + x.atTxt + ' · Ref. ' + x.ref;
  const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
  const src = await PDFDocument.load(orig, { ignoreEncryption: true }), out = await PDFDocument.create();
  const n0 = Math.max(1, Math.min(+s.avPages || 1, src.getPageCount()));
  let first = null;
  try {
    const R = require('./_render');
    const { pdf } = await R.render(require('./_av').html(Object.assign({}, s.av || {}, { sigK: r.sig, unterzeichner: nmOf(r), signTxt: stOf(r) }, RS[1] ? { sign2: true, sigK2: RS[1].sig, unterzeichner2: nmOf(RS[1]), signTxt2: stOf(RS[1]) } : {})));
    first = await PDFDocument.load(pdf);
  } catch (e) { console.error('avsign render', e && e.message); }
  if (first) { (await out.copyPages(first, first.getPageIndices())).forEach(p => out.addPage(p)); (await out.copyPages(src, src.getPageIndices().slice(n0))).forEach(p => out.addPage(p)); }
  else {
    /* Ersatzweg ohne Seitenaufbau: Original unverändert, am Schluss eine Unterschriftsseite */
    (await out.copyPages(src, src.getPageIndices())).forEach(p => out.addPage(p));
    const pg = out.addPage([595.28, 841.89]), F = await out.embedFont(StandardFonts.Helvetica), B = await out.embedFont(StandardFonts.HelveticaBold);
    const safe = (f, t) => Array.from(String(t == null ? '' : t)).map(ch => { try { f.encodeText(ch); return ch; } catch (e) { return '?'; } }).join('');
    const ink = rgb(0.09, 0.2, 0.23), mute = rgb(0.36, 0.45, 0.47); let y = 760;
    const txt = (t, o = {}) => pg.drawText(safe(o.b ? B : F, t), { x: 56, y, size: o.sz || 10.5, font: o.b ? B : F, color: o.c || ink });
    txt('Elektronische Unterschrift', { b: true, sz: 18 }); y -= 24; txt('Anpassungsvertrag ' + (s.nr || '') + ' · ' + (s.firma || ''), { c: mute }); y -= 40;
    for (const r of RS) {
      try { const sig = await out.embedPng(Buffer.from(r.sig.split(',')[1], 'base64')), q = sig.height / sig.width; let w = 240, h = w * q; if (h > 90) { h = 90; w = h / q; } pg.drawImage(sig, { x: 56, y: y - h, width: w, height: h }); y -= h + 6; } catch (e) { y -= 60; }
      pg.drawLine({ start: { x: 56, y }, end: { x: 316, y }, thickness: 0.8, color: ink }); y -= 16;
      txt(r.name + (r.funktion ? ', ' + r.funktion : ''), { b: true }); y -= 14; txt(s.firma || '', { c: mute, sz: 9.5 }); y -= 14;
      txt('Elektronisch unterzeichnet am ' + r.atTxt + ' · ' + r.email + ' · Ref. ' + r.ref, { c: mute, sz: 9 }); y -= 44;
    }
  }
  out.setTitle('Anpassungsvertrag ' + (s.nr || '')); out.setAuthor('Clean Service Scaramuzzo AG');
  return Buffer.from(await out.save({ useObjectStreams: true }));
}

/* ---------- Öffentliche Aktion: unterschreiben ---------- */
async function pub(b, req, res) {
  const key = okKey(A.parseId(b.id)); if (!key) return res.status(404).json({ error: 'Link ungültig' });
  const s = await getJson('avs-' + key); if (!s) return res.status(404).json({ error: 'Vertrag nicht gefunden' });
  if (await getJson('avs-res-' + key)) return res.status(409).json({ error: 'Der Vertrag wurde bereits unterzeichnet.' });
  const err = m => res.status(400).json({ error: m });
  const name = String(b.name || '').trim().slice(0, 80), funktion = String(b.funktion || '').trim().slice(0, 80), email = String(b.email || '').trim().slice(0, 120);
  if (name.length < 3) return err('Bitte Vor- und Nachname eingeben.');
  if (!isMail(email)) return err('Bitte eine gültige E-Mail-Adresse eingeben.');
  if (!b.agb) return err('Bitte den Anpassungsvertrag bestätigen.');
  const sig = String(b.sig || ''); if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(sig) || sig.length < 1200 || sig.length > 600000) return err('Bitte im Feld unterschreiben.');
  try {
    const now = nowTxt(), ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    const ref = crypto.createHash('sha256').update([key, name, email, sig.length, Date.now()].join('|')).digest('hex').slice(0, 12).toUpperCase();
    const r = { key, nr: s.nr, objId: s.objId, name, funktion, email, at: new Date().toISOString(), day: now.day, atTxt: now.txt, ip, ref, sig };
    /* Zwei Unterzeichner: jede Person unterschreibt für sich über denselben Link. Erst wenn beide vorliegen, gilt der Vertrag als unterzeichnet */
    let RS = [r];
    if (s.sign2) {
      const slot = String(b.slot) === '2' ? 2 : 1, part = (await getJson('avs-part-' + key)) || {};
      if (part[slot]) return res.status(409).json({ error: 'Diese Unterschrift liegt bereits vor.' });
      r.slot = slot; part[slot] = r; await putJson('avs-part-' + key, part);
      if (!(part[1] && part[2])) {
        const other = slot === 1 ? 2 : 1, oName = (other === 1 ? s.unterzeichner : s.unterzeichner2) || '', oMail = other === 1 ? s.email : s.email2;
        try { const o = s.objId ? await rpc('api_doc_get', { p_path: 'objects/' + s.objId }) : null;
          if (o && o.id) { o.av = o.av || {}; o.av.part = Object.assign({}, o.av.part || {}, { [slot]: { name: name + (funktion ? ', ' + funktion : ''), at: now.day, atTxt: now.txt, email } }); o.log = o.log || []; o.upd = Date.now(); o.log.push([now.day, `Anpassungsvertrag ${s.nr || ''}: 1 von 2 Unterschriften erhalten (${name})`]); await rpc('api_doc_put', { p_path: 'objects/' + o.id, p_data: o }); } } catch (e) { console.error('avsign part obj', e && e.message); }
        if (isMail(oMail) && oMail.toLowerCase() !== email.toLowerCase()) { try { await sendMail({ to: oMail, subject: 'Anpassungsvertrag ' + (s.nr || '') + ': Ihre Unterschrift fehlt noch', text: `Guten Tag${oName ? ' ' + oName : ''}\n\n${name} hat den Anpassungsvertrag ${s.nr || ''} für ${s.firma || ''} soeben unterzeichnet. Damit der Vertrag gültig ist, benötigen wir noch Ihre Unterschrift.\n\n[[BTN:Anpassungsvertrag online unterzeichnen|${urlOf(key)}|Der Link ist persönlich für Sie.]]\n\nFreundliche Grüsse`, kind: 'av', objectId: s.objId, lang: 'de' }); } catch (e) { console.error('avsign mail zweite', e && e.message); } }
        return res.status(200).json({ ok: true, partial: true, name, atTxt: now.txt });
      }
      RS = [part[1], part[2]];
    }
    const names = RS.map(x => x.name + (x.funktion ? ', ' + x.funktion : '')).join(' und '), mails = [...new Set(RS.map(x => x.email))];
    /* 1. Unterschriebenen Vertrag ablegen (Ergebnis zuerst sichern, alles Weitere darf die Unterschrift nicht gefährden) */
    const orig = await assetBytes('avs-pdf-' + key); if (!orig) return res.status(404).json({ error: 'Vertragsdokument nicht gefunden. Bitte melden Sie sich bei uns: 0844 355 355.' });
    const pdf = await signedPdf(s, RS.length > 1 ? RS : r, orig.buf);
    await O.putAsset('avs-signed-' + key, 'application/pdf', pdf);
    await putJson('avs-res-' + key, RS.length > 1 ? Object.assign({}, r, { name: names, funktion: '', email: mails.join(', '), sig: undefined, zwei: true }) : r);
    const pubR = { at: now.day, atTxt: now.txt, name: RS.length > 1 ? names : name, funktion: RS.length > 1 ? '' : funktion, email: mails.join(', '), ref, pdf: urlOf(key) + '/vertrag', tot: +s.tot || 0, vbTxt: s.vbTxt || '' };
    /* 2. Kundenchat: Info in drei Sprachen und das Leistungsverzeichnis ohne Preise (DE, ES, PT) */
    const bk = await chatSend(s, key, now.day);   /* findet den Kundenchat selbst, wenn keiner hinterlegt ist */
    /* 3. Status im Verkaufstool */
    try {
      const o = s.objId ? await rpc('api_doc_get', { p_path: 'objects/' + s.objId }) : null;
      if (o && o.id) {
        o.av = Object.assign(o.av || {}, { signed: pubR, bk }); if (s.chat && s.chat.id && !(o.av.chat && o.av.chat.id)) o.av.chat = s.chat; delete o.av.part; o.log = o.log || []; o.upd = Date.now();
        o.log.push([now.day, `Anpassungsvertrag ${s.nr || ''} online unterzeichnet von ${RS.length > 1 ? names : name + (funktion ? ' (' + funktion + ')' : '')}`]);
        o.log.push([now.day, bk.errors.length ? 'Kundenchat: ' + (bk.sent.length ? bk.sent.length + ' Nachrichten gesendet, ' : '') + 'Fehler: ' + bk.errors.join(' | ') : `Kundenchat «${bk.chat}»: Info und ${Math.max(0, bk.sent.length - 1)} Leistungsverzeichnisse gesendet`]);
        await rpc('api_doc_put', { p_path: 'objects/' + o.id, p_data: o });
      }
    } catch (e) { console.error('avsign obj', e && e.message); }
    /* 4. Bestätigung an den Kunden, Meldung an unterhalt@ */
    const att = [{ filename: 'Anpassungsvertrag_' + String(s.nr || key).replace(/[^\w\-]/g, '_') + '.pdf', content: pdf.toString('base64') }];
    const to = mails.slice(); [s.email, s.sign2 ? s.email2 : ''].forEach(m => { if (isMail(m) && !to.some(x => x.toLowerCase() === m.toLowerCase())) to.push(m); });
    const kText = s.du
      ? `${s.gruss || 'Guten Tag'}\n\nHerzlichen Dank für Deine Unterschrift. Die Anpassung gilt ab ${s.vbTxt || 'dem vereinbarten Datum'}. Unser Reinigungsteam ist informiert.\n\nIm Anhang findest Du den von beiden Seiten unterzeichneten Anpassungsvertrag mit dem angepassten Leistungsverzeichnis (Referenz ${ref}).\n\nFreundliche Grüsse`
      : `${s.gruss || 'Sehr geehrte Damen und Herren'}\n\nHerzlichen Dank für Ihre Unterschrift. Die Anpassung gilt ab ${s.vbTxt || 'dem vereinbarten Datum'}. Unser Reinigungsteam ist informiert.\n\nIm Anhang finden Sie den von beiden Seiten unterzeichneten Anpassungsvertrag mit dem angepassten Leistungsverzeichnis (Referenz ${ref}).\n\nFreundliche Grüsse`;
    try { await sendMail({ to, subject: 'Ihr Anpassungsvertrag · ' + (s.nr || ''), text: kText, kind: 'av-sign', objectId: s.objId, attachments: att, lang: 'de' }); } catch (e) { console.error('avsign mail kunde', e && e.message); }
    const intern = [E.MAIL_REPLY_TO ? String(E.MAIL_REPLY_TO).replace(/^.*<([^>]+)>.*$/, '$1') : 'unterhalt@clean-service.ch'].filter(isMail);
    const bkTxt = !(s.chat && s.chat.id) ? 'Kundenchat: Das Tool hat keinen eindeutigen Chat zu diesem Kunden gefunden' + (bk && bk.errors && bk.errors[0] ? ' (' + bk.errors[0] + ')' : '') + '. Bitte das Team von Hand informieren oder den Chat im Verkaufstool beim Vertrag wählen und «Jetzt an das Team senden» klicken.' : bk.errors.length ? `Kundenchat «${bk.chat}»: Nicht alles kam an. Bitte prüfen und das Team bei Bedarf von Hand informieren.\nFehler: ${bk.errors.join(' | ')}` : `Kundenchat «${bk.chat}»: Die Info an das Team und das Leistungsverzeichnis in Deutsch, Spanisch und Portugiesisch sind gesendet.`;
    /* Anpassung ohne Preisänderung (Betrag 0 und keine weiteren Pauschalen), z. B. nur neue Anschrift */
    const priceSame = !(+s.erweiterung) && !(Array.isArray(s.extras) && s.extras.some(x => +(x && x.b)));
    const iText = `Guten Tag\n\nDer Anpassungsvertrag ${s.nr || ''} für ${s.firma || ''} wurde soeben online unterzeichnet. Der unterschriebene Vertrag ist angehängt und beim Kunden.\n\nUnterschrieben von: ${RS.map(x => x.name + (x.funktion ? ', ' + x.funktion : '') + ' (' + x.email + ')').join(' und ')}\nGültig ab: ${s.vbTxt || '–'}\n${priceSame ? 'Monatspauschale: CHF ' + chf(s.tot) + ' exkl. MwSt. (unverändert)' : 'Neue Monatspauschale: CHF ' + chf(s.tot) + ' exkl. MwSt.'}${s.aend ? '\n\nÄnderungen:\n' + s.aend : ''}\n\n${bkTxt}\n\nAufgabe für das Admin-Team Unterhaltsreinigung: ${priceSame ? 'Die Monatspauschale bleibt unverändert, für die Fakturierung ist in Aduna nichts anzupassen. Bitte die übrigen Änderungen aus dem Vertrag ab dem Gültigkeitsdatum in Aduna nachführen.' : 'Bitte die neue Monatspauschale ab dem Gültigkeitsdatum in Aduna für die Fakturierung anpassen.'}`;
    try { await sendMail({ to: intern, subject: `Anpassungsvertrag unterzeichnet: ${s.nr || ''} · ${s.firma || ''}`, text: iText, kind: 'av-sign-intern', objectId: s.objId, attachments: att, lang: 'de', nocopy: true }); } catch (e) { console.error('avsign mail intern', e && e.message); }
    try { await require('./_push').notify('uh', { title: 'Anpassungsvertrag unterzeichnet', body: `${s.firma || 'Kunde'} · ${s.nr || ''}`, url: '/', tag: 'av-' + key }); } catch (e) {}
    return res.status(200).json({ ok: true, ref, name: RS.length > 1 ? names : name + (funktion ? ', ' + funktion : ''), atTxt: now.txt });
  } catch (e) { console.error('avsign', e); res.status(502).json({ error: 'Das hat gerade nicht geklappt. Bitte in einem Moment nochmals versuchen. (' + String(e.message || e).slice(0, 120) + ')' }); }
}

/* ---------- Kundenseite ---------- */
function shell(title, inner) {
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>
*{box-sizing:border-box}body{margin:0;background:#f4f9fa;color:#16323a;font:15px/1.55 Verdana,Geneva,"DejaVu Sans",sans-serif}
header{background:#ddf1f3;padding:26px 18px 42px;position:relative}.w{max-width:680px;margin:0 auto}
header small{display:block;letter-spacing:.14em;text-transform:uppercase;color:#0e7c80;font-size:11px;margin-bottom:6px}h1{margin:0;font-size:22px;line-height:1.25}
header p{margin:6px 0 0;color:#5b7279}header svg{position:absolute;left:0;bottom:-1px;width:100%;height:26px}
main{padding:6px 18px 40px}.card{background:#fff;border:1px solid #d5e4e7;border-radius:10px;padding:16px 18px;margin-top:12px}
h2{margin:0 0 10px;font-size:15px}.dl{display:grid;grid-template-columns:minmax(120px,38%) 1fr;gap:6px 14px;margin:0}.dl dt{color:#5b7279}.dl dd{margin:0;font-weight:700}
.tot{display:flex;justify-content:space-between;gap:12px;background:#eef7f8;border-radius:8px;padding:10px 12px;margin-top:10px;font-weight:700}
.ch h3{margin:12px 0 4px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#0e7c80}.ch h3:first-child{margin-top:0}.ch ul{margin:0;padding-left:18px}.ch li{margin:2px 0}
.ch .del li{color:#8a4450}.btn{display:block;width:100%;text-align:center;background:#0e7c80;color:#fff;border:0;text-decoration:none;font:700 15px Verdana,Geneva,sans-serif;border-radius:10px;padding:14px;cursor:pointer;min-height:48px}
.btn:disabled{opacity:.6;cursor:default}.btn.s{background:#fff;color:#0e7c80;border:1px solid #9cc9cd}
label{display:block;font-size:13px;color:#5b7279;margin:10px 0 4px}input[type=text],input[type=email]{width:100%;font:16px Verdana,Geneva,sans-serif;padding:11px 12px;border:1px solid #b9cfd3;border-radius:8px;color:#16323a;background:#fff}
input:focus-visible,button:focus-visible,canvas:focus-visible{outline:2px solid #0e7c80;outline-offset:2px}
.sigw{position:relative;border:1.5px dashed #9cc9cd;border-radius:10px;background:#fbfdfd;margin-top:4px}canvas{display:block;width:100%;height:170px;touch-action:none;border-radius:10px}
.sigw span{position:absolute;left:12px;bottom:8px;font-size:12px;color:#8aa3a8;pointer-events:none}.row{display:flex;justify-content:space-between;align-items:center;gap:10px}
.lnk{background:none;border:0;color:#0e7c80;font:13px Verdana,Geneva,sans-serif;text-decoration:underline;cursor:pointer;padding:8px 0;min-height:44px}
.cb{display:flex;gap:10px;align-items:flex-start;margin:14px 0;color:#16323a;font-size:14px}.cb input{width:22px;height:22px;flex:none;margin-top:1px}
.err{color:#b3261e;font-size:14px;min-height:20px;margin:8px 0}.ok{text-align:center;padding:26px 18px}.ok b{font-size:18px}
footer{color:#5b7279;font-size:12px;text-align:center;padding:0 18px 30px}@media(max-width:480px){.dl{grid-template-columns:1fr}.dl dd{margin-bottom:6px}}</style></head><body>
<header><div class="w"><small>Clean Service Scaramuzzo AG</small><h1>${esc(title)}</h1></div><svg viewBox="0 0 1200 26" preserveAspectRatio="none"><path d="M0 26V12C120 0 220 24 360 14S600 0 760 12 1030 24 1200 8V26z" fill="#f4f9fa"/></svg></header>
<main class="w">${inner}</main><footer>Clean Service Scaramuzzo AG · Industriestrasse 5 · 8307 Effretikon · 0844 355 355</footer></body></html>`;
}
const list = (t, arr, cls) => arr && arr.length ? `<h3>${t}</h3><ul class="${cls || ''}">${arr.slice(0, 40).map(x => `<li>${esc(x)}</li>`).join('')}${arr.length > 40 ? `<li>und ${arr.length - 40} weitere, siehe Vertrag</li>` : ''}</ul>` : '';
async function page(req, res) {
  const id = String(req.query.a || ''), key = okKey(A.parseId(id));
  const send = (code, html) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.status(code).send(html); };
  if (!key) return send(404, shell('Link ungültig', '<div class="card ok">Dieser Link ist nicht gültig. Bitte melden Sie sich bei uns: 0844 355 355.</div>'));
  const s = await getJson('avs-' + key); if (!s) return send(404, shell('Vertrag nicht gefunden', '<div class="card ok">Dieser Anpassungsvertrag ist nicht mehr verfügbar. Bitte melden Sie sich bei uns: 0844 355 355.</div>'));
  const done = await getJson('avs-res-' + key), base = '/a/' + id, two = !!s.sign2, part = two && !done ? ((await getJson('avs-part-' + key)) || {}) : {};
  if (String(req.query.f || '') === 'vertrag') {
    const a = (done && await assetBytes('avs-signed-' + key)) || await assetBytes('avs-pdf-' + key); if (!a) return res.status(404).send('Dokument fehlt');
    res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', 'inline; filename="Anpassungsvertrag_' + String(s.nr || 'Vertrag').replace(/[^\w\-]/g, '_') + '.pdf"'); res.setHeader('Cache-Control', 'no-store'); return res.status(200).send(a.buf);
  }
  const c = s.changes || {}, du = !!s.du;
  const sum = `<div class="card"><h2>Anpassungsvertrag ${esc(s.nr || '')}</h2><dl class="dl"><dt>Auftraggeber</dt><dd>${esc(s.firma || '')}</dd><dt>Leistung</dt><dd>${esc(s.titel || 'Anpassung Unterhaltsreinigung')}</dd><dt>Gültig ab</dt><dd>${esc(s.vbTxt || 'nach Vereinbarung')}</dd>${+s.bestehend ? `<dt>Bisherige Monatspauschale</dt><dd>CHF ${chf(s.bestehend)}</dd>` : ''}${+s.erweiterung ? `<dt>${+s.erweiterung < 0 ? 'Reduktion' : 'Erweiterung'}</dt><dd>CHF ${chf(s.erweiterung)}</dd>` : '<dt>Preis</dt><dd>Monatspauschale unverändert</dd>'}${(Array.isArray(s.extras) ? s.extras : []).slice(0, 12).map(x => `<dt>${esc(String((x && x.n) || 'Weitere Monatspauschale').slice(0, 120))}</dt><dd>CHF ${chf(+(x && x.b) || 0)}</dd>`).join('')}</dl>${+s.bestehend ? `<div class="tot"><span>${+s.erweiterung || (Array.isArray(s.extras) && s.extras.length) ? 'Neue Monatspauschale' : 'Monatspauschale'}, exkl. MwSt.</span><span>CHF ${chf(s.tot)}</span></div>` : ''}</div>`
    + ((c.add || []).length + (c.del || []).length + (c.chg || []).length ? `<div class="card ch"><h2>Was sich ändert</h2>${list('Neu dazu', c.add)}${list('Entfällt', c.del, 'del')}${list('Geändert', c.chg)}</div>` : '')
    + `<div class="card"><a class="btn s" href="${base}/vertrag" target="_blank" rel="noopener">Vertrag mit Leistungsverzeichnis als PDF öffnen</a></div>`;
  if (done) return send(200, shell('Anpassungsvertrag unterzeichnet', `<div class="card ok"><b>Vielen Dank.</b><p>Der Anpassungsvertrag wurde am ${esc(done.atTxt)} von ${esc(done.name)} unterzeichnet. ${done.manual ? 'Wir haben das unterschriebene Dokument erhalten.' : 'Die Bestätigung mit dem Vertrag ist per E-Mail unterwegs.'}</p></div>` + sum));
  /* Zwei Unterzeichner: Stand beider Unterschriften und Auswahl, wer jetzt unterschreibt */
  const open = two ? [1, 2].filter(n => !part[n]) : [1], S2 = { 1: { n: s.unterzeichner || '', m: s.email || '' }, 2: { n: s.unterzeichner2 || '', m: s.email2 || '' } }, first = open[0] || 1;
  const stat = two ? `<div class="card"><h2>Zwei Unterschriften nötig</h2><dl class="dl">${[1, 2].map(n => `<dt>${n}. Unterschrift${S2[n].n ? ' · ' + esc(S2[n].n) : ''}</dt><dd style="color:${part[n] ? '#1b7a66' : '#8a6d1f'}">${part[n] ? 'unterzeichnet am ' + esc(part[n].atTxt) + ' von ' + esc(part[n].name) : 'noch offen'}</dd>`).join('')}</dl><p style="margin:10px 0 0;color:#5b7279;font-size:13px">Der Vertrag ist gültig, sobald beide Personen unterzeichnet haben. Beide nutzen denselben Link.</p></div>` : '';
  const who = two && open.length > 1 ? `<label>Wer unterschreibt jetzt?</label><div style="display:grid;gap:8px">${open.map(n => `<label class="cb" style="margin:0;border:1px solid #b9cfd3;border-radius:8px;padding:10px 12px"><input type="radio" name="sl" value="${n}" ${n === first ? 'checked' : ''}><span>${esc(S2[n].n || n + '. Person')}</span></label>`).join('')}</div>` : '';
  const form = `<div class="card" id="fm"><h2>${two ? first + '. Unterschrift: e' : 'E'}lektronisch unterzeichnen</h2>${who}
<label for="nm">Vor- und Nachname</label><input id="nm" type="text" autocomplete="name" value="${esc(two ? S2[first].n : s.unterzeichner || '')}">
<label for="fu">Funktion (optional)</label><input id="fu" type="text" autocomplete="organization-title">
<label for="em">E-Mail für die Bestätigung</label><input id="em" type="email" autocomplete="email" inputmode="email" value="${esc(two ? S2[first].m : s.email || '')}">
<div class="row"><label for="cv" style="margin-bottom:0">Unterschrift</label><button type="button" class="lnk" id="clr">Löschen</button></div>
<div class="sigw"><canvas id="cv" tabindex="0" aria-label="Unterschriftsfeld"></canvas><span id="hint">Hier mit Finger oder Maus unterschreiben</span></div>
<label class="cb"><input type="checkbox" id="ok"><span>${du ? 'Ich habe den Anpassungsvertrag mit dem Leistungsverzeichnis gelesen und bin einverstanden.' : 'Ich habe den Anpassungsvertrag mit dem Leistungsverzeichnis gelesen und bin damit einverstanden.'}</span></label>
<div class="err" id="er" role="alert"></div><button class="btn" id="go" type="button">Anpassungsvertrag unterzeichnen</button></div>
<script>(function(){var ID=${JSON.stringify(id)},S2=${JSON.stringify(two ? S2 : null).replace(/</g, '\\u003c')},SL=${first},cv=document.getElementById('cv'),cx=cv.getContext('2d'),drawn=false,down=false,last=null,$=function(i){return document.getElementById(i)};
function fit(){var r=cv.getBoundingClientRect(),k=window.devicePixelRatio||1,old=drawn?cv.toDataURL():null;cv.width=r.width*k;cv.height=r.height*k;cx.setTransform(k,0,0,k,0,0);cx.lineWidth=2.2;cx.lineCap='round';cx.lineJoin='round';cx.strokeStyle='#16323a';if(old){var im=new Image();im.onload=function(){cx.drawImage(im,0,0,r.width,r.height)};im.src=old}}
function pos(e){var r=cv.getBoundingClientRect();return{x:e.clientX-r.left,y:e.clientY-r.top}}
cv.addEventListener('pointerdown',function(e){down=true;last=pos(e);cv.setPointerCapture(e.pointerId);e.preventDefault()});
cv.addEventListener('pointermove',function(e){if(!down)return;var p=pos(e);cx.beginPath();cx.moveTo(last.x,last.y);cx.lineTo(p.x,p.y);cx.stroke();last=p;drawn=true;$('hint').hidden=true});
['pointerup','pointercancel','pointerleave'].forEach(function(n){cv.addEventListener(n,function(){down=false})});
$('clr').addEventListener('click',function(){cx.clearRect(0,0,cv.width,cv.height);drawn=false;$('hint').hidden=false});
window.addEventListener('resize',fit);fit();
[].forEach.call(document.querySelectorAll('input[name=sl]'),function(x){x.addEventListener('change',function(){SL=+x.value;$('nm').value=S2[SL].n;$('em').value=S2[SL].m;var h=document.querySelector('#fm h2');if(h)h.textContent=SL+'. Unterschrift: elektronisch unterzeichnen'})});
$('go').addEventListener('click',function(){var er=$('er'),b=$('go');er.textContent='';
if($('nm').value.trim().length<3){er.textContent='Bitte Vor- und Nachname eingeben.';$('nm').focus();return}
if(!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test($('em').value.trim())){er.textContent='Bitte eine gültige E-Mail-Adresse eingeben.';$('em').focus();return}
if(!drawn){er.textContent='Bitte im Feld unterschreiben.';return}
if(!$('ok').checked){er.textContent='Bitte den Anpassungsvertrag bestätigen.';$('ok').focus();return}
b.disabled=true;b.textContent='Wird übermittelt …';
fetch('/api/ordner',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({avs:'sign',id:ID,slot:SL,name:$('nm').value,funktion:$('fu').value,email:$('em').value,agb:true,sig:cv.toDataURL('image/png')})})
.then(function(r){return r.json().then(function(j){return{ok:r.ok,s:r.status,j:j}})}).then(function(x){if(x.ok||x.s===409){location.reload();return}er.textContent=x.j.error||'Das hat nicht geklappt. Bitte nochmals versuchen.';b.disabled=false;b.textContent='Anpassungsvertrag unterzeichnen'})
.catch(function(){er.textContent='Keine Verbindung. Bitte nochmals versuchen.';b.disabled=false;b.textContent='Anpassungsvertrag unterzeichnen'})});})();</script>`;
  return send(200, shell('Anpassungsvertrag unterzeichnen', `<p style="margin:14px 2px 0;color:#5b7279">${du ? 'Bitte prüfe die Anpassung und unterzeichne den Vertrag direkt hier.' : 'Bitte prüfen Sie die Anpassung und unterzeichnen Sie den Vertrag direkt hier.'}</p>` + stat + sum + form));
}
module.exports = { priv, pub, page, urlOf, okKey };
