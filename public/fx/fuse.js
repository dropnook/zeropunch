// Fuse (a spy-film homage, our own design): a fuse burns over a pun title, the letters burn away
// behind the flame, then the time flares up in their place.
import { s, g, path, text, vars, uid } from '../js/punchfx.js';

/** Up the left edge, over the title (fuse.css follows it). */
const FUSE = 'M6 34V22Q6 18 10 18H152';
const FONT = "Impact, Haettenschweiler, 'Arial Narrow Bold', sans-serif-condensed, sans-serif";
const LIT = '#ffcf5a';

/** The title in the app's language. */
export const title = () => `${/^de/i.test(globalThis.document?.documentElement?.lang) ? 'STEMPEL' : 'PUNCH'}: IMPOSSIBLE`;

/** [size, width], at most 140 wide (Impact's em widths). @param {string} str */
export function fitSize(str, max = 20) {
  let em = 0;
  for (const ch of str) em += /[MW]/.test(ch) ? 0.72 : /[I:]/.test(ch) ? 0.29 : ch === ' ' ? 0.18 : ch === '1' ? 0.38 : 0.53;
  const size = Math.min(max, ((1400 / em) | 0) / 10);
  return [size, +(size * em).toFixed(1)];
}

const stop = (at, c, op = 1) => s('stop', { offset: `${at}%`, 'stop-color': c, 'stop-opacity': op });
const dot = (cx, cy, r, fill) => s('circle', { cx, cy, r, fill });
const fuse = (cls, stroke, w, a = {}) => path(FUSE, { class: `pfx-a ${cls}`, stroke, 'stroke-width': w, pathLength: 1, ...a });
/** Centred on x 80, baseline y, held to its width, stretched by sy. */
const big = (str, y, fill, [size, len], sy) =>
  text(0, 0, str, fill, size, { 'font-family': FONT, textLength: len, lengthAdjust: 'spacingAndGlyphs', transform: `translate(80 ${y}) scale(1 ${sy})` });

export default (/** @type {string} */ time, /** @type {{ out?: boolean }} */ o = {}) => {
  const t = time || '12:00';
  const [fl, cut, mk, band] = [1, 2, 3, 4].map((n) => uid(`fu${n}`));
  const head = title();
  const fit = fitSize(head);
  const [size, len] = fit;
  const cap = size * 1.03; // 0.79 em, stretched 1.3
  const base = 47 + cap / 2;
  const hot = o.out ? '#ff8a5c' : LIT;
  return [
    s(
      'defs',
      {},
      s('radialGradient', { id: fl }, stop(0, '#fff1c2', 0.9), stop(35, '#ff9a3c', 0.5), stop(100, '#ff6b4a', 0)),
      s('linearGradient', { id: band }, stop(0, '#000'), stop(85, '#fff')),
      // the title right of the flame; a hot band behind it
      s('clipPath', { id: cut }, s('rect', { class: 'pfx-a pfx-fcu', width: 320, height: 80 })),
      s('mask', { id: mk, maskUnits: 'userSpaceOnUse', x: -40, width: 240, height: 80 }, s('rect', { class: 'pfx-a pfx-fcu', x: -26, width: 26, height: 80, fill: `url(#${band})` })),
    ),
    // past the viewBox, for any stage shape
    s('rect', { x: -160, y: -80, width: 480, height: 240, fill: '#10151c' }),
    g('pfx-fti', s('g', { 'clip-path': `url(#${cut})` }, big(head, base, '#f3ede2', fit, 1.3)), s('g', { mask: `url(#${mk})` }, big(head, base, '#ff7a2e', fit, 1.3))),
    // embers where the flame (x 10 → 152 at 36–58 %) has passed
    ...[0.1, 0.27, 0.42, 0.58, 0.74, 0.9].map((f, i) => {
      const x = 80 + (f - 0.5) * len;
      return vars(g('pfx-fem', dot(x, base - cap * (0.2 + (i % 3) * 0.3), 1.1, i % 2 ? LIT : '#ff8a3c')), {
        lag: `calc(var(--pfx-d) * ${(0.37 + ((x - 10) / 142) * 0.22).toFixed(3)})`,
        dx: `${(i % 3) - 1}px`,
        up: `${-10 - (i % 3) * 4}px`,
      });
    }),
    g('pfx-fco', fuse('pfx-fro', '#c4ad82', 2.2), fuse('pfx-fro', '#836f50', 2.2, { 'stroke-dasharray': '0.006 0.01' }), fuse('pfx-fas', '#2c3238', 2.6)),
    g(
      'pfx-fsp',
      // heat on the letters
      g('pfx-fhe', s('ellipse', { cy: 29 - cap / 2, rx: 10, ry: cap * 0.75, fill: `url(#${fl})` })),
      g('pfx-ffl', dot(0, 0, 12, `url(#${fl})`)),
      g('pfx-ffm', path('M0 2C-3.4 2-3.3-2.5 0-8C3.3-2.5 3.4 2 0 2Z', { fill: '#ff9a3c' }), path('M0 1.5C-1.7 1.5-1.7-1 0-4.4C1.7-1 1.7 1.5 0 1.5Z', { fill: '#fff6d8' })),
      ...[[-8, -7], [9, -8], [-4, 9], [11, 4], [3, -10]].map(([x, y], i) => vars(g('pfx-fsi', dot(0, 0, 0.8, LIT)), { x: `${x}px`, y: `${y}px`, lag: `${i * 40}ms` })),
    ),
    // the impact: a glow, the time white-hot cooling
    g('pfx-fgl', s('ellipse', { cx: 80, cy: 47, rx: 66, ry: 34, fill: `url(#${fl})` })),
    g('pfx-ftm', big(t, 60, hot, fitSize(t, 32), 1.15), g('pfx-ffh', big(t, 60, '#fffbea', fitSize(t, 32), 1.15))),
  ];
};
