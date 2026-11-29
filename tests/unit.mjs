// Unit tests for the daily reminder email and the weekly backup builder.
import assert from 'node:assert/strict';
import XLSX from 'xlsx';
process.env.SUPABASE_URL = 'x'; process.env.SUPABASE_SECRET_KEY = 'x';
const { buildReport } = await import('../scripts/send-reminders.mjs');
const { buildWorkbook, TABLES } = await import('../scripts/weekly-backup.mjs');
const day = n => { const d = new Date(Date.now() + 4 * 3600e3); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const r = buildReport({
  vehicles: [{ plate: '1', depot: 'A', status: 'Active', reg_exp: day(-2), ins_exp: day(10), permit_exp: day(90) }, { plate: '2', status: 'Sold', reg_exp: day(-5) }],
  team: [{ email: 'a@t', receives_reminders: true }, { email: 'b@t', receives_reminders: false }],
  settings: { reminder_days: 30 },
  jobs: [{ plate: '1', status: 'Awaiting approval', cost: 10, date: day(-1) }],
  documents: [{ plate: '1', doc_type: 'RTA permit', expiry: day(3) }, { plate: '2', doc_type: 'ITC permit', expiry: day(1) }],
  repairs: [{ plate: '1', in_at: new Date().toISOString(), out_at: null, promised_date: day(-1) }]
});
assert.deepEqual(r.to, ['a@t'], 'only ticked people get the email');
assert.match(r.subject, /1 overdue, 2 renewals/, 'sold vehicles excluded, permits included: ' + r.subject);
assert.equal(r.count, 5, 'overdue + 2 upcoming + 1 approval + 1 late delivery');
assert.match(r.text, /PAST PROMISED DATE[\s\S]*- 1 \|/, 'late workshop delivery listed');
console.log('  ✓ reminder email content');

const wb = buildWorkbook({ vehicles: [{ id: 'v1', plate: '1', eta: null }], repairs: [{ id: 'r', eta_history: [{ eta: 'x' }] }], team: [], change_log: null });
assert.equal(wb.SheetNames[0], 'Summary');
assert.equal(wb.SheetNames.length, 4, 'Summary plus one sheet per table that exists (vehicles, repairs, team)');
const veh = XLSX.utils.sheet_to_json(wb.Sheets['Vehicles']);
assert.equal(veh[0].plate, '1');
assert.match(XLSX.utils.sheet_to_json(wb.Sheets['Workshop entries'])[0].eta_history, /"eta":"x"/, 'JSON columns kept');
console.log('  ✓ backup workbook');
console.log('Unit tests passed.');
