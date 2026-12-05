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
  jobs: [{ plate: '1', status: 'PO pending', cost: 10, date: day(-1) }],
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
{
  await import('../app/fleet-kit.js'); const FK = globalThis.FleetKit;
  const routes = [{ route_no: '1', depot: 'A', max_vehicles: 1 }, { route_no: '2', depot: 'A', max_vehicles: 1 }, { route_no: '9', depot: 'B', max_vehicles: 2 }];
  const vehicles = [{ plate: '11' , status: 'Active' }, { plate: '22', status: 'In workshop' }, { plate: '33', status: 'Active' }];
  let i = FK.routeIssues([{ route_no: '1', plate: '11' }, { route_no: '2', plate: ' 11 ' }, { route_no: '9', plate: '22' }, { route_no: '9', plate: '33' }], routes, vehicles);
  assert.deepEqual(i.dup, { '11': ['1', '2'] }); assert.equal(i.down['22'], 'in workshop'); assert.equal(i.blocking, 2, 'a vehicle under repair blocks saving');
  i = FK.routeIssues([{ route_no: '1', plate: '11' }, { route_no: '1', plate: '33' }, { route_no: '2', plate: '44' }], routes, vehicles);
  assert.equal(i.over['1'], 2); assert.deepEqual(i.unknown, ['44']);
  const rep = FK.monthReport([{ date: '2026-12-01', route_no: '1', plate: '11' }, { date: '2026-12-02', route_no: '1', plate: '11' }, { date: '2026-12-02', route_no: '2', plate: '33' }, { date: '2026-12-03', route_no: '1', plate: '33' }, { date: '2026-11-30', route_no: '1', plate: '11' }], routes, '2026-12');
  assert.equal(rep.dim, 31); assert.equal(rep.entries, 4);
  assert.deepEqual(rep.routeRows[0].vehicles.map(x => [x.plate, x.days]), [['11', 2], ['33', 1]]); assert.equal(rep.routeRows[0].covered, 3);
  assert.deepEqual(rep.vehRows.find(v => v.plate === '33').routes, { '2': 1, '1': 1 });
  const sh = FK.reportSheets(rep, vehicles); assert.equal(sh.length, 3); assert.equal(sh[2][1][1][3], '11'); assert.equal(sh[2][1][1].length, 33);
  const pr = FK.parseRouteSheet([['Fleet routes'], ['S.No', 'Route Number', 'Depot', 'Route Name', 'ASM', 'No. of Vehicles'], [1, '101', 'Sharjah', 'Rolla', 'Ali', ''], [2, '102', 'Abu Dhabi', 'Mussafah', 'Omar', 2], [3, '101', 'x', '', '', ''], [4, '', '', '', '', '']]);
  assert.deepEqual(pr.routes.map(r => [r.route_no, r.depot, r.name, r.asm, r.max_vehicles]), [['101', 'Sharjah', 'Rolla', 'Ali', 1], ['102', 'Abu Dhabi', 'Mussafah', 'Omar', 2]]);
  assert.equal(pr.warnings.length, 1);
  const pm = FK.parseRouteSheet([['SL NO', 'Vehicle_Code', 'Depot', 'Coordinator', 'Route_Code', 'MCU_Name', '1', '2'], ['1', 'DUB64232N', 'SB-AL MULLA', 'A', 'CDX410', 'Al Mulla - WH', '', ''], ['2', 'AD28190-1', 'ABUDHABI', 'B', 'AD041', 'Abu Dhabi WH-DTH', '', ''], ['3', 'AD74379-5', 'SB-BADAZAYED', 'B', 'RW576', 'Bada Zayed - WH', '', '']], { depots: ['Al Mulla', 'Abu Dhabi', 'DIP'], vehicles: [{ plate: '64232' }, { plate: 'J 28190' }] });
  assert.deepEqual(pm.routes.map(r => [r.route_no, r.depot, r.name, r.default_plate, r.max_vehicles]), [['CDX410', 'Al Mulla', 'Al Mulla - WH', '64232', 1], ['AD041', 'Abu Dhabi', 'Abu Dhabi WH-DTH', 'J 28190', 1], ['RW576', 'Ruwais', 'Bada Zayed - WH', '74379', 1]]);
  assert.ok(FK.truckSvg([{ x: 10, y: 10 }]).includes('data-mk="0"'));
  assert.ok(FK.handoverHtml({ plate: '11', date: '2026-12-01', damages: [{ x: 1, y: 1, type: 'Dent', note: '<b>x</b>' }], photos: [] }, {}, {}).includes('&lt;b&gt;x'));
  console.log('  ✓ Route availability and handover helpers');
}
{
  const FK = globalThis.FleetKit;
  const veh = [{ plate: '64232', depot: 'DIP' }, { plate: '28190', depot: 'Abu Dhabi' }, { plate: 'T 5501', depot: 'Logistics' }, { plate: '1234', depot: 'Ajman' }, { plate: 'AD 1234', depot: 'Abu Dhabi' }];
  const aoa = [['Lootah Statement Nov 2026'], [], ['Trans. Date', 'Vehicle No', 'Station', 'Product', 'Qty (Ltr)', 'Unit Price', 'Total Amount', 'Odometer', 'Receipt No'],
    [46340, 'DXB A 64232', 'LOOTAH Al Quoz', 'Diesel', 120.5, '2.85', '343.43', 101200, 'R1'],
    ['05/12/2026', 'AD 28190', 'ENOC Musaffah', 'Diesel', '80', '2.85', 'AED 228.00', '', 'R2'],
    ['5-Dec-2026', 'T5501', '', 'Diesel', 50, 2.85, 142.5, '', ''],
    ['05/12/2026', '99999', 'x', '', 1, 1, 5, '', ''],
    ['05/12/2026', 'SHJ 1234', 'ADNOC', '', 1, 1, 5, '', ''],
    ['', '', '', '', '', 'Total', '713.93', '', '']];
  const r = FK.parseFuelSheet(aoa, { vehicles: veh, mode: 'Lootah credit', existing: [{ plate: '28190', date: '2026-12-05', amount: 228, ref: 'R2' }] });
  assert.deepEqual(r.warnings, []);
  assert.equal(r.rows.length, 5, 'total row skipped');
  assert.deepEqual([r.rows[0].plate, r.rows[0].date, r.rows[0].litres, r.rows[0].amount, r.rows[0].odo, r.rows[0].vendor], ['64232', '2026-11-14', 120.5, 343.43, 101200, 'Lootah']);
  assert.equal(r.rows[1].dup, true, 'bill already saved is a duplicate');
  assert.equal(r.rows[1].vendor, 'ENOC');
  assert.equal(r.rows[2].plate, 'T 5501', 'trailer plate matched'); assert.equal(r.rows[2].station, 'Lootah', 'Lootah credit with no station');
  assert.ok(r.rows[3].problem.includes('not in the fleet list'));
  assert.ok(r.rows[4].problem.includes('more than one vehicle'), 'ambiguous number not guessed');
  const pc = FK.parseFuelSheet([['Date', 'Vehicle', 'Litres', 'Amount', 'Paid by', 'Station'], ['01/12/2026', '64232', 40, 114, 'Ravi', 'Emarat Ajman'], ['01/12/2026', '64232', 40, 114, 'Ravi', 'Emarat Ajman']], { vehicles: veh, mode: 'Petty cash' });
  assert.equal(pc.rows[0].mode, 'Petty cash'); assert.equal(pc.rows[0].paid_by, 'Ravi'); assert.equal(pc.rows[0].vendor, 'Emarat');
  assert.equal(pc.rows[1].dup, true, 'same bill twice in one file');
  assert.equal(FK.fuelDate('2026-12-05 10:30'), '2026-12-05'); assert.equal(FK.fuelDate('Dec 5, 2026'), '2026-12-05'); assert.equal(FK.fuelDate('31/02/x'), null);
  console.log('  ✓ Fuel Excel import (Lootah and petty cash)');
}
console.log('Unit tests passed.');
