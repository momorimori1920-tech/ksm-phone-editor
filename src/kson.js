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
