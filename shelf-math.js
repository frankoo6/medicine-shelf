// Medicine Shelf date and supply math. No DOM, no storage: pure functions, so it can be tested on its own (tests/run.mjs).
// Dates are local calendar days as 'YYYY-MM-DD' strings. Times are pinned to noon so daylight-saving shifts never move a day.
(function (root) {
  'use strict';
  const DEFAULTS = { leadDays: 3, bufferDays: 7, eligiblePct: 75, fillDays: 30, recountDays: 90 };
  const RECOUNT_MIN = 7, RECOUNT_MAX = 365; // allowed range for "remind me to recount after N days"
  const SCRIPT_LEAD_DAYS = 7; // ask the prescriber this many days before the order date

  const pad = (n) => String(n).padStart(2, '0');
  const toStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d, 12); };
  const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return toStr(d); };
  const diff = (a, b) => Math.round((parse(b) - parse(a)) / 86400000); // days from a to b
  const maxDate = (a, b) => (!a ? b : !b ? a : a > b ? a : b);
  const val = (m, k) => (m[k] ?? DEFAULTS[k]);
  const isScheduled = (m) => !m.prn && m.perDay > 0;
  const needsScript = (m) => !!m.controlled || m.refillsLeft === 0;
  // A real calendar date written as YYYY-MM-DD (rejects 2026-02-30, '', undefined).
  const isDateStr = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && toStr(parse(s)) === s;
  const isCount = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0;

  // ---- "Every few days or weeks" schedules ----
  // perDose is taken on doseOn and every everyDays days before and after it (every 7 days = once a week,
  // every 2 = every other day). perDay is kept as the average a day (perDose / everyDays): insurance counts
  // days' supply with it, and an older copy of the app reading the same list still gets a sensible estimate.
  const EVERY_MIN = 2, EVERY_MAX = 365;
  const intervalOK = (m) => Number.isInteger(m.everyDays) && m.everyDays >= EVERY_MIN && m.everyDays <= EVERY_MAX
    && isCount(m.perDose) && m.perDose > 0 && isDateStr(m.doseOn);
  const isInterval = (m) => !m.prn && intervalOK(m);
  const mod = (a, n) => ((a % n) + n) % n;
  // The first dose day after day d (d itself not included), and the first on or after d.
  const nextDoseAfter = (m, d) => addDays(d, m.everyDays - mod(diff(m.doseOn, d), m.everyDays));
  const nextDoseFrom = (m, d) => addDays(d, mod(-diff(m.doseOn, d), m.everyDays));
  // Number of dose days in (a, b]: a count made on day a already reflects that day's dose.
  const dosesBetween = (m, a, b) => (b <= a ? 0 : Math.floor(diff(m.doseOn, b) / m.everyDays) - Math.floor(diff(m.doseOn, a) / m.everyDays));

  // ---- "Different amounts on different days" schedules ----
  // weekDoses is the amount taken on each day of the week, Sunday first (0 = none that day). perDay is kept as
  // the average a day, for the same reasons as above.
  const weekDosesOK = (w) => Array.isArray(w) && w.length === 7 && w.every(isCount) && w.some((n) => n > 0);
  const isByWeekday = (m) => !m.prn && !isInterval(m) && weekDosesOK(m.weekDoses);
  const weekTotal = (w) => w.reduce((sum, n) => sum + n, 0);
  const doseOnDay = (m, d) => m.weekDoses[parse(d).getDay()];
  // Any 7 days in a row use one week's total, so only the days left over are added one by one.
  function weekdayUsed(m, a, b) {
    const days = Math.max(0, diff(a, b)), weeks = Math.floor(days / 7);
    let used = weeks * weekTotal(m.weekDoses);
    for (let i = weeks * 7 + 1; i <= days; i++) used += doseOnDay(m, addDays(a, i));
    return used;
  }
  // The day before the first dose the count doesn't cover. (1e-9: see the floating point note in plan.)
  function weekdayRunOut(m) {
    const total = weekTotal(m.weekDoses), weeks = Math.floor(m.onHand / total + 1e-9);
    let left = m.onHand - weeks * total, d = addDays(m.countedOn, weeks * 7 + 1);
    while (doseOnDay(m, d) <= left + 1e-9) { left -= doseOnDay(m, d); d = addDays(d, 1); }
    return addDays(d, -1);
  }
  // The week grouped by amount, for describing it in words: [{ amount, days, rest }]. days are 0 (Sunday) to 6,
  // listed Monday first. The amount taken on the most days comes last, marked rest ("other days") if it covers
  // 3 days or more.
  function weekdayGroups(m) {
    const byAmount = new Map();
    for (const day of [1, 2, 3, 4, 5, 6, 0]) {
      const amount = m.weekDoses[day];
      if (!byAmount.has(amount)) byAmount.set(amount, []);
      byAmount.get(amount).push(day);
    }
    const groups = [...byAmount].map(([amount, days]) => ({ amount, days, rest: false })).sort((a, b) => a.days.length - b.days.length);
    const last = groups[groups.length - 1];
    last.rest = last.days.length >= 3;
    return groups;
  }

  // These two count real dose days; an every-day medicine just divides by the amount a day.
  const countsDoseDays = (m) => isInterval(m) || isByWeekday(m);
  // The average amount a day, whichever kind of schedule.
  const avgPerDay = (m) => (isInterval(m) ? m.perDose / m.everyDays : isByWeekday(m) ? weekTotal(m.weekDoses) / 7 : m.perDay);
  // How much is used after day a, up to and including day b.
  const usedBetween = (m, a, b) => (isInterval(m) ? m.perDose * dosesBetween(m, a, b)
    : isByWeekday(m) ? weekdayUsed(m, a, b) : m.perDay * Math.max(0, diff(a, b)));
  // Whether two versions of a medicine have the same schedule (an every-few-days schedule entered with a
  // different dose date on the same rhythm is the same schedule).
  function sameSchedule(a, b) {
    if (!!a.prn !== !!b.prn) return false;
    if (a.prn) return true;
    const ia = isInterval(a), ib = isInterval(b), wa = isByWeekday(a), wb = isByWeekday(b);
    if (ia !== ib || wa !== wb) return false;
    if (wa) return a.weekDoses.every((n, i) => n === b.weekDoses[i]);
    if (!ia) return a.perDay === b.perDay;
    return a.everyDays === b.everyDays && a.perDose === b.perDose && mod(diff(a.doseOn, b.doseOn), a.everyDays) === 0;
  }

  // Dates that follow from the last count. Does not depend on today.
  function plan(m) {
    const out = { runOut: null, orderBy: null, eligible: null, eligibleConfirmed: false, orderOn: null, callDoctor: null, tight: false, needsScript: needsScript(m) };
    if (!isScheduled(m)) return out;
    if (isInterval(m)) {
      // Doses still covered by the count; the day before the first dose that isn't covered is the run-out day.
      // (1e-9: 0.3 / 0.1 is 2.9999999999999996 in floating point, but it is 3 doses.)
      const doses = Math.floor(m.onHand / m.perDose + 1e-9);
      out.runOut = addDays(nextDoseAfter(m, m.countedOn), doses * m.everyDays - 1);
    } else if (isByWeekday(m)) out.runOut = weekdayRunOut(m);
    else out.runOut = addDays(m.countedOn, Math.floor(m.onHand / m.perDay));
    out.orderBy = addDays(out.runOut, -(val(m, 'leadDays') + val(m, 'bufferDays')));
    if (m.confirmedRefill) { out.eligible = m.confirmedRefill; out.eligibleConfirmed = true; }
    else if (m.lastFillDate) {
      // Insurance counts the days' supply of the last fill. It is saved at pickup (amount picked up divided by
      // the daily amount at that time), so changing the schedule later doesn't rewrite it. Older lists without
      // it fall back to the amount picked up, then to a full fill of fillDays.
      const supplyDays = isCount(m.lastFillDaysSupply) && m.lastFillDaysSupply > 0 ? m.lastFillDaysSupply
        : isCount(m.lastFillQty) && m.lastFillQty > 0 ? m.lastFillQty / avgPerDay(m) : val(m, 'fillDays');
      out.eligible = addDays(m.lastFillDate, Math.ceil(supplyDays * val(m, 'eligiblePct') / 100));
    }
    if (out.eligible) out.tight = out.eligible > addDays(out.runOut, -val(m, 'leadDays'));
    out.orderOn = maxDate(out.orderBy, out.eligible);
    if (out.needsScript) out.callDoctor = addDays(out.orderOn, -SCRIPT_LEAD_DAYS);
    return out;
  }

  // What the card shows on day t.
  // action: the card's label: 'order' | 'script' | 'soon' | 'ok', the refill stage 'requested' | 'ready',
  //   or 'expired' | 'expiring'.
  // refillStage: 'requested' | 'ready' | undefined. Kept separately from action, so a refill already in
  //   progress still shows (and keeps its buttons) when expiry takes over the label.
  const EXPIRY_SOON_DAYS = 30;
  function live(m, t) {
    const out = baseLive(m, t);
    out.supply = out.action; // what the supply alone calls for, before a refill stage or expiry takes over the label
    // Expiry (optional): an expired medicine is always urgent; one expiring within 30 days is 'soon'
    // unless something more urgent is already showing.
    if (isDateStr(m.expiresOn)) {
      out.expiresIn = diff(t, m.expiresOn);
      if (isScheduled(m) && out.p.runOut && out.expiresIn >= 0 && m.expiresOn < out.p.runOut) out.expiresBeforeRunOut = true;
    }
    const expired = out.expiresIn != null && out.expiresIn < 0;
    const expiring = out.expiresIn != null && !expired && out.expiresIn <= EXPIRY_SOON_DAYS;
    const stage = m.refill && m.refill.stage;
    if (stage === 'requested' || stage === 'ready') {
      // A refill in progress is not a refill in hand: it stays urgent when the supply is about to run out.
      const urgent = isScheduled(m) ? out.daysLeft <= val(m, 'leadDays') : m.onHand <= 0;
      out.refillStage = stage;
      out.stageUrgent = urgent; // urgent because of the supply itself (not because of expiry)
      out.status = urgent ? 'now' : 'soon';
      out.action = stage;
      out.stageSince = stage === 'ready' ? m.refill.readyOn : m.refill.requestedOn;
      out.stageDays = out.stageSince ? diff(out.stageSince, t) : 0;
    }
    if (expired) { out.status = 'now'; out.action = 'expired'; }
    else if (expiring && out.status === 'ok') { out.status = 'soon'; out.action = 'expiring'; }
    return out;
  }
  function baseLive(m, t) {
    const p = plan(m);
    if (!isScheduled(m)) {
      const low = m.minCount != null && m.onHand <= m.minCount;
      const near = m.minCount != null && m.onHand <= m.minCount * 1.5;
      const action = low ? (p.needsScript ? 'script' : 'order') : near ? 'soon' : 'ok';
      return { est: m.onHand, daysLeft: null, status: low ? 'now' : near ? 'soon' : 'ok', action, p };
    }
    const est = estimateOn(m, t);
    let status, action;
    if (p.orderOn <= t || (p.tight && p.orderBy <= t)) { status = 'now'; action = 'order'; }
    else if (p.needsScript && p.callDoctor <= t) { status = 'now'; action = 'script'; }
    else if (diff(t, p.orderOn) <= 14) { status = 'soon'; action = 'soon'; }
    else { status = 'ok'; action = 'ok'; }
    const daysLeft = countsDoseDays(m) ? Math.max(0, diff(t, p.runOut)) : Math.floor(est / m.perDay);
    return { est, daysLeft, status, action, p };
  }

  // Estimated count on date d (used when recording a refill or recount on a past or present date).
  function estimateOn(m, d) {
    return isScheduled(m) ? Math.max(0, m.onHand - usedBetween(m, m.countedOn, d)) : m.onHand;
  }

  // What "Picked up a refill" suggests: one full fill at the daily amount, to 2 decimal places
  // (1.25 mL a day for 30 days suggests 37.5, not 38). For every-few-days medicines, whole doses
  // (a 30-day fill of a weekly tablet suggests 4). With different amounts by day, the nearest whole number
  // except for mL (9 tablets a week for 30 days suggests 39, not 38.57). Blank for as-needed medicines.
  const round2 = (n) => Math.round(n * 100) / 100;
  function suggestedPickup(m) {
    if (isInterval(m)) return round2(m.perDose * Math.max(1, Math.round(val(m, 'fillDays') / m.everyDays)));
    if (isByWeekday(m)) {
      const amount = avgPerDay(m) * val(m, 'fillDays');
      return m.unit === 'mL' ? round2(amount) : Math.max(1, Math.round(amount));
    }
    return isScheduled(m) ? round2(m.perDay * val(m, 'fillDays')) : '';
  }

  // The changes "Picked up a refill" makes: the count becomes the estimate on that day plus what was picked up.
  // countedOn moves (it's the starting point for the countdown), but verifiedOn does NOT: nobody physically
  // counted what was already left, so the "time for a recount" reminder keeps its date.
  function applyPickup(m, qty, d) {
    const out = {
      onHand: estimateOn(m, d) + qty, countedOn: d, verifiedOn: m.verifiedOn ?? m.countedOn,
      lastFillDate: d, lastFillQty: qty, lastFillDaysSupply: isScheduled(m) ? qty / avgPerDay(m) : null,
      confirmedRefill: null, refill: null,
    };
    if (typeof m.refillsLeft === 'number' && !m.controlled) out.refillsLeft = Math.max(0, m.refillsLeft - 1);
    return out;
  }

  // ---- Counts drift: when was this last counted by hand? ----
  // verifiedOn is the last physical count (a pickup moves countedOn but not verifiedOn); older lists only have countedOn.
  const lastCounted = (m) => (isDateStr(m.verifiedOn) ? m.verifiedOn : m.countedOn);
  // Scheduled medicines only: their count is an estimate that drifts with missed or extra doses.
  // due: it has been at least recountDays (default 90) since the last hand count.
  function recountDue(m, t) {
    if (!isScheduled(m)) return null;
    const since = lastCounted(m), days = diff(since, t);
    return { since, days, due: days >= val(m, 'recountDays') };
  }
  // "today", "yesterday", "5 days ago", "about 3 weeks ago", "about 4 months ago".
  function agoText(from, t) {
    const n = diff(from, t);
    if (n <= 0) return 'today';
    if (n === 1) return 'yesterday';
    if (n < 14) return `${n} days ago`;
    if (n < 60) return `about ${Math.round(n / 7)} weeks ago`;
    if (n < 730) return `about ${Math.round(n / 30.44)} months ago`;
    return `about ${Math.round(n / 365.25)} years ago`;
  }

  // ---- What needs doing today ----
  // rows: [{ m, l }] for medicines shown as normal cards (l = live(m, t)); broken: [{ m, why }] for "Needs fixing" cards.
  // Returns [{ id, kind, days? }], most pressing first. kind:
  //   'order'    call the pharmacy to reorder          'script'  contact the prescriber (new prescription needed)
  //   'check'    a refill requested 5+ days ago, or the supply is about to run out while it's requested
  //   'pickup'   a refill is ready                     'expired' replace an expired medicine
  //   'fix'      a damaged entry                       'recount' time for a hand count (only when nothing else is due for it)
  const STALE_REQUEST_DAYS = 5;
  const TODO_RANK = { order: 0, script: 0, check: 1, pickup: 2, fix: 3, expired: 4, recount: 5 };
  function todoList(rows, broken, t) {
    const out = [];
    for (const { m, why } of broken || []) out.push({ id: m.id, kind: 'fix', why });
    for (const { m, l } of rows || []) {
      const before = out.length;
      if (l.refillStage === 'ready') out.push({ id: m.id, kind: 'pickup', days: l.stageDays });
      else if (l.refillStage === 'requested') { if (l.stageDays >= STALE_REQUEST_DAYS || l.stageUrgent) out.push({ id: m.id, kind: 'check', days: l.stageDays }); }
      else if (l.supply === 'order' || l.supply === 'script') out.push({ id: m.id, kind: l.p.needsScript ? 'script' : 'order' });
      if (l.expiresIn != null && l.expiresIn < 0) out.push({ id: m.id, kind: 'expired' });
      const rc = out.length === before ? recountDue(m, t) : null;
      if (rc && rc.due) out.push({ id: m.id, kind: 'recount', days: rc.days });
    }
    return out.map((x, i) => [x, i]).sort((a, b) => TODO_RANK[a[0].kind] - TODO_RANK[b[0].kind] || a[1] - b[1]).map((x) => x[0]);
  }

  // ---- Checking saved lists and backup files: the same rules for both ----

  // Fixes the optional fields of one medicine that are broken (a bad date, a negative number, a refill
  // marked ready with no date). Never changes the name, person or count. The only schedule change: an
  // every-few-days or by-weekday schedule sets the average a day (perDay) to match it, and a broken or
  // as-needed one is dropped, leaving the average a day. Returns a copy.
  function normalizeMed(m) {
    const c = { ...m, prn: m.prn === true };
    if (c.prn && c.perDay == null) c.perDay = 0;
    if (c.everyDays != null || c.perDose != null || c.doseOn != null) {
      if (!c.prn && intervalOK(c)) c.perDay = c.perDose / c.everyDays;
      else { delete c.everyDays; delete c.perDose; delete c.doseOn; }
    }
    if (c.weekDoses != null) {
      // A copy of the app from before weekDoses existed changes the schedule but leaves weekDoses behind. So an
      // every-few-days schedule, or an average that no longer matches the week, is the newer choice and wins.
      const avg = isByWeekday(c) ? weekTotal(c.weekDoses) / 7 : null;
      if (avg != null && (!isCount(c.perDay) || Math.abs(c.perDay - avg) < 1e-6)) { c.weekDoses = [...c.weekDoses]; c.perDay = avg; }
      else delete c.weekDoses;
    }
    for (const k of ['lastFillDate', 'confirmedRefill', 'verifiedOn', 'expiresOn']) if (c[k] != null && !isDateStr(c[k])) c[k] = null;
    for (const k of ['minCount', 'lastFillQty', 'lastFillDaysSupply']) if (c[k] != null && !isCount(c[k])) c[k] = null;
    if (c.refillsLeft != null) c.refillsLeft = isCount(c.refillsLeft) ? Math.floor(c.refillsLeft) : null; // refills are whole numbers
    for (const k of ['leadDays', 'bufferDays']) if (c[k] != null && !isCount(c[k])) delete c[k];
    if (c.fillDays != null && !(isCount(c.fillDays) && c.fillDays > 0)) delete c.fillDays; // 0 days would mean "refill at once"
    if (c.eligiblePct != null && !(isCount(c.eligiblePct) && c.eligiblePct >= 50 && c.eligiblePct <= 100)) delete c.eligiblePct;
    if (c.recountDays != null) { if (isCount(c.recountDays) && c.recountDays >= RECOUNT_MIN && c.recountDays <= RECOUNT_MAX) c.recountDays = Math.round(c.recountDays); else delete c.recountDays; }
    if (c.refill) {
      const r = c.refill;
      if (!(r && ['requested', 'ready'].includes(r.stage) && isDateStr(r.requestedOn))) c.refill = null;
      else if (r.stage === 'ready' && !isDateStr(r.readyOn)) c.refill = { stage: 'requested', requestedOn: r.requestedOn }; // "ready" with no date: back to requested
    }
    return c;
  }

  // Why a medicine can't be shown as a normal card, or null if it can.
  // fatal: its count or schedule can't be worked out. A backup leaves it out; a list already on the phone
  //   keeps it and shows a "Needs fixing" card, so nothing is lost.
  // not fatal: an as-needed medicine with no reorder number. Kept, and shown as "Needs fixing" so one can be set.
  function medProblem(m, personIds) {
    if (!m || typeof m !== 'object') return { fatal: true, why: 'unreadable' };
    if (typeof m.name !== 'string' || !m.name.trim()) return { fatal: true, why: 'unnamed' };
    if (personIds && !personIds.has(m.personId)) return { fatal: true, why: 'no-person' };
    if (!isDateStr(m.countedOn) || !isCount(m.onHand)) return { fatal: true, why: 'count' };
    if (m.prn === true) {
      if (m.perDay != null && !isCount(m.perDay)) return { fatal: true, why: 'schedule' };
      if (!isCount(m.minCount)) return { fatal: false, why: 'no-reorder-number' };
    } else if (!(isCount(m.perDay) && m.perDay > 0)) return { fatal: true, why: 'schedule' };
    return null;
  }

  // Checks a whole list. Every person and medicine ends up with its own id (edit and refill buttons find
  // medicines by id, so two sharing one could change the wrong entry): a later duplicate person is left out
  // (their medicines stay with the first), and a medicine with a missing or repeated id gets a new one.
  // keepBroken: true for the list on this phone (damaged medicines are kept, to be fixed on screen);
  //             false for a backup file (they are left out and counted in `skipped`).
  const defaultId = () => 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  function cleanList(data, newId = defaultId, { keepBroken = false } = {}) {
    const people = [], meds = [], personIds = new Set(), medIds = new Set();
    let skipped = 0, repaired = 0;
    for (const p of Array.isArray(data.people) ? data.people : []) {
      const hasId = p && typeof p.id === 'string' && p.id && !personIds.has(p.id);
      const named = hasId && typeof p.name === 'string' && p.name.trim();
      if (!hasId || (!named && !keepBroken)) { skipped++; continue; }
      personIds.add(p.id);
      people.push({ ...p, name: named ? p.name.trim().slice(0, 40) : 'Unnamed person', allergies: typeof p.allergies === 'string' ? p.allergies : '' });
    }
    for (const raw of Array.isArray(data.meds) ? data.meds : []) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { skipped++; continue; }
      const m = normalizeMed(raw);
      const problem = medProblem(m, personIds);
      if (problem && problem.fatal && !keepBroken) { skipped++; continue; }
      if (typeof m.id !== 'string' || !m.id || medIds.has(m.id)) { m.id = newId(); repaired++; }
      medIds.add(m.id);
      meds.push(m);
    }
    return { people, meds, skipped, repaired };
  }
  // A backup file: damaged entries are left out.
  const cleanBackupData = (data, newId) => cleanList(data, newId, { keepBroken: false });

  // Reads the list saved on this phone. Returns { ok: true, data } or { ok: false } when the text
  // can't be read as a Medicine Shelf list (so the caller can keep it instead of overwriting it).
  function parseSaved(raw) {
    try {
      const d = JSON.parse(raw);
      if (d && typeof d === 'object' && !Array.isArray(d) && Array.isArray(d.people ?? []) && Array.isArray(d.meds ?? [])) return { ok: true, data: d };
    } catch (e) { /* fall through */ }
    return { ok: false };
  }

  // The list from before a Restore or Erase is kept for this many days so it can be brought back.
  const UNDO_DAYS = 7;
  function previousOffered(prev, t) {
    return !!(prev && isDateStr(prev.savedOn) && prev.data && Array.isArray(prev.data.people) && prev.data.people.length
      && diff(prev.savedOn, t) >= 0 && diff(prev.savedOn, t) <= UNDO_DAYS);
  }

  const api = { EVERY_MIN, EVERY_MAX, weekDosesOK, weekTotal, isByWeekday, weekdayGroups, countsDoseDays, isInterval, nextDoseAfter, nextDoseFrom, dosesBetween, avgPerDay, sameSchedule, RECOUNT_MIN, RECOUNT_MAX, STALE_REQUEST_DAYS, lastCounted, recountDue, agoText, todoList, EXPIRY_SOON_DAYS, parseSaved, previousOffered, UNDO_DAYS, DEFAULTS, SCRIPT_LEAD_DAYS, pad, toStr, parse, addDays, diff, maxDate, val, isScheduled, needsScript, plan, live, estimateOn, applyPickup, suggestedPickup, round2, isDateStr, isCount, normalizeMed, medProblem, cleanList, cleanBackupData };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.ShelfMath = api;
})(typeof window !== 'undefined' ? window : globalThis);
