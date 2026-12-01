// The balance as of a fixed day («Saldo per Stichtag», internally «carry»; store.js isCarry, time.js
// carryTotal, rollCarry): its own record under one fixed id, invisible to every reader of punches and
// absences; only the «Total» adds it, counting strictly from the day after; the app rolls the day forward.
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  buildDays,
  zonedToEpoch,
  balance,
  weeklyHours,
  monthlyHours,
  creditByDay,
  offByDay,
  directions,
  currentState,
  dayView,
  stats,
  carryTotal,
  strictBalance,
  carryRollDay,
  rollCarry,
  CARRY_ROLL_MONTHS,
  endOfLastMonth,
  workdays,
  daysBetween,
  parseSignedDur,
  addDays,
  addMonths,
  weekStart,
} from '../../public/js/time.js';
import {
  Store,
  isCarry,
  isAbsence,
  isExpired,
  carryProblem,
  carryOldestDay,
  oldestDay,
  CARRY_MAX_MIN,
  RETENTION_DAYS,
  IDLE_DAYS,
} from '../../public/js/store.js';
import { planImport, planAbsences } from '../../public/js/importcsv.js';
import { mergeDecision } from '../../public/js/merge.js';
import { ApiError, OfflineError } from '../../public/js/api.js';
import { createAccount, decryptRecord, newId, jsonSize, SETTINGS_ID, CARRY_ID, PLAINTEXT_SIZE } from '../../public/js/crypto.js';

const TZ = 'Europe/Zurich';
const LONG_TZ = 'America/Argentina/ComodRivadavia'; // the longest IANA name
const H = 3600_000;
const MIN = 60_000;
const DAY = 86_400_000;
const at = (y, m, d, h, mi = 0) => zonedToEpoch(y, m, d, h, mi, TZ);
const USER = 'carry.test';

let KEY;
beforeAll(async () => {
  KEY = (await createAccount(USER, 'eine-lange-passphrase', { iterations: 1000 })).key;
});

function fakeDb() {
  const s = { kv: new Map(), records: new Map(), outbox: new Map() };
  const put = (st, v, k) => void s[st].set(st === 'kv' ? k : v.id, v);
  return {
    s,
    get: async (st, k) => s[st].get(k),
    put: async (st, v, k) => put(st, v, k),
    del: async (st, k) => void s[st].delete(k),
    all: async (st) => [...s[st].values()],
    kvGet: async (k) => s.kv.get(k),
    kvSet: async (k, v) => void s.kv.set(k, v),
  };
}

function fakeServer(clock) {
  const records = new Map();
  let seq = 0;
  const deleted = [];
  const puts = [];
  return {
    records,
    deleted,
    puts,
    online: true,
    api: {
      ApiError,
      OfflineError,
      async putRecord(id, data) {
        puts.push(id);
        records.set(id, { data, seq: ++seq });
        return { ok: true, seq };
      },
      async deleteRecord(id) {
        deleted.push(id);
        records.delete(id);
        return { ok: true };
      },
      async getRecords(since) {
        const all = [...records].map(([id, r]) => ({ id, ...r })).filter((r) => r.seq > since).sort((a, b) => a.seq - b.seq);
        return { records: all, seq: Math.max(since, seq), more: false, now: clock.now };
      },
    },
  };
}

async function idle(st) {
  for (let i = 0; i < 500; i++) {
    await new Promise((r) => setTimeout(r, 2));
    if (!st.syncing && !st.again) return;
  }
  throw new Error('store never became idle');
}

const device = (clock, server, tz = TZ) => new Store(USER, KEY, { db: fakeDb(), api: server.api, now: () => clock.now, tz: () => tz });

/** Punch a whole working day: in at `from`, out at `to` (hours, whole minutes). */
async function workDay(st, y, m, d, from, to) {
  await st.write(newId(), { ts: at(y, m, d, from), tz: TZ, note: '', del: false });
  await st.write(newId(), { ts: at(y, m, d, to), tz: TZ, note: '', del: false });
}

/** The three balance cards exactly as renderNerd() computes them. */
function cards(st, now) {
  const today = st.dayOf(now, TZ);
  const days = buildDays(st.list(), now, st.dayStart, TZ);
  const target = st.settings.weekHours;
  const abs = st.absences();
  const credits = creditByDay(abs, target);
  const offs = offByDay(abs, target);
  const { y, m } = { y: today.slice(0, 4), m: today.slice(5, 7) };
  return [weekStart(today), `${y}-${m}-01`, addDays(addMonths(today, -12), 1)].map((from) => balance(days, target, from, today, credits, offs));
}

describe('the carry record', () => {
  it('one fixed id next to the settings, an ordinary record id for the server', () => {
    expect(CARRY_ID).toBe('0'.repeat(31) + '1');
    expect(CARRY_ID).toMatch(/^[0-9a-f]{32}$/); // src/api.js RECORD_ID
    expect(CARRY_ID).not.toBe(SETTINGS_ID);
    expect(isCarry({ kind: 'carry' })).toBe(true);
    expect(isCarry({ kind: 'absence' })).toBe(false);
    expect(isCarry(null)).toBe(false);
    expect(isAbsence({ kind: 'carry' })).toBe(false);
  });

  it('plaintext { v, kind, day, min, ts, tz, del: true, gone, mod }; fits 256 bytes at the extremes', async () => {
    const clock = { now: at(2026, 12, 1, 12) };
    const server = fakeServer(clock);
    const st = device(clock, server, LONG_TZ);
    await st.sync();
    for (const min of [CARRY_MAX_MIN, -CARRY_MAX_MIN]) {
      await st.setCarry({ day: '2026-08-31', min });
      await idle(st);
      const data = server.records.get(CARRY_ID).data;
      expect(data).toHaveLength(379); // the one fixed record size
      const plain = await decryptRecord(KEY, USER, CARRY_ID, data);
      expect(Object.keys(plain).sort()).toEqual(['day', 'del', 'gone', 'kind', 'min', 'mod', 'ts', 'tz', 'v']);
      expect(plain).toMatchObject({ v: 1, kind: 'carry', day: '2026-08-31', min, tz: LONG_TZ, del: true, gone: false });
      expect(plain.ts).toBe(zonedToEpoch(2026, 8, 31, 12, 0, LONG_TZ)); // noon of the day
      expect(jsonSize(plain)).toBeLessThan(PLAINTEXT_SIZE);
    }
    // the largest numbers any field can take still fit, with room to spare
    const worst = { kind: 'carry', day: '2026-08-31', min: -CARRY_MAX_MIN, ts: 9_999_999_999_999, tz: LONG_TZ, del: true, gone: false, v: 1, mod: 9_999_999_999_999 };
    expect(jsonSize(worst)).toBe(158);
    expect(jsonSize(worst)).toBeLessThanOrEqual(PLAINTEXT_SIZE);
  });

  it('writing the carry writes exactly one record, its own; punches, absences and settings stay byte for byte', async () => {
    const clock = { now: at(2026, 12, 1, 18) };
    const server = fakeServer(clock);
    const st = device(clock, server);
    await st.sync();
    await workDay(st, 2026, 11, 30, 8, 17);
    await st.addAbsence({ day: '2026-11-27', type: 'vacation' });
    await st.saveSettings({ weekHours: 40 });
    await idle(st);
    const before = new Map([...server.records].map(([id, r]) => [id, r.data]));
    const local = new Map(st.raw);
    server.puts.length = 0;
    await st.setCarry({ day: '2026-10-31', min: 71 * 60 + 27 });
    await idle(st);
    await st.setCarry({ day: '2026-10-31', min: -5 });
    await idle(st);
    await st.removeCarry();
    await idle(st);
    expect(new Set(server.puts)).toEqual(new Set([CARRY_ID]));
    for (const [id, data] of before) expect(server.records.get(id).data, id).toBe(data);
    for (const [id, data] of local) expect(st.raw.get(id), id).toBe(data);
    expect(server.records.size).toBe(before.size + 1);
  });

  it('only under its id, and its id holds nothing else', async () => {
    const clock = { now: at(2026, 12, 1, 12) };
    const st = device(clock, fakeServer(clock));
    await st.sync();
    await expect(st.write(newId(), { kind: 'carry', day: '2026-08-31', min: 1, ts: at(2026, 8, 31, 12), tz: TZ, gone: false })).rejects.toThrow('bad_id');
    await expect(st.write(CARRY_ID, { ts: at(2026, 11, 30, 8), tz: TZ, note: '', del: false })).rejects.toThrow('bad_id');
    expect(st.entries.size).toBe(0);
  });
});

describe('limits', () => {
  const clock = { now: at(2026, 12, 1, 12) };
  it('at most 9999 hours either way, whole minutes', async () => {
    const st = device(clock, fakeServer(clock));
    await st.sync();
    await st.setCarry({ day: '2026-08-31', min: CARRY_MAX_MIN });
    await st.setCarry({ day: '2026-08-31', min: -CARRY_MAX_MIN });
    await expect(st.setCarry({ day: '2026-08-31', min: CARRY_MAX_MIN + 1 })).rejects.toThrow('carry_range');
    await expect(st.setCarry({ day: '2026-08-31', min: -CARRY_MAX_MIN - 1 })).rejects.toThrow('carry_range');
    await expect(st.setCarry({ day: '2026-08-31', min: 1.5 })).rejects.toThrow('carry_range');
    await expect(st.setCarry({ day: '2026-08-31', min: NaN })).rejects.toThrow('carry_range');
    expect(st.carry).toMatchObject({ min: -CARRY_MAX_MIN });
  });

  it('a day not in the future and not older than the roll day (so a carry just set never rolls at once)', async () => {
    const st = device(clock, fakeServer(clock));
    await st.sync();
    const oldest = carryOldestDay('2026-12-01');
    expect(oldest).toBe(carryRollDay('2026-12-01'));
    expect(oldest).toBe('2026-02-28'); // December → the end of February, ten months before
    await st.setCarry({ day: '2026-12-01', min: 1 }); // today
    await expect(st.setCarry({ day: '2026-12-02', min: 1 })).rejects.toThrow('too_far');
    await st.setCarry({ day: oldest, min: 1 });
    await expect(st.setCarry({ day: addDays(oldest, -1), min: 1 })).rejects.toThrow('too_old');
    await expect(st.setCarry({ day: '2026-02-30', min: 1 })).rejects.toThrow('bad_day');
    expect(carryProblem({ day: '2026-08-31', min: 0 }, '2026-12-01', oldest)).toBe(null);
    expect(st.carry).toMatchObject({ day: oldest });
  });

  it('a record of another client that breaks the limits is no carry (never shown or added)', async () => {
    const st = device(clock, fakeServer(clock));
    st.entries.set(CARRY_ID, { id: CARRY_ID, kind: 'carry', day: '2026-08-31', min: CARRY_MAX_MIN + 1, del: true, gone: false });
    expect(st.carry).toBe(null);
    st.entries.set(CARRY_ID, { id: CARRY_ID, kind: 'carry', day: 'x', min: 5, del: true, gone: false });
    expect(st.carry).toBe(null);
    st.entries.set(CARRY_ID, { id: CARRY_ID, kind: 'carry', day: '2026-08-31', min: 5, del: true, gone: false });
    expect(st.carry).toMatchObject({ min: 5 });
  });
});

describe('every reader ignores the carry', () => {
  it('punch list, day count, pairing, directions, start state, day view, statistics, import planning, an old client', async () => {
    const clock = { now: at(2026, 12, 1, 18) };
    const server = fakeServer(clock);
    const st = device(clock, server);
    await st.sync();
    await workDay(st, 2026, 11, 30, 8, 12);
    await st.addAbsence({ day: '2026-11-27', type: 'sick' });
    const before = {
      list: st.list(),
      absences: st.absences(),
      days: buildDays(st.list(), clock.now, 0, TZ),
      entriesAsPunches: buildDays([...st.entries.values()], clock.now, 0, TZ),
    };
    // a carry on a day with punches: still no punch, no absence, no place of the day's 12
    await st.setCarry({ day: '2026-11-30', min: 600 });
    await idle(st);
    expect(st.list()).toEqual(before.list);
    expect(st.absences()).toEqual(before.absences);
    expect(st.countDay('2026-11-30')).toBe(2);
    expect(st.dayRecords('2026-11-30')).toBe(2);
    // the readers that take every entry, as an old client's list() would (a tombstone is skipped)
    const all = [...st.entries.values()];
    expect(buildDays(all, clock.now, 0, TZ)).toEqual(before.entriesAsPunches);
    expect(directions(all).size).toBe(2);
    expect(currentState(all, clock.now, TZ).punchesToday).toBe(0);
    expect(dayView(all, clock.now, { day: '2026-11-30', oldest: '2025-11-01', tz: TZ }).punches).toHaveLength(2);
    expect(stats(st.list(), buildDays(st.list(), clock.now, 0, TZ))).toEqual(stats(before.list, before.days));
    // a client before the carry: list() = entries without del, absences = kind absence
    expect(all.filter((e) => !e.del)).toEqual(before.list.map((e) => st.entries.get(e.id)));
    expect(all.filter((e) => isAbsence(e) && !e.gone)).toHaveLength(1);
    // import planning sees the punches only
    const plan = planImport([{ ts: at(2026, 11, 30, 8), tz: TZ, note: '' }, { ts: at(2026, 11, 26, 8), tz: TZ, note: '' }], st.list(), {
      now: clock.now,
      oldestDay: '2025-11-01',
      dayStart: 0,
      maxPerDay: 12,
      placesTaken: (d) => st.dayRecords(d),
    });
    expect(plan).toMatchObject({ dup: 1, days: 1 });
    expect(planAbsences([{ day: '2026-11-26', type: 'vacation', half: false, note: '' }], st.absences(), { today: '2026-12-01', oldestDay: '2025-11-01', aheadDays: 31, maxPerDay: 12, placesTaken: () => 0, calendar: () => [] }).add).toHaveLength(1);
  });

  it('expires with its day, like an absence (whole calendar day, not the night-shift day)', async () => {
    const e = { kind: 'carry', ts: zonedToEpoch(2025, 11, 5, 12, 0, TZ), tz: TZ, day: '2025-11-05' };
    const lastKept = zonedToEpoch(2026, 12, 5, 23, 0, TZ); // day + 395
    expect(isExpired(e, lastKept, TZ, 13 * 60)).toBe(false);
    expect(isExpired(e, zonedToEpoch(2026, 12, 6, 1, 0, TZ), TZ, 13 * 60)).toBe(true); // day + 396
    // in the store (a device that never rolled it): purged and hard-deleted on the server like any record
    const clock = { now: at(2026, 12, 1, 12) };
    const server = fakeServer(clock);
    const st = device(clock, server);
    await st.sync();
    await st.setCarry({ day: carryOldestDay('2026-12-01'), min: 90 });
    await idle(st);
    clock.now += RETENTION_DAYS * DAY;
    await st.sync();
    await idle(st);
    expect(st.carry).toBe(null);
    expect(st.entries.has(CARRY_ID)).toBe(false);
    expect(server.deleted).toContain(CARRY_ID);
  });
});

describe('Total', () => {
  // November 2026: Mon 2 … Mon 30; 40 h a week = 8 h a day.
  const now = at(2026, 12, 1, 18); // Tuesday evening
  const punches = [];
  let n = 0;
  const p = (ts) => punches.push({ id: `p${++n}`, ts, tz: TZ, note: '', del: false, mod: 1 });
  for (const d of [2, 3, 4, 5, 6, 9, 10]) {
    p(at(2026, 11, d, 8));
    p(at(2026, 11, d, 17)); // 9 h: +1 h a day
  }
  p(at(2026, 12, 1, 8));
  p(at(2026, 12, 1, 15)); // 7 h today: −1 h
  const days = buildDays(punches, now, 0, TZ);

  it('= carry + the balance from the day after the carry day up to and including today', () => {
    const carry = { day: '2026-11-04', min: 71 * 60 + 27 };
    const tot = carryTotal(carry, days, 40, '2026-12-01');
    const since = balance(days, 40, '2026-11-05', '2026-12-01');
    expect(tot.carry).toBe(carry.min * MIN);
    expect(tot.total).toBe(carry.min * MIN + since.diff);
    // 5., 6., 9., 10. Nov +1 h each, 11.–30. Nov: 14 workdays × −8 h, 1 Dec −1 h
    expect(since.diff).toBe((4 - 14 * 8 - 1) * H);
    // a carry of today: nothing after it yet
    expect(carryTotal({ day: '2026-12-01', min: -30 }, days, 40, '2026-12-01').total).toBe(-30 * MIN);
  });

  it('with absences and holidays: the same credits as the cards', () => {
    const abs = [{ day: '2026-11-11', type: 'vacation', half: false }, { day: '2026-11-12', type: 'holiday', half: false }];
    const credits = creditByDay(abs, 40);
    const offs = offByDay(abs, 40);
    const tot = carryTotal({ day: '2026-11-04', min: 0 }, days, 40, '2026-12-01', credits, offs);
    expect(tot.total).toBe(balance(days, 40, '2026-11-05', '2026-12-01', credits, offs).diff);
    expect(tot.total - carryTotal({ day: '2026-11-04', min: 0 }, days, 40, '2026-12-01').total).toBe(16 * H);
  });

  it('the week, month and 12-month cards do not change when a carry exists', async () => {
    const clock = { now: at(2026, 12, 1, 18) };
    const server = fakeServer(clock);
    const st = device(clock, server);
    await st.sync();
    await workDay(st, 2026, 11, 2, 8, 17);
    await workDay(st, 2026, 11, 30, 8, 16);
    await workDay(st, 2026, 12, 1, 8, 15);
    await st.addAbsence({ day: '2026-11-27', type: 'vacation' });
    await idle(st);
    const without = cards(st, clock.now);
    await st.setCarry({ day: '2026-10-31', min: 71 * 60 + 27 });
    await idle(st);
    expect(cards(st, clock.now)).toEqual(without);
    // nor the charts' totals
    const d = buildDays(st.list(), clock.now, 0, TZ);
    expect(weeklyHours(d, '2026-12-01', 13)).toEqual(weeklyHours(buildDays(st.list(), clock.now, 0, TZ), '2026-12-01', 13));
    expect(monthlyHours(d, '2026-12-01', 13, 42).map((x) => x.sum)).toEqual(monthlyHours(buildDays(st.list(), clock.now, 0, TZ), '2026-12-01', 13, 42).map((x) => x.sum));
  });

  it('strictly from the day after the fixed day: days without any data count their target too', () => {
    // fixed day 2026-10-23 (Fri); the first punch only on 2 Nov: balance() would start there, the Total not
    const carry = { day: '2026-10-23', min: 0 };
    const strict = carryTotal(carry, days, 40, '2026-12-01');
    const loose = balance(days, 40, '2026-10-24', '2026-12-01');
    expect(loose.from).toBe('2026-11-02');
    expect(strict.from).toBe('2026-10-24');
    expect(strict.total - loose.diff).toBe(-5 * 8 * H); // 26.–30. Oct: five empty working days
    expect(strict.target).toBe(workdays('2026-10-24', '2026-12-01') * 8 * H);
  });
});

describe('two devices', () => {
  it('removing (gone) reaches the other device; the record stays a tombstone for old clients', async () => {
    const clock = { now: at(2026, 12, 1, 12) };
    const server = fakeServer(clock);
    const a = device(clock, server);
    const b = device(clock, server);
    await a.sync();
    await a.setCarry({ day: '2026-08-31', min: 4287 });
    await idle(a);
    await b.sync();
    expect(b.carry).toMatchObject({ day: '2026-08-31', min: 4287 });
    clock.now += MIN;
    await b.removeCarry();
    await idle(b);
    await a.sync();
    expect(a.carry).toBe(null);
    const plain = await decryptRecord(KEY, USER, CARRY_ID, server.records.get(CARRY_ID).data);
    expect(plain).toMatchObject({ kind: 'carry', del: true, gone: true, min: 0 });
    // set again after removing: the same id, live again
    clock.now += MIN;
    await a.setCarry({ day: '2026-09-30', min: -60 });
    await idle(a);
    await b.sync();
    expect(b.carry).toMatchObject({ day: '2026-09-30', min: -60, gone: false });
  });

  it('last write wins, also when both wrote offline; never two carries', async () => {
    const clock = { now: at(2026, 12, 1, 12) };
    const server = fakeServer(clock);
    const a = device(clock, server);
    const b = device(clock, server);
    await a.sync();
    await b.sync();
    // both offline: a first, b a minute later
    const real = server.api.putRecord;
    server.api.putRecord = async () => {
      throw new OfflineError();
    };
    await a.setCarry({ day: '2026-08-31', min: 100 });
    clock.now += MIN;
    await b.setCarry({ day: '2026-09-30', min: -200 });
    await idle(a);
    await idle(b);
    server.api.putRecord = real;
    // b comes online first, then a: a's older write must not win
    await b.sync();
    await a.sync();
    await idle(a);
    await b.sync();
    for (const st of [a, b]) expect(st.carry).toMatchObject({ day: '2026-09-30', min: -200 });
    expect([...server.records.keys()].filter((id) => id === CARRY_ID)).toHaveLength(1);
    expect(mergeDecision({ mod: 1 }, true, { mod: 2 })).toBe('take-remote');
  });
});

describe('typing a carry (import field)', () => {
  it('±h:mm, h alone, both minus signs; anything else is refused', () => {
    expect(parseSignedDur('+71:27')).toBe(4287);
    expect(parseSignedDur('71:27')).toBe(4287);
    expect(parseSignedDur(' -4:05 ')).toBe(-245);
    expect(parseSignedDur('−4:05')).toBe(-245);
    expect(parseSignedDur('12')).toBe(720);
    expect(parseSignedDur('-0:00')).toBe(0);
    expect(parseSignedDur('9999:59')).toBe(9999 * 60 + 59);
    for (const bad of ['', '4:60', '4:5', '1,5', '12345', 'abc', '+-1:00', '1:00h']) expect(parseSignedDur(bad), bad).toBe(null);
  });
});

describe('strict anchor: the Total is additive', () => {
  // 2026: worked days from January to today (1 Dec) with gaps: all of August empty, every 7th working
  // day empty, odd minutes; absences (whole, half, holiday, comp) also right at cut days. 42 h a week.
  const today = '2026-12-01';
  const now = at(2026, 12, 1, 18);
  const punches = [];
  let n = 0;
  let k = 0;
  for (let d = '2026-01-05'; d <= today; d = addDays(d, 1)) {
    const [y, m, dd] = d.split('-').map(Number);
    const wd = new Date(Date.UTC(y, m - 1, dd)).getUTCDay();
    if (wd === 0 || wd === 6 || m === 8) continue;
    if (++k % 7 === 0) continue;
    punches.push({ id: `s${++n}`, ts: at(y, m, dd, 7, k % 13), tz: TZ, note: '', del: false, mod: 1 });
    punches.push({ id: `s${++n}`, ts: at(y, m, dd, 16, (k * 7) % 59), tz: TZ, note: '', del: false, mod: 1 });
  }
  const days = buildDays(punches, now, 0, TZ);
  const abs = [
    { day: '2026-03-02', type: 'vacation', half: false },
    { day: '2026-03-03', type: 'sick', half: true },
    { day: '2026-04-03', type: 'holiday', half: false }, // a Friday holiday
    { day: '2026-06-30', type: 'comp', half: false },
    { day: '2026-07-31', type: 'vacation', half: true }, // the day before the empty month
    { day: '2026-09-01', type: 'holiday', half: false }, // the first day after it
    { day: '2026-11-30', type: 'vacation', half: false },
  ];
  const credits = creditByDay(abs, 42);
  const offs = offByDay(abs, 42);
  // Cuts: weekends, the days around the empty month, absence days and the days before them, today.
  const cuts = ['2026-01-04', '2026-02-28', '2026-03-01', '2026-03-02', '2026-03-03', '2026-04-02', '2026-04-03', '2026-04-04', '2026-06-29', '2026-06-30',
    '2026-07-30', '2026-07-31', '2026-08-01', '2026-08-15', '2026-08-31', '2026-09-01', '2026-10-31', '2026-11-29', '2026-11-30', today];

  it('Total(D, M) = Total(D\', M + part(D+1 … D\')) for every pair of cuts, to the millisecond', () => {
    let pairs = 0;
    for (const a of cuts) {
      for (const b of cuts) {
        if (!(a < b)) continue;
        const M = -4287;
        const part = strictBalance(days, 42, addDays(a, 1), b, credits, offs).diff;
        const direct = carryTotal({ day: a, min: M }, days, 42, today, credits, offs).total;
        const later = M * MIN + part + strictBalance(days, 42, addDays(b, 1), today, credits, offs).diff;
        expect(later, `${a} → ${b}`).toBe(direct);
        // and as a roll writes it (whole minutes: this data has no odd seconds)
        expect(Math.abs(part % MIN)).toBe(0);
        expect(carryTotal({ day: b, min: M + part / MIN }, days, 42, today, credits, offs).total, `${a} → ${b}`).toBe(direct);
        pairs++;
      }
    }
    expect(pairs).toBe((cuts.length * (cuts.length - 1)) / 2);
  });

  it('an empty month counts its whole target; a range of empty days at the start too', () => {
    const aug = strictBalance(days, 42, '2026-08-01', '2026-08-31', credits, offs);
    expect(aug.worked).toBe(0);
    expect(aug.diff).toBe(-21 * 8.4 * H);
    // balance() starts at the first day with data: without any in August it counts only the last day
    expect(balance(days.filter((d) => d.day >= '2026-08-01' && d.day <= '2026-08-31'), 42, '2026-08-01', '2026-08-31').from).toBe('2026-08-31');
    const sept = strictBalance(days, 42, '2026-08-29', '2026-09-04', credits, offs); // Sat … Fri, 1 Sep a holiday
    expect(sept.credit).toBe(8.4 * H);
    expect(sept.target).toBe(5 * 8.4 * H);
  });

  it('the week, month and 12-month cards keep balance() (strictBalance only for the Total)', () => {
    const app = readFileSync(new URL('../../public/js/app.js', import.meta.url), 'utf8');
    expect(app).toMatch(/periods\.map\(\(\[label, from\]\) => \{\s*const b = balance\(days, target, from, today, credits, offs\);/);
    expect(app).not.toMatch(/strictBalance/);
    // the strict range from the first day with data on is the same as balance()
    const b = balance(days, 42, '2025-12-02', today, credits, offs);
    expect(b.from).toBe('2026-01-05');
    expect(strictBalance(days, 42, b.from, today, credits, offs).diff).toBe(Math.round(b.diff));
  });
});

describe('the automatic roll-forward', () => {
  it('the roll day: the last day of the month ten months back', () => {
    expect(CARRY_ROLL_MONTHS).toBe(10);
    expect(carryRollDay('2026-12-01')).toBe('2026-02-28');
    expect(carryRollDay('2026-12-31')).toBe('2026-02-28');
    expect(carryRollDay('2027-01-01')).toBe('2026-03-31');
    expect(carryRollDay('2027-03-15')).toBe('2026-05-31');
    expect(carryRollDay('2027-04-10')).toBe('2026-06-30');
    expect(carryRollDay('2028-12-01')).toBe('2028-02-29'); // leap year
    expect(carryRollDay('2029-12-01')).toBe('2029-02-28');
  });

  it('every day of two years (one a leap year): the carry and every day the next roll needs outlive 61 idle days', () => {
    let maxAge = 0;
    for (let u = '2027-01-01'; u <= '2028-12-31'; u = addDays(u, 1)) {
      const T = carryRollDay(u);
      const age = daysBetween(T, u);
      maxAge = Math.max(maxAge, age);
      expect(age + IDLE_DAYS, u).toBeLessThan(RETENTION_DAYS);
      // back after the longest absence an account survives: the carry (day ≥ T) and T + 1 … are still kept
      const back = addDays(u, IDLE_DAYS);
      const backNow = zonedToEpoch(...back.split('-').map(Number), 23, 59, TZ);
      expect(isExpired({ kind: 'carry', ts: zonedToEpoch(...T.split('-').map(Number), 12, 0, TZ), tz: TZ }, backNow, TZ), u).toBe(false);
      expect(addDays(T, 1) >= oldestDay(backNow, TZ), u).toBe(true);
      // within a month the roll day stays the same: a carry set on it never rolls before the month changes
      if (u.slice(8) !== '01') expect(T).toBe(carryRollDay(addDays(u, -1)));
    }
    expect(maxAge).toBeLessThanOrEqual(306);
  });

  // Whole minutes everywhere: 40 h a week, punches on full minutes.
  const now = at(2027, 2, 10, 18);
  const punches = [];
  let n = 0;
  for (let d = '2026-03-02'; d <= '2027-02-10'; d = addDays(d, 1)) {
    const [y, m, dd] = d.split('-').map(Number);
    const wd = new Date(Date.UTC(y, m - 1, dd)).getUTCDay();
    if (wd === 0 || wd === 6 || (m === 5 && y === 2026)) continue; // May 2026 empty
    punches.push({ id: `r${++n}`, ts: at(y, m, dd, 8, dd % 17), tz: TZ, note: '', del: false, mod: 1 });
    punches.push({ id: `r${++n}`, ts: at(y, m, dd, 16, (dd * 3) % 50), tz: TZ, note: '', del: false, mod: 1 });
  }
  const days = buildDays(punches, now, 0, TZ);
  const abs = [{ day: '2026-04-30', type: 'holiday', half: false }, { day: '2026-06-01', type: 'vacation', half: true }];
  const credits = creditByDay(abs, 40);
  const offs = offByDay(abs, 40);
  const settings = { weekHours: 40 };

  it('rolls only when the fixed day is before the roll day, to the Total of that day', () => {
    expect(rollCarry({ day: '2026-04-30', min: 5 }, days, settings, '2027-02-10', credits, offs)).toBe(null); // D == T
    expect(rollCarry({ day: '2026-05-31', min: 5 }, days, settings, '2027-02-10', credits, offs)).toBe(null); // D > T
    const c = { day: '2026-03-31', min: 4287 };
    const r = rollCarry(c, days, settings, '2027-02-10', credits, offs);
    expect(r.day).toBe('2026-04-30');
    expect(r.min * MIN).toBe(carryTotal(c, days, 40, '2026-04-30', credits, offs).total);
    expect(carryTotal(r, days, 40, '2027-02-10', credits, offs).total).toBe(carryTotal(c, days, 40, '2027-02-10', credits, offs).total);
    expect(Object.is(rollCarry({ day: '2026-03-31', min: 0 }, [], { weekHours: 0 }, '2027-02-10').min, 0)).toBe(true);
  });

  it('rolling at each month change equals rolling once across them equals never rolling (with an empty month)', () => {
    const c = { day: '2026-03-31', min: -36 * 60 - 1 };
    const never = carryTotal(c, days, 40, '2027-02-10', credits, offs).total;
    // month by month: Feb 2027 → 30 Apr, Mar 2027 → 31 May (the empty month), Apr 2027 → 30 Jun
    const r1 = rollCarry(c, days, settings, '2027-02-10', credits, offs);
    const r2 = rollCarry(r1, days, settings, '2027-03-01', credits, offs);
    const r3 = rollCarry(r2, days, settings, '2027-04-01', credits, offs);
    expect([r1.day, r2.day, r3.day]).toEqual(['2026-04-30', '2026-05-31', '2026-06-30']);
    expect(rollCarry(r3, days, settings, '2027-04-30', credits, offs)).toBe(null); // same month: no second roll
    const once = rollCarry(c, days, settings, '2027-04-01', credits, offs);
    expect(once).toEqual(r3);
    expect(carryTotal(r3, days, 40, '2027-02-10', credits, offs).total).toBe(never);
    expect(r2.min - r1.min).toBe(-21 * 8 * 60); // May 2026: 21 empty working days at 8 h
  });
});

describe('the roll in the store', () => {
  /** What the app's balanceBasis gives, from the store's own data. */
  const basisOf = (st, clock) => async () => {
    const weekHours = st.settings.weekHours;
    const abs = st.absences();
    return { days: buildDays(st.list(), clock.now, st.dayStart, TZ), weekHours, credits: creditByDay(abs, weekHours), offs: offByDay(abs, weekHours) };
  };
  /** An account with April 2026 worked (8–17 every working day), a carry as of 31 Mar 2026, set on 1 Dec 2026. */
  async function setup(server, clock) {
    const st = device(clock, server);
    await st.sync();
    await st.saveSettings({ weekHours: 40 });
    for (let d = 1; d <= 30; d++) {
      const wd = new Date(Date.UTC(2026, 3, d)).getUTCDay();
      if (wd !== 0 && wd !== 6) await workDay(st, 2026, 4, d, 8, 17);
    }
    await st.addAbsence({ day: '2026-11-30', type: 'vacation' });
    await st.setCarry({ day: '2026-03-31', min: 4287 });
    await idle(st);
    return st;
  }

  it('waits for complete data: first pull, nothing waiting or refused, a checked clock, a loaded calendar, a valid carry', async () => {
    const clock = { now: at(2026, 12, 1, 12) };
    const server = fakeServer(clock);
    const a = await setup(server, clock);
    clock.now = at(2027, 2, 10, 9); // roll day now 30 Apr 2026
    // a fresh device of the account before its first pull: nothing
    const b = device(clock, server);
    expect(await b.rollCarryIfDue(basisOf(b, clock))).toBe(null);
    await b.sync();
    // the calendar not loaded (basis null): nothing
    expect(await b.rollCarryIfDue(async () => null)).toBe(null);
    // a write waiting in the outbox: nothing
    const real = server.api.putRecord;
    server.api.putRecord = async () => {
      throw new OfflineError();
    };
    await b.saveSettings({ linkPunch: false });
    await idle(b);
    expect(b.outbox).toBe(1);
    expect(await b.rollCarryIfDue(basisOf(b, clock))).toBe(null);
    server.api.putRecord = real;
    await b.sync();
    expect(b.outbox).toBe(0);
    // a clock far off the server's: nothing
    const skewed = new Store(USER, KEY, { db: fakeDb(), api: { ...server.api, getRecords: async (s) => ({ ...(await server.api.getRecords(s)), now: clock.now + 13 * H }) }, now: () => clock.now, tz: () => TZ });
    await skewed.sync();
    expect(skewed.clockBad).toBe(true);
    expect(await skewed.rollCarryIfDue(basisOf(skewed, clock))).toBe(null);
    // removed: nothing
    expect(b.carry).toMatchObject({ day: '2026-03-31' });
    expect(a.carry).toMatchObject({ day: '2026-03-31' });
  });

  it('one roll writes exactly the carry record; everything else stays byte for byte; the Total stays', async () => {
    const clock = { now: at(2026, 12, 1, 12) };
    const server = fakeServer(clock);
    const st = await setup(server, clock);
    clock.now = at(2027, 2, 10, 9);
    await st.sync();
    await idle(st);
    const today = st.dayOf(clock.now);
    const b0 = await basisOf(st, clock)();
    const totalBefore = carryTotal(st.carry, b0.days, 40, today, b0.credits, b0.offs).total;
    const before = new Map([...server.records].map(([id, r]) => [id, r.data]));
    server.puts.length = 0;
    const next = await st.rollCarryIfDue(basisOf(st, clock));
    await idle(st);
    // April 2026: 22 working days at +1 h, 30 Apr included
    expect(next).toEqual({ day: '2026-04-30', min: 4287 + 22 * 60 });
    expect(st.carry).toMatchObject(next);
    expect(server.puts).toEqual([CARRY_ID]);
    for (const [id, data] of before) if (id !== CARRY_ID) expect(server.records.get(id).data, id).toBe(data);
    expect(server.records.size).toBe(before.size);
    const b1 = await basisOf(st, clock)();
    expect(carryTotal(st.carry, b1.days, 40, today, b1.credits, b1.offs).total).toBe(totalBefore);
    // at once again: nothing more
    expect(await st.rollCarryIfDue(basisOf(st, clock))).toBe(null);
    await idle(st);
    expect(server.puts).toEqual([CARRY_ID]);
  });

  it('two devices: one rolls, the other syncs and does not roll again; both offline: one record, the same value', async () => {
    const clock = { now: at(2026, 12, 1, 12) };
    const server = fakeServer(clock);
    const a = await setup(server, clock);
    const b = device(clock, server);
    await b.sync();
    clock.now = at(2027, 2, 10, 9);
    await a.sync();
    const rolled = await a.rollCarryIfDue(basisOf(a, clock));
    await idle(a);
    server.puts.length = 0;
    await b.sync();
    expect(b.carry).toMatchObject(rolled);
    expect(await b.rollCarryIfDue(basisOf(b, clock))).toBe(null);
    await idle(b);
    expect(server.puts).toEqual([]);

    // the next month, both offline right after their pull: both roll, the same value
    clock.now = at(2027, 3, 3, 9); // roll day 31 May 2026
    await a.sync();
    await b.sync();
    const real = server.api.putRecord;
    server.api.putRecord = async () => {
      throw new OfflineError();
    };
    const ra = await a.rollCarryIfDue(basisOf(a, clock));
    clock.now += MIN;
    const rb = await b.rollCarryIfDue(basisOf(b, clock));
    await idle(a);
    await idle(b);
    expect(ra).toEqual(rb);
    expect(ra.day).toBe('2026-05-31');
    server.api.putRecord = real;
    await a.sync();
    await b.sync();
    await a.sync();
    for (const st of [a, b]) expect(st.carry).toMatchObject(ra);
    expect([...server.records.keys()].filter((id) => id === CARRY_ID)).toHaveLength(1);
    const plain = await decryptRecord(KEY, USER, CARRY_ID, server.records.get(CARRY_ID).data);
    expect(plain).toMatchObject({ kind: 'carry', day: '2026-05-31', min: ra.min, del: true, gone: false });
  });

  it('a removed carry never rolls', async () => {
    const clock = { now: at(2026, 12, 1, 12) };
    const server = fakeServer(clock);
    const st = await setup(server, clock);
    await st.removeCarry();
    await idle(st);
    clock.now = at(2027, 2, 10, 9);
    await st.sync();
    server.puts.length = 0;
    expect(await st.rollCarryIfDue(basisOf(st, clock))).toBe(null);
    expect(server.puts).toEqual([]);
  });
});
