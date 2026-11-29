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
await import('../app/repair-sync.js');
const RS = globalThis.RepairSync;
{
  // Build a synthetic Daily Availability workbook in memory
  const wb2 = XLSX.utils.book_new();
  const aoa = [['S.No.', 'Vehicle No.', 'Workshop', 'Depot', 'Coordinator', 'Complaint / Work Description', 'Date In', 'Days in Workshop', 'Ideal Days', 'Ageing Bracket', 'Delivery Date', 'Remarks'],
    [1, 501, 'Garage A', 'X', 'C', 'Brakes', 46327, 3, 2, '0–7', 46337, '05-12-2026'],
    [2, 502, 'Garage B', 'X', 'C', 'Engine', '20/11/2026', 9, null, '8–15', 'TBC', 'Parts pending'],
    [3, 999, 'Garage C', 'X', 'C', 'Unknown truck', 46330, 1, null, '', 'TBC', ''],
    [4, 501, 'dup', '', '', '', null, null, null, '', null, '']];
  XLSX.utils.book_append_sheet(wb2, XLSX.utils.aoa_to_sheet([['Other']]), 'Daily');
  XLSX.utils.book_append_sheet(wb2, XLSX.utils.aoa_to_sheet(aoa), 'Updated');
  const { rows } = RS.parseUpdated(XLSX, wb2);
  assert.equal(rows.length, 3, 'duplicate plate ignored');
  assert.equal(rows[0].dateIn, '2026-11-01', 'Excel serial date read without time-zone shift');
  assert.equal(rows[0].delivery, '2026-11-11');
  assert.equal(rows[0].remarks, null, 'remark that only repeats a date is dropped');
  assert.equal(rows[1].dateIn, '2026-11-20', 'dd/mm/yyyy text date read');
  assert.equal(rows[1].delivery, null, 'TBC means no promised date');
  const vehicles = [{ id: 'a', plate: '501', status: 'Active' }, { id: 'b', plate: '502', status: 'In workshop' }, { id: 'c', plate: '503', status: 'In workshop' }];
  const repairs = [{ id: 'r2', plate: '502', in_at: '2026-11-20T04:00:00Z', out_at: null, workshop: 'Garage B', complaint: 'Engine', promised_date: '2026-11-25', eta_history: [{ eta: '2026-11-25' }] },
    { id: 'r3', plate: '503', in_at: '2026-11-10T04:00:00Z', out_at: null }];
  const p = RS.plan({ rows, vehicles, repairs, today: '2026-11-29' });
  assert.deepEqual(p.add.map(a => a.plate), ['501'], 'new vehicle added');
  assert.equal(p.update.length, 1); assert.equal(p.update[0].changes.promised_date, null, 'ETA changed to TBC');
  assert.equal(p.update[0].changes.eta_history.length, 2, 'ETA change logged');
  assert.equal(p.update[0].changes.remarks, 'Parts pending');
  assert.deepEqual(p.deliver.map(d => d.plate), ['503'], 'vehicle off the sheet is delivered');
  assert.deepEqual(p.unknown, ['999'], 'unknown plate skipped');
  assert.deepEqual(p.vehStatus.map(v => `${v.plate}:${v.status}`).sort(), ['501:In workshop', '503:Active']);
  assert.equal(p.warnings.length, 0);
  const empty = RS.plan({ rows: [], vehicles, repairs, today: '2026-11-29' });
  assert.ok(empty.warnings.length, 'empty sheet is flagged');
  const many = RS.plan({ rows: [rows[0]], vehicles: [...vehicles, ...Array.from({ length: 10 }, (_, i) => ({ id: 'z' + i, plate: 'Z' + i, status: 'In workshop' }))], repairs: Array.from({ length: 10 }, (_, i) => ({ id: 'q' + i, plate: 'Z' + i, in_at: '2026-11-01T04:00:00Z', out_at: null })), today: '2026-11-29' });
  assert.ok(many.warnings.length, 'mass delivery is flagged');
  console.log('  ✓ Excel under-repair sync');
}
console.log('Unit tests passed.');
