// Test double for the Supabase client. Loaded instead of the real library by tests/ui.mjs.
// Data comes from window.__SEED (synthetic, see tests/seed.mjs). Enforces the same role rules as the database.
(() => {
  const D = JSON.parse(JSON.stringify(window.__SEED || {}));
  const DATA = ['vehicles','jobs','fuel','fines','documents','expenses','tyres','tyre_events','repairs','odometer'];
  const SETUP = ['team','settings','depot_targets'];
  for (const t of [...DATA, ...SETUP, 'change_log']) D[t] = D[t] || [];
  let sess = null;
  const me = () => sess && D.team.find(t => t.email === sess.user.email.toLowerCase());
  const isAdmin = () => { const m = me(); return !!m && m.role === 'admin'; };
  const keyOf = t => t === 'team' ? 'email' : t === 'depot_targets' ? 'depot_group' : 'id';
  let seq = 1; const nid = () => 'id' + Date.now().toString(36) + (seq++);
  const log = (t, action, row, changes) => D.change_log.unshift({ id: seq++, at: new Date().toISOString(), user_email: sess ? sess.user.email : 'system', table_name: t, row_id: row[keyOf(t)] || row.id, plate: row.plate || null, action, changes });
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
        if (op === 'upsert') {
          const k = keyOf(t);
          for (const b0 of (Array.isArray(body) ? body : [body])) {
            const b = { ...b0 };
            if (t === 'odometer' && !b.id) { const ex = D.odometer.find(r => r.plate === b.plate && r.month === b.month); if (ex) b.id = ex.id; }
            if (t === 'vehicles' && D.vehicles.some(r => r.plate === b.plate && r.id !== b.id)) return Promise.resolve({ data: null, error: { code: '23505', message: 'duplicate plate' } }).then(res, rej);
            if (!b[k]) b[k] = nid();
            const i = D[t].findIndex(r => r[k] === b[k]);
            if (i < 0) { D[t].push(b); log(t, 'insert', b, b); out = b; }
            else { const old = D[t][i], nw = { ...old, ...b }, ch = {}; for (const x in b) if (JSON.stringify(old[x]) !== JSON.stringify(b[x])) ch[x] = [old[x] ?? null, b[x]]; D[t][i] = nw; if (Object.keys(ch).length) log(t, 'update', nw, ch); out = nw; }
          }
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
      signInWithPassword: async ({ email, password }) => password === 'test' ? (sess = { user: { email: email.toLowerCase() } }, { data: { session: sess }, error: null }) : { data: null, error: { message: 'Invalid login credentials' } },
      signOut: async () => { sess = null; }
    },
    rpc: async () => ({ data: !!me(), error: null }),
    from: q,
    channel: () => { const c = { on() { return c; }, subscribe() { return c; } }; return c; },
    removeChannel() {}
  }) };
  window.__DB = D;
})();
