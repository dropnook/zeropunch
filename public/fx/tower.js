// Clock tower (Turmuhr): storm clouds over a gabled portico whose dial shows the punch time. Lightning
// strikes the rod on its roof in a flash, the dial jolts, the current runs down the rod and the cable
// and brands the real time on the time card.
import { s, g, path, text, vars, bits, C } from '../js/punchfx.js';

const CX = 64;
const CY = 36;
const R = 12.5;
const STONE = '#e6dcc6';
const BOLT = '#ffc93c';
const HOT = '#fff3b8';
const CABLE = 'M90 41 L99 50 Q106 52 106 60';
const RAYS = 'M92.9 12.2l2.2 -3.9M96 17.4l3 0M93.1 22.6l2.3 3.8M87.1 22.8l-1.5 2.6M84 17.6l-4.5 0.1M86.9 12.4l-1.5 -2.5';

/** Hand angles in degrees for HH:MM (10:10 without a time). @param {string} time */
export function hands(time) {
  const m = /^(\d{1,2}):(\d{2})/.exec(time);
  const hh = m ? Number(m[1]) % 12 : 10;
  const mm = m ? Number(m[2]) : 10;
  return { hour: (hh + mm / 60) * 30, minute: mm * 6 };
}

/** A stroked line. @param {string} d @param {string} stroke @param {number} w @param {Record<string, any>} [a] */
const line = (d, stroke, w, a = {}) => path(d, { stroke, 'stroke-width': w, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', ...a });
/** A stone block. @param {number} x @param {number} y @param {number} width @param {number} height @param {string} [stroke] */
const block = (x, y, width, height, stroke = C.edge) => s('rect', { x, y, width, height, fill: STONE, stroke, 'stroke-width': 1 });
/** A disc. @param {number} cx @param {number} cy @param {number} r @param {string} [fill] @param {Record<string, any>} [a] */
const disc = (cx, cy, r, fill = C.slateLight, a = {}) => s('circle', { cx, cy, r, fill, ...a });

export default (/** @type {string} */ time) => {
  const a = hands(time);
  const ticks = [];
  for (let i = 0; i < 12; i++) {
    const sin = Math.sin((i * Math.PI) / 6);
    const cos = Math.cos((i * Math.PI) / 6);
    const from = i % 3 ? R - 2.5 : R - 4;
    ticks.push(`M${(CX + from * sin).toFixed(1)} ${(CY - from * cos).toFixed(1)} L${(CX + (R - 1) * sin).toFixed(1)} ${(CY - (R - 1) * cos).toFixed(1)}`);
  }
  const turn = { transform: 'rotate(-6 134 52)' };
  return [
    g(
      'pfx-slip',
      s('rect', { x: 112, y: 30, width: 44, height: 42, rx: 3, fill: C.paper, stroke: C.edge, 'stroke-width': 1.5 }),
      line('M118 37 h22 M118 67 h16', C.edge, 1.5),
      g('pfx-print', s('rect', { x: 115, y: 42, width: 38, height: 20, rx: 3, fill: 'none', stroke: C.ink, 'stroke-width': 2, ...turn }), text(134, 56.5, time, C.ink, 12, turn)),
    ),
    // the building: a dark hall behind four columns, steps, the gable and its beam
    s('rect', { x: 33, y: 55, width: 62, height: 20, fill: C.slateLight }),
    ...[35, 52, 69, 86].map((x) => block(x, 55, 7, 20)),
    block(28, 74, 72, 3),
    block(24, 77, 80, 3),
    s('path', { d: 'M28 51 L64 16 L100 51 Z', fill: STONE, stroke: C.slate, 'stroke-width': 2, 'stroke-linejoin': 'round' }),
    block(29, 50, 70, 5, C.slate),
    // the lightning rod on the roof and its cable down to a post in the street
    line('M90 41 V17', C.slate, 1.6),
    disc(90, 23, 1.8, C.slate),
    line(`${CABLE} V80`, C.slate, 1.8),
    g(
      'pfx-dial',
      disc(CX, CY, R, C.white, { stroke: C.slate, 'stroke-width': 2.5 }),
      line(ticks.join(' '), C.slate, 1.5),
      vars(g('pfx-hh', line(`M${CX} ${CY} v-6.5`, C.slate, 3)), { a: `${a.hour}deg` }),
      vars(g('pfx-mh', line(`M${CX} ${CY} v-9.5`, C.coral, 2)), { a: `${a.minute}deg` }),
      disc(CX, CY, 2, C.slate),
    ),
    g('pfx-cloud', disc(27, 0, 8), disc(40, -2, 10, C.slate), disc(53, 0, 8)),
    g('pfx-cloud', disc(108, 1, 8), disc(121, -1, 10, C.slate), disc(134, 1, 8)),
    s('rect', { class: 'pfx-a pfx-flash', x: 0, y: 0, width: 160, height: 80, fill: HOT }),
    // the strike: a ring ripples out from the tip of the rod, a hot glow with rays round it
    g('pfx-glow', disc(90, 17.5, 5, 'none', { stroke: BOLT, 'stroke-width': 2 })),
    g('pfx-burst', disc(90, 17.5, 7, BOLT, { 'fill-opacity': 0.4 }), line(RAYS, C.slate, 3.4), line(RAYS, BOLT, 1.8), disc(90, 17.5, 3, C.white)),
    ...[
      [C.slate, 6.5],
      [BOLT, 3.8],
      [C.white, 1.2],
    ].map(([stroke, w]) => line('M113.3 3 L103.3 7.4 L106.8 8.3 L96.8 12.7 L100.3 13.6 L90 18', /** @type {string} */ (stroke), /** @type {number} */ (w), { class: 'pfx-a pfx-bolt', pathLength: 1 })),
    line(`M90 18 V41 ${CABLE.slice(6)}`, BOLT, 3.2, { class: 'pfx-a pfx-arc', pathLength: 1 }),
    ...bits([
      [disc(107, 59, 2, BOLT), -12, 12, 10, 90],
      [s('rect', { x: 106, y: 57, width: 3, height: 3, fill: C.coral }), 10, 16, 4, 140],
      [disc(110, 58, 1.6, BOLT), 16, 9, 12, -90],
    ]),
  ];
};
