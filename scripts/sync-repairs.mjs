// Sync "Vehicles under repair" from the Daily Availability Excel ("Updated" sheet) into the database.
// Usage: node scripts/sync-repairs.mjs "<path to Daily Availability.xlsx>"
// Env: SUPABASE_URL, SUPABASE_SECRET_KEY. Optional: DRY_RUN=1 (show changes only), FORCE=1 (apply despite safety warnings).
import XLSX from 'xlsx';
import { appendFileSync } from 'node:fs';
await import('../app/repair-sync.js');
const { parseUpdated, plan } = globalThis.RepairSync;

const file = process.argv[2];
const env = process.env, BASE = (env.SUPABASE_URL || '').replace(/\/$/, ''), KEY = env.SUPABASE_SECRET_KEY || '';
const say = s => { console.log(s); if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, s + '\n'); };

async function rest(method, path, body) {
  const headers = { apikey: KEY, 'Content-Type': 'application/json', Prefer: 'return=minimal' };
  if (KEY.startsWith('eyJ')) headers.Authorization = `Bearer ${KEY}`;
  const res = await fetch(`${BASE}/rest/v1/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(`${method} ${path.split('?')[0]}: ${res.status} ${await res.text()}`);
  return method === 'GET' ? res.json() : null;
}
async function getAll(table, select) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const headers = { apikey: KEY, Range: `${from}-${from + 999}` }; if (KEY.startsWith('eyJ')) headers.Authorization = `Bearer ${KEY}`;
    const res = await fetch(`${BASE}/rest/v1/${table}?select=${select}`, { headers });
    if (!res.ok) throw new Error(`${table}: ${res.status} ${await res.text()}`);
    const rows = await res.json(); out.push(...rows); if (rows.length < 1000) break;
  }
  return out;
}

async function main() {
  if (!file) throw new Error('Give the path to the Daily Availability Excel file.');
  if (!BASE || !KEY) throw new Error('Missing SUPABASE_URL or SUPABASE_SECRET_KEY.');
  const wb = XLSX.readFile(file, { cellDates: false }); // dates as Excel serial numbers: avoids time-zone shifts
  const { sheet, rows } = parseUpdated(XLSX, wb);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai' }).format(new Date());
  const [vehicles, repairs] = await Promise.all([getAll('vehicles', 'id,plate,status'), getAll('repairs', 'id,plate,in_at,out_at,workshop,complaint,remarks,ideal_days,promised_date,original_eta,eta_history')]);
  const p = plan({ rows, vehicles, repairs, today });

  say(`### Under repair sync, ${today}`);
  say(`Sheet "${sheet}": ${p.rows} vehicles. In the app before sync: ${p.openBefore} open.`);
  say(`- New in workshop: ${p.add.length}${p.add.length ? ' (' + p.add.map(x => x.plate).join(', ') + ')' : ''}`);
  say(`- Updated: ${p.update.length}${p.update.length ? ' (' + p.update.map(x => `${x.plate}: ${x.why.join(', ')}`).join('; ') + ')' : ''}`);
  say(`- Delivered (no longer on the sheet): ${p.deliver.length}${p.deliver.length ? ' (' + p.deliver.map(x => x.plate).join(', ') + ')' : ''}`);
  if (p.unknown.length) say(`- Skipped, not in the fleet list: ${p.unknown.join(', ')}`);
  for (const w of p.warnings) say(`**Warning:** ${w}`);

  if (env.DRY_RUN === '1') { say('Preview only, nothing changed.'); return; }
  if (p.warnings.length && env.FORCE !== '1') { say('Stopped because of the warning above. Fix the file, or run again with FORCE=1.'); process.exit(2); }

  if (p.add.length) await rest('POST', 'repairs', p.add);
  for (const u of p.update) await rest('PATCH', `repairs?id=eq.${encodeURIComponent(u.id)}`, u.changes);
  for (const d of p.deliver) await rest('PATCH', `repairs?id=eq.${encodeURIComponent(d.id)}`, { out_at: d.out_at });
  for (const v of p.vehStatus) await rest('PATCH', `vehicles?id=eq.${encodeURIComponent(v.id)}`, { status: v.status });
  say(`Applied. Vehicle statuses changed: ${p.vehStatus.length}.`);
}
main().catch(e => { console.error(e.message || e); process.exit(1); });
