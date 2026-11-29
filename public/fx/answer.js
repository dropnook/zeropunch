// «Hitchhiker» by allusion: our own upright computer (left) says 42, glitches to the punch time (impact); its line right.
import { s, g, path, text, vars, uid } from '../js/punchfx.js';

const MINT = '#8affd8';
const DARK = '#14181c';
const ROUND = { 'stroke-linecap': 'round' };
/** English in every language, in and out; short lines. */
export const LINES = [['The right answer', 'would be 42.'], ['But nobody’s', 'perfect.']];
/** Width in em, regular system-ui (a bit over SF, Roboto, Segoe). @param {string} l */
export const em = (l) => [...l].reduce((a, c) => a + ('mwMW'.includes(c) ? 0.95 : "ijl.,'’ ".includes(c) ? 0.29 : 'frt'.includes(c) ? 0.37 : /[a-z]/.test(c) ? 0.57 : 0.74), 0);
/** One size: the widest line fits x 44–156, four lines fit 80 high. */
export const SIZE = Math.min(14, Math.floor(1120 / Math.max(...LINES.flat().map(em))) / 10);

/** Dots: zero-length round strokes. @param {number[]} xy */
const dots = (xy) => xy.map((v, i) => (i % 2 ? `${v}h.01` : `M${v} `)).join('');
const STARS = [3, 8, 24, 1.5, 47, 3, 62, 4, 81, 2.2, 97, 6.5, 109, 4.5, 138, 1.2, 157, 12, 5, 40, 155, 48, -14, 30, -30, 6, 176, 26, 192, 4, -8, 66, 170, 70, -22, 50, 184, 46];
/** Lamps lit after the answer (3 × 3). */
const LIT = [1, 0, 1, 0, 1, 1, 0, 1, 0];
const COLORS = ['#ff6b4a', '#ffc24a', MINT];

export default (/** @type {string} */ time) => {
  const t = /^\d{1,2}:\d{2}$/.test(time) ? time : '12:00';
  const [sky, cab, glow, scan] = ['s', 'c', 'g', 'l'].map((p) => uid(`ans-${p}`));
  const stop = (/** @type {number} */ at, /** @type {string} */ c, op = 1) => s('stop', { offset: `${at}%`, 'stop-color': c, 'stop-opacity': op });
  const scr = { x: 5.5, y: 10.5, width: 31, height: 20, rx: 1.2 };
  const big = (/** @type {string} */ str, /** @type {string} */ fill, size = 15, y = 26) =>
    text(21, y, str, fill, size, { 'font-family': 'ui-monospace, Menlo, Consolas, monospace', 'font-weight': 700 });
  // centred on y 40, air between the sentences
  const say = LINES.map((ls, n) =>
    g(`pfx-al${n + 1}`, ls.map((l, i) => text(44, +(40 + (1.2 * (i + 2 * n) + 0.35 * n - 1.72) * SIZE).toFixed(2), l.endsWith('42.') ? [l.slice(0, -3), s('tspan', { fill: MINT }, '42'), '.'] : l, '#ece7de', SIZE, { 'font-weight': 400, 'text-anchor': 'start' }))),
  );
  const lamps = [];
  const sockets = [];
  for (let i = 0; i < 9; i++) {
    const [r, c] = [Math.floor(i / 3), i % 3];
    const [x, y] = [11 + c * 10, 38.5 + r * 7.5];
    sockets.push(x, y);
    const lamp = s('circle', { class: `pfx-a pfx-alamp${LIT[i] ? ' pfx-alit' : ''}`, cx: x, cy: y, r: 2.2, fill: COLORS[(r + c) % 3] });
    lamps.push(vars(lamp, { lag: `${((i * 7) % 9) * 40}ms` }));
  }
  return [
    s(
      'defs',
      {},
      s('linearGradient', { id: sky, x2: 0, y2: 1 }, stop(0, '#1a2136'), stop(100, '#06080f')),
      s('linearGradient', { id: cab, x2: 0, y2: 1 }, stop(0, '#3a434b'), stop(100, '#1c2126')),
      s('radialGradient', { id: glow, r: '55%' }, stop(0, MINT, 0.32), stop(100, MINT, 0)),
      s('pattern', { id: scan, width: 4, height: 1.5, patternUnits: 'userSpaceOnUse' }, s('rect', { width: 4, height: 0.5, 'fill-opacity': 0.28 })),
    ),
    // past the viewBox: dark at any stage shape
    s('rect', { x: -160, y: -80, width: 480, height: 240, fill: `url(#${sky})` }),
    g('pfx-astars', path(dots(STARS), { stroke: '#fff', 'stroke-width': 0.8, ...ROUND })),
    // the machine (-2–40 × 5–73), upright in the left column, cut a little by the edge; the tile moves and enlarges it
    s(
      'g',
      { class: 'pfx-amach', transform: 'translate(-2)' },
      s('rect', { x: 1, y: 5, width: 40, height: 66, rx: 3, fill: `url(#${cab})`, stroke: '#55606b', 'stroke-width': 0.5 }),
      path('M4 6.1H38', { stroke: '#fff', 'stroke-opacity': 0.14, 'stroke-width': 0.5 }),
      path('M7 60H35M7 63H35M7 66H35', { stroke: DARK, 'stroke-width': 0.8, ...ROUND }),
      s('rect', { y: 70, width: 42, height: 3, rx: 1.2, fill: DARK }),
      path(dots(sockets), { stroke: '#11151a', 'stroke-width': 5.6, ...ROUND }),
      ...lamps,
      // the display: dots, the 42 (ghost and slices for the glitch), the time
      s('rect', { x: 3.5, y: 8.5, width: 35, height: 24, rx: 2, fill: '#0d1114', stroke: '#3a444c', 'stroke-width': 0.6 }),
      s('rect', { ...scr, fill: '#06211d' }),
      g('pfx-aglow', s('rect', { ...scr, fill: `url(#${glow})` })),
      g('pfx-adots', ...[15, 21, 27].map((cx, n) => vars(s('circle', { class: 'pfx-a pfx-adot', cx, cy: 20.5, r: 1.3, fill: MINT }), { lag: `${n * 130}ms` }))),
      g('pfx-aghost', big('42', COLORS[0]), path('M7 15H35M7 20.5H35M7 24.5H35', { stroke: MINT, 'stroke-opacity': 0.5, 'stroke-width': 1 })),
      g('pfx-a42', big('42', MINT)),
      g('pfx-atime', big(t, MINT, 9.8, 24)),
      g('pfx-aflash', s('rect', { ...scr, fill: '#e9fff8' })),
      s('rect', { ...scr, fill: `url(#${scan})` }),
    ),
    ...say,
  ];
};
