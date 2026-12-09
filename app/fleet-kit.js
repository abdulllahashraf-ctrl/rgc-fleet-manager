/* Romana Fleet Department: shared logic for route availability and vehicle handover.
   Used by the web app (index.html), the mobile app (m/index.html) and the unit tests (Node). */
(function (g) {
  'use strict';
  const up = s => String(s ?? '').trim().toUpperCase();
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const routeSort = (a, b) => (a.sort ?? 1e9) - (b.sort ?? 1e9) || String(a.route_no).localeCompare(String(b.route_no), undefined, { numeric: true });
  const DOWN = ['In workshop', 'Off-road', 'Sold', 'Returned', 'Replaced'];

  /* ---------- route availability ---------- */
  // entries: every {route_no, plate} for ONE date (saved rows of other routes + what is being edited).
  // downFn(plate) -> reason the vehicle cannot run that day (under repair, off-road...), or null
  function routeIssues(entries, routes, vehicles, downFn) {
    const byPlate = {}, out = { dup: {}, unknown: [], over: {}, down: {} };
    for (const e of entries) { const p = up(e.plate); if (p) (byPlate[p] = byPlate[p] || []).push(String(e.route_no)); }
    for (const [p, rs] of Object.entries(byPlate)) if (rs.length > 1) out.dup[p] = rs;
    const vm = new Map((vehicles || []).map(v => [up(v.plate), v]));
    for (const p of Object.keys(byPlate)) { const v = vm.get(p); if (!v) out.unknown.push(p); else { const why = downFn ? downFn(p, v) : (DOWN.includes(v.status) ? String(v.status).toLowerCase() : null); if (why) out.down[p] = why; } }
    const cap = new Map((routes || []).map(r => [String(r.route_no), r.max_vehicles || 1])), cnt = {};
    for (const e of entries) if (up(e.plate)) cnt[e.route_no] = (cnt[e.route_no] || 0) + 1;
    for (const [r, n] of Object.entries(cnt)) if (n > (cap.get(String(r)) || 1)) out.over[r] = n;
    out.blocking = Object.keys(out.dup).length + out.unknown.length + Object.keys(out.over).length + Object.keys(out.down).length;
    return out;
  }

  // Monthly report: which vehicle ran which route and for how many days.
  function monthReport(days, routes, month) {
    const inM = (days || []).filter(d => String(d.date).startsWith(month));
    const pairs = {}, byRoute = {}, byVeh = {};
    for (const d of inM) {
      const p = up(d.plate), k = d.route_no + '|' + p;
      const o = pairs[k] = pairs[k] || { route_no: d.route_no, plate: p, days: 0, dates: [] };
      o.days++; o.dates.push(d.date);
      (byRoute[d.route_no] = byRoute[d.route_no] || new Set()).add(d.date);
      const v = byVeh[p] = byVeh[p] || { plate: p, dates: new Set(), routes: {} };
      v.dates.add(d.date); v.routes[d.route_no] = (v.routes[d.route_no] || 0) + 1;
    }
    const [y, m] = month.split('-').map(Number), dim = new Date(y, m, 0).getDate();
    const known = new Set((routes || []).map(r => String(r.route_no)));
    const extra = Object.keys(byRoute).filter(r => !known.has(String(r))).map(r => ({ route_no: r, depot: '', name: '(not on route list)' }));
    const routeRows = [...(routes || []).filter(r => r.active !== false).sort(routeSort), ...extra].map(r => ({
      route: r,
      vehicles: Object.values(pairs).filter(x => String(x.route_no) === String(r.route_no)).sort((a, b) => b.days - a.days),
      covered: byRoute[r.route_no] ? byRoute[r.route_no].size : 0
    }));
    const vehRows = Object.values(byVeh).map(v => ({ plate: v.plate, days: v.dates.size, routes: v.routes })).sort((a, b) => b.days - a.days || a.plate.localeCompare(b.plate, undefined, { numeric: true }));
    return { month, dim, routeRows, vehRows, entries: inM.length, days: inM };
  }

  // Excel sheets for the monthly report.
  function reportSheets(rep, vehicles) {
    const vm = new Map((vehicles || []).map(v => [up(v.plate), v]));
    const a = [['Route no.', 'Depot', 'Vehicle', 'Vehicle depot', 'Days on route', 'Route days covered', 'Days in month']];
    for (const r of rep.routeRows) {
      if (!r.vehicles.length) a.push([r.route.route_no, r.route.depot || '', '', '', 0, 0, rep.dim]);
      for (const x of r.vehicles) a.push([r.route.route_no, r.route.depot || '', x.plate, (vm.get(x.plate) || {}).depot || '', x.days, r.covered, rep.dim]);
    }
    const b = [['Vehicle', 'Vehicle depot', 'Days on any route', 'Routes (days)']];
    for (const v of rep.vehRows) b.push([v.plate, (vm.get(v.plate) || {}).depot || '', v.days, Object.entries(v.routes).sort((p, q) => q[1] - p[1]).map(([r, n]) => `${r} (${n})`).join(', ')]);
    const cols = Array.from({ length: rep.dim }, (_, i) => i + 1);
    const c = [['Route no.', 'Depot', ...cols.map(String)]];
    for (const r of rep.routeRows) {
      const byDay = {};
      for (const d of rep.days) if (String(d.route_no) === String(r.route.route_no)) { const k = +String(d.date).slice(8, 10); (byDay[k] = byDay[k] || []).push(up(d.plate)); }
      c.push([r.route.route_no, r.route.depot || '', ...cols.map(k => (byDay[k] || []).join(' / '))]);
    }
    return [['Route and vehicle', a], ['By vehicle', b], ['Daily', c]];
  }

  // Route list from an Excel sheet (array of rows). Finds the header row and the columns by name.
  // Depot names as written in the route master ("SB-AL MULLA", "ABUDHABI") -> the fleet list's names ("Al Mulla", "Abu Dhabi").
  function normDepot(s, known) {
    const raw = String(s ?? '').trim().replace(/^SB\s*-\s*/i, ''), key = raw.toUpperCase().replace(/[^A-Z]/g, '');
    if (!key) return null;
    for (const k of known || []) if (String(k).toUpperCase().replace(/[^A-Z]/g, '') === key) return k;
    if (key === 'BADAZAYED') return (known || []).find(k => /^ruwais$/i.test(k)) || 'Ruwais'; // Bada Zayed is a warehouse of the Ruwais depot
    return raw.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase()).replace(/\bDip\b/, 'DIP').replace(/\bHo\b/, 'HO');
  }
  // "DUB64232N" / "AD28190-1" / "64232" -> the fleet plate with the same number.
  function plateFrom(code, vehicles) {
    const s = String(code ?? '').trim(); if (!s) return null;
    const m = s.match(/(\d{3,6})/), n = m ? m[1] : s;
    const v = (vehicles || []).find(x => String(x.plate).replace(/\D/g, '') === n);
    return v ? v.plate : n;
  }
  function parseRouteSheet(aoa, opts) {
    opts = opts || {};
    const rows = (aoa || []).map(r => (r || []).map(c => String(c ?? '').trim()));
    let hi = rows.findIndex(r => r.filter(Boolean).length >= 2 && r.some(c => /route/i.test(c)));
    if (hi < 0) hi = rows.findIndex(r => r.some(c => /route/i.test(c)));
    if (hi < 0) return { routes: [], warnings: ['No column with "Route" in its heading was found.'] };
    const h = rows[hi].map(c => c.toLowerCase());
    const find = (...res) => h.findIndex(c => res.some(re => re.test(c)));
    let ci = find(/route[\s_]*(no|num|#|code|id)/, /^route$/); if (ci < 0) ci = find(/route/);
    const di = find(/depot/, /location/, /branch/, /emirate/), ni = find(/mcu/, /name/, /area/, /description/, /desc/);
    const pi = find(/vehicle[\s_]*(code|no|number)/, /regular/, /default/, /^plate/);
    const ai = find(/\basm\b/, /manager/), mi = h.findIndex((c, i) => i !== pi && [/^vehicles?$/, /vehicles?\s*(allowed|per\s*route|count)/, /max/, /no\.?\s*of\s*(vehicles|trucks)/, /^trucks?$/].some(re => re.test(c)));
    const routes = [], seen = new Set(), warnings = [];
    for (let i = hi + 1; i < rows.length; i++) {
      const r = rows[i], no = (r[ci] || '').replace(/\.0$/, '');
      if (!no) continue;
      if (seen.has(no)) { warnings.push(`Route ${no} is listed twice; the first row is used.`); continue; }
      seen.add(no);
      const mv = mi >= 0 ? parseInt(r[mi], 10) : NaN;
      routes.push({ route_no: no, depot: di >= 0 ? normDepot(r[di], opts.depots) : null, name: ni >= 0 ? r[ni] || null : null, asm: ai >= 0 ? r[ai] || null : null, max_vehicles: mv >= 1 && mv <= 5 ? mv : 1, default_plate: pi >= 0 ? plateFrom(r[pi], opts.vehicles) : null, sort: routes.length + 1 });
    }
    if (di < 0) warnings.push('No Depot column found, so routes have no depot. Coordinators limited to their depots will not be able to edit them.');
    return { routes, warnings };
  }

  /* ---------- truck diagram ---------- */
  const SIDE = `<rect x="62" y="6" width="124" height="74" rx="2"/><path d="M103 6v74M144 6v74"/><path opacity=".35" d="M66 16h33M66 26h33M66 36h33M66 46h33M66 56h33M66 66h33M107 16h33M107 26h33M107 36h33M107 46h33M107 56h33M107 66h33M148 16h34M148 26h34M148 36h34M148 46h34M148 56h34M148 66h34"/><path d="M60 80V28H30L13 50l-3 4v26z"/><path d="M56 33H33L20 50h36z"/><path d="M44 55v23M47 60h6"/><path d="M8 80h180v8H8z"/><circle cx="36" cy="92" r="12"/><circle cx="36" cy="92" r="4.5"/><circle cx="150" cy="92" r="12"/><circle cx="150" cy="92" r="4.5"/>`;
  const FRONT = `<rect x="8" y="0" width="104" height="22" rx="2"/><rect x="14" y="22" width="92" height="64" rx="6"/><rect x="20" y="29" width="80" height="27" rx="3"/><rect x="26" y="63" width="68" height="11" rx="2"/><circle cx="21" cy="78" r="4"/><circle cx="99" cy="78" r="4"/><rect x="10" y="86" width="100" height="8" rx="2"/><rect x="16" y="94" width="14" height="14" rx="3"/><rect x="90" y="94" width="14" height="14" rx="3"/><path d="M2 32h12M106 32h12M2 28v10M118 28v10"/>`;
  const REAR = `<rect x="6" y="0" width="108" height="84" rx="2"/><path d="M60 0v84"/><path opacity=".35" d="M10 12h46M10 24h46M10 36h46M10 48h46M10 60h46M10 72h46M64 12h46M64 24h46M64 36h46M64 48h46M64 60h46M64 72h46"/><rect x="6" y="84" width="108" height="8"/><rect x="9" y="75" width="9" height="6"/><rect x="102" y="75" width="9" height="6"/><rect x="47" y="86" width="26" height="5"/><rect x="12" y="92" width="16" height="14" rx="3"/><rect x="92" y="92" width="16" height="14" rx="3"/>`;
  const TOP = `<rect x="0" y="28" width="26" height="40" rx="5"/><rect x="5" y="32" width="10" height="32" rx="2"/><rect x="28" y="20" width="100" height="56" rx="2"/><path opacity=".35" d="M40 20v56M52 20v56M64 20v56M76 20v56M88 20v56M100 20v56M112 20v56"/>`;
  const LBL = (x, y, t) => `<text x="${x}" y="${y}" text-anchor="middle" font-size="11" fill="currentColor" stroke="none" opacity=".7">${t}</text>`;
  const TRUCK = `<g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round">
    <g transform="translate(10 14)">${SIDE}</g>${LBL(105, 128, 'Left side (driver)')}
    <g transform="translate(410 14) scale(-1 1)">${SIDE}</g>${LBL(315, 128, 'Right side')}
    <g transform="translate(14 150)">${FRONT}</g>${LBL(74, 278, 'Front')}
    <g transform="translate(148 168)">${TOP}</g>${LBL(212, 278, 'Roof')}
    <g transform="translate(290 150)">${REAR}</g>${LBL(350, 278, 'Rear')}</g>`;
  const DAMAGE_TYPES = ['Scratch', 'Dent', 'Broken', 'Crack', 'Missing', 'Other'];
  function truckSvg(marks, opts) {
    opts = opts || {};
    const mk = (marks || []).map((m, i) => `<g class="dmk" data-mk="${i}"><circle cx="${m.x}" cy="${m.y}" r="9" fill="${opts.markFill || '#ff4f00'}" stroke="#fff" stroke-width="1.5"/><text x="${m.x}" y="${m.y + 3.6}" text-anchor="middle" font-size="10" font-weight="700" fill="#fff">${i + 1}</text></g>`).join('');
    return `<svg class="truck" viewBox="0 0 420 288" role="img" aria-label="Truck diagram with ${(marks || []).length} damage mark(s)"${opts.id ? ` id="${opts.id}"` : ''} style="width:100%;height:auto;display:block;color:${opts.color || 'currentColor'};touch-action:manipulation">${TRUCK}${mk}</svg>`;
  }
  function svgPoint(svg, evt) {
    const pt = svg.createSVGPoint(); pt.x = evt.clientX; pt.y = evt.clientY;
    const p = pt.matrixTransform(svg.getScreenCTM().inverse());
    return { x: Math.max(6, Math.min(414, Math.round(p.x))), y: Math.max(6, Math.min(282, Math.round(p.y))) };
  }

  /* ---------- handover photos ---------- */
  const BUCKET = 'handover-photos', MAX_PHOTOS = 10;
  async function compress(file, max, q) {
    max = max || 1600; q = q || 0.72;
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('Not an image')); i.src = url; });
      const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return await new Promise(ok => c.toBlob(b => ok(b || file), 'image/jpeg', q));
    } finally { URL.revokeObjectURL(url); }
  }
  async function uploadPhotos(sb, folder, blobs) {
    const paths = [];
    for (let i = 0; i < blobs.length; i++) {
      const path = `${folder}/${Date.now().toString(36)}-${i}.jpg`;
      const { error } = await sb.storage.from(BUCKET).upload(path, blobs[i], { contentType: 'image/jpeg', upsert: false });
      if (error) throw error;
      paths.push(path);
    }
    return paths;
  }
  async function signedUrls(sb, paths) {
    if (!paths || !paths.length) return {};
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrls(paths, 3600);
    if (error) return {};
    const m = {}; for (const x of data || []) if (x.signedUrl) m[x.path] = x.signedUrl; return m;
  }

  // Save a photo to the device (signed URLs are on another site, so fetch it first).
  async function downloadPhoto(url, filename) {
    const r = await fetch(url); if (!r.ok) throw new Error('Download failed');
    const b = await r.blob(), u = URL.createObjectURL(b), a = document.createElement('a');
    a.href = u; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 4000);
  }
  const photoName = (h, i) => `handover-${String(h.plate || '').replace(/\W+/g, '')}-${h.date || ''}-${i + 1}.jpg`;

  /* ---------- printable handover sheet ---------- */
  function fdate(d) { return d ? new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : ''; }
  function handoverHtml(h, v, urls, logo) {
    v = v || {}; urls = urls || {};
    const dm = Array.isArray(h.damages) ? h.damages : [], ph = Array.isArray(h.photos) ? h.photos : [];
    const kv = (k, val) => `<tr><th>${k}</th><td>${esc(val)}</td></tr>`;
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Vehicle handover ${esc(h.plate)} ${esc(h.date)}</title><style>
      body{font:12px/1.4 Arial,sans-serif;color:#111;margin:18px}h1{font-size:18px;margin:0}table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:4px 6px;text-align:left;vertical-align:top}th{background:#f2f2f2;width:28%}
      .hd{display:flex;align-items:center;gap:12px;border-bottom:2px solid #111;padding-bottom:8px;margin-bottom:10px}.hd img{height:38px}.cols{display:grid;grid-template-columns:1fr 1fr;gap:12px}
      .ph{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-top:6px}.ph img{width:100%;height:110px;object-fit:cover;border:1px solid #999}
      .sig{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-top:26px}.sig div{border-top:1px solid #111;padding-top:4px;min-height:40px}h2{font-size:13px;margin:14px 0 6px}
      @page{size:A4;margin:12mm}</style></head><body>
      <div class="hd">${logo ? `<img src="${esc(logo)}" alt="">` : ''}<div><h1>Vehicle handover / takeover</h1><div>Romana Fleet Department</div></div></div>
      <div class="cols"><table>${kv('Date', fdate(h.date))}${kv('Vehicle', [v.code, h.plate].filter(Boolean).join(' '))}${kv('Model', [v.make, v.model, v.year].filter(Boolean).join(' '))}${kv('Depot', h.depot)}${kv('Route', h.route_no)}${kv('Odometer', h.odo != null && h.odo !== '' ? Number(h.odo).toLocaleString('en-AE') + ' km' : '')}${kv('Fuel level', h.fuel_level)}</table>
      <table>${kv('Handed over by', h.from_name)}${kv('SAP code', h.from_sap)}${kv('Taken over by', h.to_name)}${kv('SAP code', h.to_sap)}${kv('Condition', h.condition)}${kv('Remarks', h.remarks)}</table></div>
      <h2>Damage marked on the vehicle</h2><div style="display:grid;grid-template-columns:1.4fr 1fr;gap:12px;align-items:start">${truckSvg(dm, { color: '#111' })}
      <table><tr><th style="width:12%">#</th><th style="width:30%">Type</th><th>Note</th></tr>${dm.length ? dm.map((d, i) => `<tr><td>${i + 1}</td><td>${esc(d.type || '')}</td><td>${esc(d.note || '')}</td></tr>`).join('') : '<tr><td colspan="3">No damage marked.</td></tr>'}</table></div>
      ${ph.length ? `<h2>Photos (${ph.length})</h2><div class="ph">${ph.map(p => urls[p] ? `<img src="${esc(urls[p])}" alt="">` : '').join('')}</div>` : ''}
      <div class="sig"><div>Handed over by (sign)</div><div>Taken over by (sign)</div><div>Fleet coordinator</div></div>
      <p style="color:#666;font-size:10px;margin-top:14px">Entered by ${esc(h.entered_by || '')}</p></body></html>`;
  }


  /* ---------- fuel bills from Excel (Lootah credit statement or petty cash sheet) ---------- */
  const FUEL_MODES = ['Lootah credit', 'Petty cash'];
  const VENDORS = [[/lootah/i, 'Lootah'], [/enoc|eppco/i, 'ENOC'], [/adnoc/i, 'ADNOC'], [/emarat/i, 'Emarat']];
  const vendorOf = s => { for (const [re, n] of VENDORS) if (re.test(String(s || ''))) return n; return null; };
  const MON3 = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const z2 = n => String(n).padStart(2, '0');
  // Excel serial number, dd/mm/yyyy (UAE order), yyyy-mm-dd, "05-Dec-2026", "5 Dec 2026", with or without a time.
  function fuelDate(v) {
    if (v == null || v === '') return null;
    if (v instanceof Date && !isNaN(v)) return `${v.getFullYear()}-${z2(v.getMonth() + 1)}-${z2(v.getDate())}`;
    if (typeof v === 'number' || /^\d{5}(\.\d+)?$/.test(String(v).trim())) {
      const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(+v) * 864e5); if (isNaN(d) || +v < 30000 || +v > 80000) return null;
      return `${d.getUTCFullYear()}-${z2(d.getUTCMonth() + 1)}-${z2(d.getUTCDate())}`;
    }
    const s = String(v).trim(); let m;
    const yy = y => (y.length === 2 ? 2000 + +y : +y);
    const ok = (y, mo, d) => (mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && y >= 2000 && y <= 2100 ? `${y}-${z2(mo)}-${z2(d)}` : null);
    if ((m = s.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/))) return ok(+m[1], +m[2], +m[3]);
    if ((m = s.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2}|\d{4})\b/))) return ok(yy(m[3]), +m[2], +m[1]);
    if ((m = s.match(/^(\d{1,2})[-\s\/.]([a-z]{3})[a-z]*[-\s\/.,]+(\d{2}|\d{4})\b/i)) && MON3[m[2].toLowerCase()]) return ok(yy(m[3]), MON3[m[2].toLowerCase()], +m[1]);
    if ((m = s.match(/^([a-z]{3})[a-z]*[\s-](\d{1,2}),?[\s-](\d{4})/i)) && MON3[m[1].toLowerCase()]) return ok(+m[3], MON3[m[1].toLowerCase()], +m[2]);
    return null;
  }
  const numOf = v => { if (v == null || v === '') return null; if (typeof v === 'number') return v; const n = parseFloat(String(v).replace(/[^0-9.\-]/g, '')); return isFinite(n) ? n : null; };
  // the fleet vehicle for a plate as written in a statement ("DXB A 64232", "64232", "AD-28190"); null when none or ambiguous
  function fleetPlate(code, vehicles) {
    const s = up(code).replace(/[^A-Z0-9]/g, ''); if (!s) return { v: null, why: 'empty' };
    const vs = vehicles || [];
    const ex = vs.find(x => up(x.plate).replace(/[^A-Z0-9]/g, '') === s); if (ex) return { v: ex };
    const m = s.match(/(\d{3,6})(?!.*\d)/) || s.match(/(\d{3,6})/); if (!m) return { v: null, why: 'not in the fleet list' };
    const hits = vs.filter(x => String(x.plate).replace(/\D/g, '') === m[1]);
    return hits.length === 1 ? { v: hits[0] } : { v: null, why: hits.length ? 'more than one vehicle has number ' + m[1] : 'not in the fleet list' };
  }
  const FUEL_COLS = [
    ['plate', /(plate|vehicle|veh\b|veh\.|reg(istration)?\b|reg\.? ?no|car no|truck no|fleet no)/i, /(type|model|make|group|depot|odo|km)/i],
    ['date', /(date|day)/i, /(update|due|expiry)/i],
    ['litres', /(lit(re|er)s?|ltrs?\b|qty|quantity|volume|gallons?)/i, /(price|rate)/i],
    ['amount', /(total|amount|value|aed|net|cost|paid)/i, /(unit|rate|price ?\/|per lit|vat amount|^vat|discount|paid by)/i],
    ['odo', /(odo|odometer|km|kilomet|mileage|meter reading|reading)/i, /(per|\/l)/i],
    ['station', /(station|site|location|vendor|supplier|outlet|pump|merchant|company)/i, null],
    ['paid_by', /(paid by|employee|driver|staff|person|name|requested by|claimed by)/i, /(station|site|vendor|product|item)/i],
    ['ref', /(ref|receipt|invoice|bill|txn|transaction|voucher|slip|serial|doc)/i, /(date|amount|total)/i],
    ['mode', /(payment|mode|paid through|pay type|method)/i, null],
  ];
  // aoa: rows of cells. opts: {vehicles, mode ('Lootah credit' | 'Petty cash'), existing: fuel rows already saved}
  function parseFuelSheet(aoa, opts) {
    opts = opts || {};
    const rows = (aoa || []).map(r => (r || []).map(c => (c == null ? '' : c)));
    const txt = r => r.map(c => String(c).trim());
    // header: the first row naming a vehicle/plate column and an amount or litres column
    let hi = -1;
    for (let i = 0; i < Math.min(rows.length, 40); i++) {
      const t = txt(rows[i]);
      if (t.some(c => FUEL_COLS[0][1].test(c)) && t.some(c => FUEL_COLS[3][1].test(c) || FUEL_COLS[2][1].test(c))) { hi = i; break; }
    }
    if (hi < 0) return { rows: [], warnings: ['No heading row with a vehicle/plate column and an amount or litres column was found in the first 40 rows.'], cols: {} };
    const head = txt(rows[hi]), cols = {}, used = new Set();
    for (const [k, re, no] of FUEL_COLS) {
      let best = -1, score = -1;
      head.forEach((h, i) => {
        if (!h || used.has(i) || !re.test(h) || (no && no.test(h))) return;
        let sc = 1; if (k === 'amount' && /total/i.test(h)) sc = 3; else if (k === 'amount' && /amount/i.test(h)) sc = 2;
        if (k === 'plate' && /plate/i.test(h)) sc = 3; if (k === 'date' && /^(trans(action)?\.? ?)?date/i.test(h)) sc = 3;
        if (sc > score) { best = i; score = sc; }
      });
      if (best >= 0) { cols[k] = best; used.add(best); }
    }
    const warnings = [];
    for (const k of ['plate', 'date', 'amount']) if (cols[k] == null) warnings.push(`No ${k === 'plate' ? 'vehicle / plate' : k} column found.`);
    if (cols.plate == null || cols.date == null || cols.amount == null) return { rows: [], warnings, cols, head };
    const seen = new Set((opts.existing || []).map(f => fuelKey(f)));
    const out = [];
    for (let i = hi + 1; i < rows.length; i++) {
      const r = rows[i], g = k => (cols[k] == null ? '' : r[cols[k]]);
      const raw = String(g('plate')).trim(); const amt = numOf(g('amount'));
      if (!raw && amt == null) continue;
      if (/^(grand )?total|sub ?total/i.test(raw) || (!raw && r.some(c => /^\s*(grand |sub ?)?total\b/i.test(String(c))))) continue;
      const line = i + 1, rec = { line, raw };
      const fp = fleetPlate(raw, opts.vehicles);
      rec.plate = fp.v ? fp.v.plate : null; rec.depot = fp.v ? fp.v.depot || null : null;
      rec.date = fuelDate(g('date')); rec.amount = amt; rec.litres = numOf(g('litres')); rec.odo = numOf(g('odo'));
      const st = String(g('station')).trim(), pm = String(g('mode')).trim();
      rec.mode = /petty|cash/i.test(pm) ? 'Petty cash' : /lootah|credit|card/i.test(pm) ? 'Lootah credit' : (opts.mode || 'Lootah credit');
      rec.station = st || vendorOf(pm) || (rec.mode === 'Lootah credit' ? 'Lootah' : null);
      rec.vendor = vendorOf(rec.station) || (rec.mode === 'Lootah credit' ? 'Lootah' : null);
      rec.paid_by = String(g('paid_by')).trim() || null; rec.ref = String(g('ref')).trim() || null;
      if (rec.odo != null && (rec.odo <= 0 || rec.odo > 2000000)) rec.odo = null;
      if (!rec.plate) rec.problem = `${raw || '(blank)'}: ${fp.why}`;
      else if (!rec.date) rec.problem = `date "${g('date')}" not understood`;
      else if (rec.amount == null || rec.amount <= 0) rec.problem = 'no amount';
      else if (seen.has(fuelKey(rec))) rec.dup = true;
      if (!rec.problem && !rec.dup) seen.add(fuelKey(rec));
      out.push(rec);
    }
    return { rows: out, warnings, cols: Object.fromEntries(Object.entries(cols).map(([k, i]) => [k, head[i]])), head };
  }
  // same vehicle, date, amount (to the fils) and bill number = the same bill
  function fuelKey(f) { return [up(f.plate), String(f.date || '').slice(0, 10), Math.round((+f.amount || 0) * 100), up(f.ref || '')].join('|'); }

  /* ---------- vehicle status donut (dashboard) ---------- */
  // parts: [{n, color, label}] in fixed order; colours are CSS colours. Total in the middle.
  function statusDonut(parts, opts) {
    opts = opts || {}; const size = opts.size || 220, R = size / 2 - 4, w = opts.width || Math.round(size * 0.16), r = R - w / 2, c = size / 2;
    const tot = parts.reduce((s, p) => s + (p.n || 0), 0), C = 2 * Math.PI * r, gap = tot && parts.filter(p => p.n > 0).length > 1 ? 3 : 0;
    let g = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="${esc(parts.map(p => p.label + ' ' + p.n).join(', '))} of ${tot} vehicles" style="display:block;max-width:100%;height:auto">`;
    g += `<circle cx="${c}" cy="${c}" r="${r}" fill="none" style="stroke:${opts.track || '#e3e3e3'}" stroke-width="${w}"/>`;
    let off = 0;
    for (const p of parts) {
      if (!(p.n > 0) || !tot) continue;
      const len = p.n / tot * C, seg = Math.max(0.5, len - gap);
      g += `<circle cx="${c}" cy="${c}" r="${r}" fill="none" style="stroke:${p.color}" stroke-width="${w}" stroke-dasharray="${seg.toFixed(2)} ${(C - seg).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 ${c} ${c})"><title>${esc(p.label)}: ${p.n} (${Math.round(p.n / tot * 100)}%)</title></circle>`;
      off += len;
    }
    g += `<text x="${c}" y="${c + size * 0.06}" text-anchor="middle" style="font:700 ${Math.round(size * 0.19)}px Geist,system-ui,sans-serif;fill:${opts.ink || '#191919'}">${tot}</text>`;
    g += `<text x="${c}" y="${c + size * 0.16}" text-anchor="middle" style="font:500 ${Math.round(size * 0.065)}px Geist,system-ui,sans-serif;fill:${opts.mute || '#666666'}">vehicles</text>`;
    return g + '</svg>';
  }

  /* ---------- reading a sheet by its headings (Excel or CSV) ---------- */
  // cols: [{k, names: ['Plate no.', 'Vehicle', ...], req}] -> {rows: [{line, v: {k: raw}}], cols: {k: heading}, missing: [k]}
  const hnorm = s => String(s == null ? '' : s).toLowerCase().replace(/\([^)]*\)/g, '').replace(/[^a-z0-9]/g, '');
  function readTable(aoa, cols) {
    const rows = (aoa || []).map(r => (r || []).map(c => (c == null ? '' : c)));
    const req = cols.filter(c => c.req);
    let hi = -1, best = 0;
    for (let i = 0; i < Math.min(rows.length, 40); i++) {
      const h = rows[i].map(hnorm); let n = 0;
      for (const c of cols) if (c.names.some(x => h.includes(hnorm(x)))) n++;
      if (n > best && req.every(c => c.names.some(x => h.includes(hnorm(x))))) { best = n; hi = i; }
    }
    if (hi < 0) return { rows: [], cols: {}, missing: req.map(c => c.k) };
    const h = rows[hi].map(hnorm), map = {}, used = new Set();
    for (const c of cols) for (const x of c.names) { const i = h.findIndex((y, j) => y === hnorm(x) && !used.has(j)); if (i >= 0) { map[c.k] = i; used.add(i); break; } }
    const out = [];
    for (let i = hi + 1; i < rows.length; i++) {
      const r = rows[i], v = {};
      for (const [k, j] of Object.entries(map)) v[k] = typeof r[j] === 'string' ? r[j].trim() : r[j];
      if (Object.values(v).every(x => x === '' || x == null)) continue;
      out.push({ line: i + 1, v });
    }
    return { rows: out, cols: Object.fromEntries(Object.entries(map).map(([k, j]) => [k, String(rows[hi][j])])), missing: [] };
  }
  // pick the item of a list matching a text, ignoring case, spaces and punctuation
  const pick = (val, list) => { const n = hnorm(val); if (!n) return null; return (list || []).find(x => hnorm(x) === n) || null; };
  const api = { readTable, pick, hnorm, statusDonut, FUEL_MODES, vendorOf, fuelDate, fleetPlate, parseFuelSheet, fuelKey, downloadPhoto, photoName, up, normDepot, plateFrom, routeSort, routeIssues, monthReport, reportSheets, parseRouteSheet, truckSvg, svgPoint, DAMAGE_TYPES, BUCKET, MAX_PHOTOS, compress, uploadPhotos, signedUrls, handoverHtml };
  g.FleetKit = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
