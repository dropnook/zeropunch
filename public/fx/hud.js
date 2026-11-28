// Machine vision («Terminator»): a near-black plate, red lines and bars; a crosshair locks onto the time
// (left, impact), then large pale words (right): «TARGET ACQUIRED:» and the name, or the film's line.
import { s, g, text, vars, uid } from '../js/punchfx.js';

const MONO = 'ui-monospace, Menlo, Consolas, monospace';
const RED = '#ff3b24';
const DIM = '#b3200f';
// text: pale cream (14:1 on the plate), pale salmon for the label and readouts (8:1)
const HOT = '#fff1ea';
const PALE = '#ffa592';
// the target's centre; the text column from X, ROOM wide
const TX = 31;
const TY = 40;
const X = 63;
const ROOM = 93;

/** Trimmed, «HUMAN» without one, cut to 14 characters with «…». @param {unknown} user */
export function targetName(user) {
  const c = [...(typeof user === 'string' ? user.trim() : '')];
  return !c.length ? 'HUMAN' : c.length > 14 ? `${c.slice(0, 14).join('')}…` : c.join('');
}

/** Size for n mono characters (0.62 em, generous) in ROOM. @param {number} n @param {number} max */
const fit = (n, max) => Math.min(max, Math.floor((ROOM * 10) / (n * 0.62)) / 10);

/** @param {number} x @param {number} y @param {string} str @param {string} fill @param {number} z @param {string} [an] @param {Record<string, any>} [a] */
const mono = (x, y, str, fill, z, an = 'start', a = {}) => text(x, y, str, fill, z, { 'font-family': MONO, 'font-weight': 700, 'text-anchor': an, 'stroke-linejoin': 'round', ...a });
const tiny = (x, y, str, an) => mono(x, y, str, PALE, 6.5, an);
/** Pale text, a black rim, a thin red glow. @param {number} x @param {number} y @param {string} str @param {string} fill @param {number} z @param {string} [an] */
const big = (x, y, str, fill, z, an) => [
  mono(x, y, str, RED, z, an, { stroke: RED, 'stroke-opacity': 0.3, 'stroke-width': z / 4 }),
  mono(x, y, str, fill, z, an, { stroke: '#000', 'stroke-width': z / 10, 'paint-order': 'stroke' }),
];

export default (/** @type {string} */ time, /** @type {{ user?: string, out?: boolean }} */ o = {}) => {
  const t = /^\d{1,2}:\d{2}$/.test(time) ? time : '12:00';
  const out = !!o.out;
  const name = targetName(o.user);
  // in: a label, the name below; out: two lines; centred on y 41
  const a = out ? fit(7, 24) : fit(16, 10);
  const b = out ? a : fit([...name].length, 22);
  const gap = out ? 0.36 * a : 4;
  const y1 = 41 - (0.73 * a + gap + 0.76 * b) / 2 + 0.73 * a;
  const y2 = y1 + gap + 0.76 * b;
  const id = uid('hud');
  const all = { x: -160, y: -80, width: 480, height: 240 };
  return [
    s('defs', {}, s('pattern', { id, width: 4, height: 2, patternUnits: 'userSpaceOnUse' }, s('rect', { width: 4, height: 0.7, fill: RED, 'fill-opacity': 0.09 }))),
    // past the viewBox: near-black at any shape, red scan lines
    s('rect', { ...all, fill: '#1a0302' }),
    s('rect', { ...all, fill: `url(#${id})` }),
    g('pfx-hscan', s('rect', { x: -160, y: -6, width: 480, height: 6, fill: RED, 'fill-opacity': 0.1 })),
    // readouts, a divider, level bars
    g(
      'pfx-hdata',
      tiny(4, 10, `MODE: CLOCK-${out ? 'OUT' : 'IN'}`),
      s('path', { d: 'M60 17V71', stroke: DIM, 'stroke-width': 0.4 }),
      ...[22, 15, 19, 11].map((w, i) => vars(g('pfx-hb', s('rect', { x: 156 - w, y: 3.5 + i * 3, width: w, height: 1.8, fill: i % 2 ? DIM : RED })), { lag: `${i * -470}ms` })),
    ),
    // the target (the picker's tile shows it alone)
    g(
      'pfx-hcore',
      g('pfx-hflash', s('rect', { x: TX - 24, y: TY - 11, width: 48, height: 22, fill: RED, 'fill-opacity': 0.45 })),
      g('pfx-htime', big(TX, TY + 5, t, HOT, 14, 'middle')),
      g(
        'pfx-hx',
        s('path', { d: `M${TX} -120V${TY - 13}m0 26V200M-200 ${TY}H${TX - 26}m52 0H60`, stroke: RED, 'stroke-opacity': 0.55, 'stroke-width': 0.5 }),
        g('pfx-hdot', s('circle', { cx: TX, cy: TY, r: 5, fill: 'none', stroke: RED, 'stroke-width': 0.8 }), s('path', { d: `M${TX} ${TY - 8}v4m0 8v4m-12-8h4m8 0h4`, stroke: RED, 'stroke-width': 0.8 })),
      ),
      g('pfx-hbox', s('path', { d: `M${TX - 24} ${TY - 5}v-6h7m34 0h7v6m0 10v6h-7m-34 0h-7v-6`, stroke: RED, 'stroke-width': 1.4, fill: 'none' }), tiny(TX + 24, TY - 14, 'LOCK', 'end')),
    ),
    // the words
    g(out ? 'pfx-hquote' : 'pfx-hline', out ? [big(X, y1, "I'll be", HOT, a), big(X, y2, 'back.', HOT, b)] : [big(X, y1, 'TARGET ACQUIRED:', PALE, a), big(X, y2, name, HOT, b)]),
    // a match bar, full at the lock
    g(
      'pfx-hfoot',
      s('rect', { x: 4, y: 73.4, width: 52, height: 3, fill: 'none', stroke: DIM, 'stroke-width': 0.5 }),
      g('pfx-hmatch', s('rect', { x: 4.6, y: 74, width: 50.8, height: 1.8, fill: RED })),
      g('pfx-hpct', tiny(156, 76.5, `LOG ${out ? 'CLOSED' : 'OPEN'}`, 'end')),
    ),
  ];
};
