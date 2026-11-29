// CSV import for the nerd view, without the DOM: read punches and absences from a file and plan what to
// add. All on the device: the file is never sent anywhere; what it adds is encrypted and synced like any.
//
// Formats read (a header row is optional; «;», «,» or tab between the fields; quotes as in RFC 4180):
//   - Zeropunch's own CSV export: calendar date, time and time zone of each punch row; an absence row
//     (no time, its label in the absence column, e.g. «Ferien» or «Vacation · half day») as an absence
//   - simple: a date and a time, in two fields or one («2026-11-24;07:30», «24.11.2026 07:30»); a
//     third field is taken as a note
//   - simple absences: «date;kind[;half][;note]», kind one of the app's five absence labels in English
//     or German («2026-11-12;Kompensation;halb», «24.11.2026;Vacation»)
// Dates as 2026-11-24 or 24.11.2026 (also 24.11.26); times as 7:30, 07:30 or 07:30:15.

import { zonedToEpoch, logicalDay, isDayKey, addDays, absenceRoomOn, ABSENCE_TYPES, DEFAULT_TZ } from './time.js';
import { DICT, LANGS } from './i18n.js';

/** Longest note of a punch and of an absence (the maxlength of #i-enote and #i-abs-note). */
export const NOTE_MAX = 120;
export const ABSENCE_NOTE_MAX = 60;

const fold = (/** @type {string} */ s) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * The words that name an absence kind, folded → type: the labels of both languages (from the same texts
 * the app shows and exports), the stored type names, and a label without its trailing «absence» word
 * («Andere Abwesenheit» → «andere»). Built from the tables, so a renamed label is read at once.
 * @returns {Map<string, string>}
 */
function kindWords() {
  /** @type {Map<string, string>} */
  const out = new Map();
  for (const type of ABSENCE_TYPES) {
    out.set(type, type);
    for (const l of LANGS) {
      const label = fold(DICT[l][`abs_${type}`] || '');
      if (!label) continue;
      out.set(label, type);
      const word = fold(DICT[l].csv_absence || '');
      const short = word && label.endsWith(` ${word}`) ? label.slice(0, -word.length - 1) : '';
      if (short && !out.has(short)) out.set(short, type);
    }
  }
  return out;
}

/** «Ferien» → whole vacation; «Ferien · halber Tag» (abs_half_label of either language) → half. @param {string} s */
export function parseAbsenceLabel(s) {
  const kinds = kindWords();
  const v = fold(s);
  if (!v) return null;
  if (kinds.has(v)) return { type: /** @type {string} */ (kinds.get(v)), half: false };
  for (const l of LANGS) {
    const tpl = DICT[l].abs_half_label;
    if (!tpl || !tpl.includes('{name}')) continue;
    const [pre, post] = fold(tpl).split('{name}');
    if (v.startsWith(pre) && v.endsWith(post) && v.length > pre.length + post.length) {
      const type = kinds.get(v.slice(pre.length, v.length - post.length).trim());
      if (type) return { type, half: true };
    }
  }
  return null;
}

/** The half-day field of the simple list: true (half), false (empty = whole day), null (not a half mark). @param {string} s */
export function parseHalf(s) {
  const v = fold(s).replace(',', '.');
  if (!v) return false;
  const marks = ['½', 'halb', 'half', '0.5', '.5', '1/2', ...LANGS.map((l) => fold(DICT[l].absence_half || ''))];
  return marks.includes(v) ? true : null;
}

/** Split CSV text into rows of fields: quotes, doubled quotes, CRLF, a BOM; the delimiter is guessed. @param {string} text */
export function splitCsv(text) {
  const src = text.replace(/^﻿/, '');
  const first = src.split(/\r?\n/, 1)[0] || '';
  const count = (/** @type {string} */ c) => first.split(c).length - 1;
  const delim = count(';') >= count(',') && count(';') >= count('\t') ? ';' : count('\t') > count(',') ? '\t' : ',';
  /** @type {string[][]} */
  const rows = [];
  /** @type {string[]} */
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === delim) {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

/** «2026-11-24», «24.11.2026», «24.11.26» → "YYYY-MM-DD", or null. @param {string} s */
export function parseDate(s) {
  const v = s.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v);
  /** @type {string | null} */
  let key = null;
  if (m) key = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/.exec(v);
  if (m) key = `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return key && isDayKey(key) ? key : null;
}

/** «7:30», «07:30», «07:30:15» → minutes after midnight, or null. @param {string} s */
export function parseTime(s) {
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(s.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  return h < 24 && mi < 60 ? h * 60 + mi : null;
}

/** A field that is a valid IANA time zone. @param {string} s */
function isZone(s) {
  if (!/^[A-Za-z_]+(\/[A-Za-z0-9_+\-]+)+$|^UTC$/.test(s.trim())) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: s.trim() });
    return true;
  } catch {
    return false;
  }
}

/**
 * @typedef {{ ts: number, tz: string, note: string, line: number }} CsvPunch
 * @typedef {{ day: string, type: string, half: boolean, note: string, line: number }} CsvAbsence
 */

/**
 * The punches and absences in a CSV text. Each row: its date and time (and zone and note where the
 * format has them), or its date and an absence kind; a row with a date but neither (an unknown kind,
 * a holiday of the export's calendar) and a row without a date (other than a header) are not readable.
 * @param {string} text @param {string} [tz] the device's zone, for rows without one
 * @returns {{ punches: CsvPunch[], absences: CsvAbsence[], unreadable: number[] }}
 */
export function readCsv(text, tz = DEFAULT_TZ) {
  /** @type {CsvPunch[]} */
  const punches = [];
  /** @type {CsvAbsence[]} */
  const absences = [];
  /** @type {number[]} */
  const unreadable = [];
  const kinds = kindWords();
  const clean = (/** @type {string | undefined} */ n, /** @type {number} */ max) => (n || '').replace(/^'/, '').slice(0, max);
  splitCsv(text).forEach((raw, i) => {
    const line = i + 1;
    const f = raw.map((x) => x.trim());
    // One field «date time»: split it.
    if (f.length >= 1 && /\s/.test(f[0]) && parseDate(f[0].split(/\s+/)[0])) f.splice(0, 1, ...f[0].split(/\s+/).slice(0, 2));
    const dates = f.map(parseDate);
    const di = dates.findIndex(Boolean);
    if (di < 0) {
      if (i > 0) unreadable.push(line); // the first row may be a header
      return;
    }
    // A simple absence: «date;kind[;half][;note]» (a kind word right after the date). An unknown third
    // field with nothing after it is taken as the note («24.11.2026;Ferien;Skiwoche»).
    const kind = f[di + 1] != null ? kinds.get(fold(f[di + 1])) : undefined;
    if (kind) {
      const half = parseHalf(f[di + 2] || '');
      if (half == null && (f[di + 3] || '') !== '') {
        unreadable.push(line);
        return;
      }
      const note = half == null ? f[di + 2] : f[di + 3];
      absences.push({ day: /** @type {string} */ (dates[di]), type: kind, half: !!half, note: clean(note, ABSENCE_NOTE_MAX), line });
      return;
    }
    // Zeropunch's export: «day (counts to); calendar date; time; zone; note; …» → the calendar date.
    const second = dates[di + 1];
    const dateAt = second ? di + 1 : di;
    const day = /** @type {string} */ (dates[dateAt]);
    // The time is the field right after the date (in the export an absence row has none there, and its
    // credit further right must not pass for a time).
    const ti = dateAt + 1;
    if (f[ti] == null || parseTime(f[ti]) == null) {
      // The export's absence row: «day; day; ; zone; note; ; ; label; credit». Its logical day is the
      // first date; the label is looked for after the note, so a note that reads «Ferien» is no kind.
      const zoneHere = f[ti + 1] && isZone(f[ti + 1]);
      const noteAt = zoneHere ? ti + 2 : ti + 1;
      const label = f.slice(noteAt + 1).map(parseAbsenceLabel).find(Boolean);
      if ((f[ti] || '') === '' && label) {
        absences.push({ day: /** @type {string} */ (dates[di]), type: label.type, half: label.half, note: clean(f[noteAt], ABSENCE_NOTE_MAX), line });
      } else unreadable.push(line);
      return;
    }
    const min = /** @type {number} */ (parseTime(f[ti]));
    const zone = f[ti + 1] && isZone(f[ti + 1]) ? f[ti + 1] : tz;
    const noteAt = zone === f[ti + 1] ? ti + 2 : ti + 1;
    const note = clean(f[noteAt], NOTE_MAX);
    const [y, m, d] = day.split('-').map(Number);
    punches.push({ ts: zonedToEpoch(y, m, d, Math.floor(min / 60), min % 60, zone), tz: zone, note, line });
  });
  return { punches, absences, unreadable };
}

/**
 * What an import would add of the absences: new ones only, by the app's rule of one day of absences a
 * day (one whole or two halves, absenceRoomOn; a holiday of the calendar takes its room too), with the
 * absences of the same file counted as they are planned. One already on that day with the same type and
 * half flag is «already there», each one only once (an export with two half days of vacation on a day
 * imports back as two duplicates); a repeat within the file for which no room is left is a duplicate
 * too. One older than kept, more than `aheadDays` ahead, without room on its day or whose places are all
 * taken is skipped. Plan the punches first (planImport) and count them in `placesTaken`: an absence only
 * gets a place the day's punches leave, so a day of a file never loses a punch and stays closed.
 * @param {CsvAbsence[]} absences from readCsv
 * @param {{ day: string, type: string, half?: boolean }[]} existing the account's live absences
 * @param {{ today: string, oldestDay: string, aheadDays: number, maxPerDay: number, placesTaken: (day: string) => number, calendar?: (day: string) => { half?: boolean }[] }} o
 *   `calendar`: the holiday calendar's days of a day (none without a calendar)
 */
export function planAbsences(absences, existing, o) {
  /** @type {Map<string, { type: string, half: boolean, matched: boolean }[]>} */
  const byDay = new Map();
  const onDay = (/** @type {string} */ day) => {
    let list = byDay.get(day);
    if (!list) byDay.set(day, (list = []));
    return list;
  };
  for (const a of existing) onDay(a.day).push({ type: a.type, half: !!a.half, matched: false });
  /** @type {Map<string, number>} */
  const planned = new Map();
  const last = addDays(o.today, o.aheadDays);
  /** @type {CsvAbsence[]} */
  const add = [];
  let dup = 0;
  let skip = 0;
  for (const a of [...absences].sort((x, y) => (x.day < y.day ? -1 : x.day > y.day ? 1 : x.line - y.line))) {
    const there = onDay(a.day);
    const same = (/** @type {{ type: string, half: boolean }} */ x) => x.type === a.type && x.half === a.half;
    const twin = there.find((x) => !x.matched && same(x));
    if (twin) {
      twin.matched = true; // each one there answers one line of the file
      dup++;
      continue;
    }
    const n = planned.get(a.day) || 0;
    if (a.day < o.oldestDay || a.day > last) skip++;
    else if (absenceRoomOn(there, o.calendar ? o.calendar(a.day) : [], a.half)) {
      if (there.some(same)) dup++; // the same again within the file, no room for it: a repeat
      else skip++;
    } else if (o.placesTaken(a.day) + n >= o.maxPerDay) skip++;
    else {
      there.push({ type: a.type, half: a.half, matched: true });
      planned.set(a.day, n + 1);
      add.push(a);
    }
  }
  return { add, dup, skip };
}

/**
 * What an import would add: new punches only (one already there at the same minute is a duplicate, also
 * within the file), none in the future or older than kept, at most `maxPerDay` places a day together
 * with what the day already holds. Planned before the absences of the same file (planAbsences gets the
 * places that are left, see `perDay`).
 * @param {{ ts: number, tz: string, note: string }[]} punches from readCsv
 * @param {{ ts: number, tz?: string }[]} existing the account's punches
 * @param {{ now: number, oldestDay: string, dayStart: number, maxPerDay: number, placesTaken: (day: string) => number }} o
 */
export function planImport(punches, existing, o) {
  const minuteOf = (/** @type {number} */ ts) => Math.floor(ts / 60_000);
  const have = new Set(existing.map((e) => minuteOf(e.ts)));
  /** @type {Map<string, number>} */
  const added = new Map();
  /** @type {{ ts: number, tz: string, note: string }[]} */
  const add = [];
  let dup = 0;
  let future = 0;
  let old = 0;
  let full = 0;
  for (const p of [...punches].sort((a, b) => a.ts - b.ts)) {
    if (have.has(minuteOf(p.ts))) {
      dup++;
      continue;
    }
    if (p.ts > o.now) {
      future++;
      continue;
    }
    const day = logicalDay(p.ts, p.tz, o.dayStart);
    if (day < o.oldestDay) {
      old++;
      continue;
    }
    const n = added.get(day) || 0;
    if (o.placesTaken(day) + n >= o.maxPerDay) {
      full++;
      continue;
    }
    added.set(day, n + 1);
    have.add(minuteOf(p.ts));
    add.push(p);
  }
  return { add, dup, future, old, full, days: added.size, perDay: added };
}
