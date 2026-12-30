// kson read/write for the phone editor.
// Only note.bt and note.fx are rewritten; every other byte of an opened file is kept as is,
// so lasers, camera, audio effects and float formatting ("162.0") survive a save untouched.

export const RESOLUTION = 240; // pulses per beat (kson spec)
export const MEASURE = RESOLUTION * 4; // pulses per 4/4 measure

/** Notes per lane: [{ y, l }] where l = 0 is a chip and l > 0 a long note. */
export function readNotes(obj) {
  const note = obj?.note ?? {};
  const lanes = (arr, n) =>
    Array.from({ length: n }, (_, i) =>
      (arr?.[i] ?? []).map((e) => (Array.isArray(e) ? { y: e[0], l: e[1] ?? 0 } : { y: e, l: 0 })),
    );
  return { bt: lanes(note.bt, 4), fx: lanes(note.fx, 2) };
}

function laneText(lane) {
  const sorted = [...lane].sort((a, b) => a.y - b.y);
  return `[${sorted.map((n) => (n.l > 0 ? `[${n.y},${n.l}]` : `${n.y}`)).join(",")}]`;
}

export function lanesText(lanes) {
  return `[${lanes.map(laneText).join(",")}]`;
}

// ---- minimal JSON scanner: finds the source span of a value -------------------------------

function skipWs(s, i) {
  while (i < s.length && " \t\r\n".includes(s[i])) i++;
  return i;
}

function skipString(s, i) {
  // s[i] === '"'
  i++;
  while (i < s.length) {
    if (s[i] === "\\") i += 2;
    else if (s[i] === '"') return i + 1;
    else i++;
  }
  throw new Error("unterminated string");
}

function skipValue(s, i) {
  i = skipWs(s, i);
  const c = s[i];
  if (c === '"') return skipString(s, i);
  if (c === "{" || c === "[") {
    let depth = 0;
    while (i < s.length) {
      const ch = s[i];
      if (ch === '"') {
        i = skipString(s, i);
        continue;
      }
      if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") {
        depth--;
        if (depth === 0) return i + 1;
      }
      i++;
    }
    throw new Error("unterminated container");
  }
  while (i < s.length && !",}] \t\r\n".includes(s[i])) i++;
  return i;
}

/** Members of the object starting at s[start] === '{': [{ key, keyStart, valueStart, valueEnd }] */
function members(s, start) {
  const out = [];
  let i = skipWs(s, start + 1);
  if (s[i] === "}") return { list: out, end: i };
  for (;;) {
    i = skipWs(s, i);
    const keyStart = i;
    const keyEnd = skipString(s, i);
    const key = JSON.parse(s.slice(keyStart, keyEnd));
    i = skipWs(s, keyEnd);
    i = skipWs(s, i + 1); // ':'
    const valueStart = i;
    const valueEnd = skipValue(s, i);
    out.push({ key, keyStart, valueStart, valueEnd });
    i = skipWs(s, valueEnd);
    if (s[i] === ",") {
      i++;
      continue;
    }
    return { list: out, end: i }; // s[i] === '}'
  }
}

function setMember(s, objStart, key, valueText) {
  const { list, end } = members(s, objStart);
  const hit = list.find((m) => m.key === key);
  if (hit) return s.slice(0, hit.valueStart) + valueText + s.slice(hit.valueEnd);
  // insert keeping alphabetical order like K-Shoot Editor writes
  const after = list.find((m) => m.key > key);
  const entry = `${JSON.stringify(key)}:${valueText}`;
  if (after) return s.slice(0, after.keyStart) + entry + "," + s.slice(after.keyStart);
  return s.slice(0, end) + (list.length ? "," : "") + entry + s.slice(end);
}

/** Write bt/fx notes into the original kson text, leaving everything else untouched. */
export function writeNotes(text, notes) {
  const bom = text.startsWith("﻿") ? "﻿" : "";
  let s = bom ? text.slice(1) : text;
  const root = skipWs(s, 0);
  let { list } = members(s, root);
  let note = list.find((m) => m.key === "note");
  if (!note) {
    s = setMember(s, root, "note", "{}");
    note = members(s, root).list.find((m) => m.key === "note");
  }
  s = setMember(s, note.valueStart, "bt", lanesText(notes.bt));
  note = members(s, root).list.find((m) => m.key === "note");
  s = setMember(s, note.valueStart, "fx", lanesText(notes.fx));
  return bom + s;
}

/** A new chart with the fields KSM needs. */
export function newKson({ title, artist, chartAuthor, level, difficulty, bpm, bgm, jacket }) {
  const obj = {
    audio: { bgm: { filename: bgm || "", vol: 1.0 } },
    beat: { bpm: [[0, bpm]] },
    editor: { app_name: "ofuton phone editor", app_version: "0.1.0" },
    format_version: 1,
    meta: {
      artist: artist || "",
      chart_author: chartAuthor || "",
      difficulty,
      disp_bpm: String(bpm),
      jacket_filename: jacket || "",
      level,
      title: title || "",
    },
    note: { bt: [[], [], [], []], fx: [[], []] },
  };
  // keep "1.0"-style floats for bpm and vol like K-Shoot Editor writes
  return JSON.stringify(obj)
    .replace(`"bpm":[[0,${bpm}]]`, `"bpm":[[0,${Number.isInteger(bpm) ? bpm.toFixed(1) : bpm}]]`)
    .replace(`"vol":1}`, `"vol":1.0}`);
}

/** Notes may not overlap on one lane (kson spec). Returns lane with `n` added, or null if blocked. */
export function canPlace(lane, y, l) {
  const end = y + l;
  return !lane.some((n) => {
    const nEnd = n.y + n.l;
    if (l === 0 && n.l === 0) return n.y === y;
    return y <= nEnd && n.y <= end;
  });
}

// ---- lasers (knobs) ---------------------------------------------------------------------------
// note.laser[side][i] = [y, [[ry, v | [v, vf], curve?], ...], w?]   (w = 2: wide "레인 이탈" LASER)
// Sections keep their source text; only sections touched in the editor (dirty) are re-serialized.

/** Elements of the array starting at s[start] === '[': [{ start, end }] */
function elements(s, start) {
  const out = [];
  let i = skipWs(s, start + 1);
  if (s[i] === "]") return out;
  for (;;) {
    const a = skipWs(s, i);
    const b = skipValue(s, a);
    out.push({ start: a, end: b });
    i = skipWs(s, b);
    if (s[i] === ",") {
      i++;
      continue;
    }
    return out;
  }
}

function noteLaserSpan(s) {
  const root = skipWs(s, 0);
  const note = members(s, root).list.find((m) => m.key === "note");
  if (!note) return null;
  return members(s, note.valueStart).list.find((m) => m.key === "laser") ?? null;
}

/** [[section...], [section...]] with section = { y, w, pts: [{ ry, v, vf?, curve? }], src, dirty } */
export function readLasers(text) {
  const s = text.replace(/^﻿/, "");
  const out = [[], []];
  const span = noteLaserSpan(s);
  if (!span) return out;
  elements(s, span.valueStart).slice(0, 2).forEach((side, k) => {
    for (const el of elements(s, side.start)) {
      const src = s.slice(el.start, el.end);
      const [y, pts, w] = JSON.parse(src);
      out[k].push({
        y,
        w: w === 2 ? 2 : 1,
        // a slam ([ry, [v, vf]]) becomes two points at the same height, as in the editor
        pts: pts.flatMap(([ry, v, curve]) => {
          const tail = Array.isArray(v) ? [{ ry, v: v[0] }, { ry, v: v[1] }] : [{ ry, v }];
          if (curve) tail.at(-1).curve = curve;
          return tail;
        }),
        src,
        dirty: false,
      });
    }
  });
  return out;
}

const f1 = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(+x.toFixed(6)));

/** Points as kson stores them: two points at one height merge into a slam { ry, v, vf }. */
export function mergedPoints(sec) {
  const out = [];
  for (const p of sec.pts) {
    const last = out.at(-1);
    if (last && last.ry === p.ry) {
      last.vf = p.v; // 3+ points at one height: first and last count
      last.curve = p.curve;
    } else out.push({ ry: p.ry, v: p.v, curve: p.curve });
  }
  for (const p of out) if (p.vf === p.v) delete p.vf;
  return out;
}

export function sectionText(sec) {
  const pts = mergedPoints(sec).map((p) => {
    const v = p.vf !== undefined ? `[${f1(p.v)},${f1(p.vf)}]` : f1(p.v);
    const curve = p.curve ? `,[${f1(p.curve[0])},${f1(p.curve[1])}]` : "";
    return `[${p.ry},${v}${curve}]`;
  });
  return `[${sec.y},[${pts.join(",")}]${sec.w === 2 ? ",2" : ""}]`;
}

/** A section KSM can read: 2+ points, or a single slam point. */
export function validSection(sec) {
  const m = mergedPoints(sec);
  return m.length >= 2 || (m.length === 1 && m[0].vf !== undefined);
}

/** Write lasers back; returns the text unchanged when nothing was touched. */
export function writeLasers(text, lasers) {
  const touched = lasers.some((side) => side.some((sec) => sec.dirty || !sec.src));
  const before = readLasers(text);
  const sameCount = before[0].length === lasers[0].length && before[1].length === lasers[1].length;
  if (!touched && sameCount) return text;
  const bom = text.startsWith("﻿") ? "﻿" : "";
  let s = bom ? text.slice(1) : text;
  const value = `[${lasers
    .map((side) =>
      `[${side
        .filter(validSection)
        .sort((a, b) => a.y - b.y)
        .map((sec) => (sec.dirty || !sec.src ? sectionText(sec) : sec.src))
        .join(",")}]`,
    )
    .join(",")}]`;
  const root = skipWs(s, 0);
  let note = members(s, root).list.find((m) => m.key === "note");
  if (!note) {
    s = setMember(s, root, "note", "{}");
    note = members(s, root).list.find((m) => m.key === "note");
  }
  s = setMember(s, note.valueStart, "laser", value);
  return bom + s;
}

/** Absolute pulse where a section ends. */
export const sectionEnd = (sec) => sec.y + (sec.pts.at(-1)?.ry ?? 0);

// ---- beat (BPM / 박자) -----------------------------------------------------------------------
/** Rewrite beat.bpm and beat.time_sig; the rest of "beat" (scroll_speed, stop, ...) stays as is. */
export function writeBeat(text, beat) {
  const bom = text.startsWith("﻿") ? "﻿" : "";
  let s = bom ? text.slice(1) : text;
  const root = skipWs(s, 0);
  if (!members(s, root).list.find((m) => m.key === "beat")) s = setMember(s, root, "beat", "{}");
  const bpm = `[${beat.bpm.map(([y, v]) => `[${y},${f1(v)}]`).join(",")}]`;
  s = setMember(s, members(s, root).list.find((m) => m.key === "beat").valueStart, "bpm", bpm);
  const sig = `[${beat.time_sig.map(([i, [n, d]]) => `[${i},[${n},${d}]]`).join(",")}]`;
  s = setMember(s, members(s, root).list.find((m) => m.key === "beat").valueStart, "time_sig", sig);
  // 화면 정지 [[y, length]] and 채보 속도 [[y, v | [v, vf], curve?]]: written only when present
  if (Array.isArray(beat.stop)) {
    const t = `[${beat.stop.map(([y, l]) => `[${y},${l}]`).join(",")}]`;
    s = setMember(s, members(s, root).list.find((m) => m.key === "beat").valueStart, "stop", t);
  }
  if (Array.isArray(beat.scroll_speed)) {
    const val = (v) => (Array.isArray(v) ? `[${f1(v[0])},${f1(v[1])}]` : f1(v));
    const t = `[${beat.scroll_speed
      .map(([y, v, c]) => `[${y},${val(v)}${c ? `,[${f1(c[0])},${f1(c[1])}]` : ""}]`)
      .join(",")}]`;
    s = setMember(s, members(s, root).list.find((m) => m.key === "beat").valueStart, "scroll_speed", t);
  }
  return bom + s;
}

// ---- 채보 설정 ---------------------------------------------------------------------------------
/** Set values at JSON paths (e.g. [["meta","title"], "\"x\""]) creating objects as needed; the rest stays as is. */
export function writePaths(text, entries) {
  const bom = text.startsWith("﻿") ? "﻿" : "";
  let s = bom ? text.slice(1) : text;
  for (const [path, valueText] of entries) {
    let obj = skipWs(s, 0);
    for (let i = 0; i < path.length; i++) {
      const last = i === path.length - 1;
      let m = members(s, obj).list.find((x) => x.key === path[i]);
      if (last) {
        s = setMember(s, obj, path[i], valueText);
        break;
      }
      if (!m || s[m.valueStart] !== "{") {
        s = setMember(s, obj, path[i], "{}");
        m = members(s, obj).list.find((x) => x.key === path[i]);
      }
      obj = m.valueStart;
    }
  }
  return bom + s;
}
export const floatText = f1;
