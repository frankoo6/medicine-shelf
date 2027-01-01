// Tests for the supply and date math in shelf-math.js, and for the flyer QR link. No dependencies.
// Run from the repository folder:  TZ=America/New_York node tests/run.mjs
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
const SM = require('../shelf-math.js');
const flyer = require('../flyer.js');

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed++; } catch (e) { failures.push(`${name}\n    ${e.message}`); }
}

test('basic 90-day fill: run-out, order-by and insurance estimate', () => {
  const m = { perDay: 2, onHand: 100, countedOn: '2026-09-30', lastFillDate: '2026-08-01', fillDays: 90 };
  const p = SM.plan(m);
  assert.equal(p.runOut, '2026-11-19');       // 100 / 2 = 50 days
  assert.equal(p.orderBy, '2026-11-09');      // minus 3 pharmacy + 7 buffer
  assert.equal(p.eligible, '2026-10-08');     // 90 days x 75% = 67.5 -> 68 days after Aug 1
  assert.equal(p.orderOn, '2026-11-09');
  assert.equal(p.tight, false);
});

test('insurance date after the safe order date is flagged and ordering is urgent', () => {
  const m = { perDay: 2, onHand: 20, countedOn: '2026-09-30', lastFillDate: '2026-09-20', fillDays: 90 };
  const p = SM.plan(m);
  assert.equal(p.runOut, '2026-10-10');
  assert.equal(p.eligible, '2026-11-27');
  assert.equal(p.tight, true);
  const l = SM.live(m, '2026-09-30');
  assert.equal(l.status, 'now');
  assert.equal(l.action, 'order');
});

test('controlled medicine: "contact prescriber" a week before the order date drives urgency', () => {
  const m = { perDay: 1, onHand: 20, countedOn: '2026-10-01', lastFillDate: '2026-09-20', fillDays: 30, eligiblePct: 80, controlled: true };
  const p = SM.plan(m);
  assert.equal(p.orderOn, '2026-10-14');      // insurance (Sep 20 + 24) is later than Oct 11
  assert.equal(p.callDoctor, '2026-10-07');
  assert.equal(SM.live(m, '2026-10-06').action, 'soon');
  assert.equal(SM.live(m, '2026-10-07').action, 'script');
  assert.equal(SM.live(m, '2026-10-07').status, 'now');
  assert.equal(SM.live(m, '2026-10-14').action, 'order');
});

test('no refills left counts as needing a new prescription', () => {
  const p = SM.plan({ perDay: 1, onHand: 30, countedOn: '2026-10-01', refillsLeft: 0 });
  assert.equal(p.needsScript, true);
  assert.ok(p.callDoctor);
});

test('as-needed controlled medicine: no made-up deadline, urgent when low', () => {
  const m = { prn: true, perDay: 0, onHand: 1, minCount: 1, countedOn: '2026-10-01', controlled: true };
  const p = SM.plan(m);
  assert.equal(p.callDoctor, null);
  const l = SM.live(m, '2026-10-19');
  assert.equal(l.status, 'now');
  assert.equal(l.action, 'script');
  assert.equal(SM.live({ ...m, onHand: 5 }, '2026-10-19').action, 'ok');
});

test('pharmacy-confirmed refill date replaces the estimate', () => {
  const m = { perDay: 2, onHand: 100, countedOn: '2026-09-30', lastFillDate: '2026-08-01', fillDays: 90, confirmedRefill: '2026-11-15' };
  const p = SM.plan(m);
  assert.equal(p.eligible, '2026-11-15');
  assert.equal(p.eligibleConfirmed, true);
  assert.equal(p.orderOn, '2026-11-15');
  assert.equal(p.tight, false);               // runs out Nov 19, pharmacy needs 3 days: Nov 16 is still after Nov 15
});

test('fractional counts are kept, not rounded down', () => {
  const m = { perDay: 1, onHand: 12.5, countedOn: '2026-10-01' };
  assert.equal(SM.estimateOn(m, '2026-10-03'), 10.5);
  assert.equal(SM.live(m, '2026-10-03').est, 10.5);
  assert.equal(SM.live(m, '2026-10-03').daysLeft, 10);
});

test('a date before the last count uses the count as is', () => {
  const m = { perDay: 2, onHand: 40, countedOn: '2026-10-10' };
  assert.equal(SM.estimateOn(m, '2026-10-05'), 40);
});

test('estimate never goes below zero', () => {
  const m = { perDay: 2, onHand: 4, countedOn: '2026-10-01' };
  assert.equal(SM.estimateOn(m, '2026-10-30'), 0);
});

test('daylight-saving changes do not shift any day', () => {
  // US clocks fall back Nov 1 2026 and spring forward Mar 8 2026.
  assert.equal(SM.diff('2026-10-31', '2026-11-02'), 2);
  assert.equal(SM.diff('2026-03-07', '2026-03-09'), 2);
  assert.equal(SM.addDays('2026-10-31', 1), '2026-11-01');
  assert.equal(SM.addDays('2026-03-08', 1), '2026-03-09');
  assert.equal(SM.plan({ perDay: 1, onHand: 10, countedOn: '2026-11-01' }).runOut, '2026-11-11');
});

test('month and year boundaries', () => {
  assert.equal(SM.addDays('2026-12-30', 3), '2027-01-02');
  assert.equal(SM.addDays('2028-02-28', 1), '2028-02-29');
});

test('refill requested: shown as in progress, but stays urgent when about to run out', () => {
  const m = { perDay: 1, onHand: 20, countedOn: '2026-10-01', refill: { stage: 'requested', requestedOn: '2026-10-10' } };
  const early = SM.live(m, '2026-10-12');      // 9 days left
  assert.equal(early.action, 'requested');
  assert.equal(early.status, 'soon');
  assert.equal(early.stageDays, 2);
  const late = SM.live(m, '2026-10-18');       // 3 days left = pharmacy lead time
  assert.equal(late.action, 'requested');
  assert.equal(late.status, 'now');
});

test('refill ready for pickup counts days since ready; count is unchanged until pickup', () => {
  const m = { perDay: 1, onHand: 20, countedOn: '2026-10-01', refill: { stage: 'ready', requestedOn: '2026-10-08', readyOn: '2026-10-09' } };
  const l = SM.live(m, '2026-10-12');
  assert.equal(l.action, 'ready');
  assert.equal(l.stageSince, '2026-10-09');
  assert.equal(l.stageDays, 3);
  assert.equal(l.est, 9);
});

test('as-needed refill in progress is urgent only when none are left', () => {
  const m = { prn: true, perDay: 0, onHand: 1, minCount: 2, countedOn: '2026-10-01', refill: { stage: 'requested', requestedOn: '2026-10-05' } };
  assert.equal(SM.live(m, '2026-10-06').status, 'soon');
  assert.equal(SM.live({ ...m, onHand: 0 }, '2026-10-06').status, 'now');
});

test('restore: damaged rows are skipped, broken optional fields are cleared', () => {
  const data = {
    people: [{ id: 'p1', name: 'Sam' }, { id: '', name: 'No id' }],
    meds: [
      { id: 'a', personId: 'p1', name: 'Good', perDay: 2, onHand: 30, countedOn: '2026-10-01', lastFillDate: 'yesterday', refillsLeft: -1, eligiblePct: 20 },
      { id: 'b', personId: 'p1', name: 'No count date', perDay: 1, onHand: 10 },
      { id: 'c', personId: 'p1', name: 'Bad date', perDay: 1, onHand: 10, countedOn: '2026-02-30' },
      { id: 'd', personId: 'p1', name: 'Text count', perDay: 1, onHand: '10', countedOn: '2026-10-01' },
      { id: 'e', personId: 'nobody', name: 'Orphan', perDay: 1, onHand: 10, countedOn: '2026-10-01' },
      { id: 'f', personId: 'p1', name: 'As needed', prn: true, onHand: 3, minCount: 1, countedOn: '2026-10-01' },
    ],
  };
  const c = SM.cleanBackupData(data);
  assert.deepEqual(c.people.map((p) => p.id), ['p1']);
  assert.deepEqual(c.meds.map((m) => m.id), ['a', 'f']);
  assert.equal(c.skipped, 5);
  assert.equal(c.meds[0].lastFillDate, null);
  assert.equal(c.meds[0].refillsLeft, null);
  assert.equal(c.meds[0].eligiblePct, undefined);
  assert.equal(SM.plan(c.meds[0]).runOut, '2026-10-16'); // still computes cleanly
});

test('date check rejects impossible and badly written dates', () => {
  assert.equal(SM.isDateStr('2026-10-19'), true);
  assert.equal(SM.isDateStr('2028-02-29'), true);
  for (const bad of ['2026-02-30', '2026-13-01', '10/19/2026', '', null, undefined, 20261019]) assert.equal(SM.isDateStr(bad), false, String(bad));
});

test('partial fill: insurance estimate uses the amount actually picked up', () => {
  const base = { perDay: 2, onHand: 60, countedOn: '2026-10-01', lastFillDate: '2026-10-01', fillDays: 90 };
  assert.equal(SM.plan(base).eligible, '2026-12-08');                       // full 90 days x 75% = 68 days
  assert.equal(SM.plan({ ...base, lastFillQty: 60 }).eligible, '2026-10-24'); // 60 tablets = 30 days x 75% = 23 days
  assert.equal(SM.plan({ ...base, lastFillQty: 180 }).eligible, '2026-12-08'); // a full fill gives the same answer
});

test('saved list that cannot be read is reported, not silently replaced', () => {
  assert.equal(SM.parseSaved('{"people":[],"meds":[]}').ok, true);
  assert.equal(SM.parseSaved('{"version":1}').ok, true);                 // empty but valid
  for (const bad of ['{"people":[', 'not json', 'null', '[]', '42', '{"people":"Sam"}', '{"meds":{}}']) {
    assert.equal(SM.parseSaved(bad).ok, false, bad);
  }
});

test('list from before a restore or erase is offered back for 7 days only', () => {
  const prev = { savedOn: '2026-10-19', reason: 'erase', data: { people: [{ id: 'p', name: 'Sam' }], meds: [] } };
  assert.equal(SM.previousOffered(prev, '2026-10-19'), true);
  assert.equal(SM.previousOffered(prev, '2026-10-26'), true);   // day 7
  assert.equal(SM.previousOffered(prev, '2026-10-27'), false);  // day 8
  assert.equal(SM.previousOffered({ ...prev, data: { people: [], meds: [] } }, '2026-10-20'), false); // nothing to bring back
  assert.equal(SM.previousOffered({ ...prev, savedOn: 'soon' }, '2026-10-20'), false);
  assert.equal(SM.previousOffered(null, '2026-10-20'), false);
});

test('expiry: expired is urgent, within 30 days is soon, before run-out is flagged', () => {
  const prn = { prn: true, perDay: 0, onHand: 2, minCount: 1, countedOn: '2026-10-01' };
  assert.equal(SM.live(prn, '2026-10-19').action, 'ok');
  assert.equal(SM.live({ ...prn, expiresOn: '2026-12-31' }, '2026-10-19').action, 'ok');        // 73 days away
  const soon = SM.live({ ...prn, expiresOn: '2026-11-10' }, '2026-10-19');                        // 22 days away
  assert.equal(soon.action, 'expiring'); assert.equal(soon.status, 'soon'); assert.equal(soon.expiresIn, 22);
  const gone = SM.live({ ...prn, expiresOn: '2026-10-18' }, '2026-10-19');
  assert.equal(gone.action, 'expired'); assert.equal(gone.status, 'now');
  // a more urgent reason keeps its own label when the expiry is only "soon"
  assert.equal(SM.live({ ...prn, onHand: 1, expiresOn: '2026-11-10' }, '2026-10-19').action, 'order');
  // scheduled medicine that would expire before it is used up
  const daily = { perDay: 1, onHand: 90, countedOn: '2026-10-01', expiresOn: '2026-11-15' };
  assert.equal(SM.live(daily, '2026-10-19').expiresBeforeRunOut, true);
  // a bad date from a backup is ignored
  assert.equal(SM.live({ ...prn, expiresOn: 'soon' }, '2026-10-19').action, 'ok');
});

test('expired medicine keeps its refill in progress', () => {
  const m = { prn: true, perDay: 0, onHand: 2, minCount: 1, countedOn: '2026-10-01', expiresOn: '2026-10-10',
    refill: { stage: 'requested', requestedOn: '2026-10-15' } };
  const l = SM.live(m, '2026-10-19');
  assert.equal(l.action, 'expired');          // expiry sets the label...
  assert.equal(l.status, 'now');
  assert.equal(l.refillStage, 'requested');   // ...but the refill progress is still there
  assert.equal(l.stageDays, 4);
  assert.equal(l.stageUrgent, false);         // urgent because expired, not because the supply is out
  const ready = SM.live({ ...m, refill: { stage: 'ready', requestedOn: '2026-10-15', readyOn: '2026-10-17' } }, '2026-10-19');
  assert.equal(ready.refillStage, 'ready'); assert.equal(ready.stageSince, '2026-10-17');
});

test('picking up a refill is not a recount', () => {
  const m = { perDay: 2, onHand: 20, countedOn: '2026-10-01', verifiedOn: '2026-06-01', refillsLeft: 2, refill: { stage: 'ready', requestedOn: '2026-10-05' } };
  const r = SM.applyPickup(m, 180, '2026-10-06');
  assert.equal(r.onHand, 190);                // 20 - 2x5 days + 180
  assert.equal(r.countedOn, '2026-10-06');    // the countdown restarts from the pickup...
  assert.equal(r.verifiedOn, '2026-06-01');   // ...but the last real count is unchanged
  assert.equal(r.refillsLeft, 1);
  assert.equal(r.refill, null);
  // an older list with no verifiedOn keeps its count date as the last real count
  assert.equal(SM.applyPickup({ perDay: 1, onHand: 5, countedOn: '2026-09-01' }, 30, '2026-09-03').verifiedOn, '2026-09-01');
  // controlled medicines don't use up refills
  assert.equal(SM.applyPickup({ ...m, controlled: true }, 30, '2026-10-06').refillsLeft, undefined);
});

test('decimal amounts are not rounded to whole numbers or to one place', () => {
  assert.equal(SM.suggestedPickup({ perDay: 1.25, fillDays: 30 }), 37.5);
  assert.equal(SM.suggestedPickup({ perDay: 2, fillDays: 90 }), 180);
  assert.equal(SM.suggestedPickup({ perDay: 0.33, fillDays: 30 }), 9.9);
  assert.equal(SM.suggestedPickup({ prn: true, perDay: 0 }), '');
  assert.equal(SM.round2(0.25), 0.25);          // shown as 0.25, not 0.3
  assert.equal(SM.round2(100.5 - 2.3 * 3), 93.6); // no floating-point tails
});

test('the last fill keeps its days\' supply after the schedule changes', () => {
  const m = { perDay: 2, onHand: 0, countedOn: '2026-10-01', fillDays: 90 };
  const picked = { ...m, ...SM.applyPickup(m, 60, '2026-10-01') };   // 60 tablets at 2 a day = 30 days
  assert.equal(picked.lastFillDaysSupply, 30);
  assert.equal(SM.plan(picked).eligible, '2026-10-24');               // 30 x 75% = 23 days
  const halved = { ...picked, perDay: 1 };                             // later: 1 a day
  assert.equal(SM.plan(halved).eligible, '2026-10-24');               // still 30 days, not 60
  // an older list with only the amount still works
  assert.equal(SM.plan({ ...m, lastFillDate: '2026-10-01', lastFillQty: 60 }).eligible, '2026-10-24');
});

test('checks: duplicate ids, ready with no date, fractional refills, zero fill days', () => {
  let n = 0; const newId = () => `new${++n}`;
  const data = {
    people: [{ id: 'p1', name: 'Sam' }, { id: 'p1', name: 'Sam again' }],
    meds: [
      { id: 'a', personId: 'p1', name: 'One', perDay: 1, onHand: 30, countedOn: '2026-10-01', refillsLeft: 2.7, fillDays: 0,
        refill: { stage: 'ready', requestedOn: '2026-10-02' } },
      { id: 'a', personId: 'p1', name: 'Two', perDay: 1, onHand: 30, countedOn: '2026-10-01' },
      { personId: 'p1', name: 'No id', perDay: 1, onHand: 30, countedOn: '2026-10-01' },
    ],
  };
  const c = SM.cleanBackupData(data, newId);
  assert.deepEqual(c.people.map((p) => p.name), ['Sam']);        // the repeated person is left out
  assert.equal(c.skipped, 1);
  assert.deepEqual(c.meds.map((m) => m.id), ['a', 'new1', 'new2']); // repeated and missing ids get new ones
  assert.equal(c.repaired, 2);
  assert.equal(c.meds[0].refillsLeft, 2);                         // refills are whole numbers
  assert.equal(c.meds[0].fillDays, undefined);                    // 0 days dropped, default used
  assert.equal(SM.plan(c.meds[0]).runOut, '2026-10-31');
  assert.deepEqual(c.meds[0].refill, { stage: 'requested', requestedOn: '2026-10-02' }); // "ready" with no date
});

test('checks: as-needed with no reorder number is kept but flagged', () => {
  const data = { people: [{ id: 'p1', name: 'Sam' }], meds: [{ id: 'x', personId: 'p1', name: 'Spray', prn: true, onHand: 2, countedOn: '2026-10-01' }] };
  const c = SM.cleanBackupData(data);
  assert.equal(c.meds.length, 1);
  assert.deepEqual(SM.medProblem(c.meds[0], new Set(['p1'])), { fatal: false, why: 'no-reorder-number' });
  assert.equal(SM.medProblem({ ...c.meds[0], minCount: 1 }, new Set(['p1'])), null);
});

test('checks: the list on the phone keeps damaged medicines so they can be fixed', () => {
  const data = { people: [{ id: 'p1', name: 'Sam' }], meds: [
    { id: 'a', personId: 'p1', name: 'Text count', perDay: 1, onHand: '10', countedOn: '2026-10-01' },
    { id: 'b', personId: 'p1', name: 'No date', perDay: 1, onHand: 10 },
    { id: 'c', personId: 'p1', name: 'Text schedule', perDay: 'two', onHand: 10, countedOn: '2026-10-01' },
    { id: 'd', personId: 'gone', name: 'Orphan', perDay: 1, onHand: 10, countedOn: '2026-10-01' },
  ] };
  const kept = SM.cleanList(data, undefined, { keepBroken: true });
  assert.equal(kept.meds.length, 4);
  assert.equal(kept.skipped, 0);
  const ids = new Set(['p1']);
  assert.deepEqual(kept.meds.map((m) => SM.medProblem(m, ids).why), ['count', 'count', 'schedule', 'no-person']);
  assert.equal(SM.cleanBackupData(data).meds.length, 0);       // a backup with these leaves them out
});

test('recount reminder: 90 days by default, per medicine, from the last hand count', () => {
  const t = '2026-10-20';
  const m = { perDay: 1, onHand: 200, countedOn: '2026-10-01', verifiedOn: '2026-07-22' }; // a pickup on Oct 1 moved countedOn only
  assert.deepEqual(SM.recountDue(m, t), { since: '2026-07-22', days: 90, due: true });
  assert.equal(SM.recountDue({ ...m, recountDays: 120 }, t).due, false);
  assert.equal(SM.recountDue({ ...m, verifiedOn: undefined }, t).since, '2026-10-01'); // older lists: falls back to countedOn
  assert.equal(SM.recountDue({ perDay: 0, prn: true, onHand: 2, countedOn: '2026-01-01' }, t), null); // as-needed: no estimate to drift
  // A saved setting outside 7..365 days (or not a number) falls back to the default; inside, it is rounded.
  assert.equal(SM.normalizeMed({ recountDays: 3 }).recountDays, undefined);
  assert.equal(SM.normalizeMed({ recountDays: 'x' }).recountDays, undefined);
  assert.equal(SM.normalizeMed({ recountDays: 45.4 }).recountDays, 45);
});

test('"last counted" wording', () => {
  const t = '2026-10-20';
  assert.equal(SM.agoText('2026-10-20', t), 'today');
  assert.equal(SM.agoText('2026-10-19', t), 'yesterday');
  assert.equal(SM.agoText('2026-10-07', t), '13 days ago');
  assert.equal(SM.agoText('2026-10-06', t), 'about 2 weeks ago');
  assert.equal(SM.agoText('2026-07-22', t), 'about 3 months ago');
  assert.equal(SM.agoText('2024-10-20', t), 'about 2 years ago');
});

test('needs doing today: one line per thing to do, most pressing first', () => {
  const t = '2026-10-20';
  const row = (m) => ({ m, l: SM.live(m, t) });
  const base = { perDay: 1, countedOn: t, verifiedOn: t };
  const rows = [
    row({ id: 'fine', ...base, onHand: 200 }),                                                   // nothing to do
    row({ id: 'recount', ...base, onHand: 200, verifiedOn: '2026-06-01' }),                     // recount due
    row({ id: 'order', ...base, onHand: 5 }),                                                    // order now
    row({ id: 'script', ...base, onHand: 15, controlled: true }),                               // contact prescriber (a week ahead)
    row({ id: 'ready', ...base, onHand: 50, refill: { stage: 'ready', requestedOn: '2026-10-15', readyOn: '2026-10-18' } }),
    row({ id: 'waiting', ...base, onHand: 50, refill: { stage: 'requested', requestedOn: '2026-10-18' } }), // 2 days: not yet
    row({ id: 'stale', ...base, onHand: 50, refill: { stage: 'requested', requestedOn: '2026-10-14' } }),   // 6 days: check
    row({ id: 'expired', ...base, onHand: 200, expiresOn: '2026-10-01', verifiedOn: '2026-01-01' }),       // expired; no recount line too
    row({ id: 'inhaler', perDay: 0, prn: true, minCount: 1, onHand: 1, countedOn: t }),         // as needed, at the reorder number
  ];
  const list = SM.todoList(rows, [{ m: { id: 'broken' }, why: 'count' }], t);
  assert.deepEqual(list.map((x) => `${x.kind}:${x.id}`),
    ['order:order', 'script:script', 'order:inhaler', 'check:stale', 'pickup:ready', 'fix:broken', 'expired:expired', 'recount:recount']);
  assert.equal(list.find((x) => x.id === 'stale').days, 6);
  // A requested refill that is about to run out is checked on right away, not after 5 days.
  const urgent = SM.todoList([row({ id: 'u', ...base, onHand: 2, refill: { stage: 'requested', requestedOn: t } })], [], t);
  assert.deepEqual(urgent.map((x) => x.kind), ['check']);
  assert.deepEqual(SM.todoList([rows[0]], [], t), []);
});

test('flyer QR uses the hosted folder, never a placeholder or a file link', () => {
  const published = 'https://frankoo6.github.io/medicine-shelf/';
  assert.equal(flyer.PUBLISHED, published);
  // A local file has no public address, so the QR uses the published app.
  assert.equal(flyer.flyerQrUrl('file:///Users/office/medicine-shelf/flyer.html'), published);
  assert.equal(flyer.flyerQrUrl('file:///C:/Users/office/medicine-shelf/flyer.html', ''), published);
  assert.equal(flyer.flyerQrUrl('file:///Users/office/medicine-shelf/flyer.html', 'https://example.org/medicine-shelf/'), published);
  // Hosted copies point at their own folder, without the page name or a query string.
  assert.equal(flyer.flyerQrUrl('https://frankoo6.github.io/medicine-shelf/flyer.html'), 'https://frankoo6.github.io/medicine-shelf/');
  assert.equal(flyer.flyerQrUrl('https://my-office.netlify.app/tools/medicine-shelf/flyer.html?x=1'), 'https://my-office.netlify.app/tools/medicine-shelf/');
  assert.equal(flyer.flyerQrUrl('http://localhost:8080/flyer.html', ''), 'http://localhost:8080/');
  // A link typed into the box is kept when it is a real http(s) address.
  assert.equal(flyer.flyerQrUrl('file:///tmp/flyer.html', 'https://clinic.example.netlify.app/shelf/'), 'https://clinic.example.netlify.app/shelf/');
  assert.equal(flyer.flyerQrUrl('file:///tmp/flyer.html', '  https://frankoo6.github.io/medicine-shelf/?ref=clinic  '), 'https://frankoo6.github.io/medicine-shelf/?ref=clinic');
  // Placeholder hosts and file links are not encoded, even when typed or when that is where the page sits.
  assert.equal(flyer.flyerQrUrl('https://example.org/medicine-shelf/flyer.html', ''), published);
  assert.equal(flyer.flyerQrUrl('https://www.example.com/medicine-shelf/flyer.html'), published);
  assert.equal(flyer.flyerQrUrl('https://EXAMPLE.NET/medicine-shelf/'), published);
  assert.equal(flyer.flyerQrUrl('https://my-office.netlify.app/flyer.html', 'https://example.org/medicine-shelf/'), 'https://my-office.netlify.app/');
  assert.equal(flyer.flyerQrUrl('https://my-office.netlify.app/flyer.html', 'file:///tmp/index.html'), 'https://my-office.netlify.app/');
  assert.equal(flyer.flyerQrUrl('https://my-office.netlify.app/flyer.html', 'not a url'), 'https://my-office.netlify.app/');
  assert.equal(flyer.flyerQrUrl('not a page'), published);
});

test('flyer displayUrl and patientBlurb format clinic recommendations cleanly', () => {
  assert.equal(flyer.displayUrl('https://frankoo6.github.io/medicine-shelf/'), 'frankoo6.github.io/medicine-shelf');
  assert.equal(flyer.displayUrl('http://localhost:8080/'), 'localhost:8080');
  const generic = flyer.patientBlurb('https://frankoo6.github.io/medicine-shelf/');
  assert.ok(generic.startsWith('Try Medicine Shelf'));
  assert.ok(generic.includes('https://frankoo6.github.io/medicine-shelf/'));
  const clinic = flyer.patientBlurb('https://clinic.netlify.app/shelf/', '  Oak Ridge Family Medicine  ');
  assert.ok(clinic.startsWith('Oak Ridge Family Medicine recommends Medicine Shelf'));
  assert.ok(clinic.includes('https://clinic.netlify.app/shelf/'));
  // Placeholder or file URLs fall back to the published link in patientBlurb too.
  const fromFile = flyer.patientBlurb('file:///tmp/flyer.html', 'Dr. Patel');
  assert.ok(fromFile.includes(flyer.PUBLISHED));
});

test('every HTML page includes a strict Content-Security-Policy without inline scripts', () => {
  for (const file of ['index.html', 'flyer.html', 'install-guide.html', 'office-sheet.html']) {
    const html = readFileSync(join(rootDir, file), 'utf8');
    assert.ok(html.includes('http-equiv="Content-Security-Policy"'), `${file} missing CSP`);
    assert.ok(html.includes("script-src 'self'"), `${file} CSP missing script-src 'self'`);
    // No inline <script> blocks without a src attribute
    const inlineScripts = [...html.matchAll(/<script\b([^>]*)>/gi)].filter((m) => !/\bsrc\s*=/.test(m[1]));
    assert.equal(inlineScripts.length, 0, `${file} has inline script`);
  }
});

// ---- Every few days or weeks ----
// A weekly tablet taken on Mondays (Dec 14 2026 is a Monday).
const weekly = (o = {}) => ({ perDay: 1 / 7, everyDays: 7, perDose: 1, doseOn: '2026-12-14', onHand: 4, countedOn: '2026-12-18', ...o });

test('weekly: run-out is the day before the first Monday with no tablet', () => {
  const m = weekly();
  assert.equal(SM.isInterval(m), true);
  // Counted Friday Dec 18 with 4: covers Dec 21, Dec 28, Jan 4, Jan 11. Jan 18 is short.
  assert.equal(SM.plan(m).runOut, '2027-01-17');
  assert.equal(SM.plan(m).orderBy, '2027-01-07');      // minus 3 pharmacy + 7 buffer
  // A daily average (4 / (1/7) = 28 days) would have said Jan 15.
  assert.equal(SM.plan({ ...m, everyDays: undefined, perDose: undefined, doseOn: undefined }).runOut, '2027-01-15');
});

test('weekly: the count only drops on dose days', () => {
  const m = weekly();
  assert.equal(SM.estimateOn(m, '2026-12-18'), 4);
  assert.equal(SM.estimateOn(m, '2026-12-20'), 4);
  assert.equal(SM.estimateOn(m, '2026-12-21'), 3);
  assert.equal(SM.estimateOn(m, '2027-01-11'), 0);
  assert.equal(SM.estimateOn(m, '2027-03-01'), 0);     // never below zero
  assert.equal(SM.estimateOn(m, '2026-12-01'), 4);     // a date before the count uses nothing
  const l = SM.live(m, '2026-12-21');
  assert.equal(l.est, 3);
  assert.equal(l.daysLeft, 27);                        // Dec 21 to Jan 17
});

test('a count made on a dose day already includes that dose', () => {
  const m = weekly({ countedOn: '2026-12-14' });
  assert.equal(SM.estimateOn(m, '2026-12-14'), 4);
  assert.equal(SM.estimateOn(m, '2026-12-21'), 3);
  assert.equal(SM.plan(m).runOut, '2027-01-17');       // Dec 21, 28, Jan 4, Jan 11 covered; Jan 18 short
});

test('every 3 days: dose days, run-out and doses between two days', () => {
  const m = { perDay: 1 / 3, everyDays: 3, perDose: 1, doseOn: '2026-12-01', onHand: 3, countedOn: '2026-12-02', unit: 'patches' };
  assert.equal(SM.nextDoseAfter(m, '2026-12-02'), '2026-12-04');
  assert.equal(SM.nextDoseAfter(m, '2026-12-04'), '2026-12-07');
  assert.equal(SM.nextDoseFrom(m, '2026-12-04'), '2026-12-04');
  assert.equal(SM.dosesBetween(m, '2026-12-02', '2026-12-10'), 3);  // Dec 4, 7, 10
  assert.equal(SM.dosesBetween(m, '2026-11-30', '2026-12-01'), 1);  // the dose day itself counts at its end
  assert.equal(SM.dosesBetween(m, '2026-12-10', '2026-12-02'), 0);
  assert.equal(SM.plan(m).runOut, '2026-12-12');                    // Dec 4, 7, 10 covered; Dec 13 short
});

test('a dose date in the future works the same as a past one on the same rhythm', () => {
  const m = { perDay: 1 / 14, everyDays: 14, perDose: 1, doseOn: '2027-01-05', onHand: 2, countedOn: '2026-12-13' };
  assert.equal(SM.nextDoseAfter(m, '2026-12-13'), '2026-12-22');
  assert.equal(SM.nextDoseFrom(m, '2026-12-22'), '2026-12-22');
  assert.equal(SM.plan(m).runOut, '2027-01-18');                    // Dec 22 and Jan 5 covered; Jan 19 short
  assert.equal(SM.sameSchedule(m, { ...m, doseOn: '2026-12-22' }), true);
  assert.equal(SM.sameSchedule(m, { ...m, doseOn: '2026-12-23' }), false);
  assert.equal(SM.sameSchedule(m, { ...m, perDose: 2 }), false);
  assert.equal(SM.sameSchedule(m, { perDay: 1 / 14, onHand: 2, countedOn: '2026-12-13' }), false);
});

test('less than one dose left runs out before the next dose', () => {
  const m = weekly({ onHand: 0.5 });
  assert.equal(SM.plan(m).runOut, '2026-12-20');
  assert.equal(SM.live(m, '2026-12-18').daysLeft, 2);
  assert.equal(SM.live(m, '2026-12-18').status, 'now');
});

test('fractional doses are not lost to rounding', () => {
  const m = { perDay: 0.05, everyDays: 2, perDose: 0.1, doseOn: '2026-12-01', onHand: 0.3, countedOn: '2026-12-01' };
  assert.equal(SM.plan(m).runOut, '2026-12-08');                    // Dec 3, 5, 7 covered; Dec 9 short
});

test('every-few-days refills: suggested pickup, days supply and insurance date', () => {
  assert.equal(SM.suggestedPickup(weekly()), 4);                    // 30-day fill
  assert.equal(SM.suggestedPickup(weekly({ fillDays: 90 })), 13);
  assert.equal(SM.suggestedPickup({ ...weekly(), everyDays: 14, perDay: 1 / 14 }), 2);
  assert.equal(SM.suggestedPickup({ ...weekly(), everyDays: 90, perDay: 1 / 90 }), 1);   // at least one dose
  const after = SM.applyPickup(weekly(), 4, '2026-12-18');
  assert.equal(after.onHand, 8);
  assert.equal(after.lastFillDaysSupply, 28);
  assert.equal(SM.plan({ ...weekly(), ...after }).eligible, '2027-01-08');   // 28 x 75% = 21 days after Dec 18
});

test('saved lists: an every-few-days schedule sets the average a day; a broken one is dropped', () => {
  const ok = SM.normalizeMed({ perDay: 5, everyDays: 7, perDose: 2, doseOn: '2026-12-14' });
  assert.equal(ok.perDay, 2 / 7);
  const bad = SM.normalizeMed({ perDay: 1, everyDays: 1, perDose: 1, doseOn: '2026-12-14' });
  assert.equal('everyDays' in bad, false);
  assert.equal(bad.perDay, 1);
  const noDate = SM.normalizeMed({ perDay: 1 / 7, everyDays: 7, perDose: 1, doseOn: '2026-02-30' });
  assert.equal('doseOn' in noDate, false);
  const prn = SM.normalizeMed({ prn: true, perDay: 0, everyDays: 7, perDose: 1, doseOn: '2026-12-14' });
  assert.equal('everyDays' in prn, false);
  assert.equal(SM.isInterval({ ...weekly(), prn: true }), false);
  const cleaned = SM.cleanBackupData({ people: [{ id: 'p', name: 'A' }], meds: [{ id: 'm', personId: 'p', name: 'X', ...weekly() }] });
  assert.equal(cleaned.meds.length, 1);
  assert.equal(SM.medProblem(cleaned.meds[0]), null);
});

// ---- Different amounts on different days ----
// 2 on Monday and Friday, 1 on the other days: 9 a week. Sunday first. Jan 3 2027 is a Sunday.
const byDay = (o = {}) => ({ perDay: 9 / 7, weekDoses: [1, 2, 1, 1, 1, 2, 1], onHand: 9, countedOn: '2027-01-03', ...o });

test('by weekday: run-out follows the real days, not the average', () => {
  assert.equal(SM.isByWeekday(byDay()), true);
  assert.equal(SM.plan(byDay()).runOut, '2027-01-10');                       // one full week
  assert.equal(SM.plan(byDay({ onHand: 3 })).runOut, '2027-01-05');          // Mon 2, Tue 1
  assert.equal(SM.plan(byDay({ onHand: 1 })).runOut, '2027-01-03');          // Monday needs 2, so 1 doesn't cover it
  assert.equal(SM.plan(byDay({ onHand: 0 })).runOut, '2027-01-03');
  assert.equal(SM.plan(byDay({ onHand: 90 })).runOut, '2027-03-14');         // ten weeks
  assert.equal(SM.plan(byDay({ onHand: 90 })).orderBy, '2027-03-04');        // minus 3 pharmacy + 7 buffer
});

test('by weekday: the count drops by each day\'s own amount', () => {
  const m = byDay({ onHand: 30 });
  assert.deepEqual(['2027-01-03', '2027-01-04', '2027-01-05', '2027-01-08', '2027-01-10', '2027-01-11'].map((d) => SM.estimateOn(m, d)), [30, 28, 27, 23, 21, 19]);
  assert.equal(SM.estimateOn(m, '2026-12-25'), 30);    // before the count: nothing used
  assert.equal(SM.estimateOn(m, '2027-06-01'), 0);     // never below zero
  const l = SM.live(m, '2027-01-04');
  assert.equal(l.est, 28);
  assert.equal(l.daysLeft, SM.diff('2027-01-04', l.p.runOut));
});

test('by weekday: days with none are skipped, and run-out is the day before the next dose', () => {
  const m = { perDay: 3 / 7, weekDoses: [0, 1, 0, 1, 0, 1, 0], onHand: 3, countedOn: '2027-01-03' };   // Mon, Wed, Fri
  assert.equal(SM.plan(m).runOut, '2027-01-10');       // next dose is Monday Jan 11
  assert.equal(SM.estimateOn(m, '2027-01-05'), 2);
  assert.equal(SM.plan({ ...m, onHand: 0 }).runOut, '2027-01-03');
});

test('by weekday: agrees with counting one day at a time, across daylight-saving changes', () => {
  const weeks = [[1, 2, 1, 1, 1, 2, 1], [0, 1, 0, 1, 0, 1, 0], [0.5, 0.5, 1, 0.5, 0.5, 1, 0.5], [0.1, 0.2, 0.3, 0, 0.1, 0.2, 0.3], [0, 0, 0, 0, 0, 0, 4]];
  for (const weekDoses of weeks) for (let start = 0; start < 7; start++) for (const onHand of [0, 0.5, 1, 2.5, 4, 9, 31, 90]) {
    const m = { perDay: SM.weekTotal(weekDoses) / 7, weekDoses, onHand, countedOn: SM.addDays('2026-10-28', start) };
    let left = onHand, d = m.countedOn;
    for (;;) {
      const next = SM.addDays(d, 1), dose = weekDoses[SM.parse(next).getDay()];
      if (dose > left + 1e-9) break;
      left -= dose; d = next;
      assert.ok(Math.abs(SM.estimateOn(m, d) - Math.max(0, left)) < 1e-6, `${weekDoses} ${onHand} ${d}`);
    }
    assert.equal(SM.plan(m).runOut, d, `${weekDoses} from ${m.countedOn} with ${onHand}`);
  }
});

test('by weekday: the same amount every day gives the same dates as an every-day medicine', () => {
  for (const onHand of [0, 1, 7, 20, 61]) {
    const daily = { perDay: 2, onHand, countedOn: '2027-01-06', lastFillDate: '2027-01-01' };
    assert.deepEqual(SM.live({ ...daily, weekDoses: [2, 2, 2, 2, 2, 2, 2] }, '2027-01-08'), SM.live(daily, '2027-01-08'));
  }
});

test('by weekday: refills use the weekly total', () => {
  assert.equal(SM.suggestedPickup(byDay()), 39);                             // 9 / 7 x 30 = 38.57
  assert.equal(SM.suggestedPickup(byDay({ unit: 'mL' })), 38.57);
  const after = SM.applyPickup(byDay(), 36, '2027-01-04');
  assert.equal(after.onHand, 43);                                            // 9 - Monday's 2 + 36
  assert.ok(Math.abs(after.lastFillDaysSupply - 28) < 1e-9);
  assert.equal(SM.plan({ ...byDay(), ...after }).eligible, '2027-01-25');    // 28 x 75% = 21 days
});

test('by weekday: only a real change counts as a new schedule', () => {
  assert.equal(SM.sameSchedule(byDay(), byDay()), true);
  assert.equal(SM.sameSchedule(byDay(), byDay({ weekDoses: [1, 1, 2, 1, 1, 2, 1] })), false);   // same total, different days
  assert.equal(SM.sameSchedule(byDay(), { perDay: 9 / 7 }), false);
  assert.equal(SM.sameSchedule(byDay(), weekly()), false);
});

test('by weekday: grouped for describing in words', () => {
  const g = (weekDoses) => SM.weekdayGroups({ weekDoses }).map((x) => `${x.amount}:${x.rest ? 'rest' : x.days.join('')}`);
  assert.deepEqual(g([1, 2, 1, 1, 1, 2, 1]), ['2:15', '1:rest']);
  assert.deepEqual(g([2, 1, 1, 1, 1, 1, 2]), ['2:60', '1:rest']);            // Saturday, then Sunday
  assert.deepEqual(g([0, 1, 0, 1, 0, 1, 0]), ['1:135', '0:rest']);
  assert.deepEqual(g([2, 2, 2, 2, 2, 2, 2]), ['2:rest']);
  assert.deepEqual(g([1, 2, 3, 4, 5, 6, 7]), ['2:1', '3:2', '4:3', '5:4', '6:5', '7:6', '1:0']);
});

test('saved lists: a by-weekday schedule is kept, repaired or dropped safely', () => {
  const ok = SM.normalizeMed({ weekDoses: [1, 2, 1, 1, 1, 2, 1] });
  assert.equal(ok.perDay, 9 / 7);                                            // a missing average is worked out
  for (const weekDoses of [[1, 2], [0, 0, 0, 0, 0, 0, 0], [1, 1, 1, 1, 1, 1, -1], [1, 1, 1, 1, 1, 1, '1'], 'x', [1, 1, 1, 1, 1, 1, null]]) {
    const bad = SM.normalizeMed({ perDay: 1, weekDoses });
    assert.equal('weekDoses' in bad, false, JSON.stringify(weekDoses));
    assert.equal(bad.perDay, 1);
  }
  // Edited in an older copy of the app, which leaves weekDoses behind: the edit wins.
  const edited = SM.normalizeMed(byDay({ perDay: 3 }));
  assert.equal('weekDoses' in edited, false);
  assert.equal(edited.perDay, 3);
  const nowWeekly = SM.normalizeMed(byDay({ everyDays: 7, perDose: 1, doseOn: '2027-01-04' }));
  assert.equal('weekDoses' in nowWeekly, false);
  assert.equal(SM.isInterval(nowWeekly), true);
  assert.equal('weekDoses' in SM.normalizeMed(byDay({ prn: true })), false);
  const c = SM.cleanBackupData(JSON.parse(JSON.stringify({ people: [{ id: 'p', name: 'A' }], meds: [{ id: 'm', personId: 'p', name: 'X', ...byDay() }] })));
  assert.deepEqual(c.meds[0].weekDoses, [1, 2, 1, 1, 1, 2, 1]);              // a backup brings it back unchanged
  assert.equal(SM.plan(c.meds[0]).runOut, '2027-01-10');
});

console.log(`${passed} passed, ${failures.length} failed`);
if (failures.length) { console.log('\n' + failures.join('\n\n')); process.exit(1); }
