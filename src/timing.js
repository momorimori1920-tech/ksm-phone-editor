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
