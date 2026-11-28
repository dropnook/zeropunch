// Ripple (Jurassic Park): night, a glass of water on the mud. Two thumps press a giant three-toed print
// (our own shape) into it, far off, then beside the glass, and ring the water. Then a line of ours.
import { s, g, path, text, vars, uid } from '../js/punchfx.js';

const CX = 124;
const TOP = 20;
const FOOT = 66;
const RT = 14.5;
const RB = 10.5;
const WY = 32;
const WR = 12.4;

/** The line in two rows, English in every language. @param {boolean} [out] */
export const lines = (out) => (out ? ['Run.', 'Your shift is over.'] : ['Something big', 'just clocked in.']);

/** Font size so a row fits 92 units (em per character, like hal.js). @param {string} str */
export function fitSize(str) {
  let em = 0;
  for (const c of str) em += /[mwMW]/.test(c) ? 0.95 : /[ijl.,'\s]/.test(c) ? 0.28 : /[frt]/.test(c) ? 0.36 : /[a-z]/.test(c) ? 0.56 : /[A-Z0-9]/.test(c) ? 0.74 : 1;
  return Math.min(12, Math.floor(920 / em) / 10);
}

const line = (d, stroke, w, a = {}) => path(d, { stroke, 'stroke-width': w, 'stroke-linecap': 'round', ...a });
const oval = (cy, rx, ry, a) => s('ellipse', { cx: CX, cy, rx, ry, ...a });
const cup = (y0, r0, y1, r1) => `M${CX - r0} ${y0}L${CX - r1} ${y1}A${r1} ${r1 * 0.27} 0 0 0 ${CX + r1} ${y1}L${CX + r0} ${y0}`;

// a heel pad and three long clawed toes
const PRINT = 'M-7 6a7 7.5 0 1 0 14 0a7 7.5 0 1 0-14 0ZM3.5 0Q4-10 2-20L0-27-2-20Q-4-10-3.5 0ZM.5-1.5Q-7-8.5-15-14L-21.5-17-18-11Q-11.5-3-4.5 3.5ZM4.5 3.5Q11.5-3 18-11L21.5-17 15-14Q7-8.5-.5-1.5Z';
// a print at (x, y), size k, at a slant: ridge, hole, floor; and the mud it throws
const print = (x, y, k, c) =>
  s('g', { transform: `translate(${x} ${y}) scale(${k} ${k * 0.6})` },
    g(`pfx-rp-p ${c}`, path(PRINT, { fill: '#6a4e36', stroke: '#6a4e36', 'stroke-width': 4.6, 'stroke-linejoin': 'round' }), path(PRINT, { fill: '#0e0805' }), path(PRINT, { fill: '#2a1c12', transform: 'translate(0 3) scale(.84)' })),
    g(`pfx-rp-c ${c}`, line('M-24 2h0M-21-14h0M23-2h0M18-18h0M-8-30h0M9 20h0', '#6a4c31', 4.5)));

export default (/** @type {string} */ _t, /** @type {{ out?: boolean }} */ o = {}) => {
  const id = { sky: uid('rp-sky'), mud: uid('rp-mud'), clip: uid('rp-clip') };
  const grad = (/** @type {string} */ i, /** @type {string} */ a, /** @type {string} */ b) =>
    s('linearGradient', { id: i, x1: 0, y1: 0, x2: 0, y2: 1 }, s('stop', { offset: 0, 'stop-color': a }), s('stop', { offset: 1, 'stop-color': b }));
  const words = lines(o.out);
  const size = Math.min(...words.map(fitSize));
  const face = (/** @type {object} */ a, k = 1) => oval(WY, WR * k, 3.4 * k, a);
  const rings = [];
  // three rings per thump, the second 404 ms after the first (the buzz's second pulse)
  for (const t of [0, 404])
    for (const k of [0, 95, 190])
      rings.push(
        vars(g('pfx-rp-r', face({ fill: 'none', stroke: '#f4feff', 'stroke-width': 1.1 }), face({ fill: 'none', stroke: '#2c7385', 'stroke-width': 0.9 }, 0.86)), {
          lag: `calc(var(--pfx-hit) + ${t + k}ms)`,
        }),
      );
  return [
    s('defs', {}, grad(id.sky, '#0f2125', '#21403f'), grad(id.mud, '#2a2119', '#54402c'), s('clipPath', { id: id.clip }, face({}))),
    g(
      'pfx-rp-k pfx-rp-all',
      // night and mud reach past the viewBox; trees, leaves, rain
      s('rect', { x: -160, y: -80, width: 480, height: 240, fill: `url(#${id.sky})` }),
      s('path', { d: 'M-9 44V36Q4 29 14 34Q22 25 34 31Q46 26 56 33Q70 27 82 33Q96 26 108 32Q118 25 128 31Q140 24 150 32Q160 28 170 34V44Z', fill: '#0a1818' }),
      s('path', { d: 'M168-6Q144-2 134 12Q152 12 168 4ZM170 12Q156 14 150 24Q162 24 170 20Z', fill: '#07120f' }),
      line('M106 6l-1.3 3.6M146 34l-1.2 3.2M98 26l-1 2.8M141 3l-1.3 3.6', '#a9cfd3', 0.7, { 'stroke-opacity': 0.4 }),
      s('rect', { x: -160, y: 42, width: 480, height: 120, fill: `url(#${id.mud})` }),
      print(29, 52, 0.46, ''),
      print(72, 66, 1.4, 'pfx-rp-2'),
      oval(FOOT + 0.4, 14, 2.6, { fill: '#120c07', 'fill-opacity': 0.7 }),
      g(
        'pfx-rp-k pfx-rp-cup',
        s('path', { d: cup(TOP, RT, FOOT, RB), fill: '#dff3f6', 'fill-opacity': 0.14, stroke: '#e2f4f7', 'stroke-width': 1, 'stroke-linejoin': 'round' }),
        s('path', { d: `${cup(WY, WR, FOOT - 4.5, RB - 1.4)}Z`, fill: '#4f9fb0', 'fill-opacity': 0.7 }),
        g('pfx-rp-k pfx-rp-face', face({ fill: '#6dbccb' }), s('g', { 'clip-path': `url(#${id.clip})` }, ...rings), face({ fill: 'none', stroke: '#d8f6fb', 'stroke-width': 0.6 })),
        oval(TOP, RT, RT * 0.27, { fill: 'none', stroke: '#eefbfd', 'stroke-width': 1 }),
        line(`M${CX - RT + 2.6} ${TOP + 4.5}L${CX - RB + 2} ${FOOT - 5.5}`, '#fff', 1.4, { 'stroke-opacity': 0.5 }),
      ),
    ),
    g('pfx-rp-say', ...words.map((w, i) => text(9, +(14 + size * (0.72 + i * 1.25)).toFixed(1), w, '#efe6d2', size, { 'font-weight': 500, 'text-anchor': 'start' }))),
  ];
};
