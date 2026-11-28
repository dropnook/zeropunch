// HAL 9000: a calm machine eye (our own geometric sensor, not the film's panel) is scanned, glows up
// red, pulses twice and, large on its right, politely declines by the user's name. The longest run.
import { s, g, path, text, uid } from '../js/punchfx.js';

/** The eye is drawn around 0 0: where it sits, how large. */
const EYE = 'translate(26 40) scale(1.2)';
const CY = 40;
const LENS = 9.3;
/** Longest name shown in full (usernames can have 32 characters). */
export const NAME_MAX = 14;
/** The text column right of the eye, in user units (the viewBox is 160 × 80). */
const X0 = 51;
const ROOM = 105;
const SIZE = 16;
/** A name line smaller than this gets a line of its own, and shrinks alone. */
const FLOOR = 13.5;
const LIGHT = '#ece7de';

/** The name in the quote: trimmed, «Dave» without one, cut to NAME_MAX characters with «…». @param {unknown} user */
export function quoteName(user) {
  const name = typeof user === 'string' ? user.trim() : '';
  if (!name) return 'Dave';
  const chars = [...name];
  return chars.length > NAME_MAX ? `${chars.slice(0, NAME_MAX).join('')}…` : name;
}

/** The quote (English in every language: it is the film's line). @param {unknown} user */
export const quote = (user) => [`I'm sorry, ${quoteName(user)}.`, "I'm afraid", "I can't do that."];

/**
 * Font size so a line fits ROOM, from widths per character of a light system-ui (em, a bit over SF
 * and Roboto; others a full em), less the wider tracking of small sizes. Built before it is shown.
 * @param {string} str @param {number} [base]
 */
export function fitSize(str, base = SIZE) {
  let em = 0;
  for (const ch of str)
    em += /[mwMW@]/.test(ch) ? 0.95 : /[ijlI.,'!|:;\s]/.test(ch) ? 0.27 : /[frt]/.test(ch) ? 0.34 : /[a-z_-]/.test(ch) ? 0.54 : /[A-Z0-9…]/.test(ch) ? 0.72 : 1;
  return Math.min(base, Math.floor((ROOM / em - 1.5) * 10) / 10);
}

/** The lines on the stage, each with its size: three, or four when the name needs its own. @param {unknown} user @returns {[string, number][]} */
export function layout(user) {
  const q = quote(user);
  const lines = fitSize(q[0]) < FLOOR ? ["I'm sorry,", q[0].slice(11), q[1], q[2]] : q;
  const n = lines.length - 3;
  const fit = lines.map((l) => fitSize(l));
  const rest = Math.min(...fit.filter((_, i) => i !== n), Math.max(fit[n], FLOOR));
  return lines.map((l, i) => [l, i === n ? Math.min(fit[n], rest) : rest]);
}

export default (/** @type {string} */ _time, /** @type {{ user?: string }} */ o = {}) => {
  const id = uid('hal');
  const url = (/** @type {string} */ k) => `url(#${id}${k})`;
  const stop = (/** @type {number} */ at, /** @type {string} */ color, /** @type {number} */ op = 1) => s('stop', { offset: `${at}%`, 'stop-color': color, 'stop-opacity': op });
  const lines = layout(o.user);
  // the block centred on the eye (cap height ~0.72 em, no descender on the last line); the name line
  // (and the one before it) come first, then «I'm afraid / I can't do that.» together
  const size = lines[lines.length - 1][1];
  const y1 = CY + 0.36 * size - (lines.length - 1) * 0.6 * size;
  const say = lines.map(([str, sz], i) =>
    g(i > lines.length - 3 ? 'pfx-hq2' : 'pfx-hq1', text(X0, +(y1 + i * 1.2 * size).toFixed(2), str, LIGHT, sz, { 'font-weight': 300, 'letter-spacing': 0.15, 'text-anchor': 'start' })),
  );
  // tick marks on the bezel, every 30° (the sensor's own scale)
  const ticks = [];
  for (let i = 0; i < 12; i++) {
    const a = (i * Math.PI) / 6;
    const [r1, r2] = i % 3 ? [14, 14.9] : [13.6, 15.2];
    ticks.push(`M${(r1 * Math.sin(a)).toFixed(2)} ${(-r1 * Math.cos(a)).toFixed(2)} L${(r2 * Math.sin(a)).toFixed(2)} ${(-r2 * Math.cos(a)).toFixed(2)}`);
  }
  return [
    s(
      'defs',
      {},
      s('linearGradient', { id: `${id}p`, x1: 0, y1: 0, x2: 0, y2: 1 }, stop(0, '#2a3137'), stop(100, '#101417')),
      s('radialGradient', { id: `${id}l`, cx: '50%', cy: '50%', r: '50%' }, stop(0, '#ff4a2e'), stop(45, '#c8150c'), stop(80, '#5e0604'), stop(100, '#1c0101')),
      s('radialGradient', { id: `${id}c`, cx: '50%', cy: '50%', r: '50%' }, stop(0, '#ffffff'), stop(45, '#fff1b0'), stop(100, '#ffc23a', 0)),
      s('radialGradient', { id: `${id}g`, cx: '50%', cy: '50%', r: '50%' }, stop(0, '#ff2a12', 0.55), stop(45, '#e0180a', 0.22), stop(100, '#b00000', 0)),
      s('clipPath', { id: `${id}k` }, s('circle', { r: LENS })),
    ),
    // the dark housing; it reaches past the viewBox so the whole stage is dark at any shape
    s('rect', { x: -160, y: -80, width: 480, height: 240, fill: url('p') }),
    // the sensor (one group: the picker's small tile shows it alone, larger, without the words)
    g(
      'pfx-heye',
      s(
        'g',
        { transform: EYE },
        g('pfx-hglow', s('circle', { r: 29, fill: url('g') })),
        // a bezel with its own scale, a dark well, the lens
        s('circle', { r: 16, fill: '#0a0c0e', stroke: '#55606b', 'stroke-width': 1 }),
        path(ticks.join(' '), { stroke: '#8a949e', 'stroke-width': 0.6, 'stroke-linecap': 'round' }),
        s('circle', { r: 12, fill: '#050606', stroke: '#2b3238', 'stroke-width': 1.2 }),
        g('pfx-hlens', s('circle', { r: LENS, fill: url('l') })),
        g('pfx-hring', s('circle', { r: 6, fill: 'none', stroke: '#ff8a5c', 'stroke-opacity': 0.35, 'stroke-width': 0.45 })),
        g('pfx-hcore', s('circle', { r: 2.9, fill: url('c') })),
        // a highlight on the glass and the scan line that crosses it before it lights
        path('M-6 -4.6 A7.6 7.6 0 0 1 -1.3 -7.3', { stroke: '#ffffff', 'stroke-opacity': 0.28, 'stroke-width': 0.9, 'stroke-linecap': 'round' }),
        s('g', { 'clip-path': url('k') }, g('pfx-hscan', s('rect', { x: -LENS, y: -0.5, width: LENS * 2, height: 1, fill: '#ff9a7a', 'fill-opacity': 0.8 }))),
      ),
    ),
    ...say,
  ];
};
