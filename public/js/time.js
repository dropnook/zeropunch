// Pairing, totals, calendar arithmetic. Pure functions (tested in test/unit).
//
// One kind of stamp only: a punch is a point in time. Meaning comes from the order within the
// punch's LOCAL calendar day (in its own tz): 1st = in, 2nd = out, 3rd = in, … Pairs are (1,2),
// (3,4), …; the day total is the sum of the pairs. An odd last punch is an open "in": today it runs
// until now, on a past day it is shown as open and counts 0.
// The day changes at local midnight, or – with the "night shifts" setting – at `dayStart` minutes
// after midnight: the logical day of a punch is the local date of (wall-clock time − dayStart), so a
// shift over midnight stays one day. Clock times shown stay the real ones.
// Durations are real elapsed time (epoch ms), so daylight-saving changes are right by themselves.
// They are computed on minute-truncated timestamps, so they always match the HH:MM shown.

export const DEFAULT_TZ = 'Europe/Zurich';
const MIN = 60_000;
const HOUR = 3600_000;

/** @type {Map<string, Intl.DateTimeFormat>} */
const fmtCache = new Map();
const WD = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

/** @param {string} tz */
function fmt(tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
      hourCycle: 'h23',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

/**
 * Local time parts. wd: 0 = Monday … 6 = Sunday.
 * @param {number} ts @param {string} [tz]
 */
export function zoned(ts, tz = DEFAULT_TZ) {
  // Intl is the slow part with a full account (13 months × 12 punches): results are cached per zone and
  // second. The cache is bounded; it is simply emptied when full (the clock adds one key per second).
  const key = `${tz}|${Math.floor(ts / 1000)}`;
  const hit = zonedCache.get(key);
  if (hit) return hit;
  /** @type {Record<string, string>} */
  const p = {};
  for (const part of fmt(tz).formatToParts(new Date(ts))) p[part.type] = part.value;
  const z = Object.freeze({
    y: Number(p.year),
    m: Number(p.month),
    d: Number(p.day),
    h: Number(p.hour) % 24,
    mi: Number(p.minute),
    s: Number(p.second),
    wd: WD[/** @type {keyof typeof WD} */ (p.weekday)],
  });
  if (zonedCache.size >= ZONED_CACHE_MAX) zonedCache.clear();
  zonedCache.set(key, z);
  return z;
}

/** @type {Map<string, Readonly<{y: number, m: number, d: number, h: number, mi: number, s: number, wd: number}>>} */
const zonedCache = new Map();
const ZONED_CACHE_MAX = 20_000;

const pad2 = (/** @type {number} */ n) => String(n).padStart(2, '0');

/** @param {number} ts @param {string} [tz] */
export function dayKey(ts, tz = DEFAULT_TZ) {
  const z = zoned(ts, tz);
  return `${z.y}-${pad2(z.m)}-${pad2(z.d)}`;
}

/**
 * Logical day of a moment: its local date, or the previous date if the local wall-clock time is
 * before `dayStart` minutes after midnight. Computed on wall-clock time, so DST nights are right.
 * @param {number} ts @param {string} [tz] @param {number} [dayStart] minutes after midnight
 */
export function logicalDay(ts, tz = DEFAULT_TZ, dayStart = 0) {
  const z = zoned(ts, tz);
  const key = `${z.y}-${pad2(z.m)}-${pad2(z.d)}`;
  return dayStart > 0 && z.h * 60 + z.mi < dayStart ? addDays(key, -1) : key;
}

/** @param {number} ts @param {string} [tz] */
export function timeOfDay(ts, tz = DEFAULT_TZ) {
  const z = zoned(ts, tz);
  return `${pad2(z.h)}:${pad2(z.mi)}`;
}

/** Offset of the zone to UTC in ms at time ts. @param {number} ts @param {string} tz */
export function tzOffset(ts, tz = DEFAULT_TZ) {
  const z = zoned(ts, tz);
  const asUtc = Date.UTC(z.y, z.m - 1, z.d, z.h, z.mi, z.s);
  return asUtc - Math.floor(ts / 1000) * 1000;
}

/**
 * Local time → epoch. A time that does not exist (spring forward) moves forward,
 * a doubled time (fall back) takes the later one.
 * Tries the offsets in force a day before and a day after (transitions are months apart) and keeps
 * the candidate whose wall-clock time comes back unchanged; if both do (doubled) or none does (gap),
 * the later one. Works for negative and positive offsets and for transitions at midnight.
 * @param {number} y @param {number} m 1–12 @param {number} d @param {number} h @param {number} mi @param {string} [tz]
 */
export function zonedToEpoch(y, m, d, h, mi, tz = DEFAULT_TZ) {
  const wall = Date.UTC(y, m - 1, d, h, mi);
  const offsets = new Set([tzOffset(wall - 86_400_000, tz), tzOffset(wall, tz), tzOffset(wall + 86_400_000, tz)]);
  const all = [...offsets].map((o) => wall - o);
  const ok = all.filter((t) => tzOffset(t, tz) === wall - t);
  return Math.max(...(ok.length ? ok : all));
}

/** "YYYY-MM-DD" → {y,m,d} @param {string} key */
export function parseDay(key) {
  const [y, m, d] = key.split('-').map(Number);
  return { y, m, d };
}

/** @param {string} key @param {number} n */
export function addDays(key, n) {
  const { y, m, d } = parseDay(key);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())}`;
}

/** 0 = Monday. @param {string} key */
export function weekday(key) {
  const { y, m, d } = parseDay(key);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}

/** Monday of the week. @param {string} key */
export function weekStart(key) {
  return addDays(key, -weekday(key));
}

/** ISO calendar week. @param {string} key */
export function isoWeek(key) {
  const thu = addDays(key, 3 - weekday(key));
  const { y } = parseDay(thu);
  const jan4 = `${y}-01-04`;
  const week1 = weekStart(jan4);
  const diff = (Date.UTC(...ymd(thu)) - Date.UTC(...ymd(week1))) / 86400_000;
  return { year: y, week: Math.floor(diff / 7) + 1 };
}

/** @param {string} key @returns {[number, number, number]} */
function ymd(key) {
  const { y, m, d } = parseDay(key);
  return [y, m - 1, d];
}

/** Days between two days (b - a). @param {string} a @param {string} b */
export function daysBetween(a, b) {
  return Math.round((Date.UTC(...ymd(b)) - Date.UTC(...ymd(a))) / 86400_000);
}

/** Duration as "H:MM". @param {number} ms */
export function formatDur(ms) {
  const neg = ms < 0;
  const total = Math.floor(Math.abs(ms) / MIN);
  const s = `${Math.floor(total / 60)}:${pad2(total % 60)}`;
  return neg ? `−${s}` : s;
}

/**
 * @typedef {{ id: string, ts: number, tz?: string, note?: string, del?: boolean, mod?: number }} Entry
 * @typedef {{ in: Entry, out: Entry|null, start: number, end: number|null, dur: number,
 *             day: string, status: 'ok'|'running'|'open' }} Pair
 * @typedef {{ day: string, pairs: Pair[], punches: Entry[], sum: number, open: boolean, running: boolean,
 *             absences?: Absence[], credit?: number, off?: number }} Day
 *   sum = worked time; absences, credit and off are added by withAbsences(); off = the part of the
 *   credit that is a holiday (shown as a lower target, not as time)
 * @typedef {{ key: string, year: number, week: number, start: string, sum: number, credit: number, off: number, days: Day[] }} Week
 */

/** Timestamp cut to the whole minute (what HH:MM shows). @param {number} ts */
const minute = (ts) => Math.floor(ts / MIN) * MIN;

/** @param {Entry} a @param {Entry} b */
const byTime = (a, b) => a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Punches by logical day (in each punch's tz), paired in order. Tombstones do not count.
 * «Today» (where an odd last punch runs until now) is judged in the device's zone `tz`, the same
 * way as on the start screen, also for punches made in another zone.
 * @param {Entry[]} entries @param {number} now @param {number} [dayStart] minutes after midnight
 * @param {string} [tz] device time zone
 * @returns {Day[]} newest first
 */
export function buildDays(entries, now, dayStart = 0, tz = DEFAULT_TZ) {
  const today = logicalDay(now, tz, dayStart);
  /** @type {Map<string, Entry[]>} */
  const byDay = new Map();
  for (const e of entries) {
    if (e.del || !Number.isFinite(e.ts)) continue;
    const k = logicalDay(e.ts, e.tz || DEFAULT_TZ, dayStart);
    let list = byDay.get(k);
    if (!list) byDay.set(k, (list = []));
    list.push(e);
  }
  /** @type {Day[]} */
  const days = [];
  for (const [day, list] of byDay) {
    list.sort(byTime);
    /** @type {Pair[]} */
    const pairs = [];
    for (let i = 0; i < list.length; i += 2) {
      const a = list[i];
      const b = list[i + 1] || null;
      if (b) {
        pairs.push({ in: a, out: b, start: a.ts, end: b.ts, dur: minute(b.ts) - minute(a.ts), day, status: 'ok' });
        continue;
      }
      // A logical day after the device's today (a punch made in a zone ahead of this one) is as
      // current as today: its odd last punch runs, it is not «open».
      const isToday = day >= today;
      if (isToday && now >= a.ts) pairs.push({ in: a, out: null, start: a.ts, end: null, dur: minute(now) - minute(a.ts), day, status: 'running' });
      else pairs.push({ in: a, out: null, start: a.ts, end: null, dur: 0, day, status: isToday ? 'running' : 'open' });
    }
    days.push({
      day,
      pairs,
      punches: list,
      sum: pairs.reduce((s, p) => s + p.dur, 0),
      open: pairs.some((p) => p.status === 'open'),
      running: pairs.some((p) => p.status === 'running'),
    });
  }
  return days.sort((a, b) => (a.day < b.day ? 1 : -1));
}

/**
 * One logical day for the start screen: its punches in order with in/out, its total and the days
 * before and after it. `day` = null (or anything outside the bounds) means today; days without
 * punches are ordinary days (browsing never skips them). Browsing goes back to `oldest` and forward to
 * today, or further to the newest day that has punches (a punch made in a zone ahead of the device's
 * can lie on a logical day after the device's today).
 * @param {Entry[]} entries
 * @param {number} now
 * @param {{ day?: string|null, dayStart?: number, tz?: string, oldest: string }} o
 *   tz = device zone (judges «today»), oldest = the oldest logical day the retention keeps
 * @returns {{ day: string, today: string, isToday: boolean, punches: { id: string, ts: number, tz: string, dir: 'in'|'out' }[],
 *   sum: number, running: boolean, prev: string|null, next: string|null }}
 */
export function dayView(entries, now, o) {
  const dayStart = o.dayStart || 0;
  const tz = o.tz || DEFAULT_TZ;
  const today = logicalDay(now, tz, dayStart);
  const oldest = o.oldest < today ? o.oldest : today;
  const newest = newestDay(entries, dayStart, today);
  const day = o.day && o.day >= oldest && o.day <= newest ? o.day : today;
  // Only this day's punches are paired (pairing is per day, so the result is the same as for all).
  const mine = entries.filter((e) => !e.del && Number.isFinite(e.ts) && logicalDay(e.ts, e.tz || DEFAULT_TZ, dayStart) === day);
  const d = buildDays(mine, now, dayStart, tz)[0];
  return {
    day,
    today,
    isToday: day === today,
    punches: d ? d.punches.map((e, i) => ({ id: e.id, ts: e.ts, tz: e.tz || DEFAULT_TZ, dir: /** @type {'in'|'out'} */ (i % 2 ? 'out' : 'in') })) : [],
    sum: d ? d.sum : 0,
    running: d ? d.running : false,
    prev: day > oldest ? addDays(day, -1) : null,
    next: day < newest ? addDays(day, 1) : null,
  };
}

/** The later of `today` and the newest logical day with a live punch. @param {Entry[]} entries @param {number} dayStart @param {string} today */
function newestDay(entries, dayStart, today) {
  let newest = today;
  for (const e of entries) {
    if (e.del || !Number.isFinite(e.ts)) continue;
    const k = logicalDay(e.ts, e.tz || DEFAULT_TZ, dayStart);
    if (k > newest) newest = k;
  }
  return newest;
}

/** All pairs, oldest first. @param {Entry[]} entries @param {number} now @param {number} [dayStart] */
export function buildPairs(entries, now, dayStart = 0, tz = DEFAULT_TZ) {
  return buildDays(entries, now, dayStart, tz)
    .reverse()
    .flatMap((d) => d.pairs);
}

/** Days by ISO week, newest first. @param {Day[]} days @returns {Week[]} */
export function groupWeeks(days) {
  /** @type {Map<string, Week>} */
  const map = new Map();
  for (const d of days) {
    const start = weekStart(d.day);
    let w = map.get(start);
    if (!w) {
      const { year, week } = isoWeek(d.day);
      map.set(start, (w = { key: start, year, week, start, sum: 0, credit: 0, off: 0, days: [] }));
    }
    w.days.push(d);
    w.sum += d.sum;
    w.credit += d.credit || 0;
    w.off += d.off || 0;
  }
  return [...map.values()].sort((a, b) => (a.key < b.key ? 1 : -1));
}

/**
 * Direction of every punch ('in' | 'out') after pairing.
 * @param {Entry[]} entries @param {number} [dayStart] @returns {Map<string, 'in'|'out'>}
 */
export function directions(entries, dayStart = 0) {
  /** @type {Map<string, 'in'|'out'>} */
  const out = new Map();
  for (const d of buildDays(entries, 0, dayStart)) d.punches.forEach((p, i) => out.set(p.id, i % 2 === 0 ? 'in' : 'out'));
  return out;
}

/**
 * State for the start screen.
 * @param {Entry[]} entries @param {number} now @param {string} [tz] device time zone @param {number} [dayStart]
 * @param {string} [oldest] oldest logical day the retention keeps: older days are never reported as
 *   open (before the first sync of a session, expired records can still be on the device)
 */
export function currentState(entries, now, tz = DEFAULT_TZ, dayStart = 0, oldest = '') {
  const days = buildDays(entries, now, dayStart, tz);
  const today = logicalDay(now, tz, dayStart);
  // The current day: today, or a later logical day that holds the latest punch (made in a zone ahead).
  const current = days.filter((x) => x.day >= today);
  const latest = (/** @type {Day} */ x) => Math.max(...x.punches.map((p) => p.ts));
  const d = current.length ? current.reduce((a, b) => (latest(b) > latest(a) ? b : a)) : null;
  const running = d ? d.pairs.find((p) => p.status === 'running') || null : null;
  return {
    in: !!running,
    since: running ? running.start : null,
    today,
    todaySum: d ? d.sum : 0,
    punchesToday: d ? d.punches.length : 0,
    openDays: days.filter((x) => x.open && x.day < today && x.day >= oldest).map((x) => x.day).sort(),
  };
}

/**
 * The last working day before `today`: back from yesterday, past Saturdays, Sundays and days that are
 * off as a whole (a whole holiday of the calendar or a whole-day absence; a half day is a working day).
 * Looks back 60 days at most.
 * @param {string} today @param {(day: string) => boolean} offWhole the day is off as a whole
 */
export function lastWorkday(today, offWhole) {
  let d = addDays(today, -1);
  for (let i = 0; i < 60 && (weekday(d) >= 5 || offWhole(d)); i++) d = addDays(d, -1);
  return d;
}

/**
 * The open days the start screen warns about: only from the last working day to yesterday (a Monday
 * also covers the Friday and the weekend). Older open days stay marked in the list only.
 * @param {string[]} openDays @param {string} today @param {(day: string) => boolean} offWhole
 */
export function openDaysToWarn(openDays, today, offWhole) {
  const from = lastWorkday(today, offWhole);
  return openDays.filter((d) => d >= from && d < today);
}

// ------------------------------------------------------------ nerd mode

/** Working days Mon–Fri between a and b (both included). @param {string} a @param {string} b */
export function workdays(a, b) {
  let n = 0;
  for (let k = a; k <= b; k = addDays(k, 1)) if (weekday(k) < 5) n++;
  return n;
}

/**
 * Balance = worked + absence credit − target, from max(period start, first day) up to and including
 * today. The first day is the oldest day with a punch or an absence. `credits` (creditByDay) is
 * optional: without it nothing is credited.
 * @param {Day[]} days @param {number} weekHours @param {string} periodStart @param {string} today
 * @param {Map<string, number>} [credits] day → credited ms
 * @param {Map<string, number>} [offs] day → the part of the credit that is a holiday (offByDay): `off`
 *   in the result, to show as a lower target
 */
export function balance(days, weekHours, periodStart, today, credits = new Map(), offs = new Map()) {
  let first = days.length ? days[days.length - 1].day : today;
  for (const k of credits.keys()) if (k < first) first = k;
  const from = first > periodStart ? first : periodStart;
  if (from > today) return { worked: 0, credit: 0, off: 0, target: 0, diff: 0, from };
  const worked = days.filter((d) => d.day >= from && d.day <= today).reduce((s, d) => s + d.sum, 0);
  let credit = 0;
  for (const [k, ms] of credits) if (k >= from && k <= today) credit += ms;
  let off = 0;
  for (const [k, ms] of offs) if (k >= from && k <= today) off += Math.min(ms, credits.get(k) || 0);
  const target = workdays(from, today) * (weekHours / 5) * HOUR;
  return { worked, credit, off, target, diff: worked + credit - target, from };
}

/**
 * The balance of exactly the days `from` … `to` (both included): worked + credit − target, the target
 * counted on every working day of the range whether or not it holds a punch. Unlike balance() there is
 * no «first day with data»: that makes it additive, strictBalance(a, c) = strictBalance(a, b) +
 * strictBalance(b + 1, c), which the «Total» and its roll-forward need. Only they use it; the week,
 * month and 12-month cards keep balance().
 * @param {Day[]} days @param {number} weekHours @param {string} from @param {string} to
 * @param {Map<string, number>} [credits] @param {Map<string, number>} [offs]
 */
export function strictBalance(days, weekHours, from, to, credits = new Map(), offs = new Map()) {
  if (from > to) return { worked: 0, credit: 0, off: 0, target: 0, diff: 0, from };
  const worked = days.filter((d) => d.day >= from && d.day <= to).reduce((s, d) => s + d.sum, 0);
  let credit = 0;
  for (const [k, ms] of credits) if (k >= from && k <= to) credit += ms;
  let off = 0;
  for (const [k, ms] of offs) if (k >= from && k <= to) off += Math.min(ms, credits.get(k) || 0);
  // Whole milliseconds: 42 / 5 h is not exact in binary, and the sums must add up exactly across cuts.
  const target = Math.round(workdays(from, to) * (weekHours / 5) * HOUR);
  credit = Math.round(credit);
  off = Math.round(off);
  return { worked, credit, off, target, diff: worked + credit - target, from };
}

/**
 * «Total» with a balance as of a fixed day (store.js isCarry): the carry plus strictBalance() from the
 * day after the carry's day up to and including `to` (same credits and holidays as the cards). Times up
 * to and including the fixed day do not count. Nothing else includes the carry.
 * @param {{ day: string, min: number }} carry @param {Day[]} days @param {number} weekHours @param {string} to
 * @param {Map<string, number>} [credits] @param {Map<string, number>} [offs]
 * @returns {ReturnType<typeof strictBalance> & { carry: number, total: number }} carry and total in ms
 */
export function carryTotal(carry, days, weekHours, to, credits = new Map(), offs = new Map()) {
  const b = strictBalance(days, weekHours, addDays(carry.day, 1), to, credits, offs);
  const c = carry.min * MIN;
  return { ...b, carry: c, total: c + b.diff };
}

/**
 * A signed amount typed as «+12:30», «-4:05», «−4:05», «12:30» or «12» (hours) → whole minutes; null if
 * it is not one of these (minutes 00–59, at most 4 digits of hours). The caller checks the range.
 * @param {string} s
 */
export function parseSignedDur(s) {
  const m = /^([+\-−–]?)\s*(\d{1,4})(?::([0-5]\d))?$/.exec(String(s).trim());
  if (!m) return null;
  const min = Number(m[2]) * 60 + Number(m[3] || 0);
  return m[1] && m[1] !== '+' && min ? -min : min;
}

/** Last day of the month before `today`'s. @param {string} today */
export function endOfLastMonth(today) {
  return addDays(`${today.slice(0, 7)}-01`, -1);
}

/** Months between the current month and the month of the roll day (carryRollDay). */
export const CARRY_ROLL_MONTHS = 10;

/**
 * The fixed day a balance as of a date is moved to by itself: the last day of the month ten months
 * before `today`'s (any day in December 2026 → 2026-02-28, January 2027 → 2026-03-31). It is also the
 * oldest day one may set. It is never older than about 306 days; with the 61 days an unused account
 * lives that stays below the 396 days a record is kept, so the carry and every day the next roll needs
 * are still there (carry.test.js checks every day of two years).
 * @param {string} today logical day
 */
export function carryRollDay(today) {
  return addDays(addMonths(`${today.slice(0, 7)}-01`, -(CARRY_ROLL_MONTHS - 1)), -1);
}

/**
 * The automatic roll-forward (pure): when the carry's day lies before carryRollDay(today), the carry
 * that says the same as of that day: its Total on that day, in whole minutes; else null. Because the
 * Total is additive, the Total of every later day stays the same (up to the rounding to a minute).
 * `days`, `credits` and `offs` must cover the days after the carry's day up to the roll day.
 * @param {{ day: string, min: number }} carry @param {Day[]} days @param {{ weekHours: number }} settings
 * @param {string} today @param {Map<string, number>} [credits] @param {Map<string, number>} [offs]
 * @returns {{ day: string, min: number } | null}
 */
export function rollCarry(carry, days, settings, today, credits = new Map(), offs = new Map()) {
  const day = carryRollDay(today);
  if (!(carry.day < day)) return null;
  const min = Math.round(carryTotal(carry, days, Number(settings.weekHours) || 0, day, credits, offs).total / MIN);
  return { day, min: min === 0 ? 0 : min }; // never -0
}

/**
 * Weekly totals of the last n weeks (oldest first), empty weeks included; `credit` = the absence
 * credit of the week up to and including today.
 * @param {Day[]} days @param {string} today @param {number} n @param {Map<string, number>} [credits] day → ms
 */
export function weeklyHours(days, today, n, credits = new Map()) {
  const cur = weekStart(today);
  const sums = new Map();
  for (const d of days) {
    const ws = weekStart(d.day);
    sums.set(ws, (sums.get(ws) || 0) + d.sum);
  }
  const cred = new Map();
  for (const [k, ms] of credits) if (k <= today) cred.set(weekStart(k), (cred.get(weekStart(k)) || 0) + ms);
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const ws = addDays(cur, -7 * i);
    out.push({ start: ws, week: isoWeek(ws).week, sum: sums.get(ws) || 0, credit: cred.get(ws) || 0 });
  }
  return out;
}

/** Same day n months later (negative: earlier), clamped to the month's last day. @param {string} key @param {number} n */
export function addMonths(key, n) {
  const { y, m, d } = parseDay(key);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return `${first.getUTCFullYear()}-${pad2(first.getUTCMonth() + 1)}-${pad2(Math.min(d, last))}`;
}

/**
 * Monthly totals of the last n calendar months (oldest first), empty months included, each with its
 * target (Mon–Fri × weekHours / 5, the current month up to and including today) and its absence
 * credit (up to and including today).
 * @param {Day[]} days @param {string} today @param {number} n @param {number} weekHours @param {Map<string, number>} [credits] day → ms
 * @returns {{ month: string, start: string, sum: number, credit: number, target: number }[]}
 */
export function monthlyHours(days, today, n, weekHours, credits = new Map()) {
  const sums = new Map();
  for (const d of days) {
    const mk = d.day.slice(0, 7);
    sums.set(mk, (sums.get(mk) || 0) + d.sum);
  }
  const cred = new Map();
  for (const [k, ms] of credits) if (k <= today) cred.set(k.slice(0, 7), (cred.get(k.slice(0, 7)) || 0) + ms);
  const out = [];
  const cur = `${today.slice(0, 7)}-01`;
  for (let i = n - 1; i >= 0; i--) {
    const start = addMonths(cur, -i);
    const end = addDays(addMonths(start, 1), -1);
    const month = start.slice(0, 7);
    const target = workdays(start, end < today ? end : today) * (weekHours / 5) * HOUR;
    out.push({ month, start, sum: sums.get(month) || 0, credit: cred.get(month) || 0, target });
  }
  return out;
}

/**
 * Averages, longest day, breaks (gaps between pairs), heatmap of punches (logical weekday × hour).
 * @param {Entry[]} entries @param {Day[]} days
 */
export function stats(entries, days) {
  const firsts = [], lasts = [], breaks = [];
  let longest = null;
  for (const d of days) {
    if (!d.punches.length) continue;
    const first = d.punches[0];
    const last = d.punches[d.punches.length - 1];
    const zf = zoned(first.ts, first.tz || DEFAULT_TZ);
    const zl = zoned(last.ts, last.tz || DEFAULT_TZ);
    // A punch on the next calendar date (night shift) counts as > 24 h, so averages stay right.
    const after = (/** @type {Entry} */ p, /** @type {{y:number,m:number,d:number}} */ z) =>
      `${z.y}-${pad2(z.m)}-${pad2(z.d)}` !== d.day ? 1440 : 0;
    firsts.push(zf.h * 60 + zf.mi + after(first, zf));
    lasts.push(zl.h * 60 + zl.mi + after(last, zl));
    const ok = d.pairs.filter((p) => p.status === 'ok');
    if (ok.length > 1) {
      let br = 0;
      for (let i = 1; i < ok.length; i++) br += minute(ok[i].start) - minute(/** @type {number} */ (ok[i - 1].end));
      breaks.push(br);
    }
    if (d.sum > 0 && (!longest || d.sum > longest.sum)) longest = { day: d.day, sum: d.sum };
  }
  const avg = (/** @type {number[]} */ a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
  /** @type {number[][]} */
  const heat = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const d of days) {
    for (const e of d.punches) heat[weekday(d.day)][zoned(e.ts, e.tz || DEFAULT_TZ).h]++;
  }
  return {
    avgFirst: avg(firsts),
    avgLast: avg(lasts),
    longest,
    avgBreak: avg(breaks),
    breakDays: breaks.length,
    workedDays: firsts.length,
    heat,
  };
}

/** Minutes since midnight → "HH:MM". @param {number|null} min */
export function minutesToClock(min) {
  if (min == null) return '–';
  const m = Math.round(min) % 1440;
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
}

/** "HH:MM" → minutes after midnight, or null. @param {string} time */
export function clockToMinutes(time) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(time));
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * Calendar date of a punch entered for a logical day: with night shifts, a time before `dayStart`
 * belongs to the next calendar date (so it stays in that logical day).
 * @param {string} day logical day "YYYY-MM-DD" @param {string} time "HH:MM" @param {number} dayStart
 */
export function calendarDate(day, time, dayStart) {
  const min = clockToMinutes(time);
  return dayStart > 0 && min != null && min < dayStart ? addDays(day, 1) : day;
}

/** Target hours per week from user input ("42", "42.5", "42,5"); null if empty or not a number 0–80. @param {string} text */
export function parseHours(text) {
  const s = String(text ?? '').trim().replace(',', '.');
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(s)) return null;
  const v = Number(s);
  return v >= 0 && v <= 80 ? Math.round(v * 100) / 100 : null;
}

/**
 * Logical day "YYYY-MM-DD" + "HH:MM" in zone tz → epoch (with night shifts a time before the day
 * change lands on the next calendar date). null for incomplete input.
 * @param {string} day @param {string} time @param {string} tz @param {number} [dayStart]
 */
export function entryEpoch(day, time, tz, dayStart = 0) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || clockToMinutes(time) == null) return null;
  const { y, m, d } = parseDay(calendarDate(day, time, dayStart));
  const [hh, mm] = time.split(':').map(Number);
  return zonedToEpoch(y, m, d, hh, mm, tz);
}

/**
 * Time of a punch after the edit dialog. If date and time are what the dialog was opened with, the
 * original timestamp stays exactly as it was: a punch in a repeated hour (daylight saving ends) is not
 * moved by an hour when only the note changes. Otherwise the entered day and time count.
 * @param {{ ts: number } | null} original the punch being edited (null: a new one)
 * @param {{ day: string, time: string } | null} opened what the dialog showed when it opened
 * @param {string} day @param {string} time @param {string} tz @param {number} [dayStart]
 */
export function editedTs(original, opened, day, time, tz, dayStart = 0) {
  if (original && Number.isFinite(original.ts) && opened && opened.day === day && opened.time === time) return original.ts;
  return entryEpoch(day, time, tz, dayStart);
}

// ------------------------------------------------------------ absences

/**
 * An absence is a whole or half logical day off: vacation, sick, public holiday, time off in lieu
 * («comp»), other. It is its own record (kind 'absence', see store.js); it never takes part in pairing.
 * It credits the day's target time: weekHours / 5 for a whole day, half of that for a half day, nothing
 * on a Saturday or Sunday (those have no target either). Time off in lieu credits nothing: the balance
 * pays for it. A day holds one whole absence or two half ones (absenceRoom).
 * @typedef {{ id: string, kind: 'absence', day: string, type: string, half?: boolean, note?: string, ts?: number, tz?: string }} Absence
 */
export const ABSENCE_TYPES = /** @type {const} */ (['vacation', 'sick', 'holiday', 'comp', 'other']);

/** The stored type as one of ABSENCE_TYPES (unknown = other). @param {unknown} v */
export const absenceType = (v) => (ABSENCE_TYPES.includes(/** @type {any} */ (v)) ? /** @type {(typeof ABSENCE_TYPES)[number]} */ (v) : 'other');

const DAY_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** A valid day key "YYYY-MM-DD". @param {unknown} v */
export const isDayKey = (v) => typeof v === 'string' && DAY_KEY_RE.test(v) && addDays(v, 0) === v;

/** Credited time of one absence in ms. @param {{ day: string, half?: boolean, type?: string }} a @param {number} weekHours */
export function absenceCredit(a, weekHours) {
  if (!isDayKey(a.day) || weekday(a.day) > 4 || a.type === 'comp') return 0;
  const h = Number(weekHours);
  return Number.isFinite(h) && h > 0 ? Math.round(((a.half ? 0.5 : 1) * h * HOUR) / 5) : 0;
}

// A day holds absences worth one day at most: one whole, or two halves (of any kinds, the same one
// twice too). Counted in half days so that no sum is ever a float.
/** Half days in one day. */
export const DAY_HALVES = 2;

/** Half days an absence takes: a whole day 2, a half day 1. @param {{ half?: boolean }} a */
export const absenceHalves = (a) => (a.half ? 1 : DAY_HALVES);

/** Half days these absences take together (may exceed DAY_HALVES on a day over-full from sync). @param {{ half?: boolean }[]} absences */
export const halvesTaken = (absences) => absences.reduce((s, a) => s + absenceHalves(a), 0);

/**
 * May an absence go on a day? The one rule for the dialog, the store and the import.
 * `others`: the day's other live absences (the store passes its own only; the app layer adds the
 * calendar's holidays through absenceRoomOn).
 * `before`: the half days this same absence already has on that day (an edit that stays on its day;
 * 0 for a new one or one moved here). An edit may keep or lower its share even on a day that holds more
 * than a day (two devices offline, or an old app version), never raise it beyond what is free.
 * @param {{ half?: boolean }[]} others @param {boolean} half the absence wanted @param {number} [before]
 * @returns {null | 'absence_full' | 'absence_half_only'} null: it fits; otherwise why not
 */
export function absenceRoom(others, half, before = 0) {
  const want = half ? 1 : DAY_HALVES;
  const free = DAY_HALVES - halvesTaken(others);
  if (want <= free || (before > 0 && want <= before)) return null;
  return free >= 1 ? 'absence_half_only' : 'absence_full';
}

/**
 * absenceRoom() with the holiday calendar's days of that day counted as taken room: a whole calendar
 * holiday leaves no room for an own absence, a half one room for one half. Only the app layer knows the
 * calendar (loaded lazily); the store checks without it, so records from sync or from a device without
 * the calendar loaded are never refused. An absence that already sits on such a day may stay (`before`).
 * @param {{ half?: boolean }[]} own the day's other own absences @param {{ half?: boolean }[]} calendar the calendar's days of that day
 * @param {boolean} half @param {number} [before]
 * @returns {null | 'absence_full' | 'absence_half_only' | 'absence_cal'} 'absence_cal': the calendar alone fills the day
 */
export function absenceRoomOn(own, calendar, half, before = 0) {
  const why = absenceRoom([...own, ...calendar], half, before);
  return why && halvesTaken(calendar) >= DAY_HALVES ? 'absence_cal' : why;
}

/**
 * The half days each absence of one day counts for, never more than a day in all. A day that holds
 * more (written on two devices at once, or by an old app version) gives its day in a fixed order: the
 * calendar's holidays, then own holidays (both lower the target), then whole before half, then by id,
 * so that every device counts the same. The rest counts nothing until it is deleted.
 * @template {{ id?: string, half?: boolean, cal?: boolean, type?: string }} A @param {A[]} absences of one day
 * @returns {Map<A, number>} absence → half days it counts (0, 1 or 2)
 */
export function countedHalves(absences) {
  const rank = (/** @type {A} */ a) => (a.cal ? 0 : absenceType(a.type) === 'holiday' ? 1 : 2);
  const order = [...absences].sort((a, b) => rank(a) - rank(b) || absenceHalves(b) - absenceHalves(a) || String(a.id ?? '').localeCompare(String(b.id ?? '')));
  /** @type {Map<A, number>} */
  const out = new Map();
  let left = DAY_HALVES;
  for (const a of order) {
    const n = Math.min(absenceHalves(a), left);
    out.set(a, n);
    left -= n;
  }
  return out;
}

/** Credit of an absence that counts `halves` half days (countedHalves). @param {{ day: string, type?: string }} a @param {number} halves @param {number} weekHours */
export const countedCredit = (a, halves, weekHours) => (halves > 0 ? absenceCredit({ day: a.day, type: a.type, half: halves < DAY_HALVES }, weekHours) : 0);

/** The absences grouped by their day (invalid days left out). @template {{ day: string }} A @param {A[]} absences @returns {Map<string, A[]>} */
function byDayKey(absences) {
  /** @type {Map<string, A[]>} */
  const out = new Map();
  for (const a of absences) {
    if (!isDayKey(a.day)) continue;
    const list = out.get(a.day);
    if (list) list.push(a);
    else out.set(a.day, [a]);
  }
  return out;
}

/**
 * The credit each absence counts for (the export's rows): its countedHalves share of its day, so that
 * the rows of a day over-full from sync add up to that day's credit.
 * @template {{ day: string, half?: boolean, type?: string, cal?: boolean, id?: string }} A @param {A[]} absences @param {number} weekHours
 * @returns {Map<A, number>}
 */
export function creditOfEach(absences, weekHours) {
  /** @type {Map<A, number>} */
  const out = new Map();
  for (const list of byDayKey(absences).values()) for (const [a, n] of countedHalves(list)) out.set(a, countedCredit(a, n, weekHours));
  return out;
}

/**
 * Credit per day: the sum of the day's absences, at most one day's target (two halves of vacation are a
 * whole day; a day over-full from sync never credits more than a day, see countedHalves). Only the
 * holidays' part with `onlyHolidays` (offByDay).
 * @param {{ day: string, half?: boolean, type?: string, cal?: boolean, id?: string }[]} absences @param {number} weekHours
 * @param {boolean} [onlyHolidays] @returns {Map<string, number>}
 */
export function creditByDay(absences, weekHours, onlyHolidays = false) {
  /** @type {Map<string, number>} */
  const out = new Map();
  for (const [day, list] of byDayKey(absences)) {
    const full = absenceCredit({ day }, weekHours);
    let sum = 0;
    for (const [a, n] of countedHalves(list)) if (!onlyHolidays || isHoliday(a)) sum += countedCredit(a, n, weekHours);
    out.set(day, Math.min(sum, full));
  }
  return out;
}

/**
 * The days of the list: buildDays() plus the absences, each day with its `absences` and `credit`;
 * a day with an absence and no punch becomes an empty day. Newest first.
 * @param {Day[]} days @param {Absence[]} absences @param {number} weekHours @returns {Day[]}
 */
export function withAbsences(days, absences, weekHours) {
  /** @type {Map<string, Day>} */
  const map = new Map(days.map((d) => [d.day, { ...d, absences: [], credit: 0, off: 0 }]));
  const credits = creditByDay(absences, weekHours);
  const offs = offByDay(absences, weekHours);
  for (const a of absences) {
    if (!isDayKey(a.day)) continue;
    let d = map.get(a.day);
    if (!d) map.set(a.day, (d = { day: a.day, pairs: [], punches: [], sum: 0, open: false, running: false, absences: [], credit: 0, off: 0 }));
    /** @type {Absence[]} */ (d.absences).push(a);
    d.credit = credits.get(a.day) || 0;
    d.off = Math.min(d.credit, offs.get(a.day) || 0);
  }
  return [...map.values()].sort((a, b) => (a.day < b.day ? 1 : -1));
}

/**
 * A public holiday (a day of the calendar or an absence of type «holiday») lowers the day's target
 * instead of counting as worked time: on 25 December the target is 0, on a half holiday half the day.
 * The balance is the same either way (worked + credit − target); only what is shown differs.
 * @param {{ cal?: boolean, type?: string }} a
 */
export const isHoliday = (a) => !!a.cal || absenceType(a.type) === 'holiday';

/** Per day, the part of the target a holiday takes off (ms). @param {Absence[] | any[]} absences @param {number} weekHours */
export function offByDay(absences, weekHours) {
  // All of the day's absences share its one day (countedHalves); only the holidays' part lowers the target.
  return creditByDay(absences, weekHours, true);
}

/**
 * The days an absence entry creates: the one day, or every Monday–Friday from `from` to `to` (both
 * included; a range over a weekend leaves the weekend out).
 * @param {string} from @param {string} [to]
 */
export function absenceDays(from, to) {
  if (!to || to === from) return [from];
  const out = [];
  for (let k = from; k <= to; k = addDays(k, 1)) if (weekday(k) < 5) out.push(k);
  return out;
}

// ------------------------------------------------------------ week and month sheets

/** The ISO week (Monday–Sunday) of a day. @param {string} key @returns {{ from: string, to: string }} */
export function weekRange(key) {
  const from = weekStart(key);
  return { from, to: addDays(from, 6) };
}

/** The calendar month of a day. @param {string} key @returns {{ from: string, to: string }} */
export function monthRange(key) {
  const from = `${key.slice(0, 7)}-01`;
  return { from, to: addDays(addMonths(from, 1), -1) };
}

/**
 * A printable sheet for a period: one row per calendar day (empty days included) and the totals.
 * The totals count up to and including today (a period that is not over yet: `partial`), the target
 * is weekHours / 5 per Monday–Friday of that span, the balance = worked + credit − target.
 * @param {Day[]} days from withAbsences() (newest first or in any order)
 * @param {string} from @param {string} to @param {string} today @param {number} weekHours
 */
export function periodSheet(days, from, to, today, weekHours) {
  const byDay = new Map(days.map((d) => [d.day, d]));
  const rows = [];
  for (let k = from; k <= to; k = addDays(k, 1)) {
    const d = byDay.get(k);
    rows.push({
      day: k,
      wd: weekday(k),
      pairs: d ? d.pairs : [],
      absences: (d && d.absences) || [],
      worked: d ? d.sum : 0,
      credit: (d && d.credit) || 0,
      off: (d && d.off) || 0,
      open: d ? d.open : false,
    });
  }
  const end = to < today ? to : today;
  const counted = rows.filter((r) => r.day <= end);
  const worked = counted.reduce((s, r) => s + r.worked, 0);
  const credit = counted.reduce((s, r) => s + r.credit, 0);
  const off = counted.reduce((s, r) => s + r.off, 0);
  const target = from <= end ? workdays(from, end) * (weekHours / 5) * HOUR : 0;
  return { from, to, rows, totals: { worked, credit, off, target, diff: worked + credit - target, end, partial: to > today } };
}
