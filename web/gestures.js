// Gesture rules, ported from freak_detector.py.
// Landmarks are MediaPipe's normalised points: x and y from 0 to 1, y pointing down.

const MOUTH_OPEN = 0.045;
const FINGER_TO_MOUTH = 0.06;
const HANDS_JOINED = 0.08;
const HANDS_ABOVE_NOSE = 0.1;
const INDEX_UP = 0.02;
const UNEVEN_HANDS = 0.06;
const WRISTS_APART = 0.05;

// The desktop version counts frames. Browsers vary in frame rate, so nods use time.
const NOD_WINDOW_MS = 370;
const NOD_DROP = 0.04;

const HISTORY = 5;
const PALM = [0, 5, 9, 13, 17];

const average = (values) => values.reduce((a, b) => a + b, 0) / values.length;
const palmHeight = (hand) => average(PALM.map((i) => hand[i].y));

/** Thresholds were tuned on 4:3 video, so x is rescaled for other camera shapes. */
const distanceFor = (aspect) => {
  const k = aspect / (4 / 3);
  return (a, b) => Math.hypot((a.x - b.x) * k, a.y - b.y);
};

/** Later rules win, in the same order as the desktop version. */
export function classify(face, hands, { nodding = false, aspect = 4 / 3 } = {}) {
  const dist = distanceFor(aspect);
  let gesture = "neutral";

  if (face) {
    const width = dist(face[234], face[454]);
    if (width && dist(face[13], face[14]) / width > MOUTH_OPEN) gesture = "tongue";
  }

  if (nodding) gesture = "blink";

  for (const hand of hands) {
    const indexUp = hand[6].y - hand[8].y > INDEX_UP;
    const middleCurled = dist(hand[12], hand[0]) < dist(hand[10], hand[0]);
    if (indexUp && middleCurled) gesture = "idea";
  }

  if (face) {
    const mouth = { x: (face[13].x + face[14].x) / 2, y: (face[13].y + face[14].y) / 2 };
    if (hands.some((hand) => dist(hand[8], mouth) < FINGER_TO_MOUTH)) gesture = "thinking";
  }

  if (hands.length === 2) {
    const [a, b] = hands;
    const ya = palmHeight(a);
    const yb = palmHeight(b);
    if (dist(a[8], b[8]) < HANDS_JOINED) gesture = "rubbing";
    if (face && (ya + yb) / 2 < face[1].y - HANDS_ABOVE_NOSE) gesture = "hands_up";
    if (Math.abs(ya - yb) > UNEVEN_HANDS && dist(a[0], b[0]) > WRISTS_APART) gesture = "tuff";
  }

  return gesture;
}

/** Tracks the nose over time and smooths the result over the last few frames. */
export class GestureTracker {
  #nose = [];
  #recent = [];

  update(face, hands, now, aspect) {
    if (face) {
      this.#nose.push({ t: now, y: face[1].y });
      this.#nose = this.#nose.filter((p) => now - p.t <= NOD_WINDOW_MS);
    } else {
      this.#nose = [];
    }
    const highest = Math.min(...this.#nose.map((p) => p.y));
    const nodding = Boolean(face) && face[1].y - highest > NOD_DROP;

    this.#recent.push(classify(face, hands, { nodding, aspect }));
    if (this.#recent.length > HISTORY) this.#recent.shift();

    const counts = new Map();
    for (const g of this.#recent) counts.set(g, (counts.get(g) ?? 0) + 1);
    return [...counts].reduce((best, entry) => (entry[1] > best[1] ? entry : best))[0];
  }

  reset() {
    this.#nose = [];
    this.#recent = [];
  }
}
