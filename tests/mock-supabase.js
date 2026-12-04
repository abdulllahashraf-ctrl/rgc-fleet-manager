// Test double for the Supabase client. Loaded instead of the real library by tests/ui.mjs.
// Data comes from window.__SEED (synthetic, see tests/seed.mjs). Enforces the same role rules as the database.
(() => {
  const D = JSON.parse(JSON.stringify(window.__SEED || {}));
  const DATA = ['vehicles','jobs','fuel','fines','documents','expenses','tyres','tyre_events','repairs','odometer','route_days','handovers'];
  const SETUP = ['team','settings','depot_targets','routes','master_items'];
  D.__files = {};
  for (const t of [...DATA, ...SETUP, 'change_log']) D[t] = D[t] || [];
  let sess = null;
  const me = () => sess && D.team.find(t => t.email === sess.user.email.toLowerCase());
  const isAdmin = () => { const m = me(); return !!m && m.role === 'admin'; };
  const keyOf = t => t === 'team' ? 'email' : t === 'depot_targets' ? 'depot_group' : 'id';
  let seq = 1; const nid = () => 'id' + Date.now().toString(36) + (seq++);
  const log = (t, action, row, changes) => D.change_log.unshift({ id: seq++, at: new Date().toISOString(), user_email: sess ? sess.user.email : 'system', table_name: t, row_id: row[keyOf(t)] || row.id, plate: row.plate || null, action, changes });
  const myDeps = () => { const m = me(); return m && Array.isArray(m.depots) ? m.depots : []; };
  const depotOk = d => isAdmin() || !myDeps().length || myDeps().includes(d);
  const up = s => String(s ?? '').trim().toUpperCase();
  const deny = msg => ({ data: null, error: { message: msg, code: '42501' } });
  function q(t) {
    const f = []; let op = 'select', body = null, single = false, lim = null, ord = null;
    const api = {
      select() { return api; }, order(k, o) { ord = [k, !o || o.ascending !== false]; return api; }, range(a, b) { return api; }, limit(n) { lim = n; return api; },
      eq(k, v) { f.push(r => String(r[k]) === String(v)); return api; },
      gte(k, v) { f.push(r => String(r[k]) >= String(v)); return api; }, lte(k, v) { f.push(r => String(r[k]) <= String(v)); return api; },
      ilike(k, v) { const s = String(v).replace(/%/g, '').toLowerCase(); f.push(r => String(r[k] || '').toLowerCase().includes(s)); return api; },
      maybeSingle() { single = true; return api; }, single() { single = true; return api; },
      upsert(b) { op = 'upsert'; body = b; return api; }, insert(b) { op = 'upsert'; body = b; return api; },
      update(b) { op = 'update'; body = b; return api; }, delete() { op = 'delete'; return api; },
      then(res, rej) {
        const m = r => f.every(fn => fn(r)); let out = null;
        if (!me() && t !== 'x') return Promise.resolve(deny('not signed in')).then(res, rej);
        if (op !== 'select' && SETUP.includes(t) && !isAdmin()) return Promise.resolve(deny('new row violates row-level security policy')).then(res, rej);
        if (op === 'delete' && DATA.includes(t) && !isAdmin()) { return Promise.resolve({ data: null, error: null }).then(res, rej); } // RLS: silently deletes nothing
        if (t === 'handovers' && op === 'select') { const out0 = D.handovers.filter(r => depotOk(r.depot) && m(r)); return Promise.resolve({ data: JSON.parse(JSON.stringify(single ? out0[0] || null : out0)), error: null }).then(res, rej); }
        if (t === 'handovers' && op === 'upsert' && (Array.isArray(body) ? body : [body]).some(b => !depotOk(b.depot))) return Promise.resolve(deny('new row violates row-level security policy for table "handovers"')).then(res, rej);
        if (op === 'upsert') {
          const k = keyOf(t); const outs = [];
          for (const b0 of (Array.isArray(body) ? body : [body])) {
            const b = { ...b0 };
            if (t === 'odometer' && !b.id) { const ex = D.odometer.find(r => r.plate === b.plate && r.month === b.month); if (ex) b.id = ex.id; }
            if (t === 'vehicles' && D.vehicles.some(r => r.plate === b.plate && r.id !== b.id)) return Promise.resolve({ data: null, error: { code: '23505', message: 'duplicate plate' } }).then(res, rej);
            if (!b[k]) b[k] = nid();
            const i = D[t].findIndex(r => r[k] === b[k]);
            if (i < 0) { D[t].push(b); log(t, 'insert', b, b); out = b; }
            else { const old = D[t][i], nw = { ...old, ...b }, ch = {}; for (const x in b) if (JSON.stringify(old[x]) !== JSON.stringify(b[x])) ch[x] = [old[x] ?? null, b[x]]; D[t][i] = nw; if (Object.keys(ch).length) log(t, 'update', nw, ch); out = nw; }
            outs.push(out);
          }
          if (Array.isArray(body) && !single) out = outs;
        } else if (op === 'update') { D[t].filter(m).forEach(r => { Object.assign(r, body); log(t, 'update', r, body); }); }
        else if (op === 'delete') { D[t].filter(m).forEach(r => log(t, 'delete', r, r)); D[t] = D[t].filter(r => !m(r)); }
        else { out = D[t].filter(m); if (ord) out = [...out].sort((a, b) => (String(a[ord[0]]) < String(b[ord[0]]) ? -1 : 1) * (ord[1] ? 1 : -1)); if (lim) out = out.slice(0, lim); if (single) out = out[0] || null; }
        return Promise.resolve({ data: out ? JSON.parse(JSON.stringify(out)) : out, error: null }).then(res, rej);
      }
    };
    return api;
  }
  window.supabase = { createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: sess } }),
      updateUser: async ({ password }) => { if (!sess) return { error: { message: 'not signed in' } }; (D.__pw = D.__pw || {})[sess.user.email] = password; return { data: {}, error: null }; },
      signInWithPassword: async ({ email, password }) => password === ((D.__pw || {})[email.toLowerCase()] || 'test') ? (sess = { user: { email: email.toLowerCase() } }, { data: { session: sess }, error: null }) : { data: null, error: { message: 'Invalid login credentials' } },
      signOut: async () => { sess = null; }
    },
    rpc: async (name, a) => {
      if (name === 'rename_master') {
        if (!isAdmin()) return deny('Only admins can change masters');
        const m = D.master_items.find(x => x.id === a.p_id), old = m.name, nm = a.p_name.trim(); let n = 0;
        m.name = nm; const set = (t, f, cond = () => true) => { for (const r of D[t] || []) if (r[f] === old && cond(r)) { r[f] = nm; n++; } };
        if (m.kind === 'depot') { set('vehicles', 'depot'); set('routes', 'depot'); for (const t of D.team) if (t.depots) t.depots = t.depots.map(x => x === old ? nm : x); }
        if (m.kind === 'permit_type') { set('documents', 'doc_type'); set('expenses', 'sub_category', r => r.category === 'Permit'); }
        if (m.kind === 'workshop') { set('repairs', 'workshop'); set('jobs', 'vendor'); }
        if (m.kind === 'expense_cat' && !m.parent) { set('expenses', 'category'); for (const x of D.master_items) if (x.parent === old) x.parent = nm; }
        if (m.kind === 'expense_cat' && m.parent) set('expenses', 'sub_category', r => r.category === m.parent);
        return { data: n, error: null };
      }
      if (name !== 'set_route_day') return { data: !!me(), error: null };
      if (!me()) return deny('not signed in');
      const rows = a.p_rows, err = (code, message) => ({ data: null, error: { code, message } });
      for (const x of rows) {
        const rt = D.routes.find(r => String(r.route_no) === String(x.route_no));
        if (!rt) return err('P0001', `Route ${x.route_no} is not on the route list`);
        if (!depotOk(rt.depot)) return err('42501', `Route ${rt.route_no} belongs to ${rt.depot}, which is not one of your depots`);
        if (up(x.plate) && !D.vehicles.some(v => up(v.plate) === up(x.plate))) return err('P0001', `Vehicle ${x.plate} is not in the fleet list`);
      }
      const ps = rows.map(x => up(x.plate)).filter(Boolean), d1 = ps.find((p, i) => ps.indexOf(p) !== i);
      if (d1) return err('23505', `Duplicate: vehicle ${d1} is entered on more than one route`);
      const rn = new Set(rows.map(x => String(x.route_no)));
      const keep = D.route_days.filter(d => !(d.date === a.p_date && rn.has(String(d.route_no))));
      const clash = keep.find(d => d.date === a.p_date && ps.includes(up(d.plate)));
      if (clash) return err('23505', `Duplicate: vehicle ${clash.plate} already runs route ${clash.route_no}`);
      for (const r of D.routes) { const n = rows.filter(x => String(x.route_no) === String(r.route_no) && up(x.plate)).length; if (n > (r.max_vehicles || 1)) return err('23505', `Route ${r.route_no} already has ${r.max_vehicles || 1} vehicle(s)`); }
      D.route_days = keep;
      for (const x of rows) if (up(x.plate)) { const b = { id: nid(), date: a.p_date, route_no: x.route_no, plate: up(x.plate), note: x.note || null, entered_by: sess.user.email }; D.route_days.push(b); log('route_days', 'insert', b, b); }
      return { data: ps.length, error: null };
    },
    storage: { from: () => ({
      upload: async (path, blob) => { if (!me()) return deny('not signed in'); D.__files[path] = blob.size || 1; return { data: { path }, error: null }; },
      remove: async paths => { for (const p of paths) delete window.__DB.__files[p]; return { data: paths, error: null }; },
      createSignedUrls: async paths => ({ data: paths.map(p => ({ path: p, signedUrl: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' })), error: null })
    }) },
    from: q,
    channel: () => { const c = { on() { return c; }, subscribe() { return c; } }; return c; },
    removeChannel() {}
  }) };
  window.__DB = D;
})();
