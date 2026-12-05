// Synthetic test data only. No real plates, people or company figures.
const pad = n => String(n).padStart(2, '0');
const now = new Date();
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = n => { const d = new Date(now); d.setDate(d.getDate() + n); return ymd(d); };
const MON = ymd(now).slice(0, 7);
const prevMon = (() => { const d = new Date(now.getFullYear(), now.getMonth() - 1, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; })();
const depots = ['North', 'South', 'East'];
import { readFileSync } from 'node:fs';
const APP = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8');
const grab = n => APP.match(new RegExp('const ' + n + '=([\\s\\S]*?);\\n'))[1];
const PERMIT_TYPES = eval(grab('PERMIT_TYPES')), CATS = eval('(' + grab('CATS') + ')');
const CHANGE_REASONS = eval(grab('CHANGE_REASONS'));
function masters() {
  const m = []; let i = 0; const add = (kind, name, parent = null) => m.push({ id: 'm' + (++i), kind, name, parent, sort: i, active: true });
  depots.forEach(d => add('depot', d)); PERMIT_TYPES.forEach(t => add('permit_type', t)); CHANGE_REASONS.forEach(r => add('change_reason', r));
  for (const [c, subs] of Object.entries(CATS)) { add('expense_cat', c); if (c !== 'Permit') subs.forEach(x => add('expense_cat', x, c)); }
  ['Shutter Repair', 'Passing Repair', 'Labour'].forEach(c => add('expense_cat', c)); ['Garage X', 'Royal Smart'].forEach(w => add('workshop', w));
  return m;
}
export function seed() {
  const vehicles = [];
  for (let i = 0; i < 24; i++) {
    const type = i < 18 ? 'Truck' : i < 21 ? 'Car' : 'Forklift';
    vehicles.push({ id: 'v' + i, plate: String(10001 + i), code: 'T', type, category: i % 6 === 0 ? 'SB' : '5G', make: 'Testmake', model: type === 'Truck' ? 'BOX' : 'MODEL', year: 2018 + (i % 6), depot: depots[i % 3], coordinator: 'Coord ' + (i % 3), company: 'TESTCO', status: 'Active', odo: 100000 + i * 1000, next_svc_km: i === 2 ? 100500 + 2000 : null, reg_exp: i === 1 ? addDays(-3) : i === 3 ? addDays(12) : addDays(200), ins_exp: addDays(150) });
  }
  vehicles[4].status = 'In workshop';
  return {
    vehicles,
    team: [{ email: 'admin@test.local', name: 'Admin', role: 'admin', receives_reminders: true, added_at: '1' }, { email: 'coord@test.local', name: 'Coord', role: 'coordinator', receives_reminders: true, added_at: '2' }, { email: 'north@test.local', name: 'North coord', role: 'coordinator', receives_reminders: false, added_at: '3', depots: ['North'] }],
    settings: [{ id: 1, reminder_days: 30 }],
    depot_targets: depots.map(d => ({ depot_group: d, asm: 'ASM ' + d, ideal_routes: 5 })),
    repairs: [{ id: 'r1', plate: '10005', in_at: new Date(now.getTime() - 9 * 864e5).toISOString(), out_at: null, workshop: 'Test Garage', complaint: 'Brakes', promised_date: addDays(-1), original_eta: addDays(-4), eta_history: [{ eta: addDays(-4), at: null }, { eta: addDays(-1), at: null }], remarks: 'Parts pending' }],
    jobs: [{ id: 'j1', plate: '10001', date: MON + '-02', kind: 'Repair', vendor: 'Test Garage', cost: 500, status: 'PO pending', pr: 'PR-1' }],
    fuel: [{ id: 'f1', plate: '10001', date: MON + '-03', litres: 100, amount: 300, mode: 'Fuel card' }],
    expenses: [{ id: 'e1', plate: '10002', date: MON + '-04', payment_type: 'Petty cash', category: 'Recovery', amount: 250, ref: 'B-77' }, { id: 'e2', plate: '10003', date: prevMon + '-10', payment_type: 'Company card', category: 'Permit', sub_category: 'RTA permit', amount: 1200, spread_months: 12 }],
    fines: [{ id: 'x1', plate: '10001', date: MON + '-05', amount: 400, status: 'Unpaid', ticket: 'T-1' }],
    documents: [{ id: 'd1', plate: '10006', doc_type: 'RTA permit', expiry: addDays(5) }],
    tyres: [], tyre_events: [],
    odometer: [{ id: 'o1', plate: '10001', month: prevMon, start_km: 90000, end_km: 95000, litres: 1200, fuel_cost: 3600 }],
    master_items: masters(),
    routes: [['R1', 'North', 1], ['R2', 'North', 1], ['R3', 'South', 1], ['R4', 'South', 1], ['R5', 'East', 2], ['R6', 'East', 1]].map(([n, d, m], i) => ({ id: 'rt' + i, route_no: n, depot: d, name: 'Area ' + n, asm: 'ASM ' + d, max_vehicles: m, active: true, sort: i + 1, default_plate: n === 'R6' ? '10006' : null })),
    route_days: [{ id: 'rd1', date: addDays(-1), route_no: 'R1', plate: '10001' }, { id: 'rd2', date: addDays(-1), route_no: 'R2', plate: '10004' }, { id: 'rd3', date: addDays(-1), route_no: 'R3', plate: '10002' }],
    vehicle_swaps: [],
    handovers: [{ id: 'h1', date: addDays(-2), plate: '10002', depot: 'South', to_name: 'Driver S', damages: [], photos: [] }],
    change_log: []
  };
}
export { MON, prevMon, addDays };
