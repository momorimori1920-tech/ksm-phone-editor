import { readFileSync } from "node:fs";
import { readNotes, writeNotes, newKson } from "../src/kson.js";
const files = process.argv.slice(2);
let ok = true;
for (const f of files) {
  const text = readFileSync(f, "utf8");
  const notes = readNotes(JSON.parse(text.replace(/^﻿/, "")));
  const out = writeNotes(text, notes);
  const same = out === text;
  // edit: add a chip + long, remove first bt, then check only note changed
  notes.bt[0].shift(); notes.bt[1].push({ y: 999960, l: 0 }); notes.fx[0].push({ y: 999000, l: 480 });
  const edited = writeNotes(text, notes);
  const a = JSON.parse(text), b = JSON.parse(edited);
  const { note: na, ...ra } = a, { note: nb, ...rb } = b;
  const restSame = JSON.stringify(ra) === JSON.stringify(rb) && JSON.stringify(na.laser) === JSON.stringify(nb.laser);
  const nonNote = text.slice(0, text.indexOf('"note"')) === edited.slice(0, edited.indexOf('"note"'));
  const back = readNotes(b);
  const editOk = back.bt[1].at(-1).y === 999960 && back.fx[0].at(-1).l === 480 && back.bt[0].length === notes.bt[0].length;
  console.log(same && restSame && nonNote && editOk ? "OK " : "FAIL", f.split("/").slice(-3).join("/"), { byteIdentical: same, restSame, prefixSame: nonNote, editOk });
  ok &&= same && restSame && nonNote && editOk;
}
const fresh = newKson({ title: "t", artist: "a", chartAuthor: "Momori", level: 18, difficulty: 3, bpm: 175, bgm: "bgm.ogg" });
const parsed = JSON.parse(fresh);
console.log("new:", fresh.slice(0, 120), parsed.beat.bpm, fresh.includes("175.0"));
const withNotes = writeNotes(fresh, { bt: [[{ y: 960, l: 0 }], [], [{ y: 1920, l: 240 }], []], fx: [[], [{ y: 1200, l: 0 }]] });
console.log(JSON.stringify(JSON.parse(withNotes).note));
process.exit(ok ? 0 : 1);
