// Shared logic for syncing "Vehicles under repair" from the Daily Availability Excel ("Updated" sheet).
// Used by the web app (Import Excel button) and by scripts/sync-repairs.mjs (daily automatic sync).
// Works with a SheetJS workbook object. Defines globalThis.RepairSync.
(function (root) {
  const pad = n => String(n).padStart(2, '0');
  const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const HEAD = {
    plate: ['vehicleno', 'plateno', 'vehicle', 'plate'], workshop: ['workshop'], depot: ['depot'],
    complaint: ['complaintworkdescription', 'complaint', 'workdescription'], dateIn: ['datein', 'indate'],
    ideal: ['idealdays'], delivery: ['deliverydate', 'promiseddate', 'eta'], remarks: ['remarks', 'remark']
  };
  function toDate(v) {
    if (v == null || v === '') return null;
    if (v instanceof Date && !isNaN(v)) return ymd(v);
    if (typeof v === 'number' && v > 20000 && v < 80000) { const d = new Date(Math.round((v - 25569) * 864e5)); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; }
    const s = String(v).trim(); let m;
    if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) return `${m[1]}-${m[2]}-${m[3]}`;
    if ((m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/))) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
    return null;
  }
  // Read the "Updated" sheet into clean rows.
  function parseUpdated(XLSX, wb) {
    const name = wb.SheetNames.find(n => norm(n) === 'updated') || wb.SheetNames.find(n => norm(n).includes('underrepair'));
    if (!name) throw new Error('No "Updated" sheet in this file.');
    const aoa = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: null });
    const hi = aoa.findIndex(r => r && r.some(c => HEAD.plate.includes(norm(c))));
    if (hi < 0) throw new Error('Could not find the "Vehicle No." column in the Updated sheet.');
    const h = aoa[hi].map(norm), col = k => h.findIndex(x => HEAD[k].includes(x));
    const C = Object.fromEntries(Object.keys(HEAD).map(k => [k, col(k)]));
    const rows = [], seen = new Set();
    for (const r of aoa.slice(hi + 1)) {
      if (!r) continue;
      const plate = String(r[C.plate] ?? '').trim().replace(/\.0$/, '').toUpperCase();
      if (!plate || seen.has(plate)) continue; seen.add(plate);
      const delivery = C.delivery >= 0 ? toDate(r[C.delivery]) : null;
      let remarks = C.remarks >= 0 ? String(r[C.remarks] ?? '').trim() : '';
      if (/^\d{1,2}-\d{1,2}-\d{4}$/.test(remarks) || /^eta\s+\d/i.test(remarks)) remarks = ''; // just repeats the delivery date
      rows.push({
        plate, workshop: C.workshop >= 0 ? String(r[C.workshop] ?? '').trim() || null : null,
        complaint: C.complaint >= 0 ? String(r[C.complaint] ?? '').trim() || null : null,
        dateIn: C.dateIn >= 0 ? toDate(r[C.dateIn]) : null,
        ideal: C.ideal >= 0 && r[C.ideal] !== null && r[C.ideal] !== '' && !isNaN(+r[C.ideal]) ? +r[C.ideal] : null,
        delivery, remarks: remarks || null
      });
    }
    return { sheet: name, rows };
  }
  const at8 = d => new Date(`${d}T08:00:00+04:00`).toISOString();
  // Work out what to change. vehicles/repairs are the current database rows. today = 'YYYY-MM-DD' (Dubai).
  function plan({ rows, vehicles, repairs, today }) {
    const veh = new Map(vehicles.map(v => [String(v.plate).toUpperCase(), v]));
    const open = new Map(repairs.filter(r => !r.out_at).map(r => [String(r.plate).toUpperCase(), r]));
    const inSheet = new Set(rows.map(r => r.plate));
    const add = [], update = [], deliver = [], unknown = [], vehStatus = [];
    for (const r of rows) {
      const v = veh.get(r.plate);
      if (!v) { unknown.push(r.plate); continue; }
      const o = open.get(r.plate);
      if (!o) {
        const inDay = r.dateIn && r.dateIn <= today ? r.dateIn : today;
        add.push({ plate: v.plate, in_at: at8(inDay), workshop: r.workshop, complaint: r.complaint, promised_date: r.delivery, original_eta: r.delivery,
          eta_history: r.delivery ? [{ eta: r.delivery, at: today }] : [], remarks: r.remarks, ideal_days: r.ideal, source: 'Daily Availability Excel' });
      } else {
        const ch = {}, why = [];
        for (const [k, f] of [['workshop', 'workshop'], ['complaint', 'complaint'], ['remarks', 'remarks'], ['ideal_days', 'ideal']]) {
          if (r[f] != null && String(r[f]) !== String(o[k] ?? '')) { ch[k] = r[f]; why.push(k); }
        }
        if ((o.promised_date || null) !== (r.delivery || null)) {
          const h = Array.isArray(o.eta_history) ? [...o.eta_history] : [];
          h.push({ eta: r.delivery || null, at: today });
          ch.promised_date = r.delivery || null; ch.eta_history = h; if (!o.original_eta && r.delivery) ch.original_eta = r.delivery; why.push('promised date');
        }
        if (r.dateIn && o.in_at && r.dateIn !== String(new Date(new Date(o.in_at).getTime() + 4 * 3600e3).toISOString()).slice(0, 10) && r.dateIn <= today) { ch.in_at = at8(r.dateIn); why.push('date in'); }
        if (why.length) update.push({ id: o.id, plate: o.plate, changes: ch, why });
      }
      if (v.status !== 'In workshop' && v.status !== 'Sold') vehStatus.push({ id: v.id, plate: v.plate, status: 'In workshop' });
    }
    for (const [p, o] of open) {
      if (inSheet.has(p) || !veh.has(p)) continue;
      const out = new Date(Math.max(new Date(at8(today)).getTime(), new Date(o.in_at).getTime() + 60e3)).toISOString();
      deliver.push({ id: o.id, plate: o.plate, out_at: out, in_at: o.in_at });
      const v = veh.get(p); if (v && v.status === 'In workshop') vehStatus.push({ id: v.id, plate: v.plate, status: 'Active' });
    }
    // Safety: an empty or half-empty sheet is more likely a mistake than a fleet-wide delivery.
    const warnings = [];
    if (!rows.length) warnings.push('The Updated sheet has no vehicles. Nothing was changed.');
    else if (deliver.length > Math.max(5, Math.ceil(open.size * 0.5))) warnings.push(`The sheet would mark ${deliver.length} of ${open.size} vehicles as delivered at once. Check the file before applying.`);
    return { add, update, deliver, unknown, vehStatus, warnings, openBefore: open.size, rows: rows.length };
  }
  root.RepairSync = { parseUpdated, plan, toDate };
})(typeof globalThis !== 'undefined' ? globalThis : window);
