import { MEASURE, RESOLUTION } from "./kson.js";

/** Start pulse of every measure up to `endPulse`, honouring beat.time_sig. */
export function measureStarts(obj, endPulse) {
  const sigs = (obj?.beat?.time_sig ?? [[0, [4, 4]]]).slice().sort((a, b) => a[0] - b[0]);
  const out = [];
  let pulse = 0;
  let idx = 0;
  let sig = [4, 4];
  let k = 0;
  while (pulse <= endPulse) {
    while (k < sigs.length && sigs[k][0] <= idx) sig = sigs[k++][1];
    const len = (MEASURE * sig[0]) / sig[1];
    out.push({ idx, pulse, len, sig });
    pulse += len;
    idx++;
  }
  return out;
}

/** Seconds of audio → pulse, following beat.bpm changes. */
export function secondsToPulse(obj, seconds) {
  const bpms = (obj?.beat?.bpm ?? [[0, 120]]).slice().sort((a, b) => a[0] - b[0]);
  let t = 0;
  for (let i = 0; i < bpms.length; i++) {
    const [y, bpm] = bpms[i];
    const nextY = i + 1 < bpms.length ? bpms[i + 1][0] : Infinity;
    const secPerPulse = 60 / bpm / RESOLUTION;
    const span = (nextY - y) * secPerPulse;
    if (t + span >= seconds) return Math.round(y + (seconds - t) / secPerPulse);
    t += span;
  }
  return 0;
}

/** Snap a pulse to the grid inside its measure (div = notes per 4/4 measure, e.g. 16). */
export function snap(measures, pulse, div) {
  const step = MEASURE / div;
  let m = measures[0];
  for (const it of measures) {
    if (it.pulse <= pulse) m = it;
    else break;
  }
  const rel = Math.round((pulse - m.pulse) / step) * step;
  return Math.max(0, Math.round(m.pulse + Math.min(rel, m.len)));
}

/** Pulse → seconds of audio (inverse of secondsToPulse). */
export function pulseToSeconds(obj, pulse) {
  const bpms = (Array.isArray(obj?.beat?.bpm) ? obj.beat.bpm : [[0, obj?.beat?.bpm ?? 120]]).slice().sort((a, b) => a[0] - b[0]);
  let t = 0;
  for (let i = 0; i < bpms.length; i++) {
    const [y, bpm] = bpms[i];
    const nextY = i + 1 < bpms.length ? bpms[i + 1][0] : Infinity;
    const secPerPulse = 60 / bpm / RESOLUTION;
    if (pulse <= nextY) return t + (pulse - y) * secPerPulse;
    t += (nextY - y) * secPerPulse;
  }
  return t;
}

/** kson curve [a, b]: the control point of a quadratic Bezier from (0,0) to (1,1); y at x = t. */
export function curveAt(curve, t) {
  if (!curve) return t;
  const [a, b] = curve;
  const k = 1 - 2 * a;
  const s = Math.abs(k) < 1e-9 ? t / (2 * a || 1) : (-2 * a + Math.sqrt(Math.max(0, 4 * a * a + 4 * k * t))) / (2 * k);
  return 2 * (1 - s) * s * b + s * s;
}

/**
 * Where a pulse is drawn when beat.scroll_speed and beat.stop are applied (테스트 플레이): the "visual pulse"
 * advances by the scroll speed per pulse (stop = speed 0). Returns pulse -> visual pulse.
 */
export function visualPulse(obj, endPulse) {
  const STEP = 5;
  const n = Math.ceil((endPulse + 1920) / STEP) + 2;
  const speed = new Float64Array(n).fill(1);
  const pts = (obj?.beat?.scroll_speed ?? [[0, 1]]).slice().sort((a, b) => a[0] - b[0]);
  const v0 = (p) => (Array.isArray(p[1]) ? p[1][0] : p[1]);
  const v1 = (p) => (Array.isArray(p[1]) ? p[1][1] : p[1]);
  for (let i = 0; i < n; i++) {
    const y = i * STEP;
    let k = -1;
    while (k + 1 < pts.length && pts[k + 1][0] <= y) k++;
    if (k < 0) speed[i] = v0(pts[0]);
    else if (k + 1 >= pts.length) speed[i] = v1(pts[k]);
    else {
      const a = pts[k];
      const b = pts[k + 1];
      const t = (y - a[0]) / (b[0] - a[0] || 1);
      speed[i] = v1(a) + (v0(b) - v1(a)) * curveAt(a[2], t);
    }
  }
  for (const [y, l] of obj?.beat?.stop ?? []) for (let i = Math.ceil(y / STEP); i < Math.min(n, (y + l) / STEP); i++) speed[i] = 0;
  const acc = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) acc[i + 1] = acc[i] + speed[i] * STEP;
  return (p) => {
    const f = Math.max(0, Math.min(n, p / STEP));
    const i = Math.floor(f);
    return acc[i] + (acc[Math.min(n, i + 1)] - acc[i]) * (f - i);
  };
}
