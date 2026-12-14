// Browser tests for the web app and the mobile app, using synthetic data and a fake database.
// Run: node tests/ui.mjs   (CI installs Chromium with: npx playwright install --with-deps chromium)
import { chromium } from 'playwright';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { seed, MON, prevMon, addDays } from './seed.mjs';
import XLSX from 'xlsx';
import { tmpdir } from 'node:os';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = pathToFileURL(path.join(root, 'app/index.html')).href;
const MOB = pathToFileURL(path.join(root, 'app/m/index.html')).href;
const MOCK = readFileSync(path.join(root, 'tests/mock-supabase.js'), 'utf8');
let PPTX_JS = '', JSPDF_JS = ''; try { PPTX_JS = readFileSync(path.join(root, 'node_modules/pptxgenjs/dist/pptxgen.bundle.js'), 'utf8'); JSPDF_JS = readFileSync(path.join(root, 'node_modules/jspdf/dist/jspdf.umd.min.js'), 'utf8'); } catch {}
let XLSX_JS = ''; try { XLSX_JS = readFileSync(path.join(root, 'node_modules/xlsx/dist/xlsx.full.min.js'), 'utf8'); } catch {}

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
let passed = 0; const failed = [];
function ok(cond, msg) { if (!cond) throw new Error(msg); }

async function open(url, { email = 'admin@test.local', width = 1366, height = 900, data } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, acceptDownloads: true });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push(String(e)));
  await page.addInitScript(s => { window.__SEED = s; }, data || seed());
  await page.route('**/supabase.js', r => r.fulfill({ body: MOCK, contentType: 'application/javascript' }));
  await page.route('**/config.js', r => r.fulfill({ body: 'window.RGC_CONFIG={supabaseUrl:"https://test.local",supabaseKey:"test"}', contentType: 'application/javascript' }));
  await page.route('**/pptxgen.bundle.js', r => PPTX_JS ? r.fulfill({ body: PPTX_JS, contentType: 'application/javascript' }) : r.continue());
  await page.route('**/jspdf.umd.min.js', r => JSPDF_JS ? r.fulfill({ body: JSPDF_JS, contentType: 'application/javascript' }) : r.continue());
  await page.route('**/xlsx.full.min.js', r => XLSX_JS ? r.fulfill({ body: XLSX_JS, contentType: 'application/javascript' }) : r.continue());
  await page.route('https://fonts.googleapis.com/**', r => r.fulfill({ body: '', contentType: 'text/css' }));
  await page.goto(url);
  if (email) {
    await page.fill('#lemail', email); await page.fill('#lpass', 'test');
    await page.click('#lform button[type=submit]');
    await page.waitForTimeout(400);
  }
  return page;
}
const go = async (page, hash) => { await page.evaluate(h => { location.hash = h; }, hash); await page.waitForTimeout(150); };

async function test(name, fn) {
  let page;
  try { page = await fn(); if (page && page.errors && page.errors.length) throw new Error('JavaScript errors: ' + page.errors.join(' | ')); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed.push(name); console.log('  ✗ ' + name + '\n      ' + e.message); }
  finally { if (page) await page.context().close(); }
}

console.log('Web app');
await test('rejects someone not on the team', async () => {
  const p = await open(WEB, { email: 'stranger@test.local' });
  ok((await p.textContent('#lmsg')).includes('not on the fleet team'), 'stranger was not rejected');
  return p;
});
const VIEWS = ['dashboard','vehicles','repairs','availability','routes','handovers','m_vehicles','m_cats','renewals','documents','jobs','tyres','mileage','fuel','expenses','fines','costs','ledger','mis','team','log'];
for (const [w, label] of [[1366, 'desktop'], [390, 'phone']]) {
  await test(`every page opens without errors or sideways scrolling (${label})`, async () => {
    const p = await open(WEB, { width: w });
    for (const v of VIEWS) {
      await go(p, v);
      ok(await p.locator('main h1').count() > 0, `${v}: no heading`);
      const ov = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      ok(ov <= 1, `${v}: page is ${ov}px wider than the screen`);
    }
    if (w === 390) { const h = await p.evaluate(() => document.getElementById('nav').offsetHeight); ok(h < 130, `menu is ${h}px tall on a phone`); }
    return p;
  });
}
const unlock = async p => { await p.fill('#mpass', 'test'); await p.click('#mlock button[type=submit]'); await p.waitForTimeout(250); };
await test('adds a vehicle and refuses a duplicate plate', async () => {
  const p = await open(WEB); await go(p, 'm_vehicles'); await unlock(p);
  await p.click('[data-add=vehicles]'); await p.fill('#f_plate', '20001'); await p.selectOption('#f_status', 'Active'); await p.click('#frm button[type=submit]'); await p.waitForTimeout(200);
  ok(await p.evaluate(() => window.__DB.vehicles.some(v => v.plate === '20001')), 'vehicle not saved');
  await p.click('[data-add=vehicles]'); await p.fill('#f_plate', '20001'); await p.click('#frm button[type=submit]'); await p.waitForTimeout(200);
  ok((await p.textContent('#tmsg')).includes('already in the fleet'), 'duplicate plate not refused');
  return p;
});
await test('vehicles filter by company', async () => {
  const p = await open(WEB, { data: (() => { const d = seed(); d.vehicles[0].company = 'OTHERCO'; d.vehicles[1].company = 'OTHERCO'; return d; })() });
  await go(p, 'vehicles'); await p.selectOption('#fco', 'OTHERCO'); await p.waitForTimeout(150);
  ok(await p.locator('main tbody tr').count() === 2, 'company filter did not narrow the list');
  ok((await p.textContent('main')).includes('2 records'), 'count not shown');
  return p;
});
await test('sold vehicles are hidden unless the Sold status is picked', async () => {
  const p = await open(WEB, { data: (() => { const d = seed(); d.vehicles[0].status = 'Sold'; d.vehicles[0].reg_exp = '2020-01-01'; return d; })() });
  const pl = await p.evaluate(() => window.__DB.vehicles[0].plate);
  await go(p, 'vehicles'); await p.waitForTimeout(150);
  ok(!(await p.textContent('main tbody')).includes(pl), 'sold vehicle shown by default');
  await p.selectOption('#fst', 'Sold'); await p.waitForTimeout(150);
  ok(await p.locator('main tbody tr').count() === 1, 'Sold filter did not show the sold vehicle');
  ok(!(await p.textContent('main tbody')).includes('overdue'), 'sold vehicle still shows a renewal');
  return p;
});
await test('In workshop asks for details, delivery closes it', async () => {
  const p = await open(WEB); await go(p, 'm_vehicles'); await unlock(p); await p.fill('#q', '10010'); await p.waitForTimeout(200);
  await p.click('tr[data-open]'); await p.selectOption('#f_status', 'In workshop'); await p.click('#frm button[type=submit]'); await p.waitForTimeout(150);
  ok((await p.textContent('#frm h2')).includes('workshop entry'), 'workshop popup did not open');
  await p.selectOption('#f_workshop', 'Garage X'); await p.fill('#f_complaint', 'Noise'); await p.click('#frm button[type=submit]'); await p.waitForTimeout(250);
  let st = await p.evaluate(() => ({ v: window.__DB.vehicles.find(v => v.plate === '10010').status, open: window.__DB.repairs.some(r => r.plate === '10010' && !r.out_at) }));
  ok(st.v === 'In workshop' && st.open, 'vehicle/workshop entry not saved: ' + JSON.stringify(st));
  await p.click('tr[data-open]'); await p.selectOption('#f_status', 'Active'); await p.click('#frm button[type=submit]'); await p.waitForTimeout(150);
  ok((await p.textContent('#frm h2')).includes('delivered'), 'delivery popup did not open');
  await p.click('#frm button[type=submit]'); await p.waitForTimeout(250);
  st = await p.evaluate(() => ({ v: window.__DB.vehicles.find(v => v.plate === '10010').status, open: window.__DB.repairs.some(r => r.plate === '10010' && !r.out_at) }));
  ok(st.v === 'Active' && !st.open, 'delivery not saved: ' + JSON.stringify(st));
  return p;
});
await test('warns on an unknown plate and a duplicate bill', async () => {
  const p = await open(WEB); await go(p, 'expenses');
  await p.click('[data-add=expenses]'); await p.fill('#f_plate', '99999'); await p.selectOption('#f_payment_type', 'Petty cash'); await p.selectOption('#f_category', 'Recovery'); await p.fill('#f_amount', '50');
  await p.click('#frm button[type=submit]'); await p.waitForTimeout(150);
  ok((await p.textContent('#fwarn')).includes('not in the fleet list'), 'unknown plate not flagged');
  ok(!(await p.evaluate(() => window.__DB.expenses.some(e => e.plate === '99999'))), 'saved before confirmation');
  await p.click('#frm button[type=submit]'); await p.waitForTimeout(200);
  ok(await p.evaluate(() => window.__DB.expenses.some(e => e.plate === '99999')), 'Save anyway did not save');
  await p.click('[data-add=expenses]'); await p.fill('#f_plate', '10002'); await p.fill('#f_date', `${MON}-04`); await p.selectOption('#f_payment_type', 'Petty cash'); await p.selectOption('#f_category', 'Recovery'); await p.fill('#f_amount', '250'); await p.fill('#f_ref', 'B-77');
  await p.click('#frm button[type=submit]'); await p.waitForTimeout(150);
  ok((await p.textContent('#fwarn')).includes('duplicate'), 'duplicate bill not flagged');
  return p;
});
await test('odometer: blocks end below start, warns below last month', async () => {
  const p = await open(WEB); await go(p, 'mileage'); await p.fill('#q', '10001'); await p.waitForTimeout(200);
  await p.fill('input[data-pl="10001"][data-f="start_km"]', '96000'); await p.fill('input[data-pl="10001"][data-f="end_km"]', '95500');
  await p.click('[data-saveodo]'); await p.waitForTimeout(150);
  ok((await p.textContent('#tmsg')).includes('lower than the start'), 'end<start not blocked');
  await p.fill('input[data-pl="10001"][data-f="start_km"]', '94000'); await p.fill('input[data-pl="10001"][data-f="end_km"]', '99000');
  await p.click('[data-saveodo]'); await p.waitForTimeout(150);
  ok((await p.textContent('#tmsg')).includes('Press Save again'), 'start below last month not warned');
  ok(!(await p.evaluate(m => window.__DB.odometer.some(o => o.plate === '10001' && o.month === m), MON)), 'saved before confirmation');
  await p.click('[data-saveodo]'); await p.waitForTimeout(300);
  ok(await p.evaluate(m => window.__DB.odometer.some(o => o.plate === '10001' && o.month === m && Number(o.end_km) === 99000), MON), 'second save did not save');
  return p;
});
await test('coordinator cannot delete or manage the team', async () => {
  const p = await open(WEB, { email: 'coord@test.local' }); await go(p, 'vehicles');
  await p.click('tr[data-open] >> nth=0'); await p.waitForTimeout(100);
  ok(await p.locator('#frm [data-del]').count() === 0, 'coordinator sees Delete');
  await p.click('#frm [data-close] >> nth=0'); await go(p, 'team');
  ok(await p.locator('#tform').count() === 0, 'coordinator can add people');
  ok(await p.locator('[data-rmteam]').count() === 0, 'coordinator can remove people');
  return p;
});
await test('admin can delete, and the change log records who did it', async () => {
  const p = await open(WEB); await go(p, 'fines');
  await p.click('tr[data-open] >> nth=0'); await p.click('#frm [data-del]'); await p.click('#frm [data-del]'); await p.waitForTimeout(250);
  ok(await p.evaluate(() => window.__DB.fines.length === 0), 'admin delete failed');
  await go(p, 'log'); await p.waitForTimeout(250);
  const t = await p.textContent('main');
  ok(t.includes('admin@test.local') && t.includes('Deleted'), 'change log missing the delete');
  return p;
});
await test('expense statement and MIS report build, Excel downloads', async () => {
  const p = await open(WEB); await go(p, 'ledger'); await p.selectOption('#lgquick', 'q'); await p.waitForTimeout(200);
  ok((await p.textContent('main .kpis')).includes('AED'), 'statement totals missing');
  await go(p, 'mis'); await p.waitForTimeout(300);
  ok((await p.textContent('main h1')).includes('Fleet MIS'), 'MIS did not render');
  if (XLSX_JS) { const [d] = await Promise.all([p.waitForEvent('download'), p.click('[data-misxlsx]')]); ok((await d.suggestedFilename()).endsWith('.xlsx'), 'no Excel file'); }
  return p;
});
await test('monthly cost spreads a 12-month permit', async () => {
  const p = await open(WEB); await go(p, 'costs');
  await p.fill('#fmon', prevMon); await p.dispatchEvent('#fmon', 'change'); await p.waitForTimeout(150);
  const t = await p.textContent('main');
  ok(!t.includes('AED 1,200') , 'permit counted in full instead of spread');
  const sp = await p.evaluate(() => { const r = { date: '2026-11-30', amount: 3500, spread_months: 12 }; return [alloc(r, '2026-10'), alloc(r, '2026-11'), alloc(r, '2027-10'), alloc(r, '2027-11')].map(x => Math.round(x * 100) / 100); });
  ok(JSON.stringify(sp) === '[0,291.67,291.67,0]', 'permit dated end of month not spread by whole months: ' + sp);
  return p;
});

await test('workshop job: category lines, automatic PR/PO/invoice status, MIS by category', async () => {
  const p = await open(WEB); await go(p, 'jobs');
  ok(await p.evaluate(() => [...document.querySelectorAll('#nav .grp a')].find(a => a.getAttribute('aria-current'))?.textContent.startsWith('Costs')), 'Workshop jobs is not under Costs');
  const line = async (i, cat, desc, amt) => { const r = p.locator('#f_lines .jlr').nth(i); await r.locator('[data-jl=cat]').selectOption(cat); await r.locator('[data-jl=desc]').fill(desc); await r.locator('[data-jl=amount]').fill(amt); };
  await p.click('[data-add=jobs]'); await p.fill('#f_plate', '10001'); await p.fill('#f_date', `${MON}-05`); await p.fill('#f_estimate_no', 'EST-1'); await p.fill('#f_pr', 'PR-9');
  ok((await p.inputValue('#f_status')).includes('PO pending'), 'status not PR created / PO pending');
  ok(!(await p.$('#f_kind')), 'job type field should be gone');
  ok(await p.evaluate(() => { const o = [...document.querySelectorAll('#f_lines [data-jl=cat] option')].map(x => x.textContent); return o.includes('Shutter Repair') && o.includes('Passing Repair'); }), 'Shutter / Passing Repair categories missing');
  await line(0, 'Battery', 'Battery replaced', '400');
  await p.click('[data-addline]'); await line(1, 'Labour', 'Battery fitting', '50');
  await p.click('[data-addline]'); await line(2, 'Body Repair', 'Shutter repair', '300');
  ok((await p.textContent('#jltot')).includes('750'), 'line total not shown');
  await p.click('#frm button[type=submit]'); await p.waitForTimeout(200);
  let j = await p.evaluate(() => window.__DB.jobs.find(j => j.pr === 'PR-9'));
  ok(j && j.cost === 750 && j.lines.length === 3 && j.status === 'PO pending' && j.estimate_no === 'EST-1', 'job not saved with lines, cost and status');
  // same PR on another vehicle is normal, no duplicate warning
  await p.click('[data-add=jobs]'); await p.fill('#f_plate', '10002'); await p.fill('#f_date', `${MON}-05`); await p.fill('#f_pr', 'PR-9');
  await line(0, 'Battery', 'Battery replaced', '100'); await p.click('#frm button[type=submit]'); await p.waitForTimeout(200);
  ok(await p.evaluate(() => window.__DB.jobs.filter(j => j.pr === 'PR-9').length === 2), 'second job on the same PR was blocked');
  // add PO, then invoice later
  await p.evaluate(id => openForm('jobs', window.__DB.jobs.find(x => x.id === id)), j.id); await p.fill('#f_po', 'PO-9');
  ok((await p.inputValue('#f_status')).includes('PO open'), 'status not PO open');
  await p.click('#frm button[type=submit]'); await p.waitForTimeout(200);
  await p.evaluate(id => openForm('jobs', window.__DB.jobs.find(x => x.id === id)), j.id); await p.fill('#f_invoice_no', 'INV-1'); await p.dispatchEvent('#f_invoice_no', 'change');
  await p.click('#frm button[type=submit]'); await p.waitForTimeout(200);
  j = await p.evaluate(id => window.__DB.jobs.find(x => x.id === id), j.id);
  ok(j.status === 'Closed' && j.invoice_date, 'invoice did not close the job');
  await go(p, 'mis'); await p.waitForTimeout(300);
  const row = async k => p.evaluate(k => [...document.querySelectorAll('main table tr')].find(tr => tr.cells[0] && tr.cells[0].textContent === k)?.textContent || '', k);
  ok((await row('Battery')).includes('500'), 'MIS Battery should be 500 (both jobs)');
  ok((await row('Labour')).includes('50') && (await row('Body Repair')).includes('300'), 'MIS missing category lines');
  return p;
});
await test('renewals filter by registration / insurance and show both expiry columns', async () => {
  const p = await open(WEB); await go(p, 'renewals');
  await p.selectOption('#fwin', 'all'); await p.waitForTimeout(150);
  const kinds = async () => p.evaluate(() => [...document.querySelector('main table').tBodies[0].rows].map(tr => tr.cells[2].textContent));
  const all = await kinds(); ok(all.length > 0, 'no renewals in seed');
  ok(await p.evaluate(() => [...document.querySelectorAll('main thead th')].some(t => t.textContent === 'Registration expiry') && [...document.querySelectorAll('main thead th')].some(t => t.textContent === 'Insurance expiry')), 'expiry columns missing');
  await p.selectOption('#frt', 'reg'); await p.waitForTimeout(150);
  let k = await kinds(); ok(k.length && k.every(x => /^Registration/.test(x)), 'registration filter: ' + k.join(','));
  await p.selectOption('#frt', 'ins'); await p.waitForTimeout(150);
  k = await kinds(); ok(k.every(x => /^Insurance/.test(x)), 'insurance filter: ' + k.join(','));
  await p.selectOption('#frt', 'regins'); await p.waitForTimeout(150);
  k = await kinds(); ok(k.every(x => /^(Registration|Insurance)/.test(x)), 'reg+ins filter');
  ok(await p.evaluate(() => { const r = renewRows(); return r.length > 1 && r.slice(1).every(x => /^(Registration|Insurance)/.test(x[3])); }), 'Excel rows do not follow the filters');
  ok((await p.textContent('.printonly')).includes('Registration and insurance'), 'print header missing filters');
  if (XLSX_JS) { const [d] = await Promise.all([p.waitForEvent('download'), p.click('[data-rnxlsx]')]); ok((await d.suggestedFilename()).startsWith('romana-renewals-all-regins'), 'renewals Excel name'); }
  return p;
});
await test('route day sheet: coordinator fills own depot, duplicates blocked, swap saves', async () => {
  const p = await open(WEB, { email: 'north@test.local' }); await go(p, 'routes');
  const inp = r => p.locator(`input.rdp[data-r="${r}"]`).first();
  ok(await p.inputValue('#rdep') === 'North', 'depot not defaulted to own depot'); await p.selectOption('#rdep', ''); await p.waitForTimeout(150);
  ok(!(await inp('R1').isDisabled()) && await p.locator('input.rdp[data-r="R3"]').count() === 0, 'coordinator sees another depot\'s routes');
  ok(!(await p.textContent('#rdep')).includes('South'), 'depot list shows other depots');
  await p.click('[data-rdcopy]'); await p.waitForTimeout(150);
  ok(await inp('R1').inputValue() === '10001' && await inp('R2').inputValue() === '10004', 'copy previous day failed');
  await inp('R2').fill('10001'); await p.waitForTimeout(100);
  ok((await p.textContent('[data-rst="R2"]')).includes('already assigned to route R1'), 'duplicate not flagged');
  await p.click('[data-rdsave]'); await p.waitForTimeout(200);
  ok((await p.textContent('#tmsg')).includes('Duplicate'), 'duplicate save not blocked');
  ok(await p.evaluate(() => window.__DB.route_days.length === 3), 'duplicate was saved');
  await inp('R2').fill('10002'); await p.waitForTimeout(100);
  ok((await p.textContent('[data-rst="R2"]')).includes('ask an admin'), 'other depot vehicle not flagged');
  await p.click('[data-rdsave]'); await p.waitForTimeout(200);
  ok((await p.textContent('#tmsg')).includes('Ask an admin'), 'other depot vehicle save not blocked');
  await inp('R2').fill('10007'); await p.click('[data-rdsave]'); await p.waitForTimeout(250);
  const today = await p.evaluate(() => { const d = new Date(), z = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`; });
  ok(await p.evaluate(t => window.__DB.route_days.filter(d => d.date === t).map(d => d.route_no + ':' + d.plate).sort().join(), today) === 'R1:10001,R2:10007', 'day sheet not saved');
  await inp('R1').fill('10007'); await inp('R2').fill('10001'); await p.click('[data-rdsave]'); await p.waitForTimeout(250);
  ok(await p.evaluate(t => window.__DB.route_days.filter(d => d.date === t).map(d => d.route_no + ':' + d.plate).sort().join(), today) === 'R1:10007,R2:10001', 'swap not saved');
  ok(!(await p.$('[data-rtimp]')), 'coordinator should not see route import');
  await p.click('[data-rtab=month]'); await p.waitForTimeout(150);
  ok((await p.textContent('main')).includes('By vehicle'), 'monthly report missing');
  return p;
});
await test('route list import (admin) and monthly Excel', async () => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Route list'], ['Route No', 'Depot', 'Vehicle code', 'Vehicles'], ['R1', 'North', 'DUB10007A', 1], ['R7', 'East', '', 2]]), 'Routes');
  const f = path.join(tmpdir(), 'routes-test.xlsx'); XLSX.writeFile(wb, f);
  const p = await open(WEB); await go(p, 'routes');
  ok(await p.locator('[data-rtab=list]').count() === 0, 'route list tab should be in Masters now');
  await p.click('[data-rdcopy]'); await p.waitForTimeout(150);
  ok(await p.locator('input.rdp[data-r="R3"]').inputValue() === '10002' && await p.locator('input.rdp[data-r="R6"]').inputValue() === '10006', 'fill did not use previous day and regular vehicle');
  await go(p, 'm_routes'); await unlock(p);
  await p.setInputFiles('#rtIn', f); await p.waitForTimeout(500);
  ok((await p.textContent('#frm')).includes('1 new, 1 changed'), 'import preview wrong: ' + (await p.textContent('#frm')).slice(0, 200));
  await p.click('[data-rtapply]'); await p.waitForTimeout(250);
  ok(!(await p.evaluate(() => document.getElementById('dlg').open)), 'import dialog still open: ' + await p.textContent('#tmsg'));
  ok(await p.evaluate(() => window.__DB.routes.length === 7 && window.__DB.routes.find(r => r.route_no === 'R1').default_plate === '10007' && window.__DB.routes.find(r => r.route_no === 'R7').max_vehicles === 2), 'routes not imported');
  await go(p, 'routes'); await p.click('[data-rtab=month]'); await p.waitForTimeout(150);
  await p.evaluate(() => { const d = new Date(); d.setDate(d.getDate() - 1); const i = document.getElementById('rmon'); i.value = d.toISOString().slice(0, 7); i.dispatchEvent(new Event('change')); }); await p.waitForTimeout(150);
  if (XLSX_JS) { const [d] = await Promise.all([p.waitForEvent('download'), p.click('[data-rmxlsx]')]); ok((await d.suggestedFilename()).startsWith('romana-route-availability-'), 'route Excel name'); }
  return p;
});
await test('vehicle handover: own depot only, damage marks and photos saved', async () => {
  const p = await open(WEB, { email: 'north@test.local' }); await go(p, 'handovers');
  ok(!(await p.textContent('main')).includes('Driver S'), 'coordinator sees another depot\'s handover');
  await p.click('[data-add=handovers]');
  ok(await p.evaluate(() => [...document.querySelectorAll('#hplates option')].every(o => ['10001', '10004', '10007', '10010', '10013', '10016', '10019', '10022'].includes(o.value))), 'plate list not limited to own depot');
  await p.fill('#f_plate', '10001'); await p.dispatchEvent('#f_plate', 'change'); await p.selectOption('#f_change_reason', 'Annual leave'); await p.fill('#f_to_name', 'Driver N'); await p.fill('#f_to_sap', 'S123'); await p.fill('#f_odo', '120000');
  ok(await p.inputValue('#f_depot') === 'North', 'depot not filled from vehicle');
  await p.locator('#hdiag svg').scrollIntoViewIfNeeded(); const box = await p.locator('#hdiag svg').boundingBox(); await p.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.2);
  await p.locator('#hdmg [data-dn]').first().fill('Rear shutter dent');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await p.setInputFiles('#hphin', { name: 'a.png', mimeType: 'image/png', buffer: png }); await p.waitForFunction(() => (document.getElementById('hphc') || {}).textContent?.startsWith('1 /'), null, { timeout: 10000 }).catch(() => {});
  ok((await p.textContent('#hphc')).startsWith('1 /'), 'photo not added');
  await p.evaluate(() => { const f = document.getElementById('frm'); f.requestSubmit(); f.requestSubmit(); }); await p.waitForTimeout(800);
  const h = await p.evaluate(() => window.__DB.handovers.find(x => x.plate === '10001'));
  ok(h && h.depot === 'North' && h.damages.length === 1 && h.damages[0].note === 'Rear shutter dent' && h.photos.length === 1 && h.to_sap === 'S123', 'handover not saved: ' + JSON.stringify(h));
  ok(await p.evaluate(p0 => !!window.__DB.__files[p0], h.photos[0]), 'photo not uploaded');
  ok(h.status === 'Pending approval', 'coordinator handover not pending: ' + h.status);
  ok(await p.evaluate(() => window.__DB.handovers.filter(x => x.plate === '10001').length === 1), 'duplicate handover saved');
  await p.click('[data-add=handovers]'); await p.fill('#f_plate', '10002'); await p.selectOption('#f_change_reason', 'Annual leave'); await p.fill('#f_to_name', 'X'); await p.click('#frm button[type=submit]'); await p.waitForTimeout(200);
  ok((await p.textContent('#tmsg')).includes('belongs to South'), 'other depot handover not blocked');
  await p.click('#frm [data-close] >> nth=0');
  const sd = seed(); sd.handovers = await p.evaluate(() => JSON.parse(JSON.stringify(window.__DB.handovers)));
  const a = await open(WEB, { data: sd }); await go(a, 'handovers');
  ok(await a.locator('[data-add=handovers]').count() === 0, 'admin can add a handover');
  ok(/\d+ waiting for approval/.test(await a.textContent('main')), 'admin not told how many are waiting');
  const openH = async (pg, plate) => { await pg.click(`tr[data-open]:has-text("${plate}")`); await pg.waitForTimeout(300); };
  await openH(a, '10001');
  ok(await a.locator('#frm button[type=submit]').count() === 0 && !(await a.locator('#f_to_name').isEditable()), 'admin can edit a handover');
  ok(await a.locator('[data-hdel]').count() === 0, 'pending handover can be deleted');
  await a.waitForSelector('#hph [data-dlph]', { timeout: 5000 }).catch(() => {});
  ok(await a.locator('#hph [data-rmph^="o"]').count() === 0 && await a.locator('#hph [data-dlph]').count() >= 1, 'saved photos should have Download, not remove');
  await a.click('[data-hreturn]'); await a.waitForTimeout(100);
  ok(await a.evaluate(() => window.__DB.handovers.find(x => x.plate === '10001').status) === 'Pending approval', 'returned without a reason');
  await a.fill('#hretnote', 'Odometer photo missing'); await a.click('[data-hreturn]'); await a.waitForTimeout(300);
  const ret = await a.evaluate(() => window.__DB.handovers.find(x => x.plate === '10001'));
  ok(ret.status === 'Returned' && ret.return_note === 'Odometer photo missing', 'return not saved: ' + JSON.stringify(ret));
  // coordinator sees the reason, corrects and sends again
  const sd2 = seed(); sd2.handovers = [ret];
  const c = await open(WEB, { email: 'north@test.local', data: sd2 }); await go(c, 'handovers'); await openH(c, '10001');
  ok((await c.textContent('#frm')).includes('Odometer photo missing') && (await c.textContent('#frm button[type=submit]')).includes('Send for approval'), 'coordinator does not see the return reason');
  await c.fill('#f_odo', '120050'); await c.click('#frm button[type=submit]'); await c.waitForTimeout(500);
  const re = await c.evaluate(() => window.__DB.handovers.find(x => x.plate === '10001'));
  ok(re.status === 'Pending approval' && +re.odo === 120050, 'resend not saved: ' + JSON.stringify(re));
  await c.close();
  // admin approves the resent one
  const sd3 = seed(); sd3.handovers = [re];
  const a2 = await open(WEB, { data: sd3 }); await go(a2, 'handovers'); await openH(a2, '10001');
  await a2.click('[data-happrove]'); await a2.waitForTimeout(300);
  ok(await a2.evaluate(() => window.__DB.handovers.find(x => x.plate === '10001').status === 'Approved'), 'approve did not save');
  await openH(a2, '10001'); await a2.click('[data-hdel]'); await a2.click('[data-hdel]'); await a2.waitForTimeout(300);
  ok(await a2.evaluate(() => !window.__DB.handovers.some(x => x.plate === '10001')), 'admin could not delete an approved handover');
  await a2.close();
  await a.close();
  return p;
});
await test('fuel: Lootah and petty cash Excel import, duplicates skipped, mileage tally', async () => {
  const p = await open(WEB); await go(p, 'fuel');
  const mon = await p.evaluate(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); });
  const d1 = mon.split('-').reverse().join('/').replace(/^/, '02/');
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Lootah statement'], ['Trans. Date', 'Vehicle No', 'Station', 'Qty (Ltr)', 'Total Amount', 'Odometer', 'Receipt No'],
    [d1, 'DXB 10002', 'Lootah Al Quoz', 60, 171, 50500, 'L1'], [d1, '10003', 'ENOC Ajman', 40, 114, '', 'L2'], [d1, '77777', 'Lootah', 10, 28.5, '', 'L3'], ['', '', '', '', 313.5, '', 'Total']]), 'Statement');
  const f = path.join(tmpdir(), 'lootah-test.xlsx'); XLSX.writeFile(wb, f);
  await p.click('[data-fuelimp="Lootah credit"]').catch(() => {}); await p.setInputFiles('#fuelIn', f); await p.waitForTimeout(800);
  ok((await p.textContent('#frm')).includes('New bills (2)') && (await p.textContent('#frm')).includes('77777'), 'fuel import preview wrong');
  await p.click('[data-fuelapply]'); await p.waitForTimeout(500);
  const rows = await p.evaluate(() => window.__DB.fuel.filter(x => x.ref === 'L1' || x.ref === 'L2'));
  ok(rows.length === 2 && rows.every(r => r.mode === 'Lootah credit') && rows.find(r => r.ref === 'L2').vendor === 'ENOC', 'fuel bills not saved: ' + JSON.stringify(rows));
  await p.setInputFiles('#fuelIn', f); await p.waitForTimeout(800);
  ok((await p.textContent('#frm')).includes('New bills (0)') && (await p.textContent('#frm')).includes('skipped (2)'), 'reimport not skipped');
  await p.click('#frm [data-close] >> nth=0');
  const wb2 = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb2, XLSX.utils.aoa_to_sheet([['Date', 'Vehicle', 'Litres', 'Amount', 'Paid by', 'Station'], [d1, '10004', 20, 57, 'Ravi', 'Emarat Sharjah']]), 'Petty');
  const f2 = path.join(tmpdir(), 'petty-test.xlsx'); XLSX.writeFile(wb2, f2);
  await p.evaluate(() => { document.querySelector('[data-fuelimp="Petty cash"]').click(); }); await p.setInputFiles('#fuelIn', f2); await p.waitForTimeout(800);
  await p.click('[data-fuelapply]'); await p.waitForTimeout(500);
  const pc = await p.evaluate(() => window.__DB.fuel.find(x => x.paid_by === 'Ravi'));
  ok(pc && pc.mode === 'Petty cash' && pc.vendor === 'Emarat', 'petty cash bill wrong: ' + JSON.stringify(pc));
  ok((await p.textContent('main')).includes('Petty cash: 1 bill'), 'fuel totals by payment missing');
  await go(p, 'mileage'); ok((await p.textContent('main')).includes('Fuel check'), 'mileage fuel check missing');
  return p;
});
await test('fleet KPIs: four monthly charts, PowerPoint and PDF export', async () => {
  // a workshop entry last month, so last month has availability data whatever today's date is
  const ks = seed(); ks.repairs.push({ id: 'rk-prev', plate: '10003', in_at: `${prevMon}-05T05:00:00Z`, out_at: `${prevMon}-09T05:00:00Z`, workshop: 'G', complaint: 'Service' });
  const p = await open(WEB, { data: ks }); await go(p, 'kpi');
  ok(await p.locator('.kgrid svg').count() === 4, 'four KPI charts expected');
  const t = await p.textContent('main');
  ok(['Fleet availability', 'Repair turnaround time', 'Fuel cost per km', 'Maintenance cost'].every(x => t.includes(x)), 'KPI titles missing');
  ok(/\d+(\.\d)?%/.test(t), 'availability % not shown');
  if (PPTX_JS) { const [d] = await Promise.all([p.waitForEvent('download', { timeout: 20000 }), p.click('[data-kpptx]')]); ok((await d.suggestedFilename()).endsWith('.pptx'), 'no PowerPoint'); }
  if (JSPDF_JS) { const [d] = await Promise.all([p.waitForEvent('download', { timeout: 20000 }), p.click('[data-kpdf]')]); ok((await d.suggestedFilename()).endsWith('.pdf'), 'no PDF'); }
  await p.fill('#kfrom', prevMon); await p.dispatchEvent('#kfrom', 'change'); await p.waitForTimeout(200); await p.fill('#kto', prevMon); await p.dispatchEvent('#kto', 'change'); await p.waitForTimeout(300);
  ok(await p.locator('.kgrid svg >> nth=0').locator('circle').count() >= 15, 'one month should show availability day by day');
  ok((await p.locator('.kgrid svg >> nth=0').locator('text').allTextContents()).some(t => /^1 /.test(t)), 'day axis should start on the 1st');
  const c = await open(WEB, { email: 'north@test.local' }); await go(c, 'kpi'); ok(!(await c.textContent('main')).includes('Fleet KPIs'), 'coordinator sees KPIs'); await c.close();
  return p;
});
await test('maintenance cost KPI includes tyres and company-card bills', async () => {
  const sd = seed(); const d = prevMon + '-12';
  sd.repairs.push({ id: 'rk-m', plate: '10003', in_at: `${prevMon}-05T05:00:00Z`, out_at: `${prevMon}-09T05:00:00Z`, workshop: 'G', complaint: 'Service' });
  sd.jobs.push({ id: 'jm', plate: '10001', date: d, vendor: 'G', status: 'Closed', lines: [{ cat: 'Brake', amount: 1000 }], cost: 1000 });
  sd.tyres.push({ id: 'tm', plate: '10001', date: d, cost: 400 });
  sd.expenses.push({ id: 'em1', plate: '10001', date: d, payment_type: 'Company card', category: 'Battery', amount: 300 }, { id: 'em2', plate: '10001', date: d, payment_type: 'Company card', category: 'Lease', amount: 9999 });
  const p = await open(WEB, { data: sd }); await go(p, 'kpi');
  await p.fill('#kfrom', prevMon); await p.dispatchEvent('#kfrom', 'change'); await p.waitForTimeout(200); await p.fill('#kto', prevMon); await p.dispatchEvent('#kto', 'change'); await p.waitForTimeout(300);
  const t = await p.textContent('main');
  ok(/tyres AED\s?400/.test(t), 'tyres missing from maintenance: ' + (t.match(/jobs AED[^·]*·[^·]*·[^\n]{0,30}/) || [''])[0]);
  ok(/bills AED\s?300/.test(t), 'company-card bill missing / lease counted');
  ok(await p.locator('.kgrid svg >> nth=3').locator('rect[rx]').count() >= 1 && (await p.locator('.kgrid > div >> nth=3').textContent()).includes('Month'), 'one-month maintenance should be one monthly bar');
  return p;
});

await test('AMC section: per vehicle each month, copied from the month before, sold vehicles left out, not on Expenses', async () => {
  const sd = seed(); sd.vehicles.find(v => v.plate === '10003').status = 'Sold';
  sd.expenses.push(...['10001', '10002', '10003'].map((pl, i) => ({ id: 'amc' + i, plate: pl, date: prevMon + '-28', category: 'AMC', payment_type: 'Credit', vendor: 'Royal Smart', amount: 1023.75, description: 'AMC Jan 2000 (AED 975 + 5% VAT)' })));
  const p = await open(WEB, { data: sd }); await go(p, 'amc');
  let t = await p.textContent('main'); ok(t.includes('3 vehicles') && t.includes('3,071'), 'previous month AMC not listed: ' + t.slice(0, 300));
  await p.fill('#amcmon', MON); await p.dispatchEvent('#amcmon', 'change'); await p.waitForTimeout(200);
  await p.click('[data-amcprep]'); await p.waitForTimeout(200);
  ok(await p.locator('[data-amci="2"]').isChecked() === false && await p.locator('[data-amci="0"]').isChecked(), 'sold vehicle should be unticked');
  await p.fill('[data-amca="1"]', '1155'); await p.fill('#amcadd', '10004 500');
  await p.click('[data-amcsave]'); await p.waitForTimeout(500);
  const got = await p.evaluate((m) => window.__DB.expenses.filter(e => e.category === 'AMC' && String(e.date).startsWith(m)).map(e => e.plate + ':' + e.amount + ':' + e.vendor).sort(), MON);
  ok(JSON.stringify(got) === JSON.stringify(['10001:1023.75:Royal Smart', '10002:1155:Royal Smart', '10004:500:Royal Smart']), 'AMC saved wrong: ' + JSON.stringify(got));
  await go(p, 'expenses'); ok(!(await p.textContent('main')).includes('Royal Smart'), 'AMC shown on the Expenses page');
  await go(p, 'jobs'); await p.click('[data-add=jobs]'); ok(!(await p.locator('#frm select option', { hasText: /^AMC$/ }).count()), 'AMC offered as a workshop job category'); await p.click('#frm [data-close]');
  return p;
});

await test('GPS km counts for fuel cost per km when the odometer is not working', async () => {
  const sd = seed();
  sd.odometer = (sd.odometer || []).filter(o => o.month !== MON).map(o => ({ gps_km: null, ...o }));
  sd.odometer.push({ id: 'og1', plate: '10001', month: MON, start_km: 1000, end_km: 2000 }, { id: 'og2', plate: '10002', month: MON, start_km: null, end_km: null, gps_km: 3000, notes: 'Odometer not functioning' });
  sd.fuel = (sd.fuel || []).filter(f => !String(f.date).startsWith(MON));
  sd.fuel.push({ id: 'fg1', plate: '10001', date: MON + '-05', litres: 100, amount: 300 }, { id: 'fg2', plate: '10002', date: MON + '-05', litres: 300, amount: 900 });
  const p = await open(WEB, { data: sd }); await go(p, 'mileage');
  const t = await p.textContent('main'); ok(t.includes('4,000'), 'GPS km missing from km run: ' + t.slice(0, 400));
  ok(await p.locator('input[data-f="gps_km"][data-pl="10002"]').inputValue() === '3000', 'GPS km input missing');
  return p;
});

await test('lease vehicles: handover types, temporary vehicle not counted, expenses locked to the vehicle in use', async () => {
  const sd = seed(); sd.vehicles.find(v => v.plate === '10001').company = 'DOLLAR'; sd.vehicles.find(v => v.plate === '10002').company = 'AL BAHAR';
  sd.vehicles.push({ id: 'tv', plate: 'T9', type: 'Truck', status: 'Temporary', depot: 'South', company: 'AL BAHAR' });
  sd.vehicle_swaps = [{ id: 'sw1', original_plate: '10002', temp_plate: 'T9', from_date: addDays(-10), to_date: null }];
  const c = await open(WEB, { email: 'north@test.local', data: sd }); await go(c, 'handovers'); await c.click('[data-add=handovers]');
  await c.fill('#f_plate', '10001'); await c.dispatchEvent('#f_plate', 'change'); await c.selectOption('#f_kind', 'Send for repair');
  ok(await c.locator('#f_temp_plate').isVisible() && !(await c.locator('#f_workshop').isVisible()) && !(await c.locator('#f_to_name').isVisible()), 'lease send-for-repair fields wrong');
  await c.selectOption('#f_reason', 'Service'); await c.fill('#f_temp_plate', 'tmp 77'); await c.fill('#f_temp_make', 'Isuzu');
  await c.click('#frm button[type=submit]'); await c.waitForTimeout(500);
  const h = await c.evaluate(() => window.__DB.handovers.find(x => x.plate === '10001'));
  ok(h && h.kind === 'Send for repair' && h.reason === 'Service' && h.temp_plate === 'TMP 77' && h.status === 'Pending approval' && !h.to_name, 'send for repair not saved: ' + JSON.stringify(h));
  ok(await c.evaluate(() => !window.__DB.vehicles.some(v => v.plate === 'TMP 77')), 'temporary vehicle added before approval');
  await c.click('[data-add=handovers]'); await c.fill('#f_plate', '10004'); await c.dispatchEvent('#f_plate', 'change'); await c.selectOption('#f_kind', 'Send for repair');
  ok(!(await c.locator('#f_temp_plate').isVisible()) && await c.locator('#f_workshop').isVisible(), 'owned vehicle should go to a workshop, no temporary vehicle');
  await c.selectOption('#f_kind', 'Permanent replacement'); await c.fill('#f_new_plate', 'N1'); await c.click('#frm button[type=submit]'); await c.waitForTimeout(300);
  ok((await c.textContent('#tmsg')).includes('Only lease vehicles'), 'owned vehicle permanent replacement not refused');
  await c.close();
  const m = await open(MOB, { width: 390, height: 844, email: 'north@test.local', data: sd }); await m.click('nav a[href="#handover"]'); await m.click('[data-newh]'); await m.waitForTimeout(100);
  await m.fill('#h_plate', '10001'); await m.dispatchEvent('#h_plate', 'change'); await m.selectOption('#h_kind', 'Send for repair');
  ok(await m.locator('#h_tp').isVisible() && !(await m.locator('#h_to').isVisible()) && !(await m.locator('#h_ws').isVisible()), 'mobile lease send-for-repair fields wrong');
  await m.selectOption('#h_reason', 'Accident repair'); await m.fill('#h_tp', 'tmp 88'); await m.click('#fhand [type=submit]'); await m.waitForTimeout(400);
  const mh = await m.evaluate(() => window.__DB.handovers.find(x => x.plate === '10001'));
  ok(mh && mh.kind === 'Send for repair' && mh.reason === 'Accident repair' && mh.temp_plate === 'TMP 88', 'mobile send for repair not saved: ' + JSON.stringify(mh));
  await m.evaluate(() => { location.hash = 'workshop'; }); await m.waitForTimeout(200); await m.click('[data-sendws]'); await m.waitForTimeout(150);
  ok(await m.inputValue('#h_kind') === 'Send for repair', 'coordinator Send to workshop should open a Send for repair handover');
  await m.close();
  const a = await open(WEB, { data: sd });
  ok((await a.textContent('main')).includes('24 vehicles'), 'temporary vehicle counted in the fleet');
  await go(a, 'm_temps'); await unlock(a);
  ok((await a.textContent('main')).includes('T9') && (await a.textContent('main')).includes('10002'), 'temporary vehicles list missing T9 (replaces 10002)');
  await go(a, 'm_vehicles'); ok(await a.locator('tr[data-open]:has-text("T9")').count() === 0, 'temporary vehicle in the main vehicle list');
  await go(a, 'vehicles'); ok(await a.locator('tr[data-open]:has-text("T9")').count() === 0, 'temporary vehicle in Operations vehicles');
  await go(a, 'fuel');
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Date', 'Vehicle', 'Litres', 'Amount'], [addDays(-1), '10002', 10, 30], [addDays(-1), 'T9', 10, 30]]), 'S');
  const f = path.join(tmpdir(), 'lease-fuel.xlsx'); XLSX.writeFile(wb, f);
  await a.click('[data-fuelimp="Lootah credit"]').catch(() => {}); await a.setInputFiles('#fuelIn', f); await a.waitForTimeout(800);
  const t = await a.textContent('#frm');
  ok(t.includes('New bills (1)') && t.includes('book it on T9'), 'fuel on the original while replaced not blocked: ' + t.slice(0, 400));
  return a;
});
await test('route day sheet refuses a vehicle under repair', async () => {
  const sd = seed(); sd.repairs.push({ id: 'r9', plate: '10004', in_at: new Date(Date.now() - 2 * 864e5).toISOString(), out_at: null, workshop: 'G', complaint: 'Service' });
  const p = await open(WEB, { email: 'north@test.local', data: sd }); await go(p, 'routes'); await p.waitForTimeout(200);
  const inp = p.locator('input.rdp[data-r="R1"]').first(); await inp.fill('10004'); await inp.dispatchEvent('input'); await inp.dispatchEvent('change'); await p.waitForTimeout(200);
  ok((await p.textContent('[data-rst="R1"]')).includes('under repair'), 'vehicle under repair not flagged');
  const before = await p.evaluate(() => JSON.stringify(window.__DB.route_days));
  await p.click('[data-rdsave]'); await p.waitForTimeout(300);
  ok((await p.textContent('#tmsg')).includes('Not possible: 10004'), 'saving a vehicle under repair not refused');
  ok(await p.evaluate(b => JSON.stringify(window.__DB.route_days) === b, before), 'route day saved with a vehicle under repair');
  return p;
});
await test('masters: password gate, add / rename / hide / delete, and selects use only masters', async () => {
  const p = await open(WEB); await go(p, 'vehicles');
  ok(await p.locator('[data-add=vehicles]').count() === 0 && await p.locator('[data-imp]').count() === 0, 'operations Vehicles still has Add / Import');
  await p.click('tr[data-open] >> nth=0'); await p.waitForTimeout(100);
  ok(await p.locator('#frm button[type=submit]').count() === 0 && await p.locator('#f_depot').isDisabled(), 'vehicle form editable outside Masters');
  await p.click('#frm [data-close] >> nth=0');
  await go(p, 'm_depots'); ok(await p.locator('#mlock').count() === 1, 'Masters not locked');
  await p.fill('#mpass', 'wrong'); await p.click('#mlock button[type=submit]'); await p.waitForTimeout(200);
  ok((await p.textContent('#mmsg')).includes('Wrong password'), 'wrong password accepted');
  await unlock(p); ok(await p.locator('form[data-madd=depot]').count() === 1, 'Masters did not open');
  await p.fill('form[data-madd=depot] input', 'West'); await p.click('form[data-madd=depot] button'); await p.waitForTimeout(200);
  ok(await p.evaluate(() => window.__DB.master_items.some(m => m.kind === 'depot' && m.name === 'West')), 'depot not added');
  await go(p, 'm_permits'); const rta = p.locator('input.mname[value="RTA permit"]'); await rta.fill('RTA trade permit');
  p.once('dialog', d => d.accept()); await rta.dispatchEvent('change'); await p.waitForTimeout(400);
  ok(await p.evaluate(() => window.__DB.documents[0].doc_type === 'RTA trade permit'), 'rename did not update permits');
  const id = await p.evaluate(() => window.__DB.master_items.find(m => m.name === 'Salik tag').id);
  await p.click(`[data-mtog="${id}"]`); await p.waitForTimeout(200);
  await go(p, 'documents'); await p.click('[data-add=documents]');
  const opts = await p.evaluate(() => [...document.querySelectorAll('#f_doc_type option')].map(o => o.textContent));
  ok(opts.includes('RTA trade permit') && !opts.includes('Salik tag') && !opts.includes('Other'), 'permit types not from masters: ' + opts.join('|'));
  await p.click('#frm [data-close] >> nth=0');
  await go(p, 'm_cats'); await p.evaluate(() => document.querySelector('form[data-mparent="Battery"]').closest('details').open = true); await p.fill('form[data-mparent="Battery"] input', 'Battery terminal'); await p.click('form[data-mparent="Battery"] button'); await p.waitForTimeout(200);
  await go(p, 'expenses'); await p.click('[data-add=expenses]'); await p.selectOption('#f_category', 'Battery');
  ok(await p.evaluate(() => [...document.querySelectorAll('#f_sub_category option')].some(o => o.textContent === 'Battery terminal')), 'new sub-category not offered');
  ok(!(await p.evaluate(() => [...document.querySelectorAll('#f_category option')].some(o => o.textContent === 'Other'))), 'Other category offered');
  await p.click('#frm [data-close] >> nth=0');
  await go(p, 'm_depots'); const wid = await p.evaluate(() => window.__DB.master_items.find(m => m.name === 'West').id);
  await p.click(`[data-mdel="${wid}"]`); await p.waitForTimeout(200);
  ok(!(await p.evaluate(() => window.__DB.master_items.some(m => m.name === 'West'))), 'unused depot not deleted');
  ok(await p.locator('[data-mdel="m1"]').isDisabled(), 'used depot can be deleted');
  await go(p, 'm_vehicles'); await p.click('tr[data-open] >> nth=0'); await p.waitForTimeout(100);
  ok(await p.locator('#frm [data-del]').count() === 0 && (await p.textContent('#frm')).includes('never deleted'), 'vehicle form still has Delete');
  await p.click('#frm [data-close] >> nth=0');
  await p.click('[data-mclose]'); await p.waitForTimeout(100); ok(await p.locator('#mlock').count() === 1, 'Lock Masters did not lock');
  return p;
});
await test('coordinator sees only vehicles of their depots and no Masters', async () => {
  const p = await open(WEB, { email: 'north@test.local' }); await go(p, 'vehicles');
  const deps = await p.evaluate(() => [...document.querySelectorAll('main tbody tr')].map(tr => tr.textContent));
  ok(deps.length === 8 && deps.every(t => t.includes('North')), 'coordinator sees other depots: ' + deps.length);
  ok(!(await p.textContent('#nav')).includes('Masters'), 'coordinator sees Masters menu');
  const nv = await p.textContent('#nav'); ok(!nv.includes('Costs') && !nv.includes('Reports') && !nv.includes('Expenses'), 'coordinator sees costs menu: ' + nv);
  await go(p, 'm_vehicles'); ok(await p.locator('#mlock, form[data-madd]').count() === 0, 'coordinator can open Masters');
  await go(p, 'expenses'); ok(!(await p.textContent('main')).includes('AED'), 'coordinator can open expenses');
  return p;
});
await test('change password: checks the current one, then the new one works', async () => {
  const p = await open(WEB, { email: 'coord@test.local' });
  await p.click('#chpw'); await p.fill('#pw0', 'wrong'); await p.fill('#pw1', 'NewPass#2026'); await p.fill('#pw2', 'NewPass#2026'); await p.click('#pwsave'); await p.waitForTimeout(150);
  ok((await p.textContent('#pwmsg')).includes('current password is wrong'), 'wrong current password accepted');
  await p.fill('#pw0', 'test'); await p.fill('#pw2', 'Different#1'); await p.click('#pwsave'); await p.waitForTimeout(100);
  ok((await p.textContent('#pwmsg')).includes('different'), 'mismatch not caught');
  await p.fill('#pw2', 'NewPass#2026'); await p.click('#pwsave'); await p.waitForTimeout(200);
  ok(await p.evaluate(() => window.__DB.__pw['coord@test.local'] === 'NewPass#2026'), 'password not changed');
  return p;
});
await test('home shows active and not active, sends a vehicle to the workshop', async () => {
  const p = await open(MOB, { width: 390, height: 844 });
  ok((await p.textContent('main h1')).includes('active'), 'home heading missing');
  await p.click('nav a[href="#vehicles"]'); await p.fill('#vq', '10012'); await p.waitForTimeout(200); await p.click('.item');
  await p.click('[data-sendv]'); await p.selectOption('#s_ws', 'Royal Smart'); await p.click('#fsend [type=submit]'); await p.waitForTimeout(250);
  ok(await p.evaluate(() => window.__DB.repairs.some(r => r.plate === '10012' && !r.out_at)), 'mobile send-to-workshop failed');
  return p;
});

await test('mobile: route day sheet with duplicate check, and a handover with damage and photo', async () => {
  const p = await open(MOB, { width: 390, height: 844, email: 'north@test.local' });
  await p.click('nav a[href="#routes"]'); await p.waitForTimeout(150);
  ok(await p.inputValue('#mrdep') === 'North', 'mobile depot default');
  await p.click('[data-mcopy]'); await p.waitForTimeout(150);
  await p.locator('input.mrp[data-r="R2"]').fill('10001'); await p.waitForTimeout(100);
  ok((await p.textContent('[data-mst="R2"]')).includes('already assigned to route R1'), 'mobile duplicate not flagged');
  ok(await p.locator('input.mrp[data-r="R3"]').count() === 0, 'mobile coordinator sees another depot\'s routes');
  await p.click('nav a[href="#more"]'); await p.waitForTimeout(150); ok(!(await p.textContent('main')).includes('AED'), 'mobile coordinator sees costs on More');
  await p.click('nav a[href="#home"]'); await p.waitForTimeout(150); ok(!(await p.textContent('main')).includes('AED'), 'mobile coordinator sees costs on Home');
  await p.click('nav a[href="#routes"]'); await p.waitForTimeout(150);
  await p.click('[data-msave]'); await p.waitForTimeout(200);
  ok(await p.evaluate(() => window.__DB.route_days.length === 3), 'mobile saved a duplicate');
  await p.locator('input.mrp[data-r="R2"]').fill('10004'); await p.click('[data-msave]'); await p.waitForTimeout(250);
  ok(await p.evaluate(() => window.__DB.route_days.length === 5), 'mobile day sheet not saved');
  await p.click('nav a[href="#handover"]'); await p.click('[data-newh]'); await p.waitForTimeout(100);
  await p.fill('#h_plate', '10004'); await p.dispatchEvent('#h_plate', 'change'); await p.selectOption('#h_creason', 'Emergency leave'); await p.fill('#h_to', 'Driver M'); await p.fill('#h_tsap', 'S9');
  ok(await p.inputValue('#h_route') === 'R2', 'route not suggested from today\'s sheet');
  await p.locator('#mdiag svg').scrollIntoViewIfNeeded(); const box = await p.locator('#mdiag svg').boundingBox(); await p.mouse.click(box.x + box.width * 0.85, box.y + box.height * 0.7);
  await p.locator('#mdmg [data-dn]').first().fill('Rear bumper');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await p.setInputFiles('#mgal', { name: 'b.png', mimeType: 'image/png', buffer: png }); await p.waitForFunction(() => /^1 \//.test((document.querySelector('#mph .note') || {}).textContent || ''), null, { timeout: 10000 }).catch(() => {});
  await p.click('#fhand [type=submit]'); await p.waitForTimeout(400);
  const h = await p.evaluate(() => window.__DB.handovers.find(x => x.plate === '10004'));
  ok(h && h.damages.length === 1 && h.photos.length === 1 && h.route_no === 'R2' && h.to_sap === 'S9', 'mobile handover not saved: ' + JSON.stringify(h));
  const a = await open(MOB, { width: 390, height: 844 }); await a.click('nav a[href="#handover"]'); await a.waitForTimeout(200);
  ok(await a.locator('[data-newh]').count() === 0, 'mobile admin can add a handover');
  await a.fill('#hq', 'zzz'); ok(await a.locator('#hlist [data-hk]:visible').count() === 0, 'mobile search did not filter'); await a.fill('#hq', '10002'); ok(await a.locator('#hlist [data-hk]:visible').count() === 1, 'mobile search by vehicle no. failed'); await a.fill('#hq', '');
  await a.click('[data-hopen] >> nth=0'); await a.waitForTimeout(300);
  ok(await a.locator('#fhand [type=submit]').count() === 0 && await a.locator('#h_to').isDisabled() && await a.locator('[data-mapprove]').count() === 1, 'mobile admin form is not approve-only');
  await a.click('[data-mapprove]'); await a.waitForTimeout(300);
  ok(await a.evaluate(() => window.__DB.handovers.some(x => x.status === 'Approved')), 'mobile approve did not save');
  await a.close();
  return p;
});

/* ---------- exports: every value lands under its own heading, in every section ---------- */
const APPSRC = readFileSync(path.join(root, 'app/index.html'), 'utf8');
const grabT = n => APPSRC.match(new RegExp('const ' + n + '=([\\s\\S]*?);\\n'))[1];
const DEPOTS = ['North', 'South'], PERMIT_TYPES = eval(grabT('PERMIT_TYPES')), CATS = eval('(' + grabT('CATS') + ')'), PAYTYPES = eval(grabT('PAYTYPES'));
const SCHT = eval('(' + APPSRC.match(/const SCH=(\{[\s\S]*?\n\});\n/)[1] + ')');
const expLabelT = eval(grabT('expLabel'));
const JOB_EXCL = eval(grabT('JOB_EXCL')), JOB_CATS = eval(grabT('JOB_CATS'));
function parseCsvT(t) { t = t.replace(/^﻿/, ''); const out = []; let row = [], c = '', q = false; for (let i = 0; i < t.length; i++) { const ch = t[i]; if (q) { if (ch === '"') { if (t[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += ch; } else if (ch === '"') q = true; else if (ch === ',') { row.push(c); c = ''; } else if (ch === '\n' || ch === '\r') { if (ch === '\r' && t[i + 1] === '\n') i++; row.push(c); out.push(row); row = []; c = ''; } else c += ch; } if (c || row.length) { row.push(c); out.push(row); } return out.filter(r => r.some(x => x !== '')); }
async function grabDownload(p, sel) { const [d] = await Promise.all([p.waitForEvent('download', { timeout: 15000 }), p.click(sel)]); const f = await d.path(); return { name: d.suggestedFilename(), buf: readFileSync(f) }; }
const sameCols = (rows, what) => { const n = rows[0].length; rows.forEach((r, i) => ok(r.length === n, `${what}: row ${i + 1} has ${r.length} cells, heading row has ${n}`)); };
// a distinct dummy value for every field of a section, and what the export should show for it
function dummy(coll) {
  const rec = { id: 'dm-' + coll }, want = {}; let i = 0;
  for (const [k, label, t] of SCHT[coll].f) {
    if (k === 'sold_date' || k === 'sale_note') continue; // shown only once the database has these columns
    i++; const L = expLabelT(label); let v, w;
    if (t === 'plate' || t === 'hplate') { v = coll === 'vehicles' ? '77001' : '10001'; w = v; }
    else if (k === 'plate') { v = '77001'; w = v; }
    else if (t === 'date') { v = `${MON}-${String(i % 27 + 1).padStart(2, '0')}`; w = v; }
    else if (t === 'datetime') { v = `${MON}-05T06:30:00Z`; w = `${MON}-05 10:30`; }
    else if (t === 'num') { v = 1000 + i; w = String(v); }
    else if (Array.isArray(t)) { v = t[Math.min(1, t.length - 1)]; w = v; }
    else if (t === 'cat') { v = Object.keys(CATS).find(c => (CATS[c] || []).length); w = v; }
    else if (t === 'sub') { v = CATS[rec.category][0]; w = v; }
    else if (t === 'lines') { v = [{ cat: JOB_CATS[0], desc: 'Front pads, rear shoes', amount: 150 }, { cat: 'Labour', desc: 'Fitting "both" axles', amount: 50 }]; }
    else if (t === 'jstatus' || t === 'ro' || k === 'damages' || k === 'photos' || k === 'sold_date' || k === 'sale_note') { continue; }
    else { v = `V ${k}, with comma`; w = v; }
    rec[k] = v; if (w !== undefined) want[L] = w;
  }
  return { rec, want };
}
const GENERIC = [['vehicles', 'm_vehicles'], ['documents', 'documents'], ['fines', 'fines'], ['fuel', 'fuel'], ['handovers', 'handovers'], ['jobs', 'jobs'], ['tyres', 'tyres'], ['tyre_events', 'tyres']];
await test('exports: every section, every field under its own heading (dummy data)', async () => {
  const sd = seed(); const D = {};
  for (const [coll] of GENERIC) { D[coll] = dummy(coll); sd[coll] = [...(sd[coll] || []), D[coll].rec]; }
  if (sd.handovers) { const h = sd.handovers.find(x => x.id === 'dm-handovers'); h.status = 'Pending approval'; h.damages = [{ x: 1, y: 1, note: 'dent' }]; h.photos = ['a.jpg']; }
  const p = await open(WEB, { data: sd });
  // generic exports
  for (const [coll, view] of GENERIC) {
    await go(p, view); if (view === 'm_vehicles') await unlock(p);
    const { buf } = await grabDownload(p, `[data-exp="${coll}"]`); const rows = parseCsvT(buf.toString('utf8'));
    sameCols(rows, coll); const head = rows[0];
    const mine = rows.filter(r => r.includes(D[coll].rec.plate) || r.includes('77001')).filter(r => coll !== 'vehicles' || r[head.indexOf('Plate no.')] === '77001');
    ok(mine.length >= 1, `${coll}: dummy row not exported`);
    const r = coll === 'jobs' ? mine.find(x => x[head.indexOf('Category')] === JOB_CATS[0]) : mine.find(x => Object.entries(D[coll].want).every(([h, w]) => x[head.indexOf(h)] === w)) || mine[0];
    for (const [h, w] of Object.entries(D[coll].want)) { ok(head.includes(h), `${coll}: heading "${h}" missing (${head.join(' | ')})`); ok(r[head.indexOf(h)] === w, `${coll}: under "${h}" expected "${w}" got "${r[head.indexOf(h)]}"`); }
    if (coll === 'jobs') {
      const l2 = mine.find(x => x[head.indexOf('Category')] === 'Labour');
      ok(r[head.indexOf('Work description')] === 'Front pads, rear shoes' && r[head.indexOf('Amount, AED')] === '150' && l2 && l2[head.indexOf('Work description')] === 'Fitting "both" axles' && l2[head.indexOf('Amount, AED')] === '50', 'jobs: cost lines not one per row');
      ok(r[head.indexOf('Job total, AED')] === '200' && r[head.indexOf('Status')] !== '' && r[head.indexOf('Depot')] === 'North', 'jobs: total, status or depot wrong');
    }
    if (coll === 'handovers') { const dh = head.find(x => /damage/i.test(x)), ph = head.find(x => /photo/i.test(x)); ok(r[head.indexOf(dh)] === '1. dent' && r[head.indexOf(ph)] === '1', 'handovers: damages or photos not readable'); }
  }
  // expenses: bill details and vehicle × category exports
  await go(p, 'expenses');
  const ex = sd.expenses.find(e => String(e.date || '').startsWith(MON)) || sd.expenses[0];
  for (const sel of ['[data-expdetail]', '[data-exppivot]']) { const { buf } = await grabDownload(p, sel); const rows = parseCsvT(buf.toString('utf8')); if (rows.length > 1) sameCols(rows, 'expenses ' + sel); }
  // monthly cost, ledger, mileage, under repair, availability exports: rows line up with headings
  for (const [view, sel] of [['costs', '[data-expcost]'], ['ledger', '[data-lgcsv]'], ['mileage', '[data-expodo]'], ['repairs', '[data-expwsrep]'], ['availability', '[data-expgrid]'], ['availability', '[data-logcsv]'], ['ledger', '[data-lgxlsx]'], ['renewals', '[data-rnxlsx]'], ['routes', '[data-rmxlsx]'], ['mis', '[data-misxlsx]']]) {
    await go(p, view); const btn = p.locator(sel).first(); if (!(await btn.count())) continue;
    const { buf, name } = await grabDownload(p, sel);
    if (/\.csv$/i.test(name)) { const rows = parseCsvT(buf.toString('utf8')); if (rows.length > 1) sameCols(rows.filter(r => r.length > 1), view); }
    else { const wb = XLSX.read(buf); for (const n of wb.SheetNames) { const a = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1 }); ok(a.length > 0, `${view} ${n}: empty sheet`); const hi = a.findIndex(r => r.filter(x => x !== undefined && x !== '').length >= 2); if (hi >= 0) { const w = a[hi].length; a.slice(hi + 1).forEach((r, i) => ok(r.length <= w, `${view} ${n}: row ${hi + i + 2} has ${r.length} cells, heading has ${w}`)); } } }
  }
  return p;
});

await test('imports: workshop jobs and petty cash expenses from Excel, duplicates skipped', async () => {
  const p = await open(WEB); const d1 = `${MON}-03`;
  // workshop jobs: two lines of one job, one line of another, one bad row
  await go(p, 'jobs');
  const { buf: tpl } = await grabDownload(p, '[data-imptpl="jobs"]'); const th = parseCsvT(tpl.toString('utf8'))[0];
  ok(['Plate no.', 'Date', 'Category', 'Work description', 'Amount, AED', 'PR no.'].every(h => th.includes(h)) && !th.includes('Depot'), 'jobs template headings: ' + th.join(' | '));
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([th,
    ...[['10001', d1, JOB_CATS[0], 'Pads', 300, 'PR-1'], ['10001', d1, 'labour', 'Fitting', 100, 'PR-1'], ['10002', d1, JOB_CATS[1], 'New battery', 450, ''], ['99999', d1, 'Labour', 'x', 10, ''], ['10003', d1, 'Not a category', 'Body', 200, '']]
      .map(([pl, dt, cat, desc, amt, pr]) => th.map(h => ({ 'Plate no.': pl, 'Date': dt, 'Category': cat, 'Work description': desc, 'Amount, AED': amt, 'PR no.': pr }[h] ?? '')))]), 'Jobs');
  const f = path.join(tmpdir(), 'jobs-import.xlsx'); XLSX.writeFile(wb, f);
  await p.evaluate(() => document.querySelector('[data-impx="jobs"]').click()); await p.setInputFiles('#impIn', f); await p.waitForTimeout(800);
  let t = await p.textContent('#frm');
  ok(t.includes('New (2)') && t.includes('99999') && t.includes('Cannot import (2)'), 'jobs preview wrong: ' + t.slice(0, 600));
  await p.click('[data-impapply]'); await p.waitForTimeout(600);
  const jobs = await p.evaluate(d => window.__DB.jobs.filter(j => j.date === d), d1);
  const j1 = jobs.find(j => j.plate === '10001');
  ok(jobs.length === 2 && j1 && j1.lines.length === 2 && j1.pr === 'PR-1' && j1.status === 'PO pending' && j1.lines.reduce((s, l) => s + l.amount, 0) === 400, 'jobs not saved right: ' + JSON.stringify(jobs));
  await p.setInputFiles('#impIn', f).catch(() => {}); await p.evaluate(() => document.querySelector('[data-impx="jobs"]').click()); await p.setInputFiles('#impIn', f); await p.waitForTimeout(800);
  t = await p.textContent('#frm'); ok(t.includes('New (0)') && t.includes('skipped (2)'), 'jobs re-import not skipped');
  await p.click('#frm [data-close] >> nth=0');
  // round trip: the exported file imports back as "already in the app"
  const { buf: exp } = await grabDownload(p, '[data-exp="jobs"]'); const fx = path.join(tmpdir(), 'jobs-export.csv'); writeFileSync(fx, exp);
  await p.evaluate(() => document.querySelector('[data-impx="jobs"]').click()); await p.setInputFiles('#impIn', fx); await p.waitForTimeout(800);
  t = await p.textContent('#frm'); ok(/New \(0\)/.test(t), 'exported jobs file does not read back as already in the app: ' + t.slice(0, 300));
  await p.click('#frm [data-close] >> nth=0');
  // petty cash expenses
  await go(p, 'expenses');
  const { buf: et } = await grabDownload(p, '[data-imptpl="expenses"]'); const eh = parseCsvT(et.toString('utf8'))[0];
  const cat = Object.keys(CATS).find(c => (CATS[c] || []).length && c !== 'Permit'), sub = CATS[cat][0];
  const wb2 = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb2, XLSX.utils.aoa_to_sheet([eh,
    ...[['10001', d1, cat, sub, 120, 'PV-1', 'Ravi'], ['10002', d1, cat, '', 80, 'PV-2', ''], ['10003', d1, 'No such category', '', 50, '', ''], ['10004', 'not a date', cat, '', 10, '', '']]
      .map(([pl, dt, c, sc, amt, pv, by]) => eh.map(h => ({ 'Plate no.': pl, 'Bill date': dt, 'Category': c, 'Sub category': sc, 'Amount incl. VAT, AED': amt, 'Petty cash voucher no.': pv, 'Spent by (staff name)': by }[h] ?? '')))]), 'PC');
  const f2 = path.join(tmpdir(), 'pc-import.xlsx'); XLSX.writeFile(wb2, f2);
  await p.evaluate(() => document.querySelector('[data-impx="expenses"][data-mode="Petty cash"]').click()); await p.setInputFiles('#impIn', f2); await p.waitForTimeout(800);
  t = await p.textContent('#frm'); ok(t.includes('New (2)') && t.includes('Cannot import (2)') && t.includes('No such category'), 'expenses preview wrong: ' + t.slice(0, 600));
  await p.click('[data-impapply]'); await p.waitForTimeout(600);
  const ex = await p.evaluate(() => window.__DB.expenses.filter(e => e.voucher_no === 'PV-1' || e.voucher_no === 'PV-2'));
  ok(ex.length === 2 && ex.every(e => e.payment_type === 'Petty cash') && ex.find(e => e.voucher_no === 'PV-1').paid_by === 'Ravi' && ex.find(e => e.voucher_no === 'PV-1').sub_category === sub, 'expenses not saved right: ' + JSON.stringify(ex));
  return p;
});

await test('sold vehicles leave the vehicle lists and the count, and show in Sold vehicles', async () => {
  const sd = seed(); const v = sd.vehicles.find(x => x.plate === '10024'); v.status = 'Sold'; v.sold_date = `${MON}-02`; v.sale_note = 'Buyer X, AED 20,000';
  const p = await open(WEB, { data: sd });
  ok((await p.textContent('main')).includes('23 vehicles'), 'sold vehicle still counted');
  await go(p, 'm_vehicles'); await unlock(p); ok(await p.locator('tr[data-open]:has-text("10024")').count() === 0, 'sold vehicle in Masters vehicles');
  await go(p, 'vehicles'); ok(await p.locator('tr[data-open]:has-text("10024")').count() === 0, 'sold vehicle in Operations vehicles');
  await go(p, 'm_sold'); const t = await p.textContent('main'); ok(t.includes('10024') && t.includes('Buyer X'), 'sold vehicle missing from Sold vehicles');
  return p;
});

await test('AMC jobs count as repair cost but not as workshop jobs', async () => {
  const sd = seed();
  sd.jobs.push(...['10001', '10002', '10003'].map((pl, i) => ({ id: 'amc' + i, plate: pl, date: MON + '-03', vendor: 'AMC Co', status: 'PR pending', lines: [{ cat: 'AMC', desc: 'AMC', amount: 1000 }], cost: 1000 })));
  const p = await open(WEB, { data: sd });
  const t = await p.textContent('main');
  ok(/Open workshop jobs\s*1\s*1 waiting/.test(t), 'AMC jobs counted as open workshop jobs: ' + t.slice(t.indexOf('Open workshop'), t.indexOf('Open workshop') + 40));
  ok(/1 jobs \+ AMC/.test(t), 'month job count should read "1 jobs + AMC"');
  ok(t.includes('3,500') || t.includes('3500'), 'AMC cost missing from workshop cost');
  return p;
});

await browser.close();
console.log(`\n${passed} passed, ${failed.length} failed`);
if (failed.length) process.exit(1);
