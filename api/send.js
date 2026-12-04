const { rpc, guard, body, sendMail, assetBytes, HOTEL_RT, HOTEL_CC, HOTEL_FROM } = require('./_lib');
module.exports = async (req, res) => {
  if (req.method !== 'POST' || !guard(req, res)) return;
  const { to: to1, to2, subject, text, kind, objectId, filename, stash, lang, annahme } = await body(req);
  /* Anpassungsvertrag mit zwei Unterzeichnern: beide erhalten dieselbe Mail */
  const to = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to2 || '') && String(to2).toLowerCase() !== String(to1 || '').toLowerCase() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to1 || '') ? [to1, to2] : to1;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to1 || '') || !subject || !text) return res.status(400).json({ error: 'Empfänger, Betreff oder Text fehlt' });
  try {
    let attachments;
    if (stash) { if (!/^tmp-[\w\-]+$/.test(stash)) return res.status(400).json({ error: 'stash' }); const a = await assetBytes(stash); if (!a) return res.status(400).json({ error: 'Anhang nicht gefunden' }); attachments = [{ filename: filename || 'Offerte.pdf', content: a.b64 }];
      if (annahme && /^[\w\-]+$/.test(annahme)) { try { await require('./_ordner').putAsset('ann-pdf-' + annahme, 'application/pdf', a.buf); } catch (e) {} } }
    const id = await sendMail({ to, subject, text, kind, objectId, attachments, lang: lang === 'en' ? 'en' : 'de', replyTo: kind === 'hotel' ? HOTEL_RT : undefined, from: kind === 'hotel' ? HOTEL_FROM : undefined, copyTo: kind === 'hotel' ? HOTEL_CC : undefined });
    if (stash) { try { await rpc('api_asset_del', { p_name: stash }); } catch (e) {} }
    res.status(200).json({ ok: true, id });
  } catch (e) { res.status(502).json({ error: String(e.message) }); }
};
