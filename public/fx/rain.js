// Digital rain: a black plate, columns of green glyphs fall. Each of the five characters of the time
// has its own column: its stream slows where the big character will stand, the head grows through a
// few flickering symbols (a quick decode) and locks into the real one with a white-green flash, one
// column after the other (left to right; right to left on a punch out). The background rain dims and
// thins out behind. Digits and a few neutral signs in the system monospace face, our own design.
import { s, g, vars, uid } from '../js/punchfx.js';

const MONO = 'ui-monospace, Menlo, Consolas, "DejaVu Sans Mono", "Roboto Mono", monospace';
const GLYPHS = '0123456789+=<>*%#';
const N = 7; // glyphs per stream
const BIG = 32;
const CX = (/** @type {number} */ i) => 80 + (i - 2) * 19.6;
/** Background columns: x, start and end of the head (user units, linear over the scene). */
const BG = [
  [5, -30, 150], [19, 10, 170], [33, -70, 120], [47, -20, 190], [62, 20, 160],
  [98, -50, 140], [113, 0, 185], [127, -80, 110], [141, -10, 175], [155, 30, 150],
];

/** A small deterministic generator, seeded by the time (each punch rains a little differently). @param {string} seed */
function rng(seed) {
  let n = 7;
  for (const ch of seed) n = (n * 31 + ch.charCodeAt(0)) % 2147483647;
  return () => (n = (n * 16807) % 2147483647) / 2147483647;
}

export default (/** @type {string} */ time, /** @type {{ out?: boolean }} */ o = {}) => {
  const t = /^\d{1,2}:\d{2}$/.test(time) ? time.padStart(5, '0') : '00:00';
  const r = rng(t);
  const pick = (/** @type {string} */ not = '') => {
    let c;
    do c = GLYPHS[Math.floor(r() * GLYPHS.length)];
    while (c === not);
    return c;
  };
  const [trail, hush, beam] = ['rtr', 'rhu', 'rbe'].map((p) => uid(p));
  /** A vertical stream, head (last glyph) at local y 0, drawn down the column at x. */
  const stream = (/** @type {number} */ x) =>
    s(
      'text',
      { x: 0, y: 0, transform: `translate(${x - 2.2} ${-(N - 1) * 8.4}) rotate(90)`, rotate: -90, 'font-size': 7.4, 'font-weight': 600, 'letter-spacing': 3.96, 'font-family': MONO, fill: `url(#${trail})` },
      Array.from({ length: N }, () => pick()).join(''),
    );
  const big = (/** @type {string} */ ch, /** @type {number} */ x, /** @type {Record<string, any>} */ a) =>
    s('text', { x, y: 51.4, 'font-size': BIG, 'font-weight': 700, 'font-family': MONO, 'text-anchor': 'middle', ...a }, ch);
  const cols = [...t].map((ch, i) => {
    const x = CX(i);
    const rank = o.out ? 4 - i : i;
    return vars(
      g(
        'pfx-rc',
        // the column lights up while its character decodes and locks
        s('ellipse', { class: 'pfx-a pfx-rbm', cx: x, cy: 26, rx: 10, ry: 38, fill: `url(#${beam})` }),
        vars(g('pfx-rst', stream(x)), { a: `${-30 - (i % 2) * 22}px` }),
        ...[1, 2, 3, 4].map((k) => big(ch === ':' ? [':', '.', '+', '='][k - 1] : pick(ch), x, { class: `pfx-a pfx-rd pfx-rd${k}`, fill: k > 2 ? '#7dffa6' : '#22d65a' })),
        big(ch, x, { class: 'pfx-a pfx-rlk', fill: '#3cf47c' }),
        big(ch, x, { class: 'pfx-a pfx-rfl', fill: '#f2fff5' }),
      ),
      { t: `calc(var(--pfx-hit) - ${(4 - rank) * 165}ms)` },
    );
  });
  const stop = (/** @type {number} */ at, /** @type {string} */ c, op = 1) => s('stop', { offset: `${at}%`, 'stop-color': c, 'stop-opacity': op });
  return [
    s(
      'defs',
      {},
      // along the run (downwards): a fading trail, the head bright
      s('linearGradient', { id: trail }, stop(0, '#0d7a34', 0.15), stop(80, '#22d65a', 0.9), stop(84, '#d6ffe2')),
      s('radialGradient', { id: beam, cy: '62%' }, stop(0, '#5dff94', 0.32), stop(100, '#22d65a', 0)),
      s('radialGradient', { id: hush }, stop(0, '#000', 0.9), stop(100, '#000', 0)),
    ),
    // the plate reaches past the viewBox: the whole stage is black at any shape
    s('rect', { x: -160, y: -80, width: 480, height: 240, fill: '#020804' }),
    g('pfx-rbg', ...BG.map(([x, a, b]) => vars(g('pfx-rb', stream(x)), { a: `${a}px`, b: `${b}px` }))),
    // a soft dark hush behind the time, so it reads over the rain
    g('pfx-rhush', s('rect', { x: 12, y: 12, width: 136, height: 56, fill: `url(#${hush})` })),
    ...cols,
  ];
};
