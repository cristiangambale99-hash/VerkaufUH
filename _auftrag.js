/* Auftragserteilung Hotelservice im Clean-Service-Layout (Briefpapier, gleiche Gestaltung wie Offerte und Anpassungsvertrag).
   html(s, r, c) → Druck-HTML; api/_annahme.js rendert es zu PDF. s = Kurzfassung der Offerte, r = Unterschrift/Angaben des Kunden, c = Kalender-Einstellungen. */
const escH = t => String(t == null ? '' : t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const CSS = `.doc h1{margin-bottom:5mm!important}.doc .in.au{inset:40mm 28mm 40mm 25mm;overflow:visible}
.doc .pt{display:grid;grid-template-columns:1fr 1fr;gap:8mm;margin:0 0 7mm}.doc .pt>div{border-top:.8pt solid #bfd9dc;padding-top:3mm}
.doc .r{font-family:Figtree,sans-serif;font-weight:600;font-size:7pt;letter-spacing:.14em;text-transform:uppercase;color:#1b8384;margin-bottom:1.5mm}
.doc .chips{display:flex;flex-wrap:wrap;gap:1.6mm;margin-top:2.2mm}.doc .chips span{border:.6pt solid #bfdfe2;background:#fff;border-radius:10mm;padding:.8mm 3mm;font-size:8pt}
.doc .kv{width:100%;border-collapse:collapse;margin:0 0 2mm}.doc .kv td{padding:2.6mm 0;border-bottom:.5pt solid #dcebee;vertical-align:top;font-size:9pt}
.doc .kv td:first-child{width:44mm;color:#767676;font-size:8.2pt;padding-right:4mm}.doc .kv td b{display:block}.doc .kv td small{display:block;color:#767676;font-size:7.6pt;margin-top:.6mm}
.doc .sg{display:grid;grid-template-columns:1.25fr 1fr;gap:10mm;margin-top:7mm;align-items:end}.doc .sg .ln{height:21mm;border-bottom:.8pt solid #3c3c3b;display:flex;align-items:flex-end}
.doc .sg img{max-height:20mm;max-width:78mm;object-fit:contain;mix-blend-mode:multiply}.doc .sg .nm{margin-top:1.5mm;font-size:8.6pt;font-weight:bold}.doc .sg .nm span{display:block;color:#767676;font-size:7.4pt;font-weight:normal}
.doc .es{border:.6pt solid #d5e6e8;border-radius:2.4mm;padding:3mm 3.6mm;background:#f6fafb}.doc .es div{display:flex;justify-content:space-between;gap:4mm;font-size:7.6pt;line-height:1.7}.doc .es div span{white-space:nowrap}.doc .es div span:first-child{color:#767676}`;
function html(s, r, c) {
  const R = require('./_render'), A = R.assets(), nr = escH(s.nr || '') + (s.rev ? ' (Rev. ' + (+s.rev) + ')' : ''), ls = escH(s.leistung || 'Hotelservice');
  const arten = String(s.reinigung || '').split(/,\s*/).map(x => x.trim()).filter(Boolean);
  const obj = [s.objekt, s.adresse].filter(Boolean);
  const sig = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(r.sig || '') ? '<img src="' + r.sig + '" alt="">' : '';
  const two = !!(r.sig2 && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(r.sig2.sig || ''));
  const kick = r.d ? '<b>' + escH(r.slotTxt) + '</b><small>vor Ort mit ' + escH(c.calName) + ', ' + escH(c.calRolle) + '</small>' : '<b>' + escH(r.slotTxt || 'nach Vereinbarung') + '</b>';
  const body = '<div class="doc"><div class="pg lh" style="background:#fff url(' + A.LH + ') 0 0/100% 100% no-repeat"><div class="in au">'
    + '<div class="eb">Offerte ' + nr + '</div><h1>Auftrags&shy;erteilung</h1>'
    + '<div class="pt"><div><div class="r">Auftragnehmer</div><b>Clean Service Scaramuzzo AG</b><br>Industriestrasse 5<br>8307 Effretikon</div>'
    + '<div><div class="r">Auftraggeber</div><b>' + escH(s.firma || '') + '</b>' + (obj.length ? '<br>' + obj.map(escH).join('<br>') : '') + '</div></div>'
    + '<h2>1 Auftrag</h2><div class="box" style="margin-top:2mm"><b>' + ls + ' gemäss Offerte ' + nr + '</b>' + (arten.length ? '<div class="chips">' + arten.map(a => '<span>' + escH(a) + '</span>').join('') + '</div>' : '') + '</div>'
    + '<h2 style="margin-top:6mm">2 Konditionen</h2><table class="kv">'
    + '<tr><td>Preise</td><td><b>' + escH(s.preis || 'gemäss Offerte, pro Einsatz, exkl. MwSt.') + '</b></td></tr>'
    + '<tr><td>' + (r.resign ? 'Gültig ab' : 'Vertragsbeginn') + '</td><td><b>' + escH(r.vbTxt || s.start || 'Nach Vereinbarung') + '</b></td></tr>'
    + (r.resign ? (pv => '<tr><td>Revision ' + (+r.rev || 0) + '</td><td>ersetzt die Auftragserteilung' + (pv && pv.atTxt ? ' vom ' + escH(pv.atTxt) : '') + (pv && pv.ref ? ' (Referenz ' + escH(pv.ref) + ')' : '') + '</td></tr>')((r.prev || []).slice(-1)[0]) + (r.d ? '<tr><td>Startbesprechung</td><td>' + kick + '</td></tr>' : '') : '<tr><td>Startbesprechung</td><td>' + kick + '</td></tr>') + '</table>'
    + '<h2 style="margin-top:6mm">3 Erklärung</h2><p>' + (r.resign ? 'Mit dieser Unterschrift bestätigt der Auftraggeber die angepasste Offerte ' + nr + ' für den ' + ls + ' und akzeptiert die darin aufgeführten Konditionen. Diese Auftragserteilung ersetzt die bisherige.' : 'Mit dieser Unterschrift erteilt der Auftraggeber der Clean Service Scaramuzzo AG den Auftrag für den ' + ls + ' gemäss Offerte ' + nr + ' und bestätigt, die Offerte mit den darin aufgeführten Konditionen gelesen zu haben und zu akzeptieren.') + '</p>'
    + '<div class="sg"' + (two ? ' style="grid-template-columns:1fr 1fr .95fr;gap:6mm"' : '') + '><div><div class="r">Der Auftraggeber</div><div class="ln">' + (two ? sig.replace('<img ', '<img style="max-width:100%" ') : sig) + '</div><div class="nm">' + escH(r.name || '') + (r.funktion ? ', ' + escH(r.funktion) : '') + '<span>' + escH(s.firma || '') + '</span></div></div>'
    + (two ? '<div><div class="r">&nbsp;</div><div class="ln"><img style="max-width:100%" src="' + r.sig2.sig + '" alt=""></div><div class="nm">' + escH(r.sig2.name || '') + (r.sig2.funktion ? ', ' + escH(r.sig2.funktion) : '') + '<span>' + escH(s.firma || '') + '</span></div></div>' : '')
    + '<div class="es"><div class="r" style="margin-bottom:1mm">Elektronische Unterschrift</div><div><span>Datum</span><span>' + escH(r.atTxt || '') + '</span></div><div><span>E-Mail</span><span' + (two ? ' style="white-space:normal;word-break:break-all;text-align:right"' : '') + '>' + escH(r.email || '') + '</span></div><div><span>Referenz</span><span>' + escH(r.ref || '') + '</span></div></div></div>'
    + '</div></div></div>';
  return R.shell('<style>' + CSS + '</style>' + body);
}
module.exports = { html };
