/* Anpassungsvertrag (Erweiterung eines bestehenden Reinigungsvertrags) im neuen Clean-Service-Layout.
   html(d) → Druck-HTML; wird von api/_pdf.js (POST { av: {...}, stash? }) zu PDF gerendert. */
const escH = t => String(t == null ? '' : t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const chf = n => 'Fr. ' + (Math.round((+n || 0) * 100) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, '’');
const br = t => escH(t).replace(/\n/g, '<br>');
const CSS = `.doc h1{margin-bottom:5mm!important}.doc .pr{table-layout:auto!important}.doc .pt{display:grid;grid-template-columns:1fr 1fr;gap:8mm;margin:0 0 8mm}
.doc .pt>div{border-top:.8pt solid #bfd9dc;padding-top:3mm}.doc .pt .r,.doc .sg .r{font-family:Figtree,sans-serif;font-weight:600;font-size:7pt;letter-spacing:.14em;text-transform:uppercase;color:#1b8384;margin-bottom:1.5mm}
.doc .sg{display:grid;grid-template-columns:1fr 1fr;gap:12mm;margin-top:7mm}.doc .sg .ln{height:17mm;border-bottom:.8pt solid #3c3c3b;display:flex;align-items:flex-end}.doc .sg img{height:16mm;mix-blend-mode:multiply}
.doc .sg.sg3{grid-template-columns:1fr 1fr 1fr;gap:7mm}.doc .sg.sg3 img{max-width:100%}
.doc .sg .nm{margin-top:1.5mm;font-size:8.2pt}.doc .sg .nm span{display:block;color:#767676;font-size:7.2pt}
.doc .pr td:first-child{white-space:normal;font-weight:normal}.doc .pr tr.t td:first-child{font-weight:bold}.doc .pr td.u{font-weight:normal;color:#767676;font-size:7.6pt;width:22mm}
.doc .pr tr.t td{font-weight:bold;font-size:10pt;background:#f1f7f8;border-bottom:1.2pt solid #1b8384}.doc .in.av{inset:40mm 28mm 40mm 25mm;overflow:visible}`;
/* Von Hand angepasste Vertragsseite (Schritt «Seiten anpassen»): d.vt = { b, h }.
   h ist der bearbeitete Inhalt oberhalb der Unterschriften, b der Fingerabdruck des automatischen Inhalts zum Zeitpunkt der Bearbeitung.
   Ändern sich danach die Angaben (Preis, Beginn, Titel …), passt b nicht mehr: Die Anpassung gilt als veraltet und wird nicht verwendet.
   Das Datum zählt nicht zum Fingerabdruck und wird in der angepassten Seite nachgeführt. Die Unterschriften entstehen immer automatisch. */
const hashOf = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(36) + '-' + s.length.toString(36); };
const clean = h => String(h || '').slice(0, 60000)
  .replace(/<\s*(script|style|iframe|object|embed|link|meta|base|form|input|button|textarea|select)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, '').replace(/<\s*\/?\s*(script|style|iframe|object|embed|link|meta|base|form|input|button|textarea|select)\b[^>]*>/gi, '')
  .replace(/\s(on\w+|contenteditable|spellcheck|srcdoc|formaction)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '').replace(/(href|src)\s*=\s*("\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, '');
function parts(d) {
  const rows0 = content(Object.assign({}, d, { datumTxt: '' })), base = hashOf(rows0), vt = d && d.vt;
  if (vt && typeof vt.h === 'string' && vt.h.trim()) {
    if (vt.b === base) return { base, applied: true, stale: false, inner: clean(vt.h).replace(/(<span class="avdt">)[^<]*(<\/span>)/, (m, a, z) => a + escH(d.datumTxt || '') + z) };
    return { base, applied: false, stale: true, inner: content(d) };
  }
  return { base, applied: false, stale: false, inner: content(d) };
}
/* Inhalt der Vertragsseite oberhalb der Unterschriften */
function content(d) {
  const ex = +d.erweiterung || 0, be = +d.bestehend || 0;
  /* Weitere Monatspauschalen mit eigener Bezeichnung (z. B. Waschservice) */
  const xs = (Array.isArray(d.extras) ? d.extras : []).map(x => ({ n: String((x && x.n) || '').trim().slice(0, 120), b: +(x && x.b) || 0 })).filter(x => x.n || x.b).slice(0, 12);
  const xr = xs.map(x => '<tr><td>' + escH(x.n || 'Weitere Monatspauschale') + '</td><td class="num">' + chf(x.b) + '</td><td class="u">monatlich</td></tr>').join(''), xsum = xs.reduce((a, x) => a + x.b, 0);
  const tot = be + ex + xsum, many = (be ? 1 : 0) + (ex ? 1 : 0) + xs.length > 1;
  /* ex = 0: Anpassung ohne Preisänderung (z. B. neue Anschrift). Dann steht die Pauschale als «unverändert» statt einer Zeile mit CHF 0.00 */
  const rows = (be ? '<tr><td>Monatspauschale für Unterhaltsreinigung (' + (ex ? 'bestehend' : 'unverändert') + ')</td><td class="num">' + chf(be) + '</td><td class="u">monatlich</td></tr>' : '')
    + (ex ? '<tr><td>' + escH(d.posText || (ex < 0 ? 'Reduktion gemäss Leistungsverzeichnis' : 'Erweiterung gemäss Leistungsverzeichnis')) + '</td><td class="num">' + chf(ex) + '</td><td class="u">monatlich</td></tr>' : (!be && !xs.length ? '<tr><td>Monatspauschale für Unterhaltsreinigung</td><td class="num">unverändert</td><td class="u"></td></tr>' : ''))
    + xr + (many ? '<tr class="t"><td>Total ' + (ex || xs.length ? 'neue ' : '') + 'Monatspauschale</td><td class="num">' + chf(tot) + '</td><td class="u">monatlich</td></tr>' : '');
  const ref = d.ref ? escH(d.ref) : '';
  return '<div class="eb">Vertrag ' + escH(d.nr || '') + '</div><h1>Anpassungs&shy;vertrag</h1>'
    + '<div class="pt"><div><div class="r">Auftragnehmer</div><b>Clean Service Scaramuzzo AG</b><br>Industriestrasse 5<br>8307 Effretikon</div>'
    + '<div><div class="r">Auftraggeber</div><b>' + escH(d.firma) + '</b><br>' + br(d.adresse) + '</div></div>'
    + '<h2>1 Leistungen</h2><p>Im Rahmen des vorliegenden Vertrages beauftragt der Auftraggeber den Auftragnehmer mit den folgenden Leistungen:</p>'
    + '<div class="box" style="margin-top:3mm"><b>' + escH(d.titel || 'Anpassung Unterhaltsreinigung') + '</b><br><span class="note">' + escH(d.beilage || 'gemäss beiliegendem Leistungsverzeichnis') + '</span></div>'
    + '<h2 style="margin-top:6mm">2 Finanzielle Bedingungen</h2><table class="pr" style="margin-bottom:3mm">' + rows + '</table><p class="note">' + (ex ? '' : 'Die Monatspauschale für die Unterhaltsreinigung bleibt unverändert. ') + 'Die oben genannten Preise verstehen sich exkl. MwSt.</p>'
    + '<h2 style="margin-top:6mm">3 Vertragsbeginn, Dauer und Auflösung</h2><p>Der vorliegende Vertrag tritt per ' + escH(d.vbTxt || 'Vereinbarung') + ' in Kraft.</p>'
    + (ref ? '<p>Sämtliche weiteren Konditionen werden vom Reinigungsvertrag ' + ref + ' übernommen.</p>' : '<p>Sämtliche weiteren Konditionen werden vom bestehenden Reinigungsvertrag übernommen.</p>')
    + '<p style="margin-top:5mm">Effretikon, den <span class="avdt">' + escH(d.datumTxt || '') + '</span></p>';
}
function html(d) {
  const R = require('./_render'), A = R.assets();
  const sig = d.sig === false ? '' : (A.SIG ? '<img src="' + A.SIG + '" alt="">' : '');
  /* Unterschriftsfeld Auftraggeber; bei zwei Unterzeichnern (d.sign2) stehen drei Felder nebeneinander */
  const kSig = (nm, im, tx) => '<div><div class="r">Der Auftraggeber</div><div class="ln">' + (/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(im || '') ? '<img src="' + im + '" alt="" style="max-width:' + (d.sign2 ? '100%' : '70mm') + ';object-fit:contain">' : '') + '</div><div class="nm">' + (escH(nm || '') || '&nbsp;') + '<span>' + escH(d.firma) + '</span>' + (tx ? '<span>' + escH(tx) + '</span>' : '') + '</div></div>';
  const body = '<div class="doc"><div class="pg lh" style="background:#fff url(' + A.LH + ') 0 0/100% 100% no-repeat"><div class="in av"><div class="avb">' + parts(d).inner + '</div>'
    + '<div class="sg' + (d.sign2 ? ' sg3' : '') + '"><div><div class="r">Der Auftragnehmer</div><div class="ln">' + sig + '</div><div class="nm">Mirco Scaramuzzo<span>Clean Service Scaramuzzo AG</span></div></div>'
    + kSig(d.unterzeichner, d.sigK, d.signTxt) + (d.sign2 ? kSig(d.unterzeichner2, d.sigK2, d.signTxt2) : '') + '</div>'
    + '</div></div></div>';
  return R.shell('<style>' + CSS + '</style>' + body);
}
module.exports = { html, parts: d => { const p = parts(d); return { base: p.base, applied: p.applied, stale: p.stale }; } };
