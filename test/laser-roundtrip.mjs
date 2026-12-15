import { readFileSync, readdirSync, statSync } from "node:fs";
import { readLasers, writeLasers, sectionText } from "../src/kson.js";
const files = [];
const walk = (d) => { for (const f of readdirSync(d)) { const p = d + "/" + f; if (statSync(p).isDirectory()) walk(p); else if (p.endsWith(".kson")) files.push(p); } };
walk(process.argv[2]);
let ok = 0, bad = 0, reser = 0, reserBad = 0;
for (const f of files) {
  const text = readFileSync(f, "utf8");
  const L = readLasers(text);
  if (writeLasers(text, L) === text) ok++; else { bad++; console.log("CHANGED", f); }
  // force full re-serialization; must equal original JSON value
  for (const side of L) for (const s of side) s.dirty = true;
  const out = writeLasers(text, L);
  const a = JSON.parse(text.replace(/^﻿/, "")).note.laser ?? [[], []], b = JSON.parse(out.replace(/^﻿/, "")).note.laser ?? [[], []];
  const norm = (x) => JSON.stringify(x, (k, v) => (typeof v === "number" ? +v.toFixed(6) : v));
  const strip = (x) => x.map(side => side.filter(sec => sec[1].length >= 2 || Array.isArray(sec[1][0][1])));
  if (norm(strip(a)) === norm(b)) reser++; else { reserBad++; if (reserBad < 3) console.log("RESER DIFF", f, norm(a).slice(0, 200), "\n", norm(b).slice(0, 200)); }
  const restA = JSON.parse(text.replace(/^﻿/, "")), restB = JSON.parse(out.replace(/^﻿/, ""));
  delete restA.note.laser; delete restB.note.laser ?? [[], []];
  if (JSON.stringify(restA) !== JSON.stringify(restB)) console.log("REST CHANGED", f);
}
console.log({ files: files.length, untouchedIdentical: ok, bad, reserializeEqual: reser, reserBad });
