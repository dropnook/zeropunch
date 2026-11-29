// CSV import (importcsv.js): the own export round-trips, simple «date;time» and «date;kind» files, quotes
// and BOM, and the plan (duplicates, future, too old, full days, a day of absences a day; more in absenceday.test.js).
import { describe, it, expect } from 'vitest';
import { splitCsv, parseDate, parseTime, readCsv, planImport, planAbsences, parseAbsenceLabel, parseHalf } from '../../public/js/importcsv.js';
import { zonedToEpoch, ABSENCE_TYPES } from '../../public/js/time.js';
import { DICT, t, setLang } from '../../public/js/i18n.js';
import { absenceLabel } from '../../public/js/listview.js';

const Z = 'Europe/Zurich';
const at = (/** @type {number} */ d, /** @type {number} */ h, /** @type {number} */ mi) => zonedToEpoch(2026, 11, d, h, mi, Z);

describe('reading', () => {
  it('fields: delimiter guessed, quotes and doubled quotes, CRLF, BOM, empty lines', () => {
    expect(splitCsv('﻿a;b;"c;d"\r\n\r\n1;"x ""y""";3\n')).toEqual([['a', 'b', 'c;d'], ['1', 'x "y"', '3']]);
    expect(splitCsv('a,b\n1,2')).toEqual([['a', 'b'], ['1', '2']]);
    expect(splitCsv('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']]);
  });

  it('dates and times in the usual Swiss and ISO forms', () => {
    expect(parseDate('2026-11-24')).toBe('2026-11-24');
    expect(parseDate('24.11.2026')).toBe('2026-11-24');
    expect(parseDate('4.1.26')).toBe('2026-01-04');
    expect(parseDate('31.02.2026')).toBeNull();
    expect(parseTime('7:30')).toBe(450);
    expect(parseTime('07:30:15')).toBe(450);
    expect(parseTime('24:00')).toBeNull();
  });

  it('Zeropunch’s own export: the calendar date and zone of each punch, absence rows as absences', () => {
    const csv = [
      'Tag (zählt zu);Kalenderdatum;Zeit;Zeitzone;Notiz;Drin/draussen;Tagestotal;Abwesenheit;Gutschrift',
      '2026-11-24;2026-11-24;;Europe/Zurich;;;;Ferien;8:24',
      '2026-11-23;2026-11-23;22:00;Europe/Zurich;Nacht;drin;;;',
      '2026-11-23;2026-11-24;02:00;Europe/Zurich;;draussen;4:00;;',
    ].join('\r\n');
    const r = readCsv(csv);
    expect(r.punches.map((p) => [p.ts, p.note])).toEqual([[at(23, 22, 0), 'Nacht'], [at(24, 2, 0), '']]);
    expect(r.absences).toEqual([{ day: '2026-11-24', type: 'vacation', half: false, note: '', line: 2 }]);
    expect(r.unreadable).toEqual([]);
  });

  it('the export’s absence rows: every type and half day as absenceLabel() writes them, in both languages', () => {
    for (const l of /** @type {const} */ (['en', 'de'])) {
      setLang(l);
      const rows = ABSENCE_TYPES.flatMap((type, i) =>
        [false, true].map((half, j) => `2026-11-${String(2 + i * 2 + j).padStart(2, '0')};2026-11-${String(2 + i * 2 + j).padStart(2, '0')};;Europe/Zurich;'=n${i}${j};;;${absenceLabel({ type, half })};4:12`),
      );
      const r = readCsv(rows.join('\n'), Z);
      expect(r.unreadable, l).toEqual([]);
      expect(r.absences.map((a) => [a.type, a.half, a.note]), l).toEqual(ABSENCE_TYPES.flatMap((type, i) => [[type, false, `=n${i}0`], [type, true, `=n${i}1`]]));
    }
    setLang('en');
    // A holiday of the export's calendar (its name, not a kind) is not read; a note «Ferien» is no kind.
    const r = readCsv('2026-12-25;2026-12-25;;Europe/Zurich;;;;Weihnachten;8:24\n2026-11-20;2026-11-20;;Europe/Zurich;Ferien;;;Krank;8:24', Z);
    expect(r.unreadable).toEqual([1]);
    expect(r.absences.map((a) => [a.day, a.type, a.note])).toEqual([['2026-11-20', 'sick', 'Ferien']]);
  });

  it('simple absences «date;kind[;half][;note]»: labels in English or German, any case, half marks, notes', () => {
    const csv = [
      'Datum;Art;Halb;Notiz',
      '2026-11-06;Andere;;Weiterbildung',
      '2026-11-12;Kompensation;halb;',
      '24.11.2026;Vacation',
      ' 25.11.2026 ; public HOLIDAY ; ½ ',
      '26.11.2026;krank;0,5;Grippe',
      '27.11.2026;Time off in lieu;1/2',
      '30.11.2026;Other absence;Half day;x',
      '01.12.2026;Ferien;Skiwoche',
      '02.12.2026;Urlaub',
      '03.12.2026;Ferien;bald;mit Note',
      `04.12.2026;Ferien;;${'n'.repeat(80)}`,
    ].join('\n');
    const r = readCsv(csv, Z);
    expect(r.absences.map((a) => [a.day, a.type, a.half, a.note])).toEqual([
      ['2026-11-06', 'other', false, 'Weiterbildung'],
      ['2026-11-12', 'comp', true, ''],
      ['2026-11-24', 'vacation', false, ''],
      ['2026-11-25', 'holiday', true, ''],
      ['2026-11-26', 'sick', true, 'Grippe'],
      ['2026-11-27', 'comp', true, ''],
      ['2026-11-30', 'other', true, 'x'],
      ['2026-12-01', 'vacation', false, 'Skiwoche'],
      ['2026-12-04', 'vacation', false, 'n'.repeat(60)],
    ]);
    // «Urlaub» is no kind of the app; «bald» is no half mark while a note follows
    expect(r.unreadable).toEqual([10, 11]);
    expect(r.punches).toEqual([]);
  });

  it('a file may mix punches and absences', () => {
    const r = readCsv('24.11.2026;07:30\n24.11.2026;Kompensation;halb\n24.11.2026;12:00;Mittag\n2026-11-25;Sick', Z);
    expect(r.punches.map((p) => [p.ts, p.note])).toEqual([[at(24, 7, 30), ''], [at(24, 12, 0), 'Mittag']]);
    expect(r.absences.map((a) => [a.day, a.type, a.half, a.line])).toEqual([['2026-11-24', 'comp', true, 2], ['2026-11-25', 'sick', false, 4]]);
    expect(r.unreadable).toEqual([]);
  });

  it('kind words come from the texts of both languages, the half marks too', () => {
    for (const type of ABSENCE_TYPES) {
      for (const l of /** @type {const} */ (['en', 'de'])) {
        expect(parseAbsenceLabel(DICT[l][`abs_${type}`].toUpperCase())).toEqual({ type, half: false });
        expect(parseAbsenceLabel(DICT[l].abs_half_label.replace('{name}', DICT[l][`abs_${type}`]))).toEqual({ type, half: true });
      }
      expect(parseAbsenceLabel(type)).toEqual({ type, half: false });
    }
    expect(parseAbsenceLabel('Andere')).toEqual({ type: 'other', half: false });
    expect(parseAbsenceLabel('Other')).toEqual({ type: 'other', half: false });
    expect(parseAbsenceLabel('Weihnachten')).toBeNull();
    expect(parseAbsenceLabel('Weihnachten · halber Tag')).toBeNull();
    for (const m of ['½', 'halb', 'HALF', '0.5', '0,5', '1/2', 'Halber Tag']) expect(parseHalf(m), m).toBe(true);
    expect(parseHalf(' ')).toBe(false);
    expect(parseHalf('ganz')).toBeNull();
    // the import's own texts exist in both languages
    for (const k of ['import_title_mix', 'import_title_abs', 'import_text_mix', 'import_text_abs', 'import_done_abs', 'import_done_mix']) {
      expect(DICT.en[k], k).toBeTypeOf('string');
      expect(DICT.de[k], k).toBeTypeOf('string');
    }
  });

  it('simple files: date and time in two fields or one, a note after; a header is fine, junk is reported', () => {
    const r = readCsv('Datum;Zeit;Notiz\n24.11.2026;07:30;früh\n2026-11-24 12:00\nkaputt;12\n', Z);
    expect(r.punches.map((p) => [p.ts, p.tz, p.note])).toEqual([[at(24, 7, 30), Z, 'früh'], [at(24, 12, 0), Z, '']]);
    expect(r.unreadable).toEqual([4]);
  });
});

describe('the plan', () => {
  const o = { now: at(28, 12, 0), oldestDay: '2025-10-28', dayStart: 0, maxPerDay: 12, placesTaken: () => 0 };
  const p = (/** @type {number} */ ts) => ({ ts, tz: Z, note: '' });

  it('duplicates (at the same minute, also within the file), future, too old', () => {
    const plan = planImport([p(at(24, 7, 30)), p(at(24, 7, 30) + 20_000), p(at(24, 8, 0)), p(at(29, 8, 0)), p(zonedToEpoch(2025, 1, 2, 8, 0, Z))], [{ ts: at(24, 8, 0) }], o);
    expect(plan.add.map((x) => x.ts)).toEqual([at(24, 7, 30)]);
    expect(plan).toMatchObject({ dup: 2, future: 1, old: 1, full: 0, days: 1 });
  });

  it('a day takes 12 places with what it already holds', () => {
    const many = Array.from({ length: 6 }, (_, i) => p(at(25, 8 + i, 0)));
    const plan = planImport(many, [], { ...o, placesTaken: (day) => (day === '2026-11-25' ? 9 : 0) });
    expect(plan.add).toHaveLength(3);
    expect(plan.full).toBe(3);
  });

  it('punches are planned first; the absences of the same import get only the places left', () => {
    const many = Array.from({ length: 6 }, (_, i) => p(at(25, 8 + i, 0)));
    const plan = planImport(many, [], { ...o, placesTaken: (day) => (day === '2026-11-25' ? 9 : 0) });
    expect(plan.add).toHaveLength(3);
    expect(plan.perDay.get('2026-11-25')).toBe(3);
    const abs = planAbsences([{ day: '2026-11-25', type: 'vacation', half: true, note: '', line: 1 }], [], {
      today: '2026-11-28', oldestDay: '2025-10-28', aheadDays: 31, maxPerDay: 12,
      placesTaken: (day) => (day === '2026-11-25' ? 9 : 0) + (plan.perDay.get(day) || 0),
    });
    expect(abs.add).toHaveLength(0);
    expect(abs.skip).toBe(1);
  });

  it('a file with 12 punches and an absence on one day keeps all 12 punches (the day stays closed)', () => {
    const twelve = Array.from({ length: 12 }, (_, i) => p(at(24, 7 + i, 0)));
    const plan = planImport(twelve, [], o);
    expect(plan.add).toHaveLength(12);
    expect(plan.full).toBe(0);
    const abs = planAbsences([{ day: '2026-11-24', type: 'vacation', half: true, note: '', line: 13 }], [], {
      today: '2026-11-28', oldestDay: '2025-10-28', aheadDays: 31, maxPerDay: 12,
      placesTaken: (day) => plan.perDay.get(day) || 0,
    });
    expect(abs.add).toHaveLength(0);
    expect(abs.skip).toBe(1);
    // 10 punches leave room for two halves
    const ten = planImport(twelve.slice(0, 10), [], o);
    const two = planAbsences([{ day: '2026-11-24', type: 'vacation', half: true, note: '', line: 1 }, { day: '2026-11-24', type: 'sick', half: true, note: '', line: 2 }], [], {
      today: '2026-11-28', oldestDay: '2025-10-28', aheadDays: 31, maxPerDay: 12,
      placesTaken: (day) => ten.perDay.get(day) || 0,
    });
    expect(two.add).toHaveLength(2);
  });
});

describe('the plan of absences', () => {
  const o = { today: '2026-11-28', oldestDay: '2025-10-28', aheadDays: 31, maxPerDay: 12, placesTaken: () => 0 };
  let line = 0;
  const a = (/** @type {string} */ day, type = 'vacation', half = false) => ({ day, type, half, note: '', line: ++line });

  it('one already there with the same type and half flag is a duplicate, also within the file', () => {
    const plan = planAbsences([a('2026-11-20'), a('2026-11-21', 'sick'), a('2026-11-21', 'sick'), a('2026-11-23', 'comp', true)], [{ day: '2026-11-20', type: 'vacation', half: false }], o);
    expect(plan.add.map((x) => [x.day, x.type, x.half])).toEqual([['2026-11-21', 'sick', false], ['2026-11-23', 'comp', true]]);
    expect(plan).toMatchObject({ dup: 2, skip: 0 });
  });

  it('a day of absences a day: no room left on a day with a whole one, a whole one not next to a half', () => {
    const plan = planAbsences([a('2026-11-20', 'vacation', true), a('2026-11-21', 'sick'), a('2026-11-24'), a('2026-11-24', 'other')], [{ day: '2026-11-20', type: 'vacation', half: false }, { day: '2026-11-21', type: 'comp' }], o);
    expect(plan.add.map((x) => [x.day, x.type])).toEqual([['2026-11-24', 'vacation']]);
    expect(plan).toMatchObject({ dup: 0, skip: 3 });
  });

  it('not older than kept, at most 31 days ahead, not on a full day', () => {
    const plan = planAbsences([a('2025-10-27'), a('2025-10-28'), a('2026-12-29'), a('2026-12-30'), a('2026-11-25')], [], { ...o, placesTaken: (day) => (day === '2026-11-25' ? 12 : 0) });
    expect(plan.add.map((x) => x.day)).toEqual(['2025-10-28', '2026-12-29']);
    expect(plan).toMatchObject({ dup: 0, skip: 3 });
  });
});

describe('the import texts', () => {
  it('mention absences only when there are some; the German ones follow the «Stempel» wording', async () => {
    const { setWords } = await import('../../public/js/i18n.js');
    setLang('de');
    expect(t('import_text_mix', { n: 3, days: 2, dup: 1, skip: 0, abs: '2 Abwesenheiten', ahead: 31 })).toMatch(/^3 neue Punches an 2 Tagen und 2 Abwesenheiten\. Schon vorhanden: 1\. Übersprungen: 0 .*Folgetagen\.$/);
    expect(t('import_text')).not.toMatch(/Abwesenheit/);
    setWords('stamp');
    expect(t('import_title_mix')).toBe('Stempel und Abwesenheiten importieren?');
    expect(t('import_done_mix', { p: '1 x', a: 'y' })).toBe('1 x und y importiert.');
    setWords('punch');
    setLang('en');
    expect(t('import_hint')).toMatch(/«date;absence»/);
  });
});
