// A day of absences (2026.11.29): one whole absence or up to two half ones (any kinds, the same one twice
// too). The rule (time.js absenceRoom), how every reader counts such a day and a day over-full from sync
// (countedHalves: never more than one day), the store's add/edit/delete, the import plan and the texts.
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import {
  absenceRoom,
  absenceRoomOn,
  absenceHalves,
  halvesTaken,
  countedHalves,
  creditByDay,
  offByDay,
  withAbsences,
  buildDays,
  periodSheet,
  balance,
  zonedToEpoch,
  DAY_HALVES,
  ABSENCE_TYPES,
} from '../../public/js/time.js';
import { absenceRows, filterDays, BREAK_RULES } from '../../public/js/listview.js';
import { nerdStats } from '../../public/js/stats.js';
import { planAbsences } from '../../public/js/importcsv.js';
import { Store, MAX_PER_DAY } from '../../public/js/store.js';
import { setLang, t, tn, DICT } from '../../public/js/i18n.js';
import { ApiError, OfflineError } from '../../public/js/api.js';
import { createAccount, newId } from '../../public/js/crypto.js';

const TZ = 'Europe/Zurich';
const H = 3600_000;
const at = (y, m, d, h, mi = 0) => zonedToEpoch(y, m, d, h, mi, TZ);
let n = 0;
const abs = (day, extra = {}) => ({ id: `a${String(++n).padStart(4, '0')}`, kind: 'absence', day, type: 'vacation', half: false, note: '', ...extra });
const half = (day, type = 'vacation', extra = {}) => abs(day, { type, half: true, ...extra });

afterEach(() => setLang('en'));

describe('the rule (absenceRoom)', () => {
  const W = { half: false };
  const h = { half: true };

  it('a whole day takes 2 half days, a half day 1', () => {
    expect(DAY_HALVES).toBe(2);
    expect(absenceHalves(W)).toBe(2);
    expect(absenceHalves(h)).toBe(1);
    expect(absenceHalves({})).toBe(2);
    expect(halvesTaken([])).toBe(0);
    expect(halvesTaken([h, h, W])).toBe(4);
  });

  it('every combination of what the day holds and what is wanted', () => {
    // [the day's other absences, half wanted?] → result
    const cases = [
      [[], false, null],
      [[], true, null],
      [[h], true, null],
      [[h], false, 'absence_half_only'],
      [[W], true, 'absence_full'],
      [[W], false, 'absence_full'],
      [[h, h], true, 'absence_full'],
      [[h, h], false, 'absence_full'],
      // over-full from sync
      [[W, h], true, 'absence_full'],
      [[W, W], false, 'absence_full'],
      [[h, h, h], true, 'absence_full'],
    ];
    for (const [others, wantHalf, why] of cases) expect(absenceRoom(/** @type {any} */ (others), /** @type {boolean} */ (wantHalf)), JSON.stringify([others, wantHalf])).toBe(why);
  });

  it('an edit on its own day may keep or lower its share, even on an over-full day; never raise it beyond the room', () => {
    // half + half: the one may change its kind (stays half), not become whole
    expect(absenceRoom([h], true, 1)).toBeNull();
    expect(absenceRoom([h], false, 1)).toBe('absence_half_only');
    // alone on its day: half → whole and whole → half both fine
    expect(absenceRoom([], false, 1)).toBeNull();
    expect(absenceRoom([], true, 2)).toBeNull();
    // over-full (whole + whole): either may stay whole or become half, nothing more
    expect(absenceRoom([W], false, 2)).toBeNull();
    expect(absenceRoom([W], true, 2)).toBeNull();
    // over-full (whole + half): the half may not become whole
    expect(absenceRoom([W], false, 1)).toBe('absence_full');
    expect(absenceRoom([W], true, 1)).toBeNull();
    // moved here from another day (before = 0): the plain rule
    expect(absenceRoom([W], true, 0)).toBe('absence_full');
  });
});

describe('the rule with the holiday calendar (absenceRoomOn, app layer)', () => {
  const W = { half: false };
  const h = { half: true };
  const calW = { half: false, cal: true };
  const calH = { half: true, cal: true };

  it('a whole calendar holiday leaves no room; a half one room for exactly one own half', () => {
    expect(absenceRoomOn([], [calW], true)).toBe('absence_cal');
    expect(absenceRoomOn([], [calW], false)).toBe('absence_cal');
    expect(absenceRoomOn([], [calH], true)).toBeNull();
    expect(absenceRoomOn([], [calH], false)).toBe('absence_half_only');
    expect(absenceRoomOn([h], [calH], true)).toBe('absence_full');
    // without a calendar it is the plain rule
    expect(absenceRoomOn([h], [], true)).toBeNull();
    expect(absenceRoomOn([W], [], true)).toBe('absence_full');
  });

  it('an absence already on such a day (a calendar chosen later) may stay and be edited on its day', () => {
    expect(absenceRoomOn([], [calW], false, 2)).toBeNull();
    expect(absenceRoomOn([], [calW], true, 2)).toBeNull();
    expect(absenceRoomOn([], [calH], true, 1)).toBeNull();
    expect(absenceRoomOn([], [calH], false, 1)).toBe('absence_half_only');
    // moved onto the holiday (before = 0): refused
    expect(absenceRoomOn([], [calW], true, 0)).toBe('absence_cal');
  });
});

describe('counting a day (countedHalves, credit, target)', () => {
  it('two halves are a whole day; a day never counts more than one day, in a fixed order', () => {
    const a = half('2026-11-23');
    const b = half('2026-11-23', 'comp');
    let c = countedHalves([a, b]);
    expect([c.get(a), c.get(b)]).toEqual([1, 1]);
    // over-full: whole before half, then by id; the calendar and own holidays first
    const w = abs('2026-11-23', { type: 'sick' });
    const x = half('2026-11-23');
    c = countedHalves([x, w]);
    expect([c.get(w), c.get(x)]).toEqual([2, 0]);
    const cal = { id: 'cal:2026-12-24', kind: 'absence', day: '2026-12-24', type: 'holiday', half: true, cal: true };
    const v = abs('2026-12-24');
    c = countedHalves([v, cal]);
    expect([c.get(cal), c.get(v)]).toEqual([1, 1]);
    const w1 = abs('2026-11-25', { id: 'b' });
    const w2 = abs('2026-11-25', { id: 'a' });
    c = countedHalves([w1, w2]);
    expect([c.get(w2), c.get(w1)]).toEqual([2, 0]);
    expect(countedHalves([]).size).toBe(0);
  });

  it('credit: the sum of the halves, capped at the day (also with bad data), nothing on a weekend', () => {
    const c = creditByDay(
      [
        half('2026-11-23'), half('2026-11-23'), // Mon: two halves of vacation = a day
        half('2026-11-24'), half('2026-11-24', 'comp'), // Tue: half vacation + half time off in lieu = half credited
        abs('2026-11-25'), half('2026-11-25', 'sick'), // Wed: over-full
        half('2026-11-26'), half('2026-11-26', 'sick'), half('2026-11-26', 'other'), // Thu: three halves
        abs('2026-11-27'), abs('2026-11-27', { type: 'sick' }), // Fri: two wholes
        half('2026-11-28'), half('2026-11-28'), // Sat
        half('2026-11-30', 'comp'), half('2026-11-30', 'comp'), // two halves of time off in lieu: nothing
      ],
      42,
    );
    expect(c.get('2026-11-23')).toBe(8.4 * H);
    expect(c.get('2026-11-24')).toBe(4.2 * H);
    expect(c.get('2026-11-25')).toBe(8.4 * H);
    expect(c.get('2026-11-26')).toBe(8.4 * H);
    expect(c.get('2026-11-27')).toBe(8.4 * H);
    expect(c.get('2026-11-28')).toBe(0);
    expect(c.get('2026-11-30')).toBe(0);
    for (const v of c.values()) expect(Number.isFinite(v)).toBe(true);
  });

  it('a half holiday of the calendar plus half a day of vacation: a whole day off, half of it lowering the target', () => {
    const cal = { id: 'cal:2026-12-24', kind: 'absence', day: '2026-12-24', type: 'holiday', half: true, cal: true };
    const list = [cal, half('2026-12-24')];
    expect(creditByDay(list, 42).get('2026-12-24')).toBe(8.4 * H);
    expect(offByDay(list, 42).get('2026-12-24')).toBe(4.2 * H);
    // a whole holiday plus vacation: still one day, all of it the holiday's
    const xmas = [{ ...cal, id: 'cal:2026-12-25', day: '2026-12-25', half: false }, abs('2026-12-25')];
    expect(creditByDay(xmas, 42).get('2026-12-25')).toBe(8.4 * H);
    expect(offByDay(xmas, 42).get('2026-12-25')).toBe(8.4 * H);
  });

  it('the list, the balance and the sheet of a day with two halves', () => {
    const now = at(2026, 11, 27, 20);
    const punches = [{ id: 'p1', ts: at(2026, 11, 25, 8), tz: TZ, del: false }, { id: 'p2', ts: at(2026, 11, 25, 12), tz: TZ, del: false }];
    const list = [half('2026-11-24'), half('2026-11-24', 'comp'), half('2026-11-25', 'sick'), half('2026-11-25', 'vacation')];
    const days = withAbsences(buildDays(punches, now, 0, TZ), list, 40);
    const tue = /** @type {any} */ (days.find((d) => d.day === '2026-11-24'));
    expect(tue.absences).toHaveLength(2);
    expect(tue).toMatchObject({ credit: 4 * H, off: 0, sum: 0 });
    const wed = /** @type {any} */ (days.find((d) => d.day === '2026-11-25'));
    expect(wed).toMatchObject({ credit: 8 * H, sum: 4 * H });
    const b = balance(buildDays(punches, now, 0, TZ), 40, '2026-11-24', '2026-11-25', creditByDay(list, 40));
    expect(b).toMatchObject({ worked: 4 * H, credit: 12 * H, target: 16 * H, diff: 0 });
    const s = periodSheet(days, '2026-11-23', '2026-11-29', '2026-11-27', 40);
    expect(s.rows[1].absences).toHaveLength(2);
    expect(s.rows[1].credit).toBe(4 * H);
    expect(s.rows[2].credit).toBe(8 * H);
    // «absent» finds both days
    expect(filterDays(days, 'absent').map((d) => d.day)).toEqual(['2026-11-25', '2026-11-24']);
  });

  it('list rows: each half its own row with its own pencil and bin; time off in lieu takes what is left', () => {
    setLang('de');
    const d = withAbsences([], [half('2026-11-24'), half('2026-11-24', 'comp')], 42)[0];
    const rows = absenceRows(d, 42);
    expect(rows.map((r) => [r.label, r.shown, r.controls.map((c) => c.kind)])).toEqual([
      ['Ferien · halber Tag', '4:12', ['edit', 'delete']],
      ['Kompensation · halber Tag', '−4:12', ['edit', 'delete']],
    ]);
    // two halves of time off in lieu with 2 h worked: together −6:24, never more than the day's target
    const two = withAbsences([], [half('2026-11-25', 'comp'), half('2026-11-25', 'comp')], 42)[0];
    const r2 = absenceRows({ ...two, sum: 2 * H }, 42);
    expect(r2.map((r) => r.shown)).toEqual(['−4:12', '−2:12']);
    // over-full from sync: the surplus row counts nothing and shows 0:00 (it can be deleted)
    const over = withAbsences([], [abs('2026-11-26'), half('2026-11-26', 'sick')], 42)[0];
    expect(over.credit).toBe(8.4 * H);
    expect(absenceRows(over, 42).map((r) => [r.label, r.credit, r.shown])).toEqual([
      ['Ferien', 8.4 * H, '8:24'],
      ['Krank · halber Tag', 0, '0:00'],
    ]);
  });

  it('nerd statistics: each half counts half, per kind; an over-full day counts one day', () => {
    const now = at(2026, 11, 28, 12);
    const days = withAbsences(
      buildDays([], now, 0, TZ),
      [
        half('2026-11-16'), half('2026-11-16', 'comp'),
        half('2026-11-17'), half('2026-11-17'),
        abs('2026-11-18', { type: 'sick' }), half('2026-11-18'),
        half('2026-11-19', 'other'), half('2026-11-19', 'other'), half('2026-11-19', 'sick'),
      ],
      42,
    );
    const s = nerdStats(days, BREAK_RULES.ch).absent;
    expect(s).toEqual({ vacation: 1.5, sick: 1, comp: 0.5, holiday: 0, other: 1 });
    expect(Object.values(s).reduce((a, b) => a + b, 0)).toBe(4); // four days
  });

  it('nerd statistics: an own absence on a day the calendar covers counts only what it credits', () => {
    const now = at(2026, 11, 28, 12);
    const cal = (/** @type {string} */ day, isHalf = false) => ({ id: `cal:${day}`, kind: 'absence', day, type: 'holiday', half: isHalf, cal: true });
    const list = [
      cal('2026-11-16'), abs('2026-11-16'), // whole holiday + whole vacation (calendar chosen later): 0 vacation
      cal('2026-11-17', true), half('2026-11-17'), half('2026-11-17', 'sick'), // half holiday + two halves: one counts
      cal('2026-11-18', true), abs('2026-11-18', { type: 'sick' }), // half holiday + whole sick: half sick
      cal('2026-11-21'), // a Saturday: counts nowhere
    ];
    const days = withAbsences(buildDays([], now, 0, TZ), list, 42);
    const s = nerdStats(days, BREAK_RULES.ch).absent;
    expect(s).toEqual({ vacation: 0.5, sick: 0.5, comp: 0, holiday: 2, other: 0 }); // 17th: the half with the lower id counts
    // the credits agree: never more than one day a day
    const credits = creditByDay(list, 42);
    for (const day of ['2026-11-16', '2026-11-17', '2026-11-18']) expect(credits.get(day)).toBe(8.4 * H);
  });
});

describe('the import plan of absences', () => {
  const o = { today: '2026-11-28', oldestDay: '2025-10-28', aheadDays: 31, maxPerDay: MAX_PER_DAY, placesTaken: () => 0 };
  let line = 0;
  const a = (/** @type {string} */ day, type = 'vacation', isHalf = false) => ({ day, type, half: isHalf, note: '', line: ++line });

  it('two halves on a day, of two kinds or the same twice; a third or a whole on top is skipped', () => {
    const plan = planAbsences(
      [a('2026-11-23', 'vacation', true), a('2026-11-23', 'comp', true), a('2026-11-23', 'sick', true), a('2026-11-24', 'vacation', true), a('2026-11-24', 'vacation', true), a('2026-11-25', 'vacation', true), a('2026-11-25', 'sick')],
      [],
      o,
    );
    expect(plan.add.map((x) => [x.day, x.type, x.half])).toEqual([
      ['2026-11-23', 'vacation', true], ['2026-11-23', 'comp', true],
      ['2026-11-24', 'vacation', true], ['2026-11-24', 'vacation', true],
      ['2026-11-25', 'vacation', true],
    ]);
    expect(plan).toMatchObject({ dup: 0, skip: 2 });
  });

  it('with what the account holds: a half next to a half fits, a whole does not; each one there is a duplicate once', () => {
    const plan = planAbsences(
      [a('2026-11-20', 'comp', true), a('2026-11-21', 'vacation'), a('2026-11-23', 'vacation', true), a('2026-11-23', 'vacation', true), a('2026-11-24', 'sick', true)],
      [{ day: '2026-11-20', type: 'vacation', half: true }, { day: '2026-11-21', type: 'sick', half: true }, { day: '2026-11-23', type: 'vacation', half: true }, { day: '2026-11-23', type: 'vacation', half: true }, { day: '2026-11-24', type: 'other' }],
      o,
    );
    expect(plan.add.map((x) => [x.day, x.type])).toEqual([['2026-11-20', 'comp']]);
    // 23rd: the export of two halves imported back is two duplicates; 21st (whole next to a half) and 24th (full) skipped
    expect(plan).toMatchObject({ dup: 2, skip: 2 });
  });

  it('the calendar: a whole holiday takes no own absence, a half one exactly one half (skipped, not duplicates)', () => {
    const calendar = (/** @type {string} */ day) =>
      day === '2026-12-25' ? [{ half: false, cal: true }] : day === '2026-12-24' ? [{ half: true, cal: true }] : [];
    const plan = planAbsences(
      [a('2026-12-25'), a('2026-12-25', 'sick', true), a('2026-12-24', 'vacation', true), a('2026-12-24', 'comp', true), a('2026-12-23')],
      [],
      { ...o, calendar },
    );
    expect(plan.add.map((x) => [x.day, x.type])).toEqual([['2026-12-23', 'vacation'], ['2026-12-24', 'vacation']]);
    expect(plan).toMatchObject({ dup: 0, skip: 3 });
    // a whole on the half holiday: skipped too
    expect(planAbsences([a('2026-12-24')], [], { ...o, calendar }).skip).toBe(1);
  });

  it('a repeat in the file without room is a duplicate; places are counted with the absences planned before', () => {
    const rep = planAbsences([a('2026-11-23'), a('2026-11-23'), a('2026-11-24', 'sick', true), a('2026-11-24', 'sick', true), a('2026-11-24', 'sick', true)], [], o);
    expect(rep.add.map((x) => x.day)).toEqual(['2026-11-23', '2026-11-24', '2026-11-24']);
    expect(rep).toMatchObject({ dup: 2, skip: 0 });
    // 11 of 12 places taken: only one of the two halves finds a place
    const full = planAbsences([a('2026-11-25', 'vacation', true), a('2026-11-25', 'comp', true)], [], { ...o, placesTaken: () => MAX_PER_DAY - 1 });
    expect(full.add.map((x) => x.type)).toEqual(['vacation']);
    expect(full.skip).toBe(1);
  });
});

describe('the texts', () => {
  it('no room, half a day left, a full day with one or two absences – in both languages', () => {
    setLang('en');
    expect(t('err_absence_full')).toBe('This day is already fully taken by absences.');
    expect(t('err_absence_half_only')).toBe('Only half a day is still free on this day.');
    expect(t('err_absence_cal')).toBe('This day is a public holiday: it needs no absence.');
    expect(tn('day_full_abs', 1, { k: 1, n: 11 })).toBe('An absence and 11 punches on this day – that is the daily maximum.');
    expect(tn('day_full_abs', 2, { k: 2, n: 10 })).toBe('2 absences and 10 punches on this day – that is the daily maximum.');
    expect(t('err_no_room')).toMatch(/^This day already holds 12 entries \(punches and absences\)/);
    setLang('de');
    expect(t('err_absence_full')).toBe('Dieser Tag ist schon ganz mit Abwesenheiten belegt.');
    expect(t('err_absence_half_only')).toBe('An diesem Tag ist nur noch ein halber Tag frei.');
    expect(t('err_absence_cal')).toBe('Dieser Tag ist ein Feiertag: dafür braucht es keine Abwesenheit.');
    expect(tn('day_full_abs', 1, { k: 1, n: 11 })).toBe('Eine Abwesenheit und 11 Punches an diesem Tag – das ist das Tagesmaximum.');
    expect(tn('day_full_abs', 2, { k: 2, n: 10 })).toBe('2 Abwesenheiten und 10 Punches an diesem Tag – das ist das Tagesmaximum.');
    expect(t('err_no_room')).toMatch(/^Dieser Tag hat schon 12 Einträge/);
    expect(t('absence_edit_title')).toBe('Abwesenheit bearbeiten');
    // the old one-absence text is gone
    expect(DICT.en.err_absence_exists).toBeUndefined();
    expect(DICT.de.err_absence_exists).toBeUndefined();
  });
});

// ------------------------------------------------------------ store

const USER = 'absenceday.test';
let KEY;
beforeAll(async () => {
  KEY = (await createAccount(USER, 'eine-lange-passphrase', { iterations: 1000 })).key;
});

function fakeDb() {
  const s = { kv: new Map(), records: new Map(), outbox: new Map() };
  const put = (st, v, k) => void s[st].set(st === 'kv' ? k : v.id, v);
  return {
    get: async (st, k) => s[st].get(k),
    put: async (st, v, k) => put(st, v, k),
    del: async (st, k) => void s[st].delete(k),
    all: async (st) => [...s[st].values()],
    kvGet: async (k) => s.kv.get(k),
    kvSet: async (k, v) => void s.kv.set(k, v),
  };
}

/** A server; `offline.on` makes every call fail as if the device had no network. */
function fakeServer(clock, offline = { on: false }) {
  const records = new Map();
  let seq = 0;
  const check = () => {
    if (offline.on) throw new OfflineError();
  };
  return {
    records,
    api: {
      ApiError,
      OfflineError,
      async putRecord(id, data) {
        check();
        records.set(id, { data, seq: ++seq });
        return { ok: true, seq };
      },
      async deleteRecord(id) {
        check();
        records.delete(id);
        return { ok: true };
      },
      async getRecords(since) {
        check();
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

const device = (clock, api) => new Store(USER, KEY, { db: fakeDb(), api, now: () => clock.now, tz: () => TZ });

describe('the store: add, edit, delete', () => {
  it('half vacation + half time off in lieu on one day; a third half or a whole on top is refused', async () => {
    const clock = { now: at(2026, 11, 24, 12) };
    const st = device(clock, fakeServer(clock).api);
    await st.sync();
    const v = await st.addAbsence({ day: '2026-11-23', type: 'vacation', half: true });
    await expect(st.addAbsence({ day: '2026-11-23', type: 'sick' })).rejects.toThrow('absence_half_only');
    const c = await st.addAbsence({ day: '2026-11-23', type: 'comp', half: true });
    expect(st.absencesOn('2026-11-23').map((a) => a.type).sort()).toEqual(['comp', 'vacation']);
    await expect(st.addAbsence({ day: '2026-11-23', type: 'other', half: true })).rejects.toThrow('absence_full');
    await expect(st.addAbsence({ day: '2026-11-23', type: 'vacation' })).rejects.toThrow('absence_full');
    // the same kind twice is fine too
    await st.addAbsence({ day: '2026-11-20', type: 'vacation', half: true });
    await st.addAbsence({ day: '2026-11-20', type: 'vacation', half: true });
    expect(st.absencesOn('2026-11-20')).toHaveLength(2);
    // each takes a place of the 12
    expect(st.dayRecords('2026-11-23')).toBe(2);

    // edit: half → whole refused, another kind fine, the note fine
    await expect(st.editAbsence(v.id, { half: false })).rejects.toThrow('absence_half_only');
    await st.editAbsence(v.id, { type: 'sick' });
    await st.editAbsence(v.id, { note: 'Zahnarzt' });
    expect(st.entries.get(v.id)).toMatchObject({ type: 'sick', half: true, note: 'Zahnarzt', day: '2026-11-23' });
    // moved to a day with a whole one: refused; to a free day: fine, with that day's noon as ts
    await st.addAbsence({ day: '2026-11-19', type: 'vacation' });
    await expect(st.editAbsence(c.id, { day: '2026-11-19' })).rejects.toThrow('absence_full');
    const moved = await st.editAbsence(c.id, { day: '2026-11-18', half: false });
    expect(moved).toMatchObject({ day: '2026-11-18', half: false, ts: at(2026, 11, 18, 12) });
    // now the 23rd has a half free again: a whole is still refused, a half fits
    await expect(st.addAbsence({ day: '2026-11-23', type: 'vacation' })).rejects.toThrow('absence_half_only');
    // delete one: the day has room for a whole only when both are gone
    await st.remove(v.id);
    await st.addAbsence({ day: '2026-11-23', type: 'vacation' });
    expect(st.absencesOn('2026-11-23')).toHaveLength(1);
    await idle(st);
  });

  it('an absence that is already gone cannot be edited; a deleted one makes no room problem', async () => {
    const clock = { now: at(2026, 11, 24, 12) };
    const st = device(clock, fakeServer(clock).api);
    await st.sync();
    const v = await st.addAbsence({ day: '2026-11-23', type: 'vacation' });
    await st.remove(v.id);
    await expect(st.editAbsence(v.id, { type: 'sick' })).rejects.toThrow('absence_gone');
    await expect(st.editAbsence('nope', { type: 'sick' })).rejects.toThrow('absence_gone');
    await expect(st.editAbsence((await st.addAbsence({ day: '2026-11-20', type: 'sick' })).id, { day: '2026-02-30' })).rejects.toThrow('bad_day');
    await st.addAbsence({ day: '2026-11-23', type: 'sick' });
    await idle(st);
  });

  it('two devices offline: a whole on each for the same day; both arrive, nothing crashes, the day counts one day, the surplus can be fixed', async () => {
    const clock = { now: at(2026, 11, 24, 12) };
    const offline = { on: false };
    const server = fakeServer(clock, offline);
    const a = device(clock, server.api);
    const b = device(clock, server.api);
    await a.sync();
    await b.sync();
    offline.on = true;
    const va = await a.addAbsence({ day: '2026-11-23', type: 'vacation' });
    const vb = await b.addAbsence({ day: '2026-11-23', type: 'sick' });
    const hb = await b.addAbsence({ day: '2026-11-20', type: 'comp', half: true });
    await a.addAbsence({ day: '2026-11-20', type: 'vacation' });
    await idle(a);
    await idle(b);
    offline.on = false;
    await a.sync();
    await idle(a);
    await b.sync();
    await idle(b);
    await a.sync();
    await idle(a);
    for (const st of [a, b]) {
      expect(st.absencesOn('2026-11-23')).toHaveLength(2);
      expect(st.absencesOn('2026-11-20')).toHaveLength(2);
      const credit = creditByDay(st.absences(), 42);
      expect(credit.get('2026-11-23')).toBe(8.4 * H);
      expect(credit.get('2026-11-20')).toBe(8.4 * H);
    }
    // every device counts the same row as the surplus (by id)
    const rowsA = absenceRows(withAbsences([], a.absencesOn('2026-11-23'), 42)[0], 42).map((r) => [r.absence.id, r.credit]);
    const rowsB = absenceRows(withAbsences([], b.absencesOn('2026-11-23'), 42)[0], 42).map((r) => [r.absence.id, r.credit]);
    expect(new Map(rowsA)).toEqual(new Map(rowsB));
    // and lists the rows in the same order (the store sorts a day's absences by id, not by arrival)
    expect(rowsA).toEqual(rowsB);
    expect(a.absences().map((x) => x.id)).toEqual(b.absences().map((x) => x.id));
    // on the over-full day: no new absence; an edit may lower or keep, not raise
    await expect(a.addAbsence({ day: '2026-11-23', type: 'other', half: true })).rejects.toThrow('absence_full');
    await a.editAbsence(va.id, { type: 'other' }); // keeps its share
    await expect(a.editAbsence(hb.id, { half: false })).rejects.toThrow('absence_full'); // half → whole on the 20th
    await a.editAbsence(vb.id, { half: true }); // lowers: whole + half, still over-full
    expect(halvesTaken(a.absencesOn('2026-11-23'))).toBe(3);
    // deleting the surplus brings the day back to the rule
    await a.remove(vb.id);
    expect(absenceRoom(a.absencesOn('2026-11-23'), true)).toBe('absence_full');
    expect(halvesTaken(a.absencesOn('2026-11-23'))).toBe(2);
    await idle(a);
  });

  it('a punch on a day full with two absences names both', async () => {
    const clock = { now: at(2026, 11, 24, 20) };
    const st = device(clock, fakeServer(clock).api);
    await st.sync();
    await st.addAbsence({ day: '2026-11-24', type: 'vacation', half: true });
    await st.addAbsence({ day: '2026-11-24', type: 'comp', half: true });
    for (let i = 0; i < MAX_PER_DAY - 2; i++) await st.write(newId(), { ts: at(2026, 11, 24, 6) + i * 60_000, tz: TZ, note: '', del: false });
    expect(st.todayFull()).toBe(true);
    const err = await st.punch().catch((e) => e);
    expect(err).toMatchObject({ message: 'day_full_abs', absences: 2, punches: MAX_PER_DAY - 2 });
    await idle(st);
  });

  it('all five kinds may share a day as halves, in any pair', async () => {
    const clock = { now: at(2026, 11, 24, 12) };
    const st = device(clock, fakeServer(clock).api);
    await st.sync();
    let day = '2026-11-01';
    let i = 0;
    for (const x of ABSENCE_TYPES) {
      for (const y of ABSENCE_TYPES) {
        day = `2026-11-${String(++i).padStart(2, '0')}`;
        if (i > 23) break;
        await st.addAbsence({ day, type: x, half: true });
        await st.addAbsence({ day, type: y, half: true });
        expect(st.absencesOn(day).map((a) => a.type).sort()).toEqual([x, y].sort());
      }
    }
    await idle(st);
  });
});
