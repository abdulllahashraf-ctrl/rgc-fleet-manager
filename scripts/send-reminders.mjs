// Daily fleet reminder email for the Romana Fleet Department app.
// Runs on GitHub Actions (see .github/workflows/reminders.yml).
//
// Required secrets:
//   SUPABASE_URL          e.g. https://xxxx.supabase.co
//   SUPABASE_SECRET_KEY   Supabase "secret" (service role) key — never put this in the web app
//   SMTP_USER             sending mailbox, e.g. rgc.fleet.alerts@gmail.com
//   SMTP_PASS             Gmail app password for that mailbox
// Optional:
//   SMTP_HOST (default smtp.gmail.com), SMTP_PORT (default 465)
//   DRY_RUN=1             print the email instead of sending it
//   SEND_WHEN_EMPTY=1     send even when nothing is due

const env = process.env;
const BASE = (env.SUPABASE_URL || '').replace(/\/$/, '');
const KEY = env.SUPABASE_SECRET_KEY || '';
const DRY = env.DRY_RUN === '1';

if (!BASE || !KEY) {
  console.error('Missing SUPABASE_URL or SUPABASE_SECRET_KEY.');
  process.exit(1);
}

async function rest(path) {
  const headers = { apikey: KEY, Accept: 'application/json' };
  // Legacy service_role keys are JWTs and also need the Authorization header.
  if (KEY.startsWith('eyJ')) headers.Authorization = `Bearer ${KEY}`;
  const res = await fetch(`${BASE}/rest/v1/${path}`, { headers });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

// Today in Dubai, as YYYY-MM-DD and as a midnight UTC date for day arithmetic.
const todayStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai' }).format(new Date());
const today = new Date(todayStr + 'T00:00:00Z');
const daysTo = d => Math.round((new Date(d + 'T00:00:00Z') - today) / 864e5);
const fd = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plateOf = v => [v.code, v.plate].filter(Boolean).join(' ');
const aed = n => 'AED ' + Number(n || 0).toLocaleString('en-AE', { maximumFractionDigits: 0 });
const KINDS = { reg_exp: 'Registration', ins_exp: 'Insurance', permit_exp: 'Permit / ITC' };

export function buildReport({ vehicles, team, settings, jobs, documents = [], repairs = [] }) {
  const window = Number(settings?.reminder_days) || 30;
  const active = vehicles.filter(v => v.status !== 'Sold');

  const byPlate = new Map(vehicles.map(v => [String(v.plate).toUpperCase(), v]));
  const docs = documents.filter(x => x.expiry).map(x => ({ x, v: byPlate.get(String(x.plate).toUpperCase()) || { plate: x.plate } }))
    .filter(({ v }) => v.status !== 'Sold')
    .map(({ x, v }) => ({ v, kind: x.doc_type + (x.doc_no ? ' ' + x.doc_no : ''), date: x.expiry, d: daysTo(x.expiry) }));
  const renewals = [...active.flatMap(v => Object.keys(KINDS).filter(k => v[k]).map(k => ({ v, kind: KINDS[k], date: v[k], d: daysTo(v[k]) }))), ...docs]
    .filter(r => r.d <= window).sort((a, b) => a.d - b.d);
  const overdue = renewals.filter(r => r.d < 0), upcoming = renewals.filter(r => r.d >= 0);

  const service = active.filter(v => Number(v.next_svc_km) > 0 && Number(v.odo) >= Number(v.next_svc_km) - 1000)
    .map(v => ({ v, left: Number(v.next_svc_km) - Number(v.odo) })).sort((a, b) => a.left - b.left);

  const approvals = jobs.filter(j => j.status === 'PO pending' || j.status === 'Awaiting approval').sort((a, b) => String(a.date).localeCompare(String(b.date)));

  const late = repairs.filter(r => !r.out_at && r.promised_date && r.promised_date < todayStr).sort((a, b) => a.promised_date.localeCompare(b.promised_date));
  const to = team.filter(t => t.receives_reminders && t.email).map(t => t.email);
  const count = renewals.length + service.length + approvals.length + late.length;

  const dueTxt = d => d < 0 ? `${-d} days overdue` : d === 0 ? 'Today' : `in ${d} days`;
  const th = 'style="text-align:left;padding:6px 10px;border-bottom:1px solid #ccc;font-weight:600;font-size:13px;color:#555"';
  const td = 'style="padding:6px 10px;border-bottom:1px solid #eee;font-size:14px"';
  const table = (head, rows) => rows.length ? `<table style="border-collapse:collapse;width:100%;max-width:760px;margin:6px 0 18px">` +
    `<tr>${head.map(h => `<th ${th}>${h}</th>`).join('')}</tr>` +
    rows.map(r => `<tr>${r.map(c => `<td ${td}>${c}</td>`).join('')}</tr>`).join('') + '</table>' : '<p style="color:#666">None.</p>';
  const renRow = r => [`<b>${esc(plateOf(r.v))}</b>`, esc(r.kind), esc(fd(r.date)), `<span style="color:${r.d < 0 ? '#d93a00' : '#111'};font-weight:${r.d < 0 ? 600 : 400}">${dueTxt(r.d)}</span>`, esc(r.v.depot), esc(r.v.coordinator)];
  const H = ['Plate', 'Renewal', 'Expiry', 'Due', 'Depot', 'Coordinator'];

  const subject = overdue.length
    ? `Fleet: ${overdue.length} overdue, ${upcoming.length} renewals due within ${window} days`
    : `Fleet: ${upcoming.length} renewals due within ${window} days`;

  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;color:#111">
<h2 style="margin:0 0 4px">Romana Fleet Department reminders, ${esc(fd(todayStr))}</h2>
<p style="margin:0 0 18px;color:#555">${overdue.length} overdue · ${upcoming.length} due within ${window} days · ${service.length} services due · ${approvals.length} jobs waiting for PO · ${late.length} workshop deliveries late</p>
<h3 style="margin:0">Overdue</h3>${table(H, overdue.map(renRow))}
<h3 style="margin:0">Due within ${window} days</h3>${table(H, upcoming.map(renRow))}
<h3 style="margin:0">Service due by odometer</h3>${table(['Plate', 'Depot', 'Odometer', 'Service at', 'Remaining'], service.map(s => [`<b>${esc(plateOf(s.v))}</b>`, esc(s.v.depot), esc(Number(s.v.odo).toLocaleString('en-AE')) + ' km', esc(Number(s.v.next_svc_km).toLocaleString('en-AE')) + ' km', s.left <= 0 ? `<span style="color:#d93a00;font-weight:600">${(-s.left).toLocaleString('en-AE')} km over</span>` : `${s.left.toLocaleString('en-AE')} km`]))}
<h3 style="margin:0">Workshop deliveries past promised date</h3>${table(['Plate', 'Workshop', 'Complaint', 'In since', 'Promised', 'Late by'], late.map(r => [`<b>${esc(r.plate)}</b>`, esc(r.workshop || ''), esc(r.complaint || ''), esc(fd(String(r.in_at).slice(0, 10))), esc(fd(r.promised_date)), `<span style="color:#d93a00;font-weight:600">${-daysTo(r.promised_date)} days</span>`]))}
<h3 style="margin:0">Workshop jobs waiting for PO (PR raised)</h3>${table(['Date', 'Plate', 'Job', 'Vendor', 'PR', 'Cost'], approvals.map(j => [esc(fd(j.date)), `<b>${esc(j.plate)}</b>`, esc(j.kind || ''), esc(j.vendor || ''), esc(j.pr || ''), esc(aed(j.cost))]))}
<p style="color:#888;font-size:12px">Sent automatically by the Romana Fleet Department app. Change who receives this, or the number of days, on the Team page of the app.</p></div>`;

  const line = r => `- ${plateOf(r.v)} | ${r.kind} | ${fd(r.date)} | ${dueTxt(r.d)} | ${r.v.depot || ''}`;
  const text = [`Romana Fleet Department reminders, ${fd(todayStr)}`, '', 'OVERDUE', ...(overdue.length ? overdue.map(line) : ['None']), '',
    `DUE WITHIN ${window} DAYS`, ...(upcoming.length ? upcoming.map(line) : ['None']), '',
    'SERVICE DUE BY ODOMETER', ...(service.length ? service.map(s => `- ${plateOf(s.v)} | ${s.left <= 0 ? -s.left + ' km over' : s.left + ' km left'}`) : ['None']), '',
    'WORKSHOP DELIVERIES PAST PROMISED DATE', ...(late.length ? late.map(r => `- ${r.plate} | ${r.workshop || ''} | promised ${fd(r.promised_date)} | ${-daysTo(r.promised_date)} days late`) : ['None']), '',
    'JOBS WAITING FOR PO', ...(approvals.length ? approvals.map(j => `- ${j.plate} | ${j.kind || ''} | ${j.vendor || ''} | ${aed(j.cost)}`) : ['None'])].join('\n');

  return { to, subject, html, text, count };
}

async function main() {
  const [vehicles, team, settingsRows, jobs, documents, repairs] = await Promise.all([
    rest('vehicles?select=plate,code,depot,coordinator,status,reg_exp,ins_exp,permit_exp,odo,next_svc_km&limit=10000'),
    rest('team?select=email,name,receives_reminders'),
    rest('settings?select=reminder_days&id=eq.1'),
    rest('jobs?select=date,plate,kind,vendor,pr,cost,status&status=in.(%22PO%20pending%22,%22Awaiting%20approval%22)'),
    rest('documents?select=plate,doc_type,doc_no,expiry&limit=20000').catch(() => []),
    rest('repairs?select=plate,workshop,complaint,in_at,out_at,promised_date&out_at=is.null').catch(() => []),
  ]);
  const r = buildReport({ vehicles, team, settings: settingsRows[0], jobs, documents, repairs });
  console.log(`${vehicles.length} vehicles checked. ${r.count} items to report. Recipients: ${r.to.join(', ') || 'none'}`);

  if (!r.to.length) { console.log('Nobody is ticked for reminder emails on the Team page. Nothing sent.'); return; }
  if (!r.count && env.SEND_WHEN_EMPTY !== '1') { console.log('Nothing due. No email sent.'); return; }
  if (DRY) { console.log(`\nSUBJECT: ${r.subject}\n\n${r.text}`); return; }

  if (!env.SMTP_USER || !env.SMTP_PASS) throw new Error('Missing SMTP_USER or SMTP_PASS.');
  const nodemailer = (await import('nodemailer')).default;
  const port = Number(env.SMTP_PORT || 465);
  const tx = nodemailer.createTransport({ host: env.SMTP_HOST || 'smtp.gmail.com', port, secure: port === 465, auth: { user: env.SMTP_USER, pass: env.SMTP_PASS } });
  const info = await tx.sendMail({ from: `Romana Fleet Department <${env.SMTP_USER}>`, to: r.to.join(', '), subject: r.subject, text: r.text, html: r.html });
  console.log('Sent:', info.messageId);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(e => { console.error(e.message || e); process.exit(1); });
}
