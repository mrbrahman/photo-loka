// A slow, randomized zoom and pan ("Ken Burns") for the duration of a slide.
//
// drift() animates an element with the Web Animations API (transform only, so
// it runs on the compositor). Every call picks its own random path, so
// consecutive slides differ:
//
//  - Scale (1 = the element's resting size, i.e. a photo fitted to the screen):
//    either a zoom in (start 85-95%, end 100-110%) or a zoom out (start
//    105-115%, end 90-100%), changing by at least MIN_ZOOM_CHANGE. The
//    direction is random but never repeats more than twice in a row.
//  - Position: a start and an end offset, in screen pixels, along a random
//    direction: from the centre to an edge, from an edge to the centre, or from
//    one side to the opposite one. Offsets are limited by how much room the
//    element has at that scale, so the photo always covers the screen where it
//    is bigger than the screen, and stays inside it where it is smaller: no
//    black strip slides into view. They are also capped at MAX_PAN of the
//    screen so the drift stays calm.
//
// Nothing happens when the user asks for reduced motion.

const ZOOM_IN = { start: [0.85, 0.95], end: [1.0, 1.10] };
const ZOOM_OUT = { start: [1.05, 1.15], end: [0.90, 1.0] };
const MIN_ZOOM_CHANGE = 0.10;

// An offset never exceeds this share of the screen's width or height, however
// much room a small photo has: a calm drift, not a photo sweeping across black.
const MAX_PAN = 0.08;

// How far along its limit an offset may be, as a fraction (random in range).
const PAN_REACH = [0.6, 1.0];
// Random paths tried per slide; the one that travels furthest is used, so the
// pan is as visible as the limits allow.
const PAN_CANDIDATES = 6;

// Directions of the last slides (true = zoom in), to avoid long runs.
const recent = [];

const between = ([lo, hi]) => lo + Math.random() * (hi - lo);

function pickZoomIn() {
  if (recent.length >= 2 && recent[0] === recent[1]) return !recent[0];
  return Math.random() < 0.5;
}

// Offsets (px) along a random direction. The reach of each axis is a fraction
// of the room available there at the given scale.
function pickOffsets(roomStart, roomEnd) {
  const theta = Math.random() * 2 * Math.PI;
  const dir = [Math.cos(theta), Math.sin(theta)];
  const reach = () => between(PAN_REACH);
  const at = (room, sign, r) => [sign * r * dir[0] * room[0], sign * r * dir[1] * room[1]];
  const zero = [0, 0];

  switch (Math.floor(Math.random() * 3)) {
    case 0:  return [zero, at(roomEnd, 1, reach())];                       // centre -> edge
    case 1:  return [at(roomStart, 1, reach()), zero];                     // edge -> centre
    default: return [at(roomStart, 1, reach()), at(roomEnd, -1, reach())]; // across
  }
}

// Returns the Animation (call .cancel() to stop), or null if nothing was started.
export function drift(el, durationMs) {
  if (!el.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return null;
  }

  const zoomIn = pickZoomIn();
  recent.unshift(zoomIn);
  recent.length = Math.min(recent.length, 2);

  const range = zoomIn ? ZOOM_IN : ZOOM_OUT;
  const s0 = between(range.start);
  const s1 = zoomIn
    ? between([Math.max(range.end[0], s0 + MIN_ZOOM_CHANGE), range.end[1]])
    : between([range.end[0], Math.min(range.end[1], s0 - MIN_ZOOM_CHANGE)]);

  // Room to move at a scale, per axis: how far the element may shift before it
  // stops covering the screen (when bigger than it) or leaves it (when smaller).
  // el.offsetWidth/Height are the layout size, unaffected by transforms. If the
  // element has no layout yet, only zoom.
  const room = (s) => [
    Math.min(Math.abs(window.innerWidth - s * el.offsetWidth) / 2, MAX_PAN * window.innerWidth),
    Math.min(Math.abs(window.innerHeight - s * el.offsetHeight) / 2, MAX_PAN * window.innerHeight),
  ];
  const roomStart = el.offsetWidth ? room(s0) : [0, 0];
  const roomEnd = el.offsetWidth ? room(s1) : [0, 0];

  let best = null, bestTravel = -1;
  for (let i = 0; i < PAN_CANDIDATES; i++) {
    const [p0, p1] = pickOffsets(roomStart, roomEnd);
    const travel = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    if (travel > bestTravel) { best = [p0, p1]; bestTravel = travel; }
  }

  const frame = (p, s) =>
    ({ transform: `translate(${p[0].toFixed(1)}px, ${p[1].toFixed(1)}px) scale(${s.toFixed(3)})` });

  console.debug('drift', zoomIn ? 'in' : 'out', `scale ${s0.toFixed(2)} -> ${s1.toFixed(2)}`,
    `pan ${best[0].map(Math.round)} -> ${best[1].map(Math.round)} px`);

  return el.animate([frame(best[0], s0), frame(best[1], s1)], {
    duration: durationMs,
    easing: 'linear',
    fill: 'forwards',
  });
}
