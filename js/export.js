import { yearReport, legRate, amountCents, euro, km, rateText, TYPES, IB, RULES_VERSION, legYear } from './core.js';

const d = (iso) => new Date(iso).toLocaleDateString('nl-NL', { day: '2-digit', month: '2-digit', year: 'numeric' });
const hm = (iso) => (iso ? new Date(iso).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' }) : '');
const place = (e, s) => s.locations.find((l) => l.id === e?.locId)?.name || e?.address || 'Onbekend';
const NOTE = 'Afstanden zijn berekend over de weg tussen vertrek- en aankomstlocatie, of door de gebruiker ingevoerd. Administratief hulpmiddel: controleer de uitkomst voordat je die in een aangifte gebruikt.';

export function buildXlsx(state, year) {
  const X = globalThis.XLSX;
  const r = yearReport(state, year);
  const wb = X.utils.book_new();
  const n = (v, z) => ({ t: 'n', v, z });
  const f = (formula, v, z) => ({ t: 'n', f: formula, v: v ?? 0, z });
  const date = (iso) => { const x = new Date(iso); return n(Math.round((Date.UTC(x.getFullYear(), x.getMonth(), x.getDate()) - Date.UTC(1899, 11, 30)) / 864e5), 'dd-mm-yyyy'); };
  const EUR = '€ #,##0.00', KM = '#,##0.0';
  const add = (name, rows, w) => { const ws = X.utils.aoa_to_sheet(rows); ws['!cols'] = w.map((wch) => ({ wch })); X.utils.book_append_sheet(wb, ws, name); };

  const last = r.legs.length + 1;
  add('Samenvatting', [
    [`Kilometeradministratie ${year}`],
    ['Ondernemer', state.settings.name], ['Bedrijf', state.settings.company], ['Auto', state.settings.car], ['Kenteken', state.settings.plate], [],
    ['Inkomstenbelasting'],
    ['Aantal zakelijke ritten', n(r.ib.n)],
    ['Zakelijke km', r.legs.length ? f(`SUMIFS(Ritten!H2:H${last},Ritten!J2:J${last},"Zakelijk")`, r.ib.meters / 1000, KM) : n(0, KM)],
    ['Aftrekbaar bedrag', r.legs.length ? f(`ROUND(SUM(Ritten!L2:L${last}),2)`, r.ib.cents / 100, EUR) : n(0, EUR)], [],
    [NOTE], [`Rekenregels ${RULES_VERSION}`],
  ], [30, 28]);

  add('Ritten', [['Datum', 'Vertrek', 'Aankomst', 'Van', 'Naar', 'Klant', 'Doel', 'Km', 'Invoer', 'Soort', 'Tarief', 'Bedrag'],
    ...r.legs.map((l, i) => {
      const rate = legRate(l, state.settings.rates);
      return [date(l.start), l.noTime ? '' : hm(l.start), l.noTime ? '' : hm(l.end), place(l.from, state), place(l.to, state), l.client || '', l.purpose || '', n(l.meters / 1000, KM),
        l.method === 'MANUAL' ? 'Handmatig' : l.method === 'SIRI' ? 'Siri' : l.method === 'IMPORT' ? 'Eerdere lijst' : 'Knop', IB[l.ib] || '',
        rate == null ? '' : n(rate / 10000, '€ 0.00##'),
        l.ib === 'BUSINESS' && rate != null ? f(`H${i + 2}*K${i + 2}`, (l.meters * rate) / 1e7, EUR) : n(0, EUR)];
    })], [11, 8, 9, 24, 24, 20, 30, 9, 13, 10, 8, 11]);
  add('Locaties', [['Naam', 'Soort', 'Klant', 'Adres'], ...state.locations.filter((l) => !l.deleted).map((l) => [l.name, TYPES[l.type], l.client || '', l.address || ''])], [26, 20, 20, 40]);
  add('Wijzigingen', [['Moment', 'Rit van', 'Wat', 'Oud', 'Nieuw'],
    ...state.legs.filter((l) => legYear(l) === year).flatMap((l) => (l.log || []).map((g) => [`${d(g.at)} ${hm(g.at)}`, d(l.start), g.what, String(g.old ?? ''), String(g.new ?? '')]))], [17, 11, 16, 26, 26]);
  return X.write(wb, { type: 'array', bookType: 'xlsx', compression: true });
}

export function buildPdf(state, year) {
  const r = yearReport(state, year);
  const s = state.settings;
  const doc = new globalThis.jspdf.jsPDF({ unit: 'mm', format: 'a4' });
  const table = (o) => doc.autoTable({ styles: { fontSize: 8, cellPadding: 1.6 }, headStyles: { fillColor: [8, 38, 42] }, footStyles: { fillColor: [234, 233, 228], textColor: 30 }, margin: { left: 14, right: 14 }, showFoot: 'lastPage', ...o });
  const right = (...c) => Object.fromEntries(c.map((i) => [i, { halign: 'right' }]));
  // Koppen en voeten volgen de uitlijning van hun kolom.
  const align = (cols) => (h) => { if (!cols.includes(h.column.index)) return; h.cell.styles.minCellWidth = 21; if (h.section !== 'body') h.cell.styles.halign = 'right'; };
  doc.setFontSize(16);
  doc.text(`Zakelijke kilometeradministratie ${year}`, 14, 18);
  doc.setFontSize(9);
  doc.text([[s.name, s.company].filter(Boolean).join(' - '), [s.car, s.plate].filter(Boolean).join(' - ')].filter(Boolean), 14, 25);
  const startY = 36;
  const legRows = (legs) => legs.map((l) => {
    const rate = legRate(l, s.rates);
    const base = [d(l.start), place(l.from, state), place(l.to, state), [l.client, l.purpose].filter(Boolean).join(' - ')];
    return [...base, km(l.meters), rate == null ? '-' : rateText(rate), rate == null ? '-' : euro(amountCents(l.meters * rate))];
  });
  const biz = r.legs.filter((l) => l.ib === 'BUSINESS');
  table({ startY, head: [['Datum', 'Van', 'Naar', 'Klant / doel', 'Km', 'Tarief', 'Bedrag']], body: legRows(biz), columnStyles: right(4, 5, 6), didParseCell: align([4, 5, 6]),
    foot: [[{ content: `${r.ib.n} ritten`, colSpan: 4 }, km(r.ib.meters), '', euro(r.ib.cents)]] });
  let y = doc.lastAutoTable.finalY + 8;
  if (y > 275) { doc.addPage(); y = 20; }
  doc.setFontSize(7.5); doc.setTextColor(110);
  doc.text(doc.splitTextToSize(`${NOTE} Rekenregels ${RULES_VERSION}. Gemaakt op ${d(new Date().toISOString())}.`, 180), 14, y);
  return doc.output('arraybuffer');
}

export async function deliver(data, name, type) {
  const file = new File([data], name, { type });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return true; }
    catch (e) { if (e.name === 'AbortError') return false; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  return true;
}
