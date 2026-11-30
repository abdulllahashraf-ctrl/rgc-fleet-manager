// Weekly backup for the Romana Fleet Department app.
// Exports every table to one Excel workbook and emails it to the admins on the Team page.
// Nothing is written to the repository or kept as a build artifact (the repository is public).
//
// Required secrets: SUPABASE_URL, SUPABASE_SECRET_KEY, SMTP_USER, SMTP_PASS
// Optional: SMTP_HOST, SMTP_PORT, BACKUP_TO (extra comma-separated recipients), DRY_RUN=1 (build only, do not send)

import XLSX from 'xlsx';

export const TABLES = ['vehicles', 'routes', 'route_days', 'handovers', 'repairs', 'documents', 'jobs', 'tyres', 'tyre_events', 'fuel', 'expenses', 'fines', 'odometer', 'depot_targets', 'team', 'settings', 'change_log'];
const LABEL = { vehicles: 'Vehicles', routes: 'Routes', route_days: 'Route days', handovers: 'Vehicle handovers', repairs: 'Workshop entries', documents: 'Permits', jobs: 'Workshop jobs', tyres: 'Tyre fitments', tyre_events: 'Tyre services', fuel: 'Fuel bills', expenses: 'Expenses', fines: 'Fines', odometer: 'Odometer', depot_targets: 'Route targets', team: 'Team', settings: 'Settings', change_log: 'Change log (90 days)' };

export function buildWorkbook(data, when = new Date()) {
  const wb = XLSX.utils.book_new();
  const summary = [['Romana Fleet Department: full data backup'], ['Taken', when.toISOString()], [], ['Sheet', 'Rows']];
  for (const t of TABLES) {
    const rows = data[t];
    if (!Array.isArray(rows)) { summary.push([LABEL[t], 'not set up']); continue; }
    summary.push([LABEL[t], rows.length]);
    const cols = [...new Set(rows.flatMap(r => Object.keys(r)))];
    const aoa = [cols, ...rows.map(r => cols.map(c => { const v = r[c]; return v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : v; }))];
    const ws = XLSX.utils.aoa_to_sheet(rows.length ? aoa : [['(no rows)']]);
    XLSX.utils.book_append_sheet(wb, ws, LABEL[t].slice(0, 31));
  }
  summary.push([], ['To restore: each sheet matches the database table of the same name. Send this file to whoever maintains the app.']);
  const s = XLSX.utils.aoa_to_sheet(summary);
  XLSX.utils.book_append_sheet(wb, s, 'Summary');
  wb.SheetNames.unshift(wb.SheetNames.pop()); // Summary first
  return wb;
}

async function fetchAll(base, key, table) {
  const headers = { apikey: key, Accept: 'application/json' };
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;
  const out = [];
  const since = new Date(Date.now() - 90 * 864e5).toISOString();
  for (let from = 0; ; from += 1000) {
    const filter = table === 'change_log' ? `&at=gte.${encodeURIComponent(since)}&order=at.desc` : '';
    const res = await fetch(`${base}/rest/v1/${table}?select=*${filter}`, { headers: { ...headers, Range: `${from}-${from + 999}`, 'Range-Unit': 'items' } });
    if (res.status === 404 || res.status === 400) return null; // table not set up yet
    if (!res.ok) throw new Error(`${table}: ${res.status} ${await res.text()}`);
    const rows = await res.json();
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}

async function main() {
  const env = process.env;
  const base = (env.SUPABASE_URL || '').replace(/\/$/, ''), key = env.SUPABASE_SECRET_KEY || '';
  if (!base || !key) throw new Error('Missing SUPABASE_URL or SUPABASE_SECRET_KEY.');
  const data = {};
  for (const t of TABLES) data[t] = await fetchAll(base, key, t);
  const when = new Date();
  const wb = buildWorkbook(data, when);
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const stamp = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai' }).format(when);
  const counts = TABLES.map(t => `${LABEL[t]}: ${Array.isArray(data[t]) ? data[t].length : 'not set up'}`).join('\n');
  const admins = (data.team || []).filter(t => t.role === 'admin').map(t => t.email);
  const to = [...new Set([...admins, ...String(env.BACKUP_TO || '').split(',').map(s => s.trim()).filter(Boolean)])];
  console.log(`Backup built: ${(buf.length / 1024).toFixed(0)} KB\n${counts}\nRecipients: ${to.join(', ') || 'none'}`);
  if (env.DRY_RUN === '1') return;
  if (!to.length) throw new Error('No admin on the Team page and no BACKUP_TO set, so there is nobody to send the backup to.');
  if (!env.SMTP_USER || !env.SMTP_PASS) throw new Error('Missing SMTP_USER or SMTP_PASS.');
  const nodemailer = (await import('nodemailer')).default;
  const port = Number(env.SMTP_PORT || 465);
  const tx = nodemailer.createTransport({ host: env.SMTP_HOST || 'smtp.gmail.com', port, secure: port === 465, auth: { user: env.SMTP_USER, pass: env.SMTP_PASS } });
  await tx.sendMail({
    from: `Romana Fleet Department <${env.SMTP_USER}>`, to: to.join(', '),
    subject: `Fleet data backup ${stamp}`,
    text: `Weekly backup of all Romana Fleet Department data, attached as Excel.\n\n${counts}\n\nKeep this email: it is the copy to restore from if data is ever deleted by mistake.`,
    attachments: [{ filename: `romana-fleet-backup-${stamp}.xlsx`, content: buf }]
  });
  console.log('Backup emailed.');
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e.message || e); process.exit(1); });
