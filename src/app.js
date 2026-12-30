import { MEASURE, canPlace, newKson, readLasers, readNotes, sectionEnd, validSection, writeBeat, writeLasers, writeNotes, writePaths, floatText } from "./kson.js";
import { curveAt, measureStarts, pulseToSeconds, secondsToPulse, snap, visualPulse } from "./timing.js";
import { paintGame } from "./game.js";
import { inApp, lang, LANGS, setLang, t } from "./i18n.js";
// 서버 보관함 on the web, songs on the phone in the Android app
const store = await import(inApp ? "./store-app.js" : "./store.js");
const { audioSeconds, deleteSong, downloadSong, fetchText, listSongs, saveChart, songFolders, uploadSong } = store;

const $ = (id) => document.getElementById(id);
const STORE = "kedit.works";
const GRIDS = [4, 8, 12, 16, 24, 32, 48, 64];
const LONG_PRESS_MS = 350;
const MOVE_PX = 10;

// ---------------------------------------------------------------- state
let doc = null; // { text, obj, notes, name, audioName, durationPulses, remote?: { sid, name } }
const view = { scroll: 0, zoom: 0.25, grid: 16, tool: "bt", kgrid: 5 }; // scroll: pulse at the judge line; zoom: px per pulse
let active = null; // knob section being drawn: { side, sec }
// LASER position grids: 5 · 9 · 쩜25 · 51칸. 쩜25 = the "x.5" positions charters use: on a wide (레인 이탈)
// LASER 2.5, 7.5 … 97.5 (+ 0, 100); on a normal one the same screen positions, 5, 15 … 95 (+ 0, 100).
const KGRIDS = [5, 9, "q25", 51];
const Q25 = {
  1: [0, ...Array.from({ length: 10 }, (_, i) => 0.05 + i * 0.1), 1],
  2: [0, ...Array.from({ length: 20 }, (_, i) => 0.025 + i * 0.05), 1],
};
let undo = [];
let redo = [];

// ---------------------------------------------------------------- screens
let backGuard = false;
let skipPop = 0; // history.back() calls made by the app itself
function armBack() {
  if (backGuard || inApp) return; // the app's back button calls __back directly
  history.pushState({ kedit: "guard" }, "");
  backGuard = true;
}
function show(id) {
  for (const s of ["home", "form", "editor", "store", "pc", "meta", "game"]) $(s).classList.toggle("hidden", s !== id);
  if (id !== "home") armBack();
  else if (backGuard) {
    backGuard = false;
    skipPop++;
    history.back();
  }
  if (id === "editor") requestAnimationFrame(resize);
  if (id === "home") refreshResume();
  if (id === "store") refreshStore();
  if (id === "pc") pcOpen();
}

function toast(msg) {
  const at = ["home", "form", "store", "pc"].find((id) => !$(id).classList.contains("hidden"));
  const el = $(doc && !$("editor").classList.contains("hidden") ? "toast" : "storeToast");
  if (at && el.id === "storeToast") $(at).append(el); // the message belongs to the screen on view
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.add("hidden"), 1600);
}

// ---------------------------------------------------------------- persistence
// Each work keeps its own slot, so opening another chart never wipes unsaved work.
const MAX_WORKS = 8;
let saveTimer = 0;
function readWorks() {
  try {
    const list = JSON.parse(localStorage.getItem(STORE) || "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (!doc) return;
    const entry = {
      id: doc.id,
      at: Date.now(),
      text: doc.text,
      notes: doc.notes,
      lasers: doc.lasers,
      beat: doc.beatDirty ? doc.obj.beat : undefined,
      camera: doc.camDirty?.length ? camSnap() : undefined,
      name: doc.name,
      audioName: doc.audioName,
      durationPulses: doc.durationPulses,
      remote: doc.remote,
      // server songs keep their audio / key-sound links so a reopened chart still plays
      audioUrl: /^https?:/.test(doc.audioUrl ?? "") ? doc.audioUrl : "",
      songFiles: Object.fromEntries(Object.entries(doc.songFiles ?? {}).filter(([, u]) => /^https?:/.test(u))),
      view: { ...view, zoom: undefined }, // the zoom belongs to the screen (upright / turned), not to the chart
    };
    const list = [entry, ...readWorks().filter((w) => w.id !== doc.id)].slice(0, MAX_WORKS);
    try {
      localStorage.setItem(STORE, JSON.stringify(list));
    } catch {
      toast(t("자동 저장하지 못했습니다"));
    }
  }, 300);
}

// [song title, which file (in / ex …) and its level], so two charts of one song can be told apart
function titleOf(work) {
  try {
    const meta = JSON.parse(work.text.replace(/^\uFEFF/, "")).meta ?? {};
    return meta.title ? [meta.title, work.name.replace(/\.kson$/i, ""), meta.level ? `Lv${meta.level}` : ""] : [work.name];
  } catch {
    return [work.name];
  }
}

function refreshResume(all = false) {
  const box = $("resume");
  box.replaceChildren();
  const works = readWorks();
  for (const work of all ? works : works.slice(0, 3)) {
    const btn = document.createElement("button");
    btn.className = "recent";
    for (const text of titleOf(work)) btn.append(Object.assign(document.createElement("span"), { textContent: text }));
    btn.onclick = () => {
      if (work.view) Object.assign(view, { ...work.view, zoom: view.zoom });
      openDoc({ ...work, keepView: true });
    };
    box.append(btn);
  }
  if (!all && works.length > 3) box.append(Object.assign(document.createElement("button"), { className: "recent more", textContent: t("더 보기"), onclick: () => refreshResume(true) }));
  $("resumeBox").classList.toggle("hidden", works.length === 0);
}

function openDoc({ id, text, notes, lasers, beat, camera, audioUrl = "", songFiles = {}, name, audioName = "", durationPulses = 0, remote, keepView }) {
  const obj = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (beat) obj.beat = beat;
  if (camera) for (const [k, v] of Object.entries(camera.vals)) setObjPath(obj, CAM_PATH[k], v);
  doc = {
    id: id || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    text,
    obj,
    notes: notes ?? readNotes(obj),
    lasers: lasers ?? readLasers(text),
    name,
    audioName,
    durationPulses,
    remote,
    beatDirty: Boolean(beat),
    camDirty: camera ? camera.keys : [],
    audioUrl,
    songFiles,
  };
  stopPlay();
  undo = [];
  redo = [];
  active = null;
  if (!keepView) view.scroll = 0;
  cur = null;
  // restored work (notes etc. passed in) counts as not saved yet
  doc.savedSnap = notes || lasers || beat || camera ? "" : snapshot();
  show("editor");
  persist();
}

// ---------------------------------------------------------------- home
$("newChart").onclick = () => show("form");
$("openKson").onchange = async (e) => {
  const files = [...(e.target.files ?? [])];
  const file = files[0];
  e.target.value = "";
  if (!file) return;
  if (inApp) return bringIn(files);
  const text = await file.text();
  try {
    openDoc({ text, name: file.name });
  } catch {
    toast(t("파일을 열지 못했습니다"));
  }
};

// App: files from the phone (zip / kson / sound) become songs in 보관함. One chart opens right away.
async function bringIn(files) {
  let ids;
  try {
    ids = await store.importFiles(files, lang, (i, n) => toast(t("올리는 중 {0}/{1}", i, n)));
  } catch (err) {
    return toast(err?.code === "nokson" ? t("kson 파일이 없습니다") : t("올리지 못했습니다"));
  }
  const song = ids.length === 1 && (await listSongs()).find((x) => x.sid === ids[0]);
  const charts = song ? song.files.filter((f) => /\.kson$/i.test(f.name)) : [];
  if (charts.length === 1) return openRemote(song, charts[0]);
  show("store");
  toast(t("올렸습니다"));
}

// ---------------------------------------------------------------- server storage
$("storeBtn").onclick = () => show("store");
$("storeBack").onclick = () => show("home");

async function refreshStore() {
  const box = $("storeList");
  box.replaceChildren();
  let songs;
  try {
    songs = await listSongs();
  } catch {
    toast(t("불러오지 못했습니다"));
    return;
  }
  for (const song of songs) {
    const card = document.createElement("div");
    card.className = "card";
    const h = document.createElement("h3");
    h.textContent = song.title;
    card.append(h);
    for (const f of song.files.filter((x) => /\.kson$/i.test(x.name))) {
      const b = document.createElement("button");
      b.className = "big";
      b.textContent = f.name;
      b.onclick = () => openRemote(song, f);
      card.append(b);
    }
    const row = document.createElement("div");
    row.className = "row";
    const dl = document.createElement("button");
    dl.textContent = t("내려받기");
    dl.onclick = async () => {
      dl.disabled = true;
      try {
        await downloadSong(song);
      } catch {
        toast(t("불러오지 못했습니다"));
      }
      dl.disabled = false;
    };
    const rm = document.createElement("button");
    rm.className = "ghost";
    rm.textContent = t("삭제");
    rm.onclick = async () => {
      if (!confirm(t("{0}\n삭제할까요?", song.title))) return;
      try {
        await deleteSong(song.sid);
      } catch {
        toast(t("삭제하지 못했습니다"));
      }
      refreshStore();
    };
    if (inApp && store.pcNow() && (!song.pc || song.waiting)) {
      const up = document.createElement("button");
      up.textContent = t("PC로 보내기");
      up.onclick = () => (song.pc ? sendToPc(song.sid, true) : pcPick(song.sid));
      row.append(up);
    }
    row.append(dl, rm);
    card.append(row);
    box.append(card);
  }
}

async function openRemote(song, file) {
  let text;
  try {
    text = await fetchText(file.url);
  } catch {
    return toast(t("파일을 열지 못했습니다"));
  }
  let audioName = "";
  let durationPulses = 0;
  try {
    const obj = JSON.parse(text.replace(/^\uFEFF/, ""));
    audioName = obj.audio?.bgm?.filename || "";
    // Windows finds "BGM.ogg" and "a\\b.ogg" where the file is "bgm.ogg" and "a/b.ogg"; so do we
    const same = (n) => String(n).replaceAll("\\", "/").toLowerCase();
    const audio = song.files.find((x) => x.name === audioName) ?? song.files.find((x) => audioName && same(x.name) === same(audioName));
    if (audio) {
      const sec = await audioSeconds(audio.url);
      if (sec) durationPulses = secondsToPulse(obj, sec);
    }
    openDoc({
      id: `r:${song.sid}/${file.name}`,
      text,
      name: file.name,
      audioName,
      durationPulses,
      remote: { sid: song.sid, name: file.name },
      audioUrl: audio?.url || "",
      songFiles: Object.fromEntries(song.files.map((f) => [f.name, f.url])),
    });
  } catch {
    toast(t("파일을 열지 못했습니다"));
  }
}

$("storeUploadDir").onchange = async (e) => {
  const files = [...(e.target.files || [])];
  e.target.value = "";
  if (!files.length) return;
  const { songs } = songFolders(files);
  if (!songs.length) return toast(t("kson 파일이 없습니다"));
  const total = songs.reduce((n, s) => n + s.files.length, 0);
  let done = 0;
  let failed = 0;
  for (const s of songs) {
    try {
      await uploadSong(s.files, () => toast(t("올리는 중 {0}/{1}", ++done, total)));
    } catch {
      failed++;
    }
  }
  toast(failed ? t("{0}곡 올림, {1}곡 실패", songs.length - failed, failed) : t("{0}곡 올렸습니다", songs.length));
  refreshStore();
};

$("storeUpload").onchange = async (e) => {
  const files = [...(e.target.files || [])];
  e.target.value = "";
  if (!files.length) return;
  if (inApp) return bringIn(files);
  try {
    await uploadSong(files, (i, n) => toast(t("올리는 중 {0}/{1}", i, n)));
    toast(t("올렸습니다"));
  } catch (err) {
    toast(err?.code === "nokson" ? t("kson 파일이 없습니다") : t("올리지 못했습니다"));
  }
  refreshStore();
};

// ---------------------------------------------------------------- new chart form
let pickedAudio = { name: "", seconds: 0 };
$("audioFile").onchange = (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  pickedAudio = { name: file.name, seconds: 0, url: URL.createObjectURL(file), file };
  $("audioName").textContent = file.name;
  const a = new Audio();
  a.preload = "metadata";
  a.src = URL.createObjectURL(file);
  a.onloadedmetadata = () => {
    pickedAudio.seconds = Number.isFinite(a.duration) ? a.duration : 0;
  };
  if (!$("fTitle").value) $("fTitle").value = file.name.replace(/\.[^.]+$/, "");
};
for (const b of $("fDiff").querySelectorAll("button")) {
  b.onclick = () => {
    for (const x of $("fDiff").querySelectorAll("button")) x.classList.toggle("on", x === b);
  };
}
$("formCancel").onclick = () => show("home");
$("formMake").onclick = async () => {
  const bpm = Number($("fBpm").value.replace(",", "."));
  const level = Math.round(Number($("fLevel").value));
  if (!(bpm > 0)) return toast(t("BPM을 확인해 주십시오"));
  if (!(level >= 1 && level <= 20)) return toast(t("레벨 (1-20)"));
  const difficulty = Number($("fDiff").querySelector(".on").dataset.v);
  const text = newKson({
    title: $("fTitle").value.trim(),
    artist: $("fArtist").value.trim(),
    chartAuthor: $("fAuthor").value.trim(),
    level,
    difficulty,
    bpm,
    bgm: pickedAudio.name,
  });
  const obj = JSON.parse(text);
  const fileName = `${["lt", "ch", "ex", "in"][difficulty]}.kson`;
  // a chart made on the phone goes to the 서버 보관함 as a new song (with its audio), so the PC can take it
  const files = [new File([text], fileName, { type: "application/json" })];
  if (pickedAudio.file) files.push(pickedAudio.file);
  $("formMake").disabled = true;
  try {
    const sid = await uploadSong(files, (i, n) => toast(t("올리는 중 {0}/{1}", i, n)));
    const song = (await listSongs()).find((x) => x.sid === sid);
    const file = song?.files.find((f) => f.name === fileName);
    if (!file) throw new Error("not listed");
    await openRemote(song, file);
    return;
  } catch {
    toast(t("올리지 못했습니다"));
  } finally {
    $("formMake").disabled = false;
  }
  openDoc({
    text,
    name: fileName,
    audioName: pickedAudio.name,
    audioUrl: pickedAudio.url || "",
    durationPulses: pickedAudio.seconds ? secondsToPulse(obj, pickedAudio.seconds) : 0,
  });
};

// ---------------------------------------------------------------- editing
function snapshot() {
  return JSON.stringify({
    notes: doc.notes,
    lasers: doc.lasers,
    beat: doc.beatDirty ? doc.obj.beat : null,
    camera: doc.camDirty?.length ? camSnap() : null,
  });
}
function restore(snap) {
  const o = JSON.parse(snap);
  doc.notes = o.notes;
  doc.lasers = o.lasers;
  if (o.beat) doc.obj.beat = o.beat;
  else if (doc.beatDirty) doc.obj.beat = JSON.parse(doc.text.replace(/^\uFEFF/, "")).beat;
  doc.beatDirty = Boolean(o.beat);
  // path-based edits (카메라 · 주석): reset the touched paths to the file, then apply the snapshot's values
  const fileObj = JSON.parse(doc.text.replace(/^\uFEFF/, ""));
  for (const k of new Set([...(doc.camDirty ?? []), ...(o.camera?.keys ?? [])]))
    setObjPath(doc.obj, CAM_PATH[k], structuredClone(getObjPath(fileObj, CAM_PATH[k])));
  if (o.camera) for (const [k, v] of Object.entries(o.camera.vals)) setObjPath(doc.obj, CAM_PATH[k], v);
  doc.camDirty = o.camera ? o.camera.keys : [];
  active = null;
  refreshKbar();
}
function commit(before) {
  undo.push(before);
  if (undo.length > 200) undo.shift();
  redo = [];
  persist();
  draw();
}
$("undoBtn").onclick = () => {
  if (!undo.length) return;
  redo.push(snapshot());
  restore(undo.pop());
  persist();
  draw();
};
$("redoBtn").onclick = () => {
  if (!redo.length) return;
  undo.push(snapshot());
  restore(redo.pop());
  $("menu").classList.add("hidden");
  persist();
  draw();
};

for (const b of document.querySelectorAll(".tool[data-tool]")) {
  b.onclick = () => {
    view.tool = b.dataset.tool;
    finishActive();
    for (const x of document.querySelectorAll(".tool[data-tool]")) x.classList.toggle("on", x === b);
    refreshKbar();
    persist();
    draw();
  };
}
$("gridBtn").onclick = () => {
  view.grid = GRIDS[(GRIDS.indexOf(view.grid) + 1) % GRIDS.length];
  $("gridBtn").textContent = `1/${view.grid}`;
  persist();
  draw();
};
$("menuBtn").onclick = () => $("menu").classList.toggle("hidden");

$("menuClose").onclick = () => $("menu").classList.add("hidden");
// Leaving the editor with unsaved changes asks first (K-Shoot Editor wording).
async function leaveEditor(to) {
  finishActive();
  stopPlay();
  $("menu").classList.add("hidden");
  if (doc && snapshot() !== doc.savedSnap) {
    if (confirm(t("'{0}' 파일이 변경되었습니다.\n덮어쓰시겠습니까?", doc.name))) {
      if (!(await saveDoc())) return;
    } else if (!confirm(t("변경 내용을 버리고 계속"))) return;
  }
  show(to);
}
$("homeBtn").onclick = () => leaveEditor("home");
$("storeBackBtn").onclick = () => leaveEditor("store");
$("saveBtn").onclick = () => saveDoc();
async function saveDoc() {
  finishActive();
  doc.text = writeLasers(writeNotes(doc.text, doc.notes), doc.lasers);
  if (doc.beatDirty) doc.text = writeBeat(doc.text, doc.obj.beat);
  doc.beatDirty = false;
  if (doc.camDirty?.length) doc.text = writePaths(doc.text, doc.camDirty.map((k) => [CAM_PATH[k], camText(k)]));
  doc.camDirty = [];
  doc.obj = JSON.parse(doc.text.replace(/^﻿/, ""));
  doc.lasers = readLasers(doc.text);
  if (doc.remote) {
    $("menu").classList.add("hidden");
    persist();
    toast(t("저장 중"));
    try {
      await saveChart(doc.remote.sid, doc.remote.name, doc.text);
      doc.savedSnap = snapshot();
      toast(t("저장했습니다"));
      if (inApp) sendToPc(doc.remote.sid);
      return true;
    } catch {
      toast(t("저장하지 못했습니다"));
      return false;
    }
  }
  const blob = new Blob([doc.text], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = doc.name.endsWith(".kson") ? doc.name : `${doc.name}.kson`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  $("menu").classList.add("hidden");
  doc.savedSnap = snapshot();
  persist();
  toast(t("저장했습니다"));
  return true;
}

// ---------------------------------------------------------------- geometry
const canvas = $("chart");
const ctx = canvas.getContext("2d");
let W = 0;
let H = 0;
let dpr = 1;
let JUDGE_FROM_BOTTOM = 56; // px between canvas bottom and the line where `scroll` sits
// 줄 수: the chart can be cut into 1–8 columns side by side, each continuing where the one on its left
// ends (as K-Shoot Editor's screen). W is the width of one column; `col` is the column that the
// geometry below (pulseToY, yToPulse, kx …) speaks about: the one being painted or under the finger.
let cols = 1;
let col = 0;
const landscape = () => window.innerWidth > window.innerHeight && window.innerHeight < 620;
const LAY = { p: { cols: 1 }, l: { cols: 3 } }; // upright / turned: each remembers its own 줄 수 and zoom
try {
  for (const [k, v] of Object.entries(JSON.parse(localStorage.getItem("kedit-cols")) ?? {})) if (LAY[k] && v.cols >= 1 && v.cols <= 8) LAY[k] = v;
} catch {}
let lay = null;
const keepLay = () => {
  if (lay) lay.zoom = view.zoom;
  localStorage.setItem("kedit-cols", JSON.stringify(LAY));
};
const COL_MEASURES = [0, 0, 2, 2, 3, 3, 3, 4, 4]; // a column starts out this many 4/4 measures high
function setCols(n) {
  lay = landscape() ? LAY.l : LAY.p;
  lay.cols = n;
  lay.zoom = 0;
  resize();
  if (n > 1) view.scroll = measureStarts(doc.obj, chartEnd())[measureAt(view.scroll) - 1].pulse;
  keepLay();
  persist();
}
const colPulses = () => H / view.zoom;
// the first column begins at a measure line
function toMeasure() {
  pan = 0;
  view.scroll = measureStarts(doc.obj, chartEnd())[measureAt(view.scroll + 1) - 1].pulse;
  draw();
}
// The columns are one long strip: a sideways swipe slides it under the finger. pan = px of the first
// column already gone past the left edge; it always comes to rest on a whole column (settle).
let pan = 0;
function slide(from, px) {
  const cp = colPulses();
  const p = from.pan + px;
  const k = Math.floor(p / W);
  view.scroll = from.scroll + k * cp;
  pan = p - k * W;
  if (view.scroll < 0) { // before the start: stop at the first note line
    let lead = ((from.scroll % cp) + cp) % cp;
    if (lead < 1 || cp - lead < 1) lead = 0;
    view.scroll = lead ? lead - cp : 0;
    const first = lead ? W * (1 - lead / cp) : 0;
    pan = k * cp + from.scroll < view.scroll - 1 ? first : Math.max(first, lead ? pan : 0);
  }
  if (view.scroll > lastPulse()) {
    view.scroll -= Math.ceil((view.scroll - lastPulse()) / cp) * cp;
    pan = 0;
  }
}
function settle(v) { // v: px per frame at release
  const from = { scroll: view.scroll, pan };
  let to = Math.round((pan + v * 14) / W);
  if (to === 0 && v > 4) to = 1;
  if (to === 1 && v < -4) to = 0;
  const dist = to * W - pan;
  const t0 = performance.now();
  const ms = Math.min(700, 220 + Math.abs(dist) * 0.35);
  const step = () => {
    if (gesture || player || !doc) return;
    const f = Math.min(1, (performance.now() - t0) / ms);
    slide(from, dist * (1 - (1 - f) ** 3));
    if (f === 1) {
      if (pan > W / 2) slide({ scroll: view.scroll, pan: 0 }, W);
      pan = 0;
      view.scroll = Math.max(0, view.scroll);
      persist();
    } else requestAnimationFrame(step);
    draw();
  };
  requestAnimationFrame(step);
}
const colFrom = (clientX) => {
  col = Math.min(pan ? cols : cols - 1, Math.max(0, Math.floor((clientX - canvas.getBoundingClientRect().left + pan) / W)));
};
const chartRect = () => {
  const r = canvas.getBoundingClientRect();
  return { left: r.left + col * W - pan, top: r.top };
};
// near the top edge while dragging: scroll on (between columns the finger just goes to the next one)
const nearTop = (y, stay) => (cols === 1 ? y < 60 : y < 24 && (stay || col === cols - 1));
const fontPx = (n) => Math.max(5, Math.round(n * Math.min(1, lanesBox().laneW / 26)));
// With more than one column there is a cursor: the last place tapped. 재생 starts there.
let cur = null;
let playAt = null; // while playing over columns the page stands still and this line moves
const cursor = () => (cols > 1 && cur !== null && cur >= view.scroll && cur < view.scroll + colPulses() * cols ? cur : view.scroll);

// Lanes keep one width, always (K-Shoot Editor never resizes them): the whole wide (레인 이탈, 2x)
// LASER range — 10 lanes plus half a LASER each side — fits the chart's width on any chart.
function lanesBox() {
  const laneW = Math.min(84, (W - 8) / 11);
  const left = (W - laneW * 4) / 2;
  return { left, laneW, right: left + laneW * 4 };
}
const pulseToY = (p) => H - JUDGE_FROM_BOTTOM - (p - view.scroll) * view.zoom + col * H;
const yToPulse = (y) => view.scroll + (H - JUDGE_FROM_BOTTOM - y + col * H) / view.zoom;

function chartEnd() {
  let last = 0;
  for (const lane of [...doc.notes.bt, ...doc.notes.fx]) for (const n of lane) last = Math.max(last, n.y + n.l);
  for (const side of doc.lasers) for (const sec of side) last = Math.max(last, sectionEnd(sec));
  return Math.max(last, doc.durationPulses || 0) + MEASURE * 8;
}

function resize() {
  dpr = window.devicePixelRatio || 1;
  const r = canvas.getBoundingClientRect();
  const now = landscape() ? LAY.l : LAY.p;
  if (now !== lay) {
    if (lay) lay.zoom = view.zoom;
    lay = now;
    view.zoom = lay.zoom || 0;
  } else if (!lay.zoom) view.zoom = 0;
  cols = lay.cols;
  col = 0;
  pan = 0;
  W = r.width / cols;
  H = r.height;
  JUDGE_FROM_BOTTOM = cols > 1 ? 6 : 56;
  if (!view.zoom) view.zoom = cols > 1 ? H / (COL_MEASURES[cols] * MEASURE) : 0.25;
  lay.zoom = view.zoom;
  $("colsBtn").textContent = t("{0}줄", cols);
  canvas.width = Math.round(r.width * dpr);
  canvas.height = Math.round(H * dpr);
  $("gridBtn").textContent = `1/${view.grid}`;
  for (const x of document.querySelectorAll(".tool[data-tool]")) x.classList.toggle("on", x.dataset.tool === view.tool);
  refreshKbar();
  draw();
}
window.addEventListener("resize", () => doc && !$("editor").classList.contains("hidden") && resize());

// ---------------------------------------------------------------- drawing
let pending = false;
function draw() {
  if (pending || !doc) return;
  pending = true;
  requestAnimationFrame(() => {
    pending = false;
    paint();
    placeThumb();
  });
}

// ---------------------------------------------------------------- editor skin
// Pixel sprites from K-Shoot MANIA's imgs/editor, drawn as 9-slices (1px borders kept 3px thick).
const SKIN_IMG = {};
for (const name of ["note", "note2", "lnote", "lnote2", "lnote2_se", "laser", "spin", "stop", "chokkakusamples"]) {
  const img = new Image();
  img.onload = () => draw();
  img.src = `skin/${name}.gif`;
  SKIN_IMG[name] = img;
}
const SKIN = {
  btChip: ["note", 0, 0, 9, 3],
  fxChip: ["lnote2", 0, 0, 19, 5],
  fxChipSe: ["lnote2_se", 0, 0, 19, 5], // a chip with its own key sound
  btLong: ["note2", 0, 0, 9, 1],
  fxLong: ["lnote", 0, 0, 19, 1],
  // KSE at lane widths like the phone's shows rows 0-5 (colour box, white mark); rows 12-17 only when zoomed far out
  laserStart: [
    ["laser", 0, 0, 9, 6],
    ["laser", 9, 0, 9, 6],
  ],
  laserEnd: [
    ["laser", 0, 12, 9, 6],
    ["laser", 9, 12, 9, 6],
  ],
};
const B = 3; // css px per sprite pixel at the borders
function sprite([name, sx, sy, sw, sh], dx, dy, dw, dh) {
  const img = SKIN_IMG[name];
  if (!img?.complete || !img.naturalWidth) return;
  ctx.imageSmoothingEnabled = false;
  const b = Math.min(B, dw / 3, dh / 3);
  const cols = [
    [sx, 1, dx, b],
    [sx + 1, sw - 2, dx + b, dw - 2 * b],
    [sx + sw - 1, 1, dx + dw - b, b],
  ];
  const rows = [
    [sy, 1, dy, b],
    [sy + 1, sh - 2, dy + b, dh - 2 * b],
    [sy + sh - 1, 1, dy + dh - b, b],
  ];
  for (const [cx, cw, ox, ow] of cols)
    for (const [ry, rh, oy, oh] of rows) if (ow > 0 && oh > 0) ctx.drawImage(img, cx, ry, cw, rh, ox, oy, ow, oh);
}
/** A sprite stretched to fill the box (long note bodies: one row of the sprite). */
function stretch([name, sx, sy, sw, sh], dx, dy, dw, dh) {
  const img = SKIN_IMG[name];
  if (!img?.complete || !img.naturalWidth || dh <= 0) return;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
}
/** A whole sprite scaled by an integer factor, centred on (cx, cy). */
function stamp([name, sx, sy, sw, sh], cx, cy, k = 3) {
  const img = SKIN_IMG[name];
  if (!img?.complete || !img.naturalWidth) return;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, sx, sy, sw, sh, Math.round(cx - (sw * k) / 2), Math.round(cy - (sh * k) / 2), sw * k, sh * k);
}

// While playing over columns only the line moves: the page under it is kept as a picture.
let page = null; // { key, cv }
function paint() {
  if (cols === 1 || playAt === null) {
    page = null;
    paintPage();
  } else {
    const key = [view.scroll, pan, view.zoom, cols, canvas.width, canvas.height].join();
    if (page?.key !== key) {
      paintPage();
      const cv = page?.cv ?? document.createElement("canvas");
      cv.width = canvas.width;
      cv.height = canvas.height;
      cv.getContext("2d").drawImage(canvas, 0, 0);
      page = { key, cv };
    } else {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(page.cv, 0, 0);
    }
  }
  if (cols > 1) {
    const keep = col;
    for (col = 0; col < cols + (pan ? 1 : 0); col++) {
      const y = pulseToY(playAt ?? cursor());
      if (y < 0 || y >= H) continue;
      const { left, right } = lanesBox();
      ctx.setTransform(dpr, 0, 0, dpr, (col * W - pan) * dpr, 0);
      ctx.fillStyle = "rgba(79,179,255,0.9)";
      ctx.fillRect(left - 6, Math.round(y) - 1, right - left + 12, 2);
    }
    col = keep;
  }
}
function paintPage() {
  const keep = col;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (col = 0; col < cols + (pan ? 1 : 0); col++) {
    ctx.setTransform(dpr, 0, 0, dpr, (col * W - pan) * dpr, 0);
    ctx.save();
    if (cols > 1) {
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      ctx.clip();
    }
    paintCol();
    if (col) {
      ctx.fillStyle = "#1b2230";
      ctx.fillRect(0, 0, 1, H);
    }
    ctx.restore();
  }
  col = keep;
}
function paintCol() {
  const { left, laneW, right } = lanesBox();
  const top = yToPulse(0);
  const bottom = yToPulse(H);
  const end = chartEnd();
  const measures = measureStarts(doc.obj, end);

  const graph = graphMode();
  // only the camera graph mode gets a band (KSE also tints the lanes per tool; left out on purpose — 사용자 결정)
  const band = graph ? [graph.band, 6] : null;
  if (band) {
    ctx.fillStyle = band[0];
    ctx.fillRect(left - laneW * (band[1] - 4) / 2, 0, laneW * band[1], H);
  }

  // K-Shoot Editor order: opaque lines (lanes, then beats and measures over them), long notes added on them,
  // spin / stop added, LASERs added, chips
  // lane separators
  ctx.fillStyle = "#6b6b6b";
  for (let i = 0; i <= 4; i++) ctx.fillRect(Math.round(left + laneW * i), 0, 1, H);
  // grid
  const step = MEASURE / view.grid;
  ctx.font = `${fontPx(11)}px system-ui`;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const m of measures) {
    if (m.pulse > top + m.len) break;
    if (m.pulse + m.len < bottom) continue;
    // KSE draws only the measure line (yellow) and the beat lines (gray), whatever the snap
    for (let p = m.pulse; p < m.pulse + m.len - 0.5; p += MEASURE / m.sig[1]) {
      const y = pulseToY(p);
      if (y < -2 || y > H + 2) continue;
      ctx.fillStyle = p === m.pulse ? "#ffff00" : "#606060";
      ctx.fillRect(left, Math.round(y), laneW * 4, 1);
    }
    const y = pulseToY(m.pulse);
    if (y > -10 && y < H + 10) {
      ctx.fillStyle = "#8a93a6";
      // just left of the 1x LASER range
      const nx = Math.max(cols > 1 ? fontPx(11) * 1.8 : 24, left - laneW * 0.5 - 3);
      ctx.fillText(String(m.idx + 1), nx, y);
      const prev = measures[m.idx - 1];
      if (m.idx === 0 || prev.sig[0] !== m.sig[0] || prev.sig[1] !== m.sig[1]) {
        ctx.fillStyle = "#5c6577";
        ctx.fillText(`${m.sig[0]}/${m.sig[1]}`, nx, y - fontPx(11) - 2);
      }
    }
  }
  // long notes are added onto the lines and onto each other (KSE PNG: 3f613f + 606060 = 9fc19f)
  ctx.globalCompositeOperation = "lighter";
  const longs = (kind, i, n) => {
    const y0 = pulseToY(n.y);
    const y1 = pulseToY(n.y + n.l);
    if (y0 < -20 || y1 > H + 20) return;
    if (kind === "fx") {
      // the effect can change inside a long note: each part takes the colour of the effect set at its start
      for (const [a, b, row] of fxLongParts(i, n)) {
        const ya = pulseToY(a);
        const yb = pulseToY(b);
        stretch(["lnote", 0, row, 19, 1], left + i * laneW * 2 + 1, yb, laneW * 2 - 1, ya - yb);
      }
    }
    else stretch(SKIN.btLong, Math.round(left + i * laneW) + 1, y1, Math.round(left + (i + 1) * laneW) - Math.round(left + i * laneW) - 1, y0 - y1);
  };
  for (const kind of ["fx", "bt"])
    if (shown(kind === "fx" ? "longFx" : "longBt")) doc.notes[kind].forEach((lane, i) => lane.forEach((n) => n.l > 0 && longs(kind, i, n)));
  // 회전 이펙트 / 화면 정지 as K-Shoot Editor: imgs/editor/spin.gif (spin · half_spin · swing columns) and
  // stop.gif stretched over the event, added like the other layers (two overlapping swings double up)
  if (shown("spin"))
    for (const [type, list] of Object.entries(camGet("spin", false) ?? {})) {
      const col = { spin: 0, half_spin: 1, swing: 2 }[type];
      if (col === undefined) continue;
      for (const [y, dir, len] of list) {
        const y0 = pulseToY(y);
        const y1 = pulseToY(y + len);
        if (y0 < -2 || y1 > H + 2) continue;
        // one half of the picture by direction: 1 = the right half (line to the upper right), -1 = the left half
        stretch(["spin", col * 82 + (dir > 0 ? 41 : 0), 0, 41, 192], left, y1, laneW * 4, y0 - y1);
      }
    }
  if (shown("stop"))
    for (const [y, l] of doc.obj.beat?.stop ?? []) {
      const y0 = pulseToY(y);
      const y1 = pulseToY(y + l);
      if (y0 < -2 || y1 > H + 2) continue;
      stretch(["stop", 0, 0, 41, 192], left, y1, laneW * 4, y0 - y1);
    }
  ctx.globalCompositeOperation = "source-over";
  // chart end
  const yEnd = pulseToY(end);
  if (yEnd > 0) {
    ctx.fillStyle = "rgba(0,0,0,0.5)";
    ctx.fillRect(left, 0, laneW * 4, yEnd);
  }

  // draw order as in K-Shoot Editor: long notes, then LASERs (see-through), then chips on top,
  // so a LASER is never hidden by a long note and a chip is never hidden by a LASER
  const CHIP = 7;
  const seAt = [new Set(), new Set()];
  for (const lanes of Object.values(camGet("fx_se", false) ?? {}))
    [0, 1].forEach((i) => (lanes?.[i] ?? []).forEach((e) => seAt[i].add(Array.isArray(e) ? e[0] : e)));
  const chips = (kind, i, n) => {
    const y0 = pulseToY(n.y);
    if (y0 < -20 || y0 > H + 20) return;
    // as K-Shoot Editor (measured): the skin picture fills the lane between its lines, scaled keeping its
    // shape (FX 19x5, BT 9x3), bottom edge on the note's timing line
    const [, , , sw, sh] = kind === "fx" ? SKIN.fxChip : SKIN.btChip;
    const x0 = Math.round(left + i * laneW * (kind === "fx" ? 2 : 1)) + 1;
    const x1 = Math.round(left + (i + 1) * laneW * (kind === "fx" ? 2 : 1));
    const w = x1 - x0;
    const h = Math.max(2, Math.round((w * sh) / sw));
    stretch(kind === "fx" ? (seAt[i].has(n.y) ? SKIN.fxChipSe : SKIN.fxChip) : SKIN.btChip, x0, Math.round(y0) - h, w, h);
  };
  paintLasers();
  for (const kind of ["fx", "bt"])
    if (shown(kind === "fx" ? "chipFx" : "chipBt")) doc.notes[kind].forEach((lane, i) => lane.forEach((n) => n.l === 0 && chips(kind, i, n)));
  paintFxLabels(left, laneW);
  if (graph) paintGraph(graph, left, laneW);

  // drag preview of a long note
  if (gesture?.mode === "long" && gesture.note) {
    const { kind, lane, note } = gesture;
    const x = kind === "bt" ? left + lane * laneW + 3 : left + lane * laneW * 2 + 2;
    const w = kind === "bt" ? laneW - 6 : laneW * 2 - 4;
    ctx.strokeStyle = kind === "bt" ? "#4fb3ff" : "#ffbd80";
    ctx.lineWidth = 2;
    ctx.strokeRect(x, pulseToY(note.y + note.l), w, Math.max(CHIP, pulseToY(note.y) - pulseToY(note.y + note.l)));
  }

  if (shown("bpm") && view.tool === "tempo") paintBpm(left, right);
  paintSelection(left, right);
  paintStopsAndSpeed(left, right);
  paintSlamTypes(left, laneW);
  paintKseValues(left, right, laneW);
  if ((view.tool === "fxse" || view.tool === "fx") && shown("chipFx")) paintFxSe(left, laneW);

  // judge line at the bottom
  if (cols > 1) return;
  ctx.fillStyle = "rgba(79,179,255,0.5)";
  ctx.fillRect(left - 6, H - JUDGE_FROM_BOTTOM, right - left + 12, 2);
}

// ---------------------------------------------------------------- hit testing
function laneAt(x) {
  const { left, laneW } = lanesBox();
  const i = Math.floor((x - left) / laneW);
  if (i < 0 || i > 3) return null;
  return view.tool === "fx" ? { kind: "fx", lane: i < 2 ? 0 : 1 } : { kind: "bt", lane: i };
}

/** Note under the finger: BT first, then FX (eraser hits either). */
function noteAt(x, y) {
  const { left, laneW } = lanesBox();
  const i = Math.floor((x - left) / laneW);
  if (i < 0 || i > 3) return null;
  const p = yToPulse(y);
  const tol = 14 / view.zoom;
  const kinds = view.tool === "fx" ? ["fx"] : view.tool === "bt" ? ["bt"] : ["bt", "fx"];
  for (const kind of kinds) {
    const lane = kind === "bt" ? i : i < 2 ? 0 : 1;
    const arr = doc.notes[kind][lane];
    const hit = arr.findIndex((n) => p >= n.y - tol && p <= n.y + n.l + tol * (n.l ? 0.3 : 1));
    if (hit >= 0) return { kind, lane, index: hit };
  }
  return null;
}

// ---------------------------------------------------------------- touch
const pointers = new Map();
let gesture = null; // { mode: 'pending'|'scroll'|'long'|'pinch', ... }

canvas.addEventListener("pointerdown", (e) => {
  const wasPlaying = Boolean(player);
  stopPlay();
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  $("menu").classList.add("hidden");
  $("colsDlg").classList.add("hidden");
  if (pointers.size === 1) colFrom(e.clientX);
  const rect = chartRect();
  if (pointers.size === 2) {
    clearTimeout(gesture?.timer);
    const [a, b] = [...pointers.values()];
    colFrom((a.x + b.x) / 2);
    gesture = {
      mode: "pinch",
      dist: Math.abs(a.y - b.y) || 1,
      zoom: view.zoom,
      anchor: yToPulse((a.y + b.y) / 2 - rect.top),
    };
    return;
  }
  if (pointers.size > 2) return;
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;
  gesture = { mode: "pending", x0: e.clientX, y0: e.clientY, x, y, scroll0: view.scroll, pan0: pan, t0: performance.now() };
  if (view.tool === "bt" || view.tool === "fx") {
    gesture.timer = setTimeout(() => startLong(x, y), LONG_PRESS_MS);
  } else if (view.tool === "select") {
    gesture.timer = setTimeout(() => {
      if (gesture?.mode !== "pending") return;
      const p = snap(measureStarts(doc.obj, chartEnd()), yToPulse(y), view.grid);
      gesture.mode = "srange";
      pick = null;
      selection = { a: p, b: p };
      navigator.vibrate?.(15);
      refreshKbar();
      draw();
    }, LONG_PRESS_MS);
  } else if (view.tool === "stop") {
    gesture.timer = setTimeout(() => {
      if (gesture?.mode !== "pending") return;
      const p = snap(measureStarts(doc.obj, chartEnd()), yToPulse(y), view.grid);
      gesture.mode = "stopdrag";
      gesture.stop = { y: p, l: 0 };
      gesture.before = snapshot();
      navigator.vibrate?.(15);
      draw();
    }, LONG_PRESS_MS);
  } else if (view.tool === "tempo") {
    gesture.timer = setTimeout(() => {
      if (gesture?.mode !== "pending") return;
      gesture.mode = "done";
      navigator.vibrate?.(15);
      editTimeSig(y);
    }, LONG_PRESS_MS);
  } else if (knobSide() >= 0) {
    const ch = active && active.side === knobSide() && curveHandles(active.sec).find((h) => Math.hypot(h.x - x, h.y - y) < 18);
    const hit = !ch && laserAt(x, y, knobSide());
    if (ch) {
      gesture = { ...gesture, mode: "kcurve", kc: { sec: active.sec, idx: ch.idx }, before: snapshot() };
      velocity = 0;
      return;
    }
    if (hit) {
      gesture = { ...gesture, mode: "kmove", km: hit, before: snapshot(), moved: false };
      active = { side: hit.side, sec: hit.sec };
      refreshKbar();
      draw();
    } else gesture.timer = setTimeout(() => startKnobDraw(x, y), LONG_PRESS_MS);
  }
  if (wasPlaying && gesture) {
    clearTimeout(gesture.timer);
    gesture.mode = "done"; // the tap only stops playback
  }
  velocity = 0;
});

function startLong(x, y) {
  if (!gesture || gesture.mode !== "pending") return;
  const before = snapshot();
  const existing = noteAt(x, y);
  if (existing && existing.kind === view.tool) {
    // grab an existing note to change its length
    const arr = doc.notes[existing.kind][existing.lane];
    const note = arr.splice(existing.index, 1)[0];
    gesture = { ...gesture, mode: "long", kind: existing.kind, lane: existing.lane, note, before };
  } else {
    const at = laneAt(x);
    if (!at) return;
    const measures = measureStarts(doc.obj, chartEnd());
    const py = snap(measures, yToPulse(y), view.grid);
    if (!canPlace(doc.notes[at.kind][at.lane], py, 0)) return;
    gesture = { ...gesture, mode: "long", kind: at.kind, lane: at.lane, note: { y: py, l: 0 }, before };
  }
  navigator.vibrate?.(15);
  draw();
}

canvas.addEventListener("pointermove", (e) => {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (!gesture) return;
  if (cols > 1 && ["srange", "stopdrag", "long"].includes(gesture.mode)) colFrom(e.clientX); // a drag goes on into the next column
  const rect = chartRect();
  if (gesture.mode === "pinch") {
    const [a, b] = [...pointers.values()];
    const dist = Math.abs(a.y - b.y) || 1;
    view.zoom = Math.min(2, Math.max(0.04, (gesture.zoom * dist) / gesture.dist));
    // keep the pulse between the fingers where it was
    const midY = (a.y + b.y) / 2 - rect.top;
    view.scroll = Math.max(0, gesture.anchor - (H - JUDGE_FROM_BOTTOM - midY + col * H) / view.zoom);
    draw();
    return;
  }
  const dy = e.clientY - gesture.y0;
  const dx = e.clientX - gesture.x0;
  if (gesture.mode === "kmove") {
    if (gesture.moved || Math.hypot(dx, dy) > MOVE_PX) {
      gesture.moved = true;
      knobMove(e, rect);
    }
    return;
  }
  if (gesture.mode === "kdraw") return knobDrawMove(e, rect);
  if (gesture.mode === "kcurve") return bendCurve(e, rect);
  if (gesture.mode === "stopdrag") {
    const p = snap(measureStarts(doc.obj, chartEnd()), yToPulse(e.clientY - rect.top), view.grid);
    gesture.stop.l = Math.max(0, p - gesture.stop.y);
    if (nearTop(e.clientY - rect.top)) view.scroll += 8 / view.zoom;
    draw();
    return;
  }
  if (gesture.mode === "srange") {
    const p = snap(measureStarts(doc.obj, chartEnd()), yToPulse(e.clientY - rect.top), view.grid);
    selection.b = p;
    if (nearTop(e.clientY - rect.top)) view.scroll += 8 / view.zoom;
    draw();
    return;
  }
  if (gesture.mode === "pending" && Math.hypot(dx, dy) > MOVE_PX) {
    clearTimeout(gesture.timer);
    gesture.mode = "scroll";
    gesture.side = cols > 1; // one column goes up and down; several only sideways (asked for: both at once was confusing). Sideways over columns: the strip slides
    gesture.lastX = e.clientX;
    gesture.lastY = e.clientY;
    gesture.lastT = performance.now();
  }
  if (gesture.mode === "scroll") {
    const now = performance.now();
    if (gesture.side) slide({ scroll: gesture.scroll0, pan: gesture.pan0 }, -dx);
    else view.scroll = Math.max(0, gesture.scroll0 + dy / view.zoom);
    velocity = (gesture.side ? gesture.lastX - e.clientX : e.clientY - gesture.lastY) / Math.max(1, now - gesture.lastT);
    gesture.lastX = e.clientX;
    gesture.lastY = e.clientY;
    gesture.lastT = now;
    draw();
  } else if (gesture.mode === "long") {
    const measures = measureStarts(doc.obj, chartEnd());
    const p = snap(measures, yToPulse(e.clientY - rect.top), view.grid);
    gesture.note.l = Math.max(0, p - gesture.note.y);
    // the long note may not run into the next note on its lane
    const lane = doc.notes[gesture.kind][gesture.lane];
    const next = lane.filter((n) => n.y > gesture.note.y).reduce((m, n) => Math.min(m, n.y), Infinity);
    if (gesture.note.y + gesture.note.l >= next) gesture.note.l = Math.max(0, next - gesture.note.y - MEASURE / 64);
    if (nearTop(e.clientY - rect.top)) view.scroll += 8 / view.zoom; // auto-scroll near the top
    draw();
  }
});

function endPointer(e) {
  if (!pointers.has(e.pointerId)) return;
  pointers.delete(e.pointerId);
  if (!gesture) return;
  clearTimeout(gesture.timer);
  if (gesture.mode === "pinch") {
    if (pointers.size === 0) gesture = null;
    else gesture = { mode: "done" };
    if (cols > 1) toMeasure();
    persist();
    return;
  }
  if (gesture.mode === "kmove") {
    const { before, moved } = gesture;
    gesture = null;
    if (moved) commit(before);
    return;
  }
  if (gesture.mode === "kdraw") return knobDrawEnd();
  if (gesture.mode === "kcurve") {
    const before = gesture.before;
    gesture = null;
    commit(before);
    return;
  }
  if (gesture.mode === "stopdrag") {
    const { stop, before } = gesture;
    gesture = null;
    if (stop.l > 0) {
      const b = beatOf();
      b.stop = [...(b.stop ?? []).filter(([y]) => y !== stop.y), [stop.y, stop.l]].sort((p, q) => p[0] - q[0]);
      doc.beatDirty = true;
      commit(before);
    } else draw();
    return;
  }
  if (gesture.mode === "srange") {
    if (selection.b < selection.a) [selection.a, selection.b] = [selection.b, selection.a];
    gesture = null;
    refreshKbar();
    draw();
    return;
  }
  if (gesture.mode === "pending" && e.type === "pointerup") tap(gesture.x, gesture.y);
  else if (gesture.mode === "long") {
    doc.notes[gesture.kind][gesture.lane].push(gesture.note);
    doc.notes[gesture.kind][gesture.lane].sort((a, b) => a.y - b.y);
    const before = gesture.before;
    gesture = null;
    commit(before);
    return;
  } else if (gesture.mode === "scroll") {
    if (!gesture.side) fling();
    persist();
  }
  const side = gesture.side && gesture.mode === "scroll";
  gesture = null;
  if (cols > 1 && (side || pan)) settle(side ? velocity * 16 : 0);
}
canvas.addEventListener("pointerup", endPointer);
canvas.addEventListener("pointercancel", endPointer);

function tap(x, y) {
  if (cols > 1) cur = snap(measureStarts(doc.obj, chartEnd()), yToPulse(y), view.grid);
  if (view.tool === "knobL" || view.tool === "knobR") return tapKnob(view.tool === "knobL" ? 0 : 1, x, y);
  if (view.tool === "tempo") return tapBpm(y);
  if (view.tool === "select") return tapSelect(x, y);
  if (view.tool === "stop") return tapStop(y);
  if (view.tool === "speed") return tapSpeed(y);
  if (view.tool === "camera") return tapCamera(y);
  if (view.tool === "comment") return tapComment(y);
  if (view.tool === "slam") return tapSlam(y);
  if (view.tool === "fxse") return tapFxSe(x, y);
  if (view.tool === "ae") return tapAe(x, y);
  if (view.tool === "erase") {
    const lh = laserAt(x, y) ?? laserBandAt(x, y);
    if (lh) return eraseLaserPoint(lh);
  }
  const before = snapshot();
  const hit = noteAt(x, y);
  if (view.tool === "erase" || (hit && hit.kind === view.tool)) {
    if (!hit) return;
    const [gone] = doc.notes[hit.kind][hit.lane].splice(hit.index, 1);
    if (hit.kind === "fx") fxAttachMove(hit.lane, gone.y, null);
    commit(before);
    return;
  }
  const at = laneAt(x);
  if (!at) return;
  const measures = measureStarts(doc.obj, chartEnd());
  const py = snap(measures, yToPulse(y), view.grid);
  const lane = doc.notes[at.kind][at.lane];
  if (!canPlace(lane, py, 0)) return;
  lane.push({ y: py, l: 0 });
  lane.sort((a, b) => a.y - b.y);
  commit(before);
}

// ---------------------------------------------------------------- knobs (LASER)
// As in K-Shoot Editor: tap = point, two points at the same height = 직각 LASER,
// press-and-drag = draw a LASER, drag a point = move it.
const KNOB_COLOR = ["#007390", "#c2068c"]; // imgs/editor/laser.gif, as K-Shoot Editor draws them
const knobSide = () => (view.tool === "knobL" ? 0 : view.tool === "knobR" ? 1 : -1);

// Wide (레인 이탈) sections span twice the lanes, centred, as in the game.
function knobGeom(w) {
  const { left, laneW } = lanesBox();
  const width = laneW * 5 * (w === 2 ? 2 : 1);
  return { x0: left + laneW * 2 - width / 2, width };
}
const kx = (v, w) => {
  const g = knobGeom(w);
  return g.x0 + v * g.width;
};
function vAt(x, w) {
  const g = knobGeom(w);
  const v = Math.min(1, Math.max(0, (x - g.x0) / g.width));
  if (view.kgrid === "q25") {
    const list = Q25[w === 2 ? 2 : 1];
    const best = list.reduce((m, c) => (Math.abs(c - v) < Math.abs(m - v) ? c : m), list[0]);
    return Math.round(best * 1000) / 1000;
  }
  const n = view.kgrid - 1;
  return Math.round(v * n) / n;
}
const absPts = (sec) => sec.pts.map((p) => ({ y: sec.y + p.ry, v: p.v, w: sec.w, curve: p.curve }));
function setAbs(sec, pts) {
  sec.y = pts[0].y;
  sec.pts = pts.map((p) => {
    const q = { ry: p.y - sec.y, v: p.v };
    if (p.curve) q.curve = p.curve;
    return q;
  });
  sec.dirty = true;
}

// LASERs drawn the way K-Shoot Editor draws them (measured from its screen): every segment keeps the same
// HORIZONTAL width (about one BT lane) with horizontal ends; a 직각 is a thin horizontal bar sitting just
// after its point, and the part that follows starts from the top of that bar. Each run between 직각 is one
// polygon (left edge up, right edge down), so curves have no seams.
// One section is painted opaque on a scratch canvas (pieces overlap, so no seam where they meet), then put
// on the chart with additive blending, as K-Shoot Editor does: on black it is the skin colour itself, and
// where it crosses lane lines, long notes or the other LASER the colours add up (blue + pink = #c279ff).
const kcv = document.createElement("canvas");
const kctx = kcv.getContext("2d");
function strokeKnob(k, pts) {
  const { laneW } = lanesBox();
  const hw = laneW * 0.45; // half of the horizontal width
  const barH = laneW * 0.6; // KSE: about 0.6 of a lane, scaling with the lanes like the chips
  const kw = Math.ceil(W * dpr);
  if (kcv.width !== kw || kcv.height !== canvas.height) {
    kcv.width = kw;
    kcv.height = canvas.height;
  }
  kctx.setTransform(1, 0, 0, 1, 0, 0);
  kctx.clearRect(0, 0, kcv.width, kcv.height);
  kctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  kctx.fillStyle = KNOB_COLOR[k];
  let run = null;
  const flush = () => {
    if (run && run.length > 1) {
      kctx.beginPath();
      run.forEach(([x, y], i) => (i ? kctx.lineTo(x - hw, y) : kctx.moveTo(x - hw, y)));
      for (let i = run.length - 1; i >= 0; i--) kctx.lineTo(run[i][0] + hw, run[i][1]);
      kctx.closePath();
      kctx.fill();
    }
    run = null;
  };
  let lift = 0; // the segment after a 직각 starts this many px above its point
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const xa = kx(a.v, a.w);
    const xb = kx(b.v, b.w);
    const ya = pulseToY(a.y);
    const yb = pulseToY(b.y);
    if (a.y === b.y) {
      // overlap the piece before with the bar, or a fractional pixel ratio shows a gap
      if (run) kctx.fillRect(xa - hw, ya - 1, hw * 2, 1.5);
      flush();
      kctx.fillRect(Math.min(xa, xb) - hw, ya - barH, Math.abs(xb - xa) + hw * 2, barH);
      lift = barH;
      continue;
    }
    // a straight one starts 2px inside the 직각 bar so the pieces overlap; a curve starts at the point itself (KSE)
    const bent = a.curve && a.curve[0] !== a.curve[1];
    const y0 = bent ? ya : Math.max(yb, ya - Math.max(0, lift - 2));
    lift = 0;
    run ??= [[xa, y0]];
    if (bent) {
      const [ca, cb] = a.curve;
      const cy = y0 + (yb - y0) * ca;
      const cx = xa + (xb - xa) * cb;
      for (let j = 1; j <= 24; j++) {
        const t = j / 24;
        const u = 1 - t;
        run.push([u * u * xa + 2 * u * t * cx + t * t * xb, u * u * y0 + 2 * u * t * cy + t * t * yb]);
      }
    } else run.push([xb, yb]);
  }
  flush();
  // a section ending in a 직각 gets a one-lane-high block at the side it arrives at (KSE)
  const n = pts.length;
  if (n >= 2 && pts[n - 1].y === pts[n - 2].y) {
    const xe = kx(pts[n - 1].v, pts[n - 1].w);
    kctx.fillRect(xe - hw, pulseToY(pts[n - 1].y) - laneW, hw * 2, laneW);
  }
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = "lighter";
  ctx.drawImage(kcv, Math.round((col * W - pan) * dpr), 0);
  ctx.restore();
}

function paintLasers() {
  const top = yToPulse(-20);
  const bottom = yToPulse(H + 20);
  const side = knobSide();
  doc.lasers.forEach((arr, k) => {
    if (!shown(k === 0 ? "laserL" : "laserR")) return;
    for (const sec of arr) {
      if (sec.y > top || sectionEnd(sec) < bottom) continue;
      const pts = absPts(sec);
      strokeKnob(k, pts);
      // start mark (laser.gif) just under the start line, as wide as the LASER, touching it (KSE)
      {
        const mw = lanesBox().laneW * 0.9;
        const [, , , sw, sh] = SKIN.laserStart[k];
        stretch(SKIN.laserStart[k], kx(pts[0].v, sec.w) - mw / 2, pulseToY(pts[0].y), mw, (mw * sh) / sw);
      }
      if (side === k) {
        const on = active?.sec === sec;
        ctx.fillStyle = on ? "#ffffff" : KNOB_COLOR[k];
        for (const p of pts) {
          ctx.beginPath();
          ctx.arc(kx(p.v, sec.w), pulseToY(p.y), Math.min(on ? 6 : 5, lanesBox().laneW * 0.3), 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  });
  // curve handles of the section being edited: drag to bend a segment (kson curve)
  if (active && side === active.side) {
    for (const h of curveHandles(active.sec)) {
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.moveTo(h.x, h.y - 7);
      ctx.lineTo(h.x + 7, h.y);
      ctx.lineTo(h.x, h.y + 7);
      ctx.lineTo(h.x - 7, h.y);
      ctx.closePath();
      ctx.fill();
    }
  }
  if (gesture?.mode === "kdraw" && gesture.kd.end) {
    const { k, start, end } = gesture.kd;
    strokeKnob(k, [start, end]);
  }
}

/** Knob point under the finger (side = 0/1 to limit, undefined = both). */
function laserAt(x, y, only) {
  let best = null;
  doc.lasers.forEach((arr, k) => {
    if (only !== undefined && k !== only) return;
    for (const sec of arr) {
      absPts(sec).forEach((p, idx) => {
        const d = Math.hypot(kx(p.v, sec.w) - x, pulseToY(p.y) - y);
        if (d < Math.min(22, Math.max(10, lanesBox().laneW)) && (!best || d < best.d)) best = { d, side: k, sec, idx };
      });
    }
  });
  return best;
}

/** Midpoint handle of every bendable segment (a curve needs both time and position to change). */
function curveHandles(sec) {
  const pts = absPts(sec);
  const out = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (a.y === b.y || a.v === b.v) continue;
    const xa = kx(a.v, a.w);
    const xb = kx(b.v, b.w);
    const ya = pulseToY(a.y);
    const yb = pulseToY(b.y);
    const [ca, cb] = a.curve ?? [0.5, 0.5];
    const cx = xa + (xb - xa) * cb;
    const cy = ya + (yb - ya) * ca;
    out.push({ idx: i, x: 0.25 * xa + 0.5 * cx + 0.25 * xb, y: 0.25 * ya + 0.5 * cy + 0.25 * yb, xa, xb, ya, yb });
  }
  return out;
}
function bendCurve(e, rect) {
  const { sec, idx } = gesture.kc;
  const h = curveHandles(sec).find((x) => x.idx === idx);
  if (!h) return;
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;
  // handle = curve midpoint = (P0 + 2C + P1) / 4  =>  C = 2M - (P0 + P1) / 2
  const cx = 2 * mx - (h.xa + h.xb) / 2;
  const cy = 2 * my - (h.ya + h.yb) / 2;
  const clamp = (v) => Math.min(1, Math.max(0, Math.round(v * 100) / 100));
  const a = clamp((cy - h.ya) / (h.yb - h.ya));
  const b = clamp((cx - h.xa) / (h.xb - h.xa));
  const p = sec.pts[idx];
  if (Math.abs(a - b) < 0.03) delete p.curve; // straight again
  else p.curve = [a, b];
  sec.dirty = true;
  draw();
}

function dropSection(side, sec) {
  const arr = doc.lasers[side];
  const i = arr.indexOf(sec);
  if (i >= 0) arr.splice(i, 1);
  if (active?.sec === sec) active = null;
}

/** Leave the section being drawn; a lone point is not a valid LASER, so it goes. */
function finishActive() {
  if (active && !validSection(active.sec)) dropSection(active.side, active.sec);
  active = null;
  refreshKbar();
}

function eraseLaserPoint({ side, sec, idx }) {
  const before = snapshot();
  const pts = absPts(sec);
  pts.splice(idx, 1);
  if (pts.length) setAbs(sec, pts);
  else sec.pts = [];
  if (!validSection(sec)) dropSection(side, sec);
  slamSoundsPrune();
  refreshKbar();
  commit(before);
}

const sectionAt = (side, py, except) =>
  doc.lasers[side].find((o) => o !== except && py >= o.y && py <= sectionEnd(o));

function tapKnob(side, x, y) {
  const measures = measureStarts(doc.obj, chartEnd());
  const py = snap(measures, yToPulse(y), view.grid);
  let v = vAt(x, 1);
  const before = snapshot();
  if (active && active.side !== side) finishActive();
  if (active) {
    const sec = active.sec;
    v = vAt(x, sec.w);
    const pts = absPts(sec);
    const endY = pts.at(-1).y;
    if (py < endY) return;
    if (py === endY) {
      const same = pts.filter((p) => p.y === endY).length;
      if (same >= 2) pts.at(-1).v = v; // move the slam's far end
      else if (v === pts.at(-1).v) return;
      else pts.push({ y: py, v }); // second point at the same height: 직각
    } else {
      if (doc.lasers[side].some((o) => o !== sec && o.y > endY && o.y <= py)) return toast(t("겹칩니다"));
      pts.push({ y: py, v });
    }
    setAbs(sec, pts);
    commit(before);
    return;
  }
  // a point already at this height on this side: add the second point of a 직각
  for (const sec of doc.lasers[side]) {
    const pts = absPts(sec);
    const i = pts.findIndex((p) => p.y === py);
    if (i < 0) continue;
    const vs = vAt(x, sec.w);
    if (pts.filter((p) => p.y === py).length >= 2 || pts[i].v === vs) break;
    pts.splice(i + 1, 0, { y: py, v: vs });
    setAbs(sec, pts);
    active = { side, sec };
    refreshKbar();
    commit(before);
    return;
  }
  const hit = laserAt(x, y, side);
  if (hit) {
    active = { side, sec: hit.sec };
    refreshKbar();
    draw();
    return;
  }
  if (sectionAt(side, py)) return toast(t("겹칩니다"));
  const sec = { y: py, w: 1, pts: [{ ry: 0, v }], src: null, dirty: true };
  doc.lasers[side].push(sec);
  doc.lasers[side].sort((a, b) => a.y - b.y);
  active = { side, sec };
  refreshKbar();
  commit(before);
}

// press on a point: move it (time and position), kept between its neighbours
function knobMove(e, rect) {
  const g = gesture.km;
  const measures = measureStarts(doc.obj, chartEnd());
  let py = snap(measures, yToPulse(e.clientY - rect.top), view.grid);
  const pts = absPts(g.sec);
  const lo = g.idx > 0 ? pts[g.idx - 1].y : -Infinity;
  const hi = g.idx < pts.length - 1 ? pts[g.idx + 1].y : Infinity;
  const others = doc.lasers[g.side].filter((o) => o !== g.sec);
  const prevEnd = others.filter((o) => o.y < g.sec.y).reduce((m, o) => Math.max(m, sectionEnd(o)), -Infinity);
  const nextStart = others.filter((o) => o.y > g.sec.y).reduce((m, o) => Math.min(m, o.y), Infinity);
  py = Math.min(hi, nextStart - 1, Math.max(lo, prevEnd + 1, 0, py));
  pts[g.idx] = { ...pts[g.idx], y: py, v: vAt(e.clientX - rect.left, g.sec.w) };
  setAbs(g.sec, pts);
  draw();
}

// press and hold on empty lane, then drag: a new LASER from there to the finger
function startKnobDraw(x, y) {
  if (!gesture || gesture.mode !== "pending") return;
  const side = knobSide();
  const measures = measureStarts(doc.obj, chartEnd());
  const py = snap(measures, yToPulse(y), view.grid);
  if (sectionAt(side, py)) return toast(t("겹칩니다"));
  finishActive();
  gesture = { ...gesture, mode: "kdraw", kd: { k: side, start: { y: py, v: vAt(x, 1), w: 1 }, end: null }, before: snapshot() };
  navigator.vibrate?.(15);
  draw();
}
function knobDrawMove(e, rect) {
  const kd = gesture.kd;
  const measures = measureStarts(doc.obj, chartEnd());
  const py = Math.max(kd.start.y, snap(measures, yToPulse(e.clientY - rect.top), view.grid));
  const next = doc.lasers[kd.k].filter((o) => o.y > kd.start.y).reduce((m, o) => Math.min(m, o.y), Infinity);
  kd.end = { y: Math.min(py, next - 1), v: vAt(e.clientX - rect.left, 1), w: 1 };
  if (nearTop(e.clientY - rect.top, true)) view.scroll += 8 / view.zoom;
  draw();
}
function knobDrawEnd() {
  const { k, start, end } = gesture.kd;
  const before = gesture.before;
  gesture = null;
  const pts = end && (end.y !== start.y || end.v !== start.v) ? [start, end] : [start];
  const sec = { y: start.y, w: 1, pts: [], src: null, dirty: true };
  setAbs(sec, pts);
  doc.lasers[k].push(sec);
  doc.lasers[k].sort((a, b) => a.y - b.y);
  active = { side: k, sec };
  refreshKbar();
  commit(before);
}

function refreshKbar() {
  const menuTool = { stop: t("화면 정지"), speed: t("채보 속도"), camera: t("카메라"), comment: t("주석"), slam: t("직각음"), fxse: t("칩 FX 효과음"), ae: t("오디오 이펙트") }[view.tool];
  $("aeParam").classList.toggle("hidden", view.tool !== "ae");
  $("camParam").classList.toggle("hidden", view.tool !== "camera");
  $("slamParam").classList.toggle("hidden", view.tool !== "slam");
  if ($("tbar").classList.contains("hidden") === Boolean(menuTool)) {
    $("tbar").classList.toggle("hidden", !menuTool);
  }
  if (menuTool) $("tbarName").textContent = menuTool;
  const sel = view.tool === "select";
  if ($("sbar").classList.contains("hidden") === sel) {
    $("sbar").classList.toggle("hidden", !sel);
  }
  if (!sel) {
    selection = null;
    pick = null;
  }
  const picked = Boolean(pickLive());
  $("sCopy").disabled = $("sCut").disabled = $("sMirror").disabled = $("sRandom").disabled = $("sBlank").disabled = $("sCutTime").disabled =
    !(selection && selection.b > selection.a);
  $("sDel").disabled = $("sUp").disabled = $("sDown").disabled = !(picked || (selection && selection.b > selection.a));
  $("sLeft").disabled = $("sRight").disabled = $("sProp").disabled = !picked;
  $("sPaste").disabled = !(selection && clipboard);
  const knob = knobSide() >= 0;
  if ($("kbar").classList.contains("hidden") === knob) {
    $("kbar").classList.toggle("hidden", !knob);
  }
  $("kEnd").disabled = !active;
  $("kWide").disabled = !active;
  $("kWide").classList.toggle("on", active?.sec.w === 2);
  $("kGrid").textContent = view.kgrid === "q25" ? t("쩜25") : t("{0}칸", view.kgrid);
}
$("kEnd").onclick = () => {
  finishActive();
  draw();
};
$("kWide").onclick = () => {
  if (!active) return;
  const before = snapshot();
  active.sec.w = active.sec.w === 2 ? 1 : 2;
  active.sec.dirty = true;
  commit(before);
  refreshKbar();
  
};
$("kGrid").onclick = () => {
  view.kgrid = KGRIDS[(Math.max(0, KGRIDS.indexOf(view.kgrid)) + 1) % KGRIDS.length];
  refreshKbar();
  persist();
};

// ---------------------------------------------------------------- BPM / 박자 (K-Shoot Editor: 클릭 = BPM 변경 삽입, Ctrl+클릭 = 박자 변경 삽입)
// Phone: tap = BPM, long press = 박자. An existing change is edited; an empty answer removes it.
function beatOf() {
  const b = doc.obj.beat ?? (doc.obj.beat = {});
  if (typeof b.bpm === "number") b.bpm = [[0, b.bpm]];
  b.bpm ??= [[0, 120]];
  b.time_sig ??= [[0, [4, 4]]];
  return b;
}
function bpmAt(pulse) {
  let v = beatOf().bpm[0][1];
  for (const [y, b] of beatOf().bpm) if (y <= pulse) v = b;
  return v;
}
function tapBpm(y) {
  const beat = beatOf();
  const measures = measureStarts(doc.obj, chartEnd());
  const py = snap(measures, yToPulse(y), view.grid);
  const tol = 14 / view.zoom;
  const hit = beat.bpm.findIndex(([by]) => Math.abs(by - yToPulse(y)) < tol);
  const at = hit >= 0 ? beat.bpm[hit][0] : py;
  const cur = hit >= 0 ? beat.bpm[hit][1] : bpmAt(py);
  // KSE: "BPM" window, BPM: 282.000
  const input = el("input", { value: Number(cur).toFixed(3), inputMode: "decimal" });
  const save = (fn) => {
    const before = snapshot();
    fn();
    beat.bpm.sort((a, b) => a[0] - b[0]);
    doc.beatDirty = true;
    commit(before);
  };
  openSim("BPM", [el("span", { textContent: "BPM:" }), input], () => {
    const v = Number(input.value.replace(",", "."));
    if (!(v > 0)) return toast(t("BPM을 확인해 주십시오")), false;
    save(() => (hit >= 0 ? (beat.bpm[hit][1] = v) : beat.bpm.push([at, v])));
  }, hit > 0 && at !== 0 ? () => save(() => beat.bpm.splice(hit, 1)) : null); // the first BPM stays
}
function editTimeSig(y) {
  const beat = beatOf();
  const p = yToPulse(y);
  const measures = measureStarts(doc.obj, Math.max(chartEnd(), p));
  let m = measures[0];
  for (const it of measures) if (it.pulse <= p) m = it;
  const hit = beat.time_sig.findIndex(([i]) => i === m.idx);
  // KSE: "박자" window, 분자 (n): / 분모 (d):
  const nIn = el("input", { value: String(m.sig[0]), inputMode: "numeric" });
  const dIn = el("input", { value: String(m.sig[1]), inputMode: "numeric" });
  const save = (fn) => {
    const before = snapshot();
    fn();
    beat.time_sig.sort((a, b) => a[0] - b[0]);
    doc.beatDirty = true;
    commit(before);
  };
  openSim(t("박자"), [el("span", { textContent: t("분자 (n):") }), nIn, el("span", { textContent: t("분모 (d):") }), dIn], () => {
    const n = Number(nIn.value);
    const d = Number(dIn.value);
    if (!(Number.isInteger(n) && n >= 1 && n <= 99) || ![1, 2, 4, 8, 16, 32, 64].includes(d)) return toast(t("박자")), false;
    save(() => (hit >= 0 ? (beat.time_sig[hit][1] = [n, d]) : beat.time_sig.push([m.idx, [n, d]])));
  }, hit > 0 ? () => save(() => beat.time_sig.splice(hit, 1)) : null);
}
function paintBpm(left, right) {
  const bpms = Array.isArray(doc.obj.beat?.bpm) ? doc.obj.beat.bpm : [[0, doc.obj.beat?.bpm ?? 120]];
  ctx.font = `bold ${fontPx(11)}px system-ui`;
  ctx.textAlign = "left";
  ctx.textBaseline = "bottom";
  for (const [y, v] of bpms) {
    const sy = pulseToY(y);
    if (sy < -20 || sy > H + 20) continue;
    ctx.fillStyle = view.tool === "tempo" ? "#7be07b" : "rgba(123,224,123,0.6)";
    ctx.fillRect(left, Math.round(sy), right - left, 2);
    ctx.fillText(String(v), right + 3 > W - 30 ? left + 2 : right + 3, sy - 1);
  }
}

// ---------------------------------------------------------------- 재생 (preview from the current position)
// Sounds while playing: 직각음 (KSM default se/chokkaku.wav, or the chart's own slam_event file) and
// FX chip key sounds (key_sound.fx.chip_event), taken from the song's files in 서버 보관함.
let player = null;
let actx = null;
const buffers = new Map(); // url -> Promise<AudioBuffer|null>
function loadBuffer(url) {
  if (!url) return Promise.resolve(null);
  if (!buffers.has(url))
    buffers.set(
      url,
      fetch(url)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject()))
        .then((b) => actx.decodeAudioData(b))
        .catch(() => null),
    );
  return buffers.get(url);
}
async function playOnce(url) {
  actx ??= new (window.AudioContext || window.webkitAudioContext)();
  actx.resume?.();
  const src = actx.createBufferSource();
  src.buffer = await loadBuffer(url);
  src.connect(actx.destination);
  if (src.buffer) src.start();
}
function soundEvents() {
  const o = doc.obj;
  const ev = []; // { y, url, vol }
  const ks = o.audio?.key_sound ?? {};
  const volAt = (list, y, def) => {
    let v = def;
    for (const [py, vv] of list ?? []) if (py <= y) v = vv;
    return v;
  };
  const slamFile = new Map();
  for (const [file, ys] of Object.entries(ks.laser?.slam_event ?? {})) for (const y of ys) slamFile.set(y, file);
  for (const side of doc.lasers)
    for (const sec of side)
      sec.pts.forEach((p, i) => {
        const q = sec.pts[i + 1];
        if (!q || q.ry !== p.ry || q.v === p.v) return;
        const y = sec.y + p.ry;
        const file = slamFile.get(y);
        const builtIn = { down: "chokkaku_down", up: "chokkaku_up", swing: "chokkaku_swing", mute: "chokkaku_mute" }[file];
        const url = builtIn ? `skin/se/${builtIn}.wav` : (file && doc.songFiles?.[file]) || "skin/se/chokkaku.wav";
        ev.push({ y, url, vol: volAt(ks.laser?.vol, y, 0.5) });
      });
  for (const [file, lanes] of Object.entries(ks.fx?.chip_event ?? {})) {
    const url = doc.songFiles?.[file];
    if (!url) continue;
    for (const lane of lanes ?? [])
      for (const e of lane ?? []) {
        const [y, opt] = Array.isArray(e) ? e : [e, {}];
        ev.push({ y, url, vol: opt?.vol ?? 1 });
      }
  }
  return ev.map((e) => ({ ...e, t: pulseToSeconds(o, e.y) })).sort((a, b) => a.t - b.t);
}
function stopPlay() {
  if (!player) return;
  const game = player.game;
  player.audio.pause();
  cancelAnimationFrame(player.raf);
  const back = player.startScroll;
  player = null;
  playAt = null;
  $("playBtn").textContent = t("재생");
  // back to where playback started (asked for: scrolling back every time is a chore)
  if (back !== undefined) view.scroll = back;
  if (game) {
    show("editor");
    if (history.state?.kedit === "game") {
      skipPop++;
      history.back();
    }
  }
  draw();
}
const playOpt = { half: false, loop: false, tick: false, vol: 1 };
let gameVisible = 2880; // pulses ahead shown in 테스트 플레이 (HS −/+)
let whole = null; // { from, url } the song last played, as one blob
async function wholeFile(from) {
  if (whole?.from !== from) {
    const blob = await fetch(from).then((r) => (r.ok ? r.blob() : null)).catch(() => null);
    if (!blob) return from;
    const play = (await window.KApp?.sound?.(blob)) ?? blob;
    if (whole) URL.revokeObjectURL(whole.url);
    whole = { from, url: URL.createObjectURL(play) };
  }
  return whole.url;
}
async function startPlay(game = false) {
  // a resumed or file-opened chart has no audio on this device: server charts and new charts do
  if (!doc.audioUrl) return toast(t("음원 없음"));
  actx ??= new (window.AudioContext || window.webkitAudioContext)();
  actx.resume?.();
  // in the app the file is taken whole first: a WebView cannot seek in what the app hands it piece by piece
  const from = inApp ? await wholeFile(doc.audioUrl) : doc.audioUrl;
  const audio = window.KApp?.player ?? new Audio();
  audio.src = from;
  const offset = (doc.obj.audio?.bgm?.offset ?? 0) / 1000;
  const startT = Math.max(0, pulseToSeconds(doc.obj, cursor()));
  // seeking before the metadata is loaded is ignored by browsers: wait for it
  await new Promise((resolve) => {
    if (audio.readyState >= 1) return resolve();
    audio.addEventListener("loadedmetadata", resolve, { once: true });
    audio.addEventListener("error", resolve, { once: true });
    audio.load();
  });
  audio.currentTime = Math.max(0, startT + offset);
  audio.playbackRate = playOpt.half ? 0.5 : 1;
  audio.preservesPitch = true;
  audio.volume = playOpt.vol;
  // 루프 재생: the selected range (선택 도구) or, without one, from the start position to 4 measures later
  const loopA = selection && selection.b > selection.a ? selection.a : cursor();
  const loopB = selection && selection.b > selection.a ? selection.b : loopA + MEASURE * 4;
  const tickEv = playOpt.tick
    ? [...doc.notes.bt.flat(), ...doc.notes.fx.flat()].map((n) => ({ y: n.y, url: "skin/se/tick.wav", vol: 0.6, t: pulseToSeconds(doc.obj, n.y) }))
    : [];
  const events = [...soundEvents(), ...tickEv].filter((e) => e.t >= startT - 0.01).sort((a, b) => a.t - b.t);
  for (const url of new Set(events.map((e) => e.url))) loadBuffer(url);
  player = { audio, raf: 0, events, next: 0, game, startScroll: view.scroll, vpos: game ? visualPulse(doc.obj, chartEnd()) : null };
  $("playBtn").textContent = t("정지");
  if (game) {
    show("game");
    if (!inApp) history.pushState({ kedit: "game" }, "");
  }
  const gc = $("gameCanvas");
  const gctx = gc.getContext("2d");
  const fitGame = () => {
    const r = gc.getBoundingClientRect();
    gc.width = Math.round(r.width * dpr);
    gc.height = Math.round(r.height * dpr);
  };
  if (game) requestAnimationFrame(fitGame);
  const tick = () => {
    if (!player) return;
    let t = Math.max(0, audio.currentTime - offset);
    if (playOpt.loop && secondsToPulse(doc.obj, t) >= loopB) {
      const ta = pulseToSeconds(doc.obj, loopA);
      audio.currentTime = ta + offset;
      t = ta;
      player.next = events.findIndex((e) => e.t >= ta - 0.01);
      if (player.next < 0) player.next = events.length;
    }
    // 오디오 지연 (phone only): the sound reaches the ears late (wireless earphones), so the picture is held
    // back by the same amount; key sounds go through the same earphones, so they stay on the music's clock
    const at = Math.max(0, secondsToPulse(doc.obj, Math.max(0, t - audioDelay / 1000)));
    if (cols > 1 && !player.game) {
      playAt = at;
      if (at >= view.scroll + colPulses() * cols || at < view.scroll) view.scroll = Math.max(0, view.scroll + Math.floor((at - view.scroll) / colPulses()) * colPulses()); // turn the page
    } else view.scroll = at;
    while (player.next < events.length && events[player.next].t <= t + 0.01) {
      const e = events[player.next++];
      if (t - e.t > 0.15) continue; // too late (e.g. after a stall): skip
      loadBuffer(e.url).then((buf) => {
        if (!buf || !player) return;
        const src = actx.createBufferSource();
        const g = actx.createGain();
        g.gain.value = e.vol;
        src.buffer = buf;
        src.connect(g).connect(actx.destination);
        src.start();
      });
    }
    if (player.game) {
      const r = gc.getBoundingClientRect();
      if (gc.width !== Math.round(r.width * dpr)) fitGame();
      gctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      paintGame(gctx, r.width, r.height, {
        notes: doc.notes,
        lasers: doc.lasers,
        scroll: view.scroll,
        visible: gameVisible,
        vpos: player.vpos,
        measures: measureStarts(doc.obj, view.scroll + gameVisible * 4),
        camera: Object.fromEntries(
          ["rotation_deg", "zoom_top", "zoom_bottom", "zoom_side", "tilt"].map((k) => [k, camAt(k, view.scroll)]),
        ),
      });
    } else paint();
    player.raf = requestAnimationFrame(tick);
  };
  audio.onended = stopPlay;
  audio.play().then(tick, () => {
    stopPlay();
    toast(t("음원 없음"));
  });
}
$("testPlayBtn").onclick = () => {
  $("menu").classList.add("hidden");
  if (player) stopPlay();
  startPlay(true);
};
$("gameStop").onclick = () => stopPlay();
$("hsUp").onclick = () => (gameVisible = Math.max(480, gameVisible / 1.25));
$("hsDown").onclick = () => (gameVisible = Math.min(15360, gameVisible * 1.25));
function toggleOpt(id, key) {
  playOpt[key] = !playOpt[key];
  $(id).classList.toggle("on", playOpt[key]);
}
$("halfBtn").onclick = () => toggleOpt("halfBtn", "half");
$("loopBtn").onclick = () => toggleOpt("loopBtn", "loop");
$("tickBtn").onclick = () => toggleOpt("tickBtn", "tick");
// 오디오 지연 보정 (폰 전용, KSE에 없음): ms, kept on this device
let audioDelay = Number(localStorage.getItem("kedit-audio-delay")) || 0;
// 측정: 12 clicks at 120 BPM through the earphones; tap 탭 on each click you hear. The median of
// (tap − click) after the first 4 clicks is the delay (it includes the screen's touch delay, which also
// separates what you hear from what you see).
const dlState = { clicks: [], taps: [], timer: 0 };
$("delayBtn").onclick = () => {
  $("menu").classList.add("hidden");
  $("dlValue").value = String(audioDelay);
  $("dlTap").classList.add("hidden");
  $("dlMeasure").disabled = false;
  $("delaySheet").classList.remove("hidden");
};
$("dlMeasure").onclick = async () => {
  stopPlay();
  actx ??= new (window.AudioContext || window.webkitAudioContext)();
  await actx.resume?.();
  const buf = await loadBuffer("skin/se/tick.wav");
  if (!buf) return toast(t("측정"));
  const t0 = actx.currentTime + 1;
  dlState.clicks = Array.from({ length: 12 }, (_, i) => t0 + i * 0.5);
  dlState.taps = [];
  for (const t of dlState.clicks) {
    const src = actx.createBufferSource();
    src.buffer = buf;
    src.connect(actx.destination);
    src.start(t);
  }
  $("dlMeasure").disabled = true;
  $("dlTap").classList.remove("hidden");
  clearTimeout(dlState.timer);
  dlState.timer = setTimeout(() => {
    $("dlTap").classList.add("hidden");
    $("dlMeasure").disabled = false;
    const diffs = dlState.taps
      .map((tt) => {
        // the click this tap answers: the last one played before it (a tap may come a little early)
        const c = dlState.clicks.filter((x) => x <= tt + 0.1).at(-1) ?? dlState.clicks[0];
        return { c, d: (tt - c) * 1000 };
      })
      .filter(({ c, d }) => c >= dlState.clicks[4] && d > -100 && d < 450)
      .map(({ d }) => d)
      .sort((a, b) => a - b);
    if (diffs.length < 4) return toast(t("측정"));
    $("dlValue").value = String(Math.max(0, Math.round(diffs[Math.floor(diffs.length / 2)])));
  }, (t0 - actx.currentTime + 12 * 0.5 + 0.6) * 1000);
};
$("dlTap").addEventListener("pointerdown", (e) => {
  e.preventDefault();
  dlState.taps.push(actx.currentTime);
});
$("dlCancel").onclick = () => {
  clearTimeout(dlState.timer);
  $("delaySheet").classList.add("hidden");
};
$("dlOk").onclick = () => {
  const v = Math.round(Number($("dlValue").value));
  if (!Number.isFinite(v) || v < 0 || v > 1000) return toast("0~1000");
  audioDelay = v;
  try {
    localStorage.setItem("kedit-audio-delay", String(v));
  } catch {}
  clearTimeout(dlState.timer);
  $("delaySheet").classList.add("hidden");
};
$("volBtn").onclick = () => {
  $("menu").classList.add("hidden");
  const input = el("input", { value: String(Math.round(playOpt.vol * 100)), inputMode: "numeric" });
  openSim(t("재생 볼륨"), [el("span", { textContent: t("악곡 볼륨 (%):") }), input], () => {
    const v = Number(input.value);
    if (!(v >= 0 && v <= 100)) return toast(t("악곡 볼륨 (%):")), false;
    playOpt.vol = v / 100;
  });
};
$("zoomResetBtn").onclick = () => {
  lay.zoom = 0; // back to the 줄 수's own
  resize();
  $("menu").classList.add("hidden");
  persist();
  draw();
};
// ---------------------------------------------------------------- 레이어 (as K-Shoot Editor's layer panel)
// [key, name, icon cell in targets.gif]; order and names as KSE. Hidden keys are kept on this device.
const LAYERS = [
  ["bpm", t("BPM / 박자"), 0], ["chipBt", t("칩 BT 노트"), 1], ["longBt", t("롱 BT 노트"), 2], ["chipFx", t("칩 FX 노트"), 3],
  ["longFx", t("롱 FX 노트"), 4], ["laserL", t("왼쪽(파랑) LASER"), 5], ["laserR", t("오른쪽(빨강) LASER"), 6],
  ["laserAe", t("LASER 오디오 이펙트 종류"), 7], ["laserGain", t("LASER 오디오 이펙트 강도"), 7], ["slamVol", t("직각음 볼륨"), 8],
  ["slamType", t("직각음 종류"), 8], ["spin", t("회전 이펙트"), 9], ["tilt", t("기울기 이펙트"), 10], ["rotation", t("회전 각도"), 10],
  ["zoomTop", t("레인 확대(상단)"), 11], ["zoomBottom", t("레인 확대(하단)"), 12], ["zoomSide", t("레인 좌우 이동"), 13],
  ["centerSplit", t("레인 중앙 분리"), 13], ["stop", t("화면 정지"), 14], ["speed", t("채보 속도"), 0],
  ["fxAeParam", t("FX 오디오 이펙트 파라미터 변경"), 4], ["laserAeParam", t("LASER 오디오 이펙트 파라미터 변경"), 7], ["comment", t("주석"), 0],
];
const LAYER_STORE = "kedit-layers-hidden";
let hiddenLayers = new Set();
try {
  hiddenLayers = new Set(JSON.parse(localStorage.getItem(LAYER_STORE) || "[]"));
} catch {}
const shown = (key) => !hiddenLayers.has(key);
let layerSel = LAYERS[0][0];
function saveLayers() {
  try {
    localStorage.setItem(LAYER_STORE, JSON.stringify([...hiddenLayers]));
  } catch {}
  renderLayers();
  draw();
}
function renderLayers() {
  const box = $("lyList");
  box.replaceChildren();
  for (const [key, name, icon] of LAYERS) {
    const row = document.createElement("label");
    row.className = `lyrow${key === layerSel ? " sel" : ""}`;
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = shown(key);
    cb.onchange = () => {
      if (cb.checked) hiddenLayers.delete(key);
      else hiddenLayers.add(key);
      saveLayers();
    };
    const ic = document.createElement("span");
    ic.className = "ico";
    ic.style.backgroundPosition = `${-32 * icon}px 0`;
    const tx = document.createElement("span");
    tx.textContent = name;
    tx.onclick = (e) => {
      e.preventDefault();
      layerSel = key;
      renderLayers();
    };
    row.append(cb, ic, tx);
    box.append(row);
  }
}
$("layerBtn").onclick = () => {
  $("menu").classList.add("hidden");
  renderLayers();
  $("layers").classList.remove("hidden");
};
$("lyClose").onclick = () => $("layers").classList.add("hidden");
$("lyAll").onclick = () => {
  hiddenLayers.clear();
  saveLayers();
};
$("lySolo").onclick = () => {
  hiddenLayers = new Set(LAYERS.map(([k]) => k).filter((k) => k !== layerSel));
  saveLayers();
};

// LASER 색상 반전 (KSE 편집 메뉴, Ctrl+Alt+R): the selected LASERs change sides (L <-> R) where they are
$("laserInvertBtn").onclick = () => {
  $("menu").classList.add("hidden");
  if (!selection || !(selection.b > selection.a) || !selHas("lasers")) return;
  const before = snapshot();
  const take = doc.lasers.map((side) => side.filter((sec) => inSel(sec.y)));
  const keep = doc.lasers.map((side) => side.filter((sec) => !inSel(sec.y)));
  const next = [0, 1].map((k) => [...keep[k], ...take[1 - k]].sort((a, b) => a.y - b.y));
  for (const side of next)
    for (let i = 1; i < side.length; i++)
      if (side[i].y <= sectionEnd(side[i - 1])) {
        restore(before);
        return toast(t("겹칩니다"));
      }
  for (const sec of [...take[0], ...take[1]]) sec.dirty = true;
  doc.lasers = next;
  active = null;
  commit(before);
};
$("previewBtn").onclick = () => {
  const ms = Math.round(pulseToSeconds(doc.obj, cursor()) * 1000);
  doc.text = writePaths(doc.text, [[["audio", "bgm", "preview", "offset"], String(ms)]]);
  const keep = { beat: doc.obj.beat, camera: doc.obj.camera, editor: doc.obj.editor, audio: doc.obj.audio };
  doc.obj = JSON.parse(doc.text.replace(/^\uFEFF/, ""));
  Object.assign(doc.obj, keep);
  ((doc.obj.audio.bgm ??= {}).preview ??= {}).offset = ms;
  $("menu").classList.add("hidden");
  persist();
  toast(`${ms} ms`);
};
$("saveAsBtn").onclick = () => {
  $("menu").classList.add("hidden");
  const input = el("input", { value: doc.name });
  openSim(t("다른 이름으로 저장"), [el("span", { textContent: t("파일 이름:") }), input], () => {
    const a = input.value.trim();
    if (!a) return false;
    doc.name = a.endsWith(".kson") ? a : `${a}.kson`;
    if (doc.remote) doc.remote = { ...doc.remote, name: doc.name };
    closeSim();
    $("saveBtn").click();
  });
};
$("playBtn").onclick = () => {
  $("menu").classList.add("hidden");
  if (player) stopPlay();
  else startPlay();
};

// ---------------------------------------------------------------- 채보 설정 (opened chart)
function openMeta() {
  stopPlay();
  $("menu").classList.add("hidden");
  const o = doc.obj;
  const m = o.meta ?? {};
  const bgm = o.audio?.bgm ?? {};
  $("mTitle").value = m.title ?? "";
  $("mArtist").value = m.artist ?? "";
  $("mAuthor").value = m.chart_author ?? "";
  $("mLevel").value = m.level ?? 1;
  for (const b of $("mDiff").querySelectorAll("button")) b.classList.toggle("on", Number(b.dataset.v) === (m.difficulty ?? 3));
  $("mDispBpm").value = m.disp_bpm ?? "";
  $("mJacket").value = m.jacket_filename ?? "";
  $("mJacketAuthor").value = m.jacket_author ?? "";
  $("mBgm").value = bgm.filename ?? "";
  $("mVol").value = Math.round((bgm.vol ?? 1) * 100);
  $("mOffset").value = bgm.offset ?? 0;
  $("mPrevStart").value = bgm.preview?.offset ?? 0;
  $("mPrevLen").value = bgm.preview?.duration ?? 15000;
  $("mTitleT").value = m.title_translit ?? "";
  $("mArtistT").value = m.artist_translit ?? "";
  $("mIcon").value = m.icon_filename ?? "";
  $("mInfo").value = m.information ?? "";
  $("mStdBpm").value = m.std_bpm ?? 0;
  $("mTotal").value = o.gauge?.total ?? 0;
  $("mPeak").value = o.audio?.audio_effect?.laser?.peaking_filter_delay ?? 40;
  show("meta");
}
$("metaBtn").onclick = openMeta;
for (const b of $("mDiff").querySelectorAll("button")) {
  b.onclick = () => {
    for (const x of $("mDiff").querySelectorAll("button")) x.classList.toggle("on", x === b);
  };
}
$("metaCancel").onclick = () => show("editor");
$("metaOk").onclick = () => {
  const int = (id) => Math.round(Number($(id).value.replace(",", ".")));
  const level = int("mLevel");
  if (!(level >= 1 && level <= 20)) return toast(t("레벨 (1-20)"));
  for (const id of ["mVol", "mOffset", "mPrevStart", "mPrevLen", "mTotal", "mPeak"]) if (!Number.isFinite(int(id))) return toast(t("확인"));
  const stdBpm = Number($("mStdBpm").value.replace(",", "."));
  if (!(stdBpm >= 0)) return toast(t("하이스피드 기준 BPM"));
  const str = (id) => JSON.stringify($(id).value.trim());
  // only fields that changed are written, so an untouched chart keeps every byte
  const o = doc.obj;
  const m = o.meta ?? {};
  const bgm = o.audio?.bgm ?? {};
  const want = [
    [["meta", "title"], str("mTitle"), m.title ?? "", $("mTitle").value.trim()],
    [["meta", "artist"], str("mArtist"), m.artist ?? "", $("mArtist").value.trim()],
    [["meta", "chart_author"], str("mAuthor"), m.chart_author ?? "", $("mAuthor").value.trim()],
    [["meta", "level"], String(level), m.level, level],
    [["meta", "difficulty"], $("mDiff").querySelector(".on").dataset.v, m.difficulty, Number($("mDiff").querySelector(".on").dataset.v)],
    [["meta", "disp_bpm"], str("mDispBpm"), m.disp_bpm ?? "", $("mDispBpm").value.trim()],
    [["meta", "jacket_filename"], str("mJacket"), m.jacket_filename ?? "", $("mJacket").value.trim()],
    [["meta", "jacket_author"], str("mJacketAuthor"), m.jacket_author ?? "", $("mJacketAuthor").value.trim()],
    [["audio", "bgm", "filename"], str("mBgm"), bgm.filename ?? "", $("mBgm").value.trim()],
    [["audio", "bgm", "vol"], floatText(int("mVol") / 100), Math.round((bgm.vol ?? 1) * 100), int("mVol")],
    [["audio", "bgm", "offset"], String(int("mOffset")), bgm.offset ?? 0, int("mOffset")],
    [["audio", "bgm", "preview", "offset"], String(int("mPrevStart")), bgm.preview?.offset ?? 0, int("mPrevStart")],
    [["audio", "bgm", "preview", "duration"], String(int("mPrevLen")), bgm.preview?.duration ?? 15000, int("mPrevLen")],
    [["meta", "title_translit"], str("mTitleT"), m.title_translit ?? "", $("mTitleT").value.trim()],
    [["meta", "artist_translit"], str("mArtistT"), m.artist_translit ?? "", $("mArtistT").value.trim()],
    [["meta", "icon_filename"], str("mIcon"), m.icon_filename ?? "", $("mIcon").value.trim()],
    [["meta", "information"], str("mInfo"), m.information ?? "", $("mInfo").value.trim()],
    [["meta", "std_bpm"], floatText(stdBpm), m.std_bpm ?? 0, stdBpm],
    [["gauge", "total"], String(int("mTotal")), o.gauge?.total ?? 0, int("mTotal")],
    [["audio", "audio_effect", "laser", "peaking_filter_delay"], String(int("mPeak")), o.audio?.audio_effect?.laser?.peaking_filter_delay ?? 40, int("mPeak")],
  ].filter(([, , before, after]) => before !== after);
  if (want.length) {
    doc.text = writePaths(doc.text, want.map(([path, text]) => [path, text]));
    const beat = doc.obj.beat;
    doc.obj = JSON.parse(doc.text.replace(/^\uFEFF/, ""));
    if (doc.beatDirty) doc.obj.beat = beat;
    persist();
  }
  show("editor");
};

// ---------------------------------------------------------------- 선택 (범위 선택 · 복사 · 잘라내기 · 붙여넣기 · 삭제 · 좌우 반전)
// Phone: tap = range start (and paste position), tap again lower/higher = range end, long press + drag = range.
// A range covers BT · FX notes starting in it and LASER sections starting in it.
let selection = null; // { a, b } pulses; kinds = Set from 종류별 모두 선택 (none = notes and LASER)
const selHas = (k) => !selection?.kinds || selection.kinds.has(k);
// Chart lines other than notes / LASER that 종류별 모두 선택 can take: key -> shape of its kson value
//   list: [[y, ...]] · names: {name: [[y, ...]]} · ys: {name: [y]} · params: {name: {param: [[y, v]]}}
const EXTRA_SHAPE = {
  rotation_deg: "list", tilt: "list", zoom_top: "list", zoom_bottom: "list", zoom_side: "list", center_split: "list",
  spin: "names", scroll_speed: "list", stop: "list", ae_laser: "ys", ae_laser_gain: "list", ae_laser_param: "params",
  ae_fx_param: "params", slam_type: "ys", slam_vol: "list", comment: "list",
  // per-note data that travels with its note (K-Shoot Editor copies / moves / deletes it with the note):
  // FX long effects and FX chip key sounds {name: [[L…], [R…]]}
  ae_fx: "lanes", fx_se: "lanes",
};
// kinds that belong to notes / LASER themselves, so they always go with them
const ATTACHED = { notes: ["ae_fx", "fx_se"], lasers: ["slam_type"] };
const BEAT_KEYS = { scroll_speed: true, stop: true };
function extraRoot(key, create) {
  if (BEAT_KEYS[key]) {
    const b = (doc.obj.beat ??= {});
    if (!b[key] && create) b[key] = [];
    return b[key] ?? null;
  }
  return camGet(key, create);
}
function extraDirty(key) {
  if (BEAT_KEYS[key]) doc.beatDirty = true;
  else markCam(key);
}
const itemY = (it) => (Array.isArray(it) ? it[0] : it);
const withY = (it, y) => (Array.isArray(it) ? [y, ...it.slice(1)] : y);
// every [sub, list] in a value: sub = names leading to the list
function extraLists(key, root) {
  if (!root) return [];
  const shape = EXTRA_SHAPE[key];
  if (shape === "list") return [[[], root]];
  if (shape === "names" || shape === "ys") return Object.entries(root).map(([n, l]) => [[n], l]);
  if (shape === "lanes") return Object.entries(root).flatMap(([n, lanes]) => [0, 1].map((i) => [[n, i], (lanes[i] ??= [])]));
  return Object.entries(root).flatMap(([n, ps]) => Object.entries(ps).map(([q, l]) => [[n, q], l]));
}
function extraTake(key, pred, remove) {
  const root = extraRoot(key, false);
  const out = [];
  for (const [sub, list] of extraLists(key, root)) {
    for (let i = list.length - 1; i >= 0; i--)
      if (pred(itemY(list[i]))) {
        out.push({ key, sub, item: JSON.parse(JSON.stringify(list[i])) });
        if (remove) list.splice(i, 1);
      }
  }
  if (remove && out.length) {
    // drop names / params left empty
    if (EXTRA_SHAPE[key] !== "list")
      for (const [n, v] of Object.entries(root)) {
        if (EXTRA_SHAPE[key] === "params") {
          for (const [q, l] of Object.entries(v)) if (!l.length) delete v[q];
          if (!Object.keys(v).length) delete root[n];
        } else if (EXTRA_SHAPE[key] === "lanes") {
          if (v.every((l) => !l?.length)) delete root[n];
        } else if (!v.length) delete root[n];
      }
    extraDirty(key);
  }
  return out;
}
function extraPut({ key, sub, item }, y) {
  let o = extraRoot(key, true);
  if (EXTRA_SHAPE[key] === "lanes") {
    const lanes = (o[sub[0]] ??= [[], []]);
    o = lanes[sub[1]] ??= [];
  } else for (let i = 0; i < sub.length; i++) o = o[sub[i]] ??= i === sub.length - 1 ? [] : {};
  const same = o.findIndex((it) => itemY(it) === y);
  if (same >= 0) o.splice(same, 1);
  o.push(withY(item, y));
  o.sort((a, b) => itemY(a) - itemY(b));
  extraDirty(key);
}
const selExtraKeys = () => {
  const keys = new Set(selection?.kinds ? [...selection.kinds].filter((k) => EXTRA_SHAPE[k]) : []);
  for (const [k, list] of Object.entries(ATTACHED)) if (selHas(k)) for (const a of list) keys.add(a);
  return [...keys];
};
// the range an extra kind is taken from: 직각음 go with their LASER sections, which may run past the range
// FX lane data (효과·효과음) for one FX note: move it to another lane / time, or drop it (to = null)
function fxAttachMove(lane, y, to) {
  for (const key of ATTACHED.notes) {
    const root = extraRoot(key, false);
    if (!root) continue;
    let hit = false;
    for (const lanes of Object.values(root)) {
      const list = lanes[lane];
      const i = list?.findIndex((it) => itemY(it) === y) ?? -1;
      if (i < 0) continue;
      const [item] = list.splice(i, 1);
      hit = true;
      if (to) {
        const dst = (lanes[to.lane] ??= []);
        dst.push(withY(item, to.y));
        dst.sort((a, b) => itemY(a) - itemY(b));
      }
    }
    if (hit) {
      for (const [n, lanes] of Object.entries(root)) if (lanes.every((l) => !l?.length)) delete root[n];
      extraDirty(key);
    }
  }
}
// in the selection, FX lane data follows a lane permutation (좌우 반전 / 랜덤 배치)
function fxAttachRemap(map) {
  for (const key of ATTACHED.notes) {
    const root = extraRoot(key, false);
    if (!root) continue;
    for (const lanes of Object.values(root)) {
      const keep = [0, 1].map((i) => (lanes[i] ?? []).filter((it) => !inSel(itemY(it))));
      const take = [0, 1].map((i) => (lanes[i] ?? []).filter((it) => inSel(itemY(it))));
      for (const i of [0, 1]) lanes[i] = [...keep[i], ...take[map.indexOf(i)]].sort((a, b) => itemY(a) - itemY(b));
    }
    extraDirty(key);
  }
}
// 직각음 sit on a 직각 point: drop the ones whose 직각 is gone, move the ones whose 직각 moved
function slamSoundsMove(from, to) {
  const root = extraRoot("slam_type", false);
  if (!root) return;
  for (const list of Object.values(root)) for (let i = 0; i < list.length; i++) if (itemY(list[i]) === from) list[i] = withY(list[i], to);
  extraDirty("slam_type");
}
function slamSoundsPrune() {
  const root = extraRoot("slam_type", false);
  if (!root) return;
  const slams = new Set();
  for (const sec of doc.lasers.flat()) {
    const pts = absPts(sec);
    for (let i = 1; i < pts.length; i++) if (pts[i].y === pts[i - 1].y) slams.add(pts[i].y);
  }
  let changed = false;
  for (const [n, list] of Object.entries(root)) {
    const kept = list.filter((it) => slams.has(itemY(it)));
    if (kept.length !== list.length) changed = true;
    if (kept.length) root[n] = kept;
    else delete root[n];
  }
  if (changed) extraDirty("slam_type");
}
function selPred(key) {
  if (key !== "slam_type") return inSel;
  const secs = doc.lasers.flat().filter((sec) => inSel(sec.y));
  return (y) => inSel(y) || secs.some((sec) => y >= sec.y && y <= sectionEnd(sec));
}
// { len, notes: {bt, fx}, lasers, extra } relative to 0. Kept on the device, so copying from one chart and
// pasting into another (in → ex) still works after the app was closed in between.
let clipboard = (() => {
  try {
    return JSON.parse(localStorage.getItem("kedit-clipboard") ?? "null");
  } catch {
    return null;
  }
})();
function keepClipboard() {
  try {
    localStorage.setItem("kedit-clipboard", JSON.stringify(clipboard));
  } catch {
    // too big for this device's storage: it still works until the app is closed
  }
}
// 선택 도구: tap a note or a LASER point = select just that (↑↓ one snap step, ←→ one lane / one knob step,
// 삭제); tap empty = clear; press-and-drag = select a time range.
let pick = null; // { type: "note", kind, lane, y } | { type: "knob", side, secY, idx }
function pickLive() {
  if (!pick) return null;
  if (pick.type === "note") {
    const arr = doc.notes[pick.kind][pick.lane];
    const n = arr.find((o) => o.y === pick.y);
    return n ? { ...pick, arr, n } : null;
  }
  const sec = doc.lasers[pick.side].find((o) => o.y === pick.secY);
  return sec && pick.idx < sec.pts.length ? { ...pick, sec } : null;
}
function tapSelect(x, y) {
  selection = null;
  const lh = laserAt(x, y) ?? laserBandAt(x, y);
  const nh = !lh && noteAt(x, y);
  if (lh) pick = { type: "knob", side: lh.side, secY: lh.sec.y, idx: lh.idx };
  else if (nh) pick = { type: "note", kind: nh.kind, lane: nh.lane, y: doc.notes[nh.kind][nh.lane][nh.index].y };
  else pick = null;
  refreshKbar();
  draw();
}
// a tap on the LASER band itself (not only its points): the nearest point of that segment
function laserBandAt(x, y) {
  const { laneW } = lanesBox();
  let best = null;
  doc.lasers.forEach((arr, side) => {
    for (const sec of arr) {
      const pts = absPts(sec);
      for (let i = 0; i + 1 < pts.length; i++) {
        const ya = pulseToY(pts[i].y);
        const yb = pulseToY(pts[i + 1].y);
        if (y > ya + 6 || y < yb - 6) continue;
        const t = ya === yb ? 0 : (ya - y) / (ya - yb);
        const xm = kx(pts[i].v, sec.w) + (kx(pts[i + 1].v, sec.w) - kx(pts[i].v, sec.w)) * Math.min(1, Math.max(0, t));
        const d = Math.abs(xm - x);
        if (d < laneW * 0.6 && (!best || d < best.d)) best = { d, side, sec, idx: t < 0.5 ? i : i + 1 };
      }
    }
  });
  return best;
}
function movePick(dy, dx) {
  const live = pickLive();
  if (!live) return;
  const before = snapshot();
  const measures = measureStarts(doc.obj, chartEnd());
  const stepY = (y) => (dy ? snap(measures, y + (MEASURE / view.grid) * dy, view.grid) : y);
  if (live.type === "note") {
    const { n } = live;
    let lane = live.lane + dx;
    const max = live.kind === "bt" ? 3 : 1;
    if (lane < 0 || lane > max) return;
    const ny = stepY(n.y);
    if (ny < 0) return;
    live.arr.splice(live.arr.indexOf(n), 1);
    const target = doc.notes[live.kind][lane];
    if (!canPlace(target, ny, n.l)) {
      live.arr.push(n);
      live.arr.sort((a, b) => a.y - b.y);
      return toast(t("겹칩니다"));
    }
    target.push({ y: ny, l: n.l });
    target.sort((a, b) => a.y - b.y);
    if (live.kind === "fx") fxAttachMove(live.lane, n.y, { lane, y: ny });
    pick = { ...pick, lane, y: ny };
  } else {
    const { sec, idx } = live;
    const pts = absPts(sec);
    const p = pts[idx];
    if (dy) {
      const ny = stepY(p.y);
      const lo = idx > 0 ? pts[idx - 1].y : -Infinity;
      const hi = idx + 1 < pts.length ? pts[idx + 1].y : Infinity;
      // stays between its neighbours (a 직각 pair moves together)
      const pair = (idx > 0 && pts[idx - 1].y === p.y ? [idx - 1] : []).concat(idx + 1 < pts.length && pts[idx + 1].y === p.y ? [idx + 1] : []);
      const idxs = [idx, ...pair];
      const lo2 = Math.max(...idxs.map((i) => (i > 0 && !idxs.includes(i - 1) ? pts[i - 1].y : -Infinity)));
      const hi2 = Math.min(...idxs.map((i) => (i + 1 < pts.length && !idxs.includes(i + 1) ? pts[i + 1].y : Infinity)));
      if (ny <= lo2 || ny >= hi2 || ny < 0) return;
      if (pair.length) slamSoundsMove(p.y, ny);
      for (const i of idxs) pts[i].y = ny;
      void lo;
      void hi;
    }
    if (dx) {
      const w = sec.w === 2 ? 2 : 1;
      const grid = view.kgrid === "q25" ? Q25[w] : Array.from({ length: view.kgrid }, (_, i) => i / (view.kgrid - 1));
      const cur = grid.reduce((m, c, i) => (Math.abs(c - p.v) < Math.abs(grid[m] - p.v) ? i : m), 0);
      const ni = cur + dx;
      if (ni < 0 || ni >= grid.length) return;
      p.v = Math.round(grid[ni] * 1000) / 1000;
    }
    setAbs(sec, pts);
    const other = doc.lasers[live.side].find((o) => o !== sec && !(sectionEnd(o) < sec.y || o.y > sectionEnd(sec)));
    if (other) {
      restore(before);
      return toast(t("겹칩니다"));
    }
    pick = { ...pick, secY: sec.y };
  }
  commit(before);
  refreshKbar();
}
function deletePick() {
  const live = pickLive();
  if (!live) return;
  if (live.type === "knob") {
    eraseLaserPoint({ side: live.side, sec: live.sec, idx: live.idx });
  } else {
    const before = snapshot();
    live.arr.splice(live.arr.indexOf(live.n), 1);
    if (live.kind === "fx") fxAttachMove(live.lane, live.n.y, null);
    commit(before);
  }
  pick = null;
  refreshKbar();
}
const inSel = (y) => y >= selection.a && y < selection.b;
function copySel() {
  const rel = (n) => ({ y: n.y - selection.a, l: n.l });
  const nt = selHas("notes");
  const ls = selHas("lasers");
  clipboard = {
    len: selection.b - selection.a,
    notes: {
      bt: doc.notes.bt.map((lane) => (nt ? lane.filter((n) => inSel(n.y)).map(rel) : [])),
      fx: doc.notes.fx.map((lane) => (nt ? lane.filter((n) => inSel(n.y)).map(rel) : [])),
    },
    lasers: doc.lasers.map((side) =>
      ls ? side.filter((sec) => inSel(sec.y)).map((sec) => ({ y: sec.y - selection.a, w: sec.w, pts: JSON.parse(JSON.stringify(sec.pts)) })) : [],
    ),
    extra: selExtraKeys().flatMap((k) => extraTake(k, selPred(k), false).map((e) => ({ ...e, y: itemY(e.item) - selection.a }))),
  };
}
function deleteSel() {
  if (selHas("notes")) for (const kind of ["bt", "fx"]) doc.notes[kind] = doc.notes[kind].map((lane) => lane.filter((n) => !inSel(n.y)));
  if (selHas("lasers")) doc.lasers = doc.lasers.map((side) => side.filter((sec) => !inSel(sec.y)));
  for (const k of selExtraKeys()) extraTake(k, selPred(k), true);
  active = null;
}
function pasteAt(at) {
  let skipped = 0;
  clipboard.notes.bt.forEach((lane, i) => {
    for (const n of lane) {
      if (canPlace(doc.notes.bt[i], at + n.y, n.l)) doc.notes.bt[i].push({ y: at + n.y, l: n.l });
      else skipped++;
    }
    doc.notes.bt[i].sort((a, b) => a.y - b.y);
  });
  clipboard.notes.fx.forEach((lane, i) => {
    for (const n of lane) {
      if (canPlace(doc.notes.fx[i], at + n.y, n.l)) doc.notes.fx[i].push({ y: at + n.y, l: n.l });
      else skipped++;
    }
    doc.notes.fx[i].sort((a, b) => a.y - b.y);
  });
  clipboard.lasers.forEach((side, k) => {
    for (const c of side) {
      const sec = { y: at + c.y, w: c.w, pts: JSON.parse(JSON.stringify(c.pts)), src: null, dirty: true };
      const end = sectionEnd(sec);
      if (doc.lasers[k].some((o) => o.y <= end && sectionEnd(o) >= sec.y)) skipped++;
      else doc.lasers[k].push(sec);
    }
    doc.lasers[k].sort((a, b) => a.y - b.y);
  });
  for (const e of clipboard.extra ?? []) extraPut(e, at + e.y);
  if (skipped) toast(t("겹칩니다"));
}
$("sCopy").onclick = () => {
  copySel();
  keepClipboard();
  refreshKbar();
};
$("sCut").onclick = () => {
  const before = snapshot();
  copySel();
  keepClipboard();
  deleteSel();
  commit(before);
  refreshKbar();
};
$("sDel").onclick = () => {
  if (pickLive()) return deletePick();
  const before = snapshot();
  deleteSel();
  commit(before);
};
$("sPaste").onclick = () => {
  if (!clipboard || !selection) return;
  const before = snapshot();
  pasteAt(selection.a);
  selection = { ...selection, a: selection.a, b: selection.a + clipboard.len };
  commit(before);
  refreshKbar();
};
// ---------------------------------------------------------------- 종류별 모두 선택 (KSE SelectAllDialog groups and names)
const SEL_TYPES = [
  [t("노트/LASER"), [["notes", t("BT/FX 노트")], ["lasers", "LASER"]]],
  [t("그래프/카메라"), [["scroll_speed", t("채보 속도")], ["stop", t("화면 정지")], ["tilt", t("기울기 이펙트")], ["zoom_top", t("레인 확대(상단)")], ["zoom_bottom", t("레인 확대(하단)")], ["zoom_side", t("레인 좌우 이동")], ["center_split", t("레인 중앙 분리")], ["rotation_deg", t("회전 각도")]]],
  [t("회전 이펙트"), [["spin", t("회전 이펙트 (회전/반회전/용수철 이펙트)")]]],
  [t("오디오 이펙트"), [["ae_laser", t("LASER 오디오 이펙트 종류")], ["ae_laser_gain", t("LASER 오디오 이펙트 강도")], ["ae_fx_param", t("FX 오디오 이펙트 파라미터 변경")], ["ae_laser_param", t("LASER 오디오 이펙트 파라미터 변경")]]],
  [t("직각 LASER"), [["slam_vol", t("직각음 볼륨")], ["slam_type", t("직각음 종류")]]],
  [t("기타"), [["comment", t("주석")]]],
];
let selTypeChecked = new Set(["notes", "lasers"]);
function renderSelType() {
  const box = $("stList");
  box.replaceChildren();
  for (const [group, items] of SEL_TYPES) {
    // group row: checked when all of its items are (KSE's group check box)
    const head = document.createElement("label");
    head.className = "lyrow st sthead";
    const all = items.every(([k]) => selTypeChecked.has(k));
    const gcb = Object.assign(document.createElement("input"), { type: "checkbox", checked: all });
    gcb.indeterminate = !all && items.some(([k]) => selTypeChecked.has(k));
    gcb.onchange = () => {
      for (const [k] of items) gcb.checked ? selTypeChecked.add(k) : selTypeChecked.delete(k);
      renderSelType();
    };
    head.append(gcb, Object.assign(document.createElement("span"), { textContent: group }));
    box.append(head);
    for (const [key, name] of items) {
      const row = document.createElement("label");
      row.className = "lyrow st stitem";
      const cb = Object.assign(document.createElement("input"), { type: "checkbox", checked: selTypeChecked.has(key) });
      cb.onchange = () => {
        cb.checked ? selTypeChecked.add(key) : selTypeChecked.delete(key);
        renderSelType();
      };
      row.append(cb, Object.assign(document.createElement("span"), { textContent: name }));
      box.append(row);
    }
  }
}
$("selTypeBtn").onclick = () => {
  $("menu").classList.add("hidden");
  renderSelType();
  $("selType").classList.remove("hidden");
};
$("stAll").onclick = () => {
  selTypeChecked = new Set(SEL_TYPES.flatMap(([, items]) => items.map(([k]) => k)));
  renderSelType();
};
$("stNone").onclick = () => {
  selTypeChecked.clear();
  renderSelType();
};
$("stCancel").onclick = () => $("selType").classList.add("hidden");
$("stOk").onclick = () => {
  $("selType").classList.add("hidden");
  if (!selTypeChecked.size) return;
  document.querySelector('.tool[data-tool="select"]').click();
  selection = { a: 0, b: chartEnd(), kinds: new Set(selTypeChecked) };
  refreshKbar();
  draw();
};

$("sMirror").onclick = () => {
  const before = snapshot();
  const take = (lane) => lane.filter((n) => inSel(n.y));
  const keep = (lane) => lane.filter((n) => !inSel(n.y));
  const bt = doc.notes.bt.map(take);
  const fx = doc.notes.fx.map(take);
  if (selHas("notes")) {
    doc.notes.bt = doc.notes.bt.map((lane, i) => [...keep(lane), ...bt[3 - i]].sort((a, b) => a.y - b.y));
    doc.notes.fx = doc.notes.fx.map((lane, i) => [...keep(lane), ...fx[1 - i]].sort((a, b) => a.y - b.y));
    fxAttachRemap([1, 0]);
  }
  const ls = doc.lasers.map((side) => side.filter((sec) => selHas("lasers") && inSel(sec.y)));
  if (selHas("lasers")) doc.lasers = doc.lasers.map((side, k) =>
    [
      ...side.filter((sec) => !inSel(sec.y)),
      ...ls[1 - k].map((sec) => {
        sec.pts = sec.pts.map((p) => ({ ...p, v: Math.round((1 - p.v) * 1e6) / 1e6 }));
        sec.dirty = true;
        return sec;
      }),
    ].sort((a, b) => a.y - b.y),
  );
  active = null;
  commit(before);
};
// ↑/↓: move the selected range by one grid step (선택 노트를 이동); blocked if anything would collide
function moveSel(dir) {
  const step = (MEASURE / view.grid) * dir;
  if (selection.a + step < 0) return;
  const before = snapshot();
  const keepClip = clipboard;
  copySel();
  const moved = clipboard;
  deleteSel();
  const notesFit = ["bt", "fx"].every((kind) =>
    moved.notes[kind].every((lane, i) => lane.every((n) => canPlace(doc.notes[kind][i], selection.a + step + n.y, n.l))),
  );
  const lasersFit = moved.lasers.every((side, k) =>
    side.every((c) => {
      const y = selection.a + step + c.y;
      const end = y + (c.pts.at(-1)?.ry ?? 0);
      return !doc.lasers[k].some((o) => o.y <= end && sectionEnd(o) >= y);
    }),
  );
  // the moved range must not swallow notes that were not selected (the range is the selection)
  const a2 = selection.a + step;
  const b2 = selection.b + step;
  const inNew = (y) => y >= a2 && y < b2;
  const pure =
    (!selHas("notes") || ["bt", "fx"].every((kind) => doc.notes[kind].every((lane) => !lane.some((n) => inNew(n.y))))) &&
    (!selHas("lasers") || doc.lasers.every((side) => !side.some((sec) => inNew(sec.y))));
  if (!notesFit || !lasersFit || !pure) {
    restore(before);
    clipboard = keepClip;
    return toast(t("겹칩니다"));
  }
  pasteAt(selection.a + step);
  selection = { ...selection, a: selection.a + step, b: selection.b + step };
  clipboard = keepClip;
  commit(before);
  refreshKbar();
}
// 선택 노트 랜덤 배치: shuffle the 4 BT lanes (and the 2 FX lanes) inside the range
$("sRandom").onclick = () => {
  const before = snapshot();
  const shuffle = (n) => {
    const a = [...Array(n).keys()];
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  for (const [kind, n] of [["bt", 4], ["fx", 2]]) {
    const perm = shuffle(n);
    const taken = doc.notes[kind].map((lane) => lane.filter((x) => inSel(x.y)));
    doc.notes[kind] = doc.notes[kind].map((lane, i) =>
      [...lane.filter((x) => !inSel(x.y)), ...taken[perm[i]]].sort((a, b) => a.y - b.y),
    );
    if (kind === "fx") {
      const map = [];
      perm.forEach((src, dst) => (map[src] = dst));
      fxAttachRemap(map);
    }
  }
  commit(before);
};
// 공백 삽입 / 선택 범위 삭제: insert empty time at the range start (as long as the range) or remove the
// range and pull everything after it back. Whole measures only, so 박자 changes stay on their measures.
function measureAlign() {
  const ms = measureStarts(doc.obj, Math.max(chartEnd(), selection.b + MEASURE));
  const ia = ms.findIndex((m) => m.pulse === selection.a);
  const ib = ms.findIndex((m) => m.pulse === selection.b);
  return ia >= 0 && ib > ia ? { ia, count: ib - ia } : null;
}
function shiftAll(at, delta, measuresDelta, fromMeasure) {
  const sh = (y) => (y >= at ? y + delta : y);
  for (const kind of ["bt", "fx"])
    doc.notes[kind] = doc.notes[kind].map((lane) =>
      lane.map((n) => (n.y < at && n.y + n.l > at ? { y: n.y, l: Math.max(0, n.l + delta) } : { y: sh(n.y), l: n.l })),
    );
  for (const side of doc.lasers)
    for (const sec of side) {
      const pts = absPts(sec).map((p) => ({ ...p, y: sh(p.y) }));
      setAbs(sec, pts);
    }
  const b = beatOf();
  b.bpm = b.bpm.map(([y, v]) => [y === 0 ? 0 : sh(y), v]);
  b.time_sig = b.time_sig.map(([i, sig]) => [i >= fromMeasure && i !== 0 ? i + measuresDelta : i, sig]);
  if (Array.isArray(b.stop)) b.stop = b.stop.map(([y, l]) => [sh(y), l]);
  if (Array.isArray(b.scroll_speed)) b.scroll_speed = b.scroll_speed.map(([y, ...r]) => [y === 0 ? 0 : sh(y), ...r]);
  doc.beatDirty = true;
  const shItem = (e) => (Array.isArray(e) ? [sh(e[0]), ...e.slice(1)] : sh(e));
  for (const key of Object.keys(CAM_PATH)) {
    const v = getObjPath(doc.obj, CAM_PATH[key]);
    if (v == null) continue;
    if (Array.isArray(v)) setObjPath(doc.obj, CAM_PATH[key], v.map(shItem));
    else
      for (const k of Object.keys(v))
        if (key.endsWith("_def")) continue;
        else if (key.endsWith("_param")) for (const pk of Object.keys(v[k])) v[k][pk] = v[k][pk].map(shItem);
        else v[k] = key === "fx_se" || key === "ae_fx" ? v[k].map((lane) => (lane ?? []).map(shItem)) : v[k].map(shItem);
    markCam(key);
  }
}
$("sBlank").onclick = () => {
  const al = measureAlign();
  if (!al) return toast(t("마디 단위로 선택"));
  const before = snapshot();
  shiftAll(selection.a, selection.b - selection.a, al.count, al.ia);
  active = null;
  commit(before);
};
$("sCutTime").onclick = () => {
  const al = measureAlign();
  if (!al) return toast(t("마디 단위로 선택"));
  if (doc.obj.beat?.time_sig?.some(([i]) => i > al.ia && i < al.ia + al.count)) return toast(t("박자 변경이 있는 범위"));
  const before = snapshot();
  deleteSel();
  const b = beatOf();
  b.bpm = b.bpm.filter(([y]) => y === 0 || !inSel(y));
  shiftAll(selection.b, selection.a - selection.b, -al.count, al.ia + al.count);
  selection = { a: selection.a, b: selection.a };
  active = null;
  commit(before);
  refreshKbar();
};
$("sUp").onclick = () => (pickLive() ? movePick(1, 0) : moveSel(1));
$("sDown").onclick = () => (pickLive() ? movePick(-1, 0) : moveSel(-1));
$("sLeft").onclick = () => movePick(0, -1);
$("sRight").onclick = () => movePick(0, 1);
function paintSelection(left, right) {
  const live = pickLive();
  if (live) {
    // the picked note / LASER point gets a selection frame
    const { laneW } = lanesBox();
    ctx.strokeStyle = "#4fb3ff";
    ctx.lineWidth = 2;
    if (live.type === "note") {
      const w = live.kind === "fx" ? laneW * 2 : laneW;
      const x = left + live.lane * w;
      const y0 = pulseToY(live.n.y);
      const y1 = pulseToY(live.n.y + live.n.l);
      ctx.strokeRect(x + 1, Math.min(y1, y0 - laneW * 0.5) - 2, w - 2, Math.max(y0 - y1, laneW * 0.5) + 4);
    } else {
      const p = absPts(live.sec)[live.idx];
      ctx.beginPath();
      ctx.arc(kx(p.v, live.sec.w), pulseToY(p.y), laneW * 0.5, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.lineWidth = 1;
  }
  if (!selection) return;
  const y0 = pulseToY(selection.a);
  const y1 = pulseToY(selection.b);
  ctx.fillStyle = "rgba(79,179,255,0.18)";
  if (selection.b > selection.a) ctx.fillRect(left, y1, right - left, y0 - y1);
  ctx.fillStyle = "#4fb3ff";
  ctx.fillRect(left - 8, Math.round(y0) - 1, right - left + 16, 2);
  if (selection.b > selection.a) ctx.fillRect(left - 8, Math.round(y1) - 1, right - left + 16, 2);
}

// ---------------------------------------------------------------- 화면 정지 · 채보 속도 (≡ 메뉴)
// 화면 정지: long press + drag = insert with that length, tap on one = delete.
// 채보 속도: tap = insert / edit the value (empty answer deletes).
function selectMenuTool(tool) {
  view.tool = tool;
  finishActive();
  for (const x of document.querySelectorAll(".tool[data-tool]")) x.classList.remove("on");
  $("menu").classList.add("hidden");
  refreshKbar();
  draw();
}
$("stopTool").onclick = () => selectMenuTool("stop");
$("speedTool").onclick = () => selectMenuTool("speed");
$("tbarEnd").onclick = () => document.querySelector('.tool[data-tool="bt"]').click();
function tapStop(y) {
  const b = beatOf();
  const p = yToPulse(y);
  const tol = 14 / view.zoom;
  const i = (b.stop ?? []).findIndex(([sy, l]) => p >= sy - tol && p <= sy + l + tol);
  if (i < 0) return toast(t("길게 눌러 끌기"));
  const before = snapshot();
  b.stop.splice(i, 1);
  doc.beatDirty = true;
  commit(before);
}
function tapSpeed(y) {
  const list = doc.obj.beat?.scroll_speed ?? [];
  const py = snap(measureStarts(doc.obj, chartEnd()), yToPulse(y), view.grid);
  const tol = 14 / view.zoom;
  const hit = list.findIndex(([sy]) => Math.abs(sy - yToPulse(y)) < tol);
  openCamDlg("scroll_speed", py, hit);
}
function paintStopsAndSpeed(left, right) {
  const b = doc.obj.beat ?? {};
  const on = view.tool === "stop";
  const stops = [...(b.stop ?? [])];
  if (gesture?.mode === "stopdrag") stops.push([gesture.stop.y, gesture.stop.l]);
  for (const [y, l] of shown("stop") ? stops : []) {
    const y0 = pulseToY(y);
    const y1 = pulseToY(y + l);
    if (y0 < -30 || y1 > H + 30) continue;
    if (gesture?.mode === "stopdrag" && y === gesture.stop.y) {
      ctx.fillStyle = "rgba(255,60,60,0.35)";
      ctx.fillRect(left, y1, right - left, Math.max(2, y0 - y1));
    }
  }
}

// ---------------------------------------------------------------- 카메라 (≡ 메뉴): 회전 각도 · 기울기 이펙트 · 레인 확대 · 좌우 이동 · 중앙 분리 · 회전 이펙트
// Tap = insert / edit the value at that point (empty answer deletes). 회전 이펙트: "spin -1 720" (종류 방향 길이).
function getObjPath(obj, path) {
  let o = obj;
  for (const k of path) {
    if (o == null) return undefined;
    o = o[k];
  }
  return o;
}
function setObjPath(obj, path, v) {
  let o = obj;
  for (const k of path.slice(0, -1)) o = o[k] ??= {};
  if (v === undefined) delete o[path.at(-1)];
  else o[path.at(-1)] = v;
}
function camSnap() {
  return { keys: doc.camDirty, vals: Object.fromEntries(doc.camDirty.map((k) => [k, getObjPath(doc.obj, CAM_PATH[k])])) };
}
const CAM_PATH = {
  comment: ["editor", "comment"],
  slam_type: ["audio", "key_sound", "laser", "slam_event"],
  fx_se: ["audio", "key_sound", "fx", "chip_event"],
  ae_fx: ["audio", "audio_effect", "fx", "long_event"],
  ae_laser: ["audio", "audio_effect", "laser", "pulse_event"],
  ae_fx_param: ["audio", "audio_effect", "fx", "param_change"],
  ae_laser_param: ["audio", "audio_effect", "laser", "param_change"],
  ae_laser_gain: ["audio", "audio_effect", "laser", "legacy", "filter_gain"],
  ae_fx_def: ["audio", "audio_effect", "fx", "def"],
  ae_laser_def: ["audio", "audio_effect", "laser", "def"],
  slam_vol: ["audio", "key_sound", "laser", "vol"],
  rotation_deg: ["camera", "cam", "body", "rotation_deg"],
  zoom_top: ["camera", "cam", "body", "zoom_top"],
  zoom_bottom: ["camera", "cam", "body", "zoom_bottom"],
  zoom_side: ["camera", "cam", "body", "zoom_side"],
  center_split: ["camera", "cam", "body", "center_split"],
  tilt: ["camera", "tilt"],
  spin: ["camera", "cam", "pattern", "laser", "slam_event"],
};
function camGet(key, create) {
  let o = doc.obj;
  const path = CAM_PATH[key];
  for (let i = 0; i < path.length; i++) {
    const last = i === path.length - 1;
    if (o[path[i]] === undefined) {
      if (!create) return null;
      o[path[i]] = last ? (key === "spin" || key === "slam_type" || key === "fx_se" || key === "ae_fx" || key === "ae_laser" || key === "ae_fx_param" || key === "ae_laser_param" ? {} : []) : {};
    }
    o = o[path[i]];
  }
  return o;
}
function camText(key) {
  const v = camGet(key, true);
  if (key === "spin" || key === "comment" || key === "slam_type" || key === "fx_se" || (key.startsWith("ae_") && key !== "ae_laser_gain")) return JSON.stringify(v);
  const num = (x) => (typeof x === "number" ? floatText(x) : Array.isArray(x) ? `[${x.map(num).join(",")}]` : JSON.stringify(x));
  return `[${v.map(([y, ...rest]) => `[${y}${rest.map((r) => `,${num(r)}`).join("")}]`).join(",")}]`;
}
function markCam(key) {
  if (!doc.camDirty.includes(key)) doc.camDirty.push(key);
}
function camValue(item, key) {
  const v = item[1];
  if (key === "tilt" && Array.isArray(v) && Array.isArray(v[1])) return v[0]; // [v, curve]
  return Array.isArray(v) ? v[1] : v; // a slam [v, vf] shows its end value
}
$("camTool").onclick = () => selectMenuTool("camera");
$("commentTool").onclick = () => selectMenuTool("comment");
$("slamTool").onclick = () => selectMenuTool("slam");
$("fxSeTool").onclick = () => selectMenuTool("fxse");
$("aeTool").onclick = () => selectMenuTool("ae");
$("aeParam").onchange = () => draw();
// ---------------------------------------------------------------- 오디오 이펙트 정의 (K-Shoot Editor dialog)
// Params per type, with KSE's unit label and the default shown for presets (read from KSE's dialog).
const AE_TYPES = {
  retrigger: [["update_period", "length", "1/2"], ["wave_length", "length", "0"], ["rate", "rate", "70%"], ["update_trigger", "switch", "off"], ["mix", "rate", "0%>100%"]],
  gate: [["wave_length", "length", "0"], ["rate", "rate", "50%"], ["mix", "rate", "0%>90%"]],
  flanger: [["period", "length", "2"], ["delay", "sample", "30samples"], ["depth", "sample", "45samples"], ["feedback", "rate", "60%"], ["stereo_width", "rate", "0%"], ["vol", "rate", "75%"], ["mix", "rate", "0%>80%"]],
  pitch_shift: [["pitch", "pitch", "0>12"], ["chunk_size", "sample", "700samples"], ["overlap", "rate", "40%"], ["mix", "rate", "0%>100%"]],
  bitcrusher: [["reduction", "sample", "0samples-30samples"], ["mix", "rate", "0%>100%"]],
  phaser: [["period", "length", "1/2"], ["stage", "int", "6"], ["freq_1", "freq", "1500Hz"], ["freq_2", "freq", "20000Hz"], ["q", "float", "0.707"], ["feedback", "rate", "35%"], ["stereo_width", "rate", "75%"], ["hi_cut_gain", "dB", "-8dB"], ["mix", "rate", "0%>50%"]],
  wobble: [["wave_length", "length", "0"], ["freq_1", "freq", "500Hz"], ["freq_2", "freq", "20000Hz"], ["q", "float", "1.414"], ["mix", "rate", "0%>80%"]],
  tapestop: [["speed", "rate", "50%"], ["trigger", "switch", "off>on"], ["mix", "rate", "0%>100%"]],
  echo: [["update_period", "length", "0"], ["wave_length", "length", "0"], ["update_trigger", "switch", "off>on"], ["feedback_level", "rate", "60%"], ["mix", "rate", "0%>100%"]],
  sidechain: [["period", "length", "1/4"], ["hold_time", "length", "50ms"], ["attack_time", "length", "10ms"], ["release_time", "length", "1/8"], ["ratio", "float", "1>5"]],
  switch_audio: [["filename", "filename", ""]],
  peaking_filter: [["v", "rate", "0%-100%"], ["freq", "freq", "50Hz"], ["freq_max", "freq", "9000Hz"], ["bandwidth", "float", "0.5"], ["gain", "rate", "50%"], ["mix", "rate", "0%>100%"]],
  high_pass_filter: [["v", "rate", "0%-100%"], ["freq", "freq", "100Hz"], ["freq_max", "freq", "2200Hz"], ["q", "float", "1.414"], ["mix", "rate", "0%>100%"]],
  low_pass_filter: [["v", "rate", "0%-100%"], ["freq", "freq", "15000Hz"], ["freq_max", "freq", "800Hz"], ["q", "float", "1.414"], ["mix", "rate", "0%>100%"]],
};
const AE_PRESET_LIST = {
  fx: [["Retrigger", "retrigger"], ["Gate", "gate"], ["Flanger", "flanger"], ["PitchShift", "pitch_shift"], ["BitCrusher", "bitcrusher"], ["Phaser", "phaser"], ["Wobble", "wobble"], ["TapeStop", "tapestop"], ["Echo", "echo"], ["SideChain", "sidechain"]],
  laser: [["Peaking Filter", "peaking_filter"], ["High Pass Filter", "high_pass_filter"], ["Low Pass Filter", "low_pass_filter"], ["BitCrusher", "bitcrusher"]],
};
// ksh text form used by KSE's 텍스트로 편집 (#define_fx / #define_filter)
const KSH_TYPE = { retrigger: "Retrigger", gate: "Gate", flanger: "Flanger", pitch_shift: "PitchShift", bitcrusher: "BitCrusher", phaser: "Phaser", wobble: "Wobble", tapestop: "TapeStop", echo: "Echo", sidechain: "SideChain", switch_audio: "SwitchAudio", high_pass_filter: "HighPassFilter", low_pass_filter: "LowPassFilter", peaking_filter: "PeakingFilter" };
const KSH_PARAM = { attack_time: "attackTime", chunk_size: "chunkSize", feedback_level: "feedbackLevel", filename: "fileName", freq_max: "freqMax", hi_cut_gain: "hiCutGain", freq_2: "hiFreq", hold_time: "holdTime", freq_1: "loFreq", overlap: "overWrap", release_time: "releaseTime", stereo_width: "stereoWidth", update_trigger: "updateTrigger", wave_length: "waveLength", update_period: "updatePeriod", q: "Q" };
// kson keeps params in name order (as K-Shoot Editor saves them)
const sortedV = (v) => Object.fromEntries(Object.entries(v).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
const unmap = (m) => Object.fromEntries(Object.entries(m).map(([k, v]) => [v, k]));
const KSH_TYPE_R = unmap(KSH_TYPE);
const KSH_PARAM_R = unmap(KSH_PARAM);

const ad = { kind: "fx", sel: 0, draft: null };
const adKey = () => (ad.kind === "fx" ? "ae_fx_def" : "ae_laser_def");
function adDefs(create) {
  let arr = camGet(adKey(), create);
  if (arr && !Array.isArray(arr)) {
    arr = Object.entries(arr);
    if (create) setObjPath(doc.obj, CAM_PATH[adKey()], arr);
  }
  return arr ?? [];
}
function adItems() {
  return [...AE_PRESET_LIST[ad.kind].map(([label, type]) => ({ preset: true, label: t("{0} (프리셋)", label), name: type, type, v: {} })),
    ...adDefs(false).map(([name, d]) => ({ preset: false, label: name, name, type: d?.type ?? "retrigger", v: { ...(d?.v ?? {}) } }))];
}
function adTypeOptions(sel) {
  sel.replaceChildren(...Object.keys(AE_TYPES).map((t) => Object.assign(document.createElement("option"), { value: t, textContent: t })));
}
function adRender() {
  $("adTabFx").classList.toggle("on", ad.kind === "fx");
  $("adTabLaser").classList.toggle("on", ad.kind === "laser");
  const items = adItems();
  ad.sel = Math.min(ad.sel, items.length - 1);
  $("adList").replaceChildren(
    ...items.map((it, i) => {
      const d = document.createElement("div");
      d.textContent = it.label;
      if (i === ad.sel) d.className = "sel";
      d.onclick = () => adSelect(i);
      return d;
    }),
  );
  const it = items[ad.sel];
  if (!ad.draft) ad.draft = JSON.parse(JSON.stringify(it));
  const dr = ad.draft;
  $("adName").value = dr.name;
  $("adName").disabled = it.preset;
  adTypeOptions($("adType"));
  $("adType").value = dr.type;
  $("adType").disabled = it.preset;
  $("adDel").disabled = it.preset;
  const box = $("adParams");
  box.replaceChildren();
  for (const [p, unit, def] of AE_TYPES[dr.type] ?? []) {
    const cb = Object.assign(document.createElement("input"), { type: "checkbox", checked: p in dr.v, disabled: it.preset });
    const lb = Object.assign(document.createElement("span"), { textContent: `${p} (${unit})` });
    const tx = Object.assign(document.createElement("input"), { value: dr.v[p] ?? def, disabled: it.preset || !(p in dr.v) });
    cb.onchange = () => {
      if (cb.checked) dr.v[p] = tx.value;
      else delete dr.v[p];
      tx.disabled = !cb.checked;
      adDirtyUi();
    };
    tx.oninput = () => {
      dr.v[p] = tx.value;
      adDirtyUi();
    };
    box.append(cb, lb, tx);
  }
  adDirtyUi();
}
function adDirty() {
  const it = adItems()[ad.sel];
  return !it.preset && JSON.stringify({ n: it.name, t: it.type, v: it.v }) !== JSON.stringify({ n: ad.draft.name, t: ad.draft.type, v: ad.draft.v });
}
function adDirtyUi() {
  const d = adDirty();
  $("adRevert").disabled = !d;
  $("adApply").disabled = !d;
}
function adAsk() {
  // before leaving an edited effect: KSE "적용되지 않은 변경이 있습니다. 적용하시겠습니까?"
  if (!adDirty()) return true;
  if (confirm(t("적용되지 않은 변경이 있습니다. 적용하시겠습니까?"))) return adApply();
  return true;
}
function adSelect(i) {
  if (!adAsk()) return;
  ad.sel = i;
  ad.draft = null;
  adRender();
}
function adNameError(name, except) {
  if (!name) return t("이름을 입력해 주세요.");
  if (AE_PRESETS.includes(name)) return t('"{0}"은 프리셋 이펙트에 예약된 이름입니다.', name);
  if (adDefs(false).some(([n]) => n === name && n !== except)) return t('"{0}"이라는 이름은 이미 존재합니다.', name);
  return "";
}
function adApply() {
  const it = adItems()[ad.sel];
  const dr = ad.draft;
  const name = dr.name.trim();
  const err = adNameError(name, it.name);
  if (err) {
    alert(err);
    return false;
  }
  const before = snapshot();
  const arr = adDefs(true);
  const i = arr.findIndex(([n]) => n === it.name);
  const v = Object.fromEntries(Object.entries(dr.v).filter(([p]) => (AE_TYPES[dr.type] ?? []).some(([q]) => q === p)));
  arr[i] = [name, Object.keys(v).length ? { type: dr.type, v: sortedV(v) } : { type: dr.type }];
  if (name !== it.name) adRenameUses(it.name, name);
  markCam(adKey());
  commit(before);
  ad.draft = null;
  adRender();
  return true;
}
// a renamed effect keeps the notes / points that use it
function adRenameUses(from, to) {
  const keys = ad.kind === "fx" ? ["ae_fx", "ae_fx_param"] : ["ae_laser", "ae_laser_param"];
  for (const k of keys) {
    const o = camGet(k, false);
    if (o && from in o) {
      o[to] = o[from];
      delete o[from];
      markCam(k);
    }
  }
}
$("aeDefBtn").onclick = () => {
  $("menu").classList.add("hidden");
  finishActive();
  ad.sel = 0;
  ad.draft = null;
  adRender();
  $("aedef").classList.remove("hidden");
};
for (const [id, kind] of [["adTabFx", "fx"], ["adTabLaser", "laser"]])
  $(id).onclick = () => {
    if (ad.kind === kind || !adAsk()) return;
    ad.kind = kind;
    ad.sel = 0;
    ad.draft = null;
    adRender();
  };
$("adName").oninput = () => {
  ad.draft.name = $("adName").value;
  adDirtyUi();
};
$("adType").onchange = () => {
  ad.draft.type = $("adType").value;
  adRender();
};
$("adRevert").onclick = () => {
  ad.draft = null;
  adRender();
};
$("adApply").onclick = () => adApply();
$("adClose").onclick = () => {
  if (!adAsk()) return;
  $("aedef").classList.add("hidden");
  draw();
};
$("adAdd").onclick = () => {
  if (!adAsk()) return;
  adTypeOptions($("adNewType"));
  $("adNewName").value = "";
  $("adNew").classList.remove("hidden");
};
$("adNewCancel").onclick = () => $("adNew").classList.add("hidden");
$("adNewOk").onclick = () => {
  const name = $("adNewName").value.trim();
  const err = adNameError(name);
  if (err) return alert(err);
  const before = snapshot();
  adDefs(true).push([name, { type: $("adNewType").value }]);
  markCam(adKey());
  commit(before);
  $("adNew").classList.add("hidden");
  ad.sel = adItems().length - 1;
  ad.draft = null;
  adRender();
};
$("adDel").onclick = () => {
  const it = adItems()[ad.sel];
  if (it.preset) return;
  const before = snapshot();
  const arr = adDefs(true);
  arr.splice(arr.findIndex(([n]) => n === it.name), 1);
  markCam(adKey());
  commit(before);
  ad.sel = Math.max(0, ad.sel - 1);
  ad.draft = null;
  adRender();
};
// 텍스트로 편집: both tabs as ksh lines, e.g. "#define_fx LR type=Retrigger;rate=100%;mix=0%>85%"
function adToText() {
  const lines = [];
  for (const [kind, tag] of [["fx", "#define_fx"], ["laser", "#define_filter"]]) {
    const saved = ad.kind;
    ad.kind = kind;
    for (const [name, d] of adDefs(false)) {
      // KSE writes the params in the order of the effect's parameter list
      const order = (AE_TYPES[d?.type] ?? []).map(([q]) => q);
      const ps = Object.entries(d?.v ?? {})
        .sort((x, y) => (order.indexOf(x[0]) + 1 || 99) - (order.indexOf(y[0]) + 1 || 99))
        .map(([p, v]) => `${KSH_PARAM[p] ?? p}=${v}`);
      lines.push(`${tag} ${name} ${[`type=${KSH_TYPE[d?.type] ?? d?.type}`, ...ps].join(";")}`);
    }
    ad.kind = saved;
  }
  return lines.join("\n");
}
$("adText").onclick = () => {
  if (!adAsk()) return;
  $("adTextArea").value = adToText();
  $("adTextBox").classList.remove("hidden");
};
$("adTextCancel").onclick = () => $("adTextBox").classList.add("hidden");
$("adTextOk").onclick = () => {
  const out = { fx: [], laser: [] };
  for (const raw of $("adTextArea").value.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^#define_(fx|filter)\s+(\S+)\s+(.*)$/);
    if (!m) return alert(line);
    const v = {};
    let type = "";
    for (const kv of m[3].split(";")) {
      const j = kv.indexOf("=");
      if (j < 0) continue;
      const k = kv.slice(0, j).trim();
      const val = kv.slice(j + 1).trim();
      if (k === "type") type = KSH_TYPE_R[val] ?? val;
      else v[KSH_PARAM_R[k] ?? k] = val;
    }
    if (!AE_TYPES[type]) return alert(line);
    out[m[1] === "fx" ? "fx" : "laser"].push([m[2], Object.keys(v).length ? { type, v: sortedV(v) } : { type }]);
  }
  const before = snapshot();
  for (const kind of ["fx", "laser"]) {
    const key = kind === "fx" ? "ae_fx_def" : "ae_laser_def";
    if (!out[kind].length && !camGet(key, false)) continue;
    setObjPath(doc.obj, CAM_PATH[key], out[kind]);
    markCam(key);
  }
  commit(before);
  $("adTextBox").classList.add("hidden");
  ad.draft = null;
  adRender();
};
// 오디오 이펙트 종류: FX = tap a long FX note (audio_effect.fx.long_event), LASER = tap a height
// (audio_effect.laser.pulse_event). Answer an effect name (preset or one defined in the chart); empty removes.
const AE_PRESETS = ["retrigger", "gate", "flanger", "pitch_shift", "bitcrusher", "phaser", "wobble", "tapestop", "echo", "sidechain", "switch_audio", "high_pass_filter", "low_pass_filter", "peaking_filter"];
function aeNames(kind) {
  const defs = getObjPath(doc.obj, ["audio", "audio_effect", kind, "def"]);
  const own = Array.isArray(defs) ? defs.map((d) => d[0]) : Object.keys(defs ?? {});
  return [...own, ...AE_PRESETS];
}
// KSE windows: 파라미터 변경 = 이펙트 / 파라미터 / 값 (+ 제거); 종류 = 이펙트 list; 강도 = 강도 (%).
function aeChoices(kind) {
  const defs = getObjPath(doc.obj, ["audio", "audio_effect", kind, "def"]);
  const own = Array.isArray(defs) ? defs.map((d) => [d[0], d[0], d[1]?.type, d[1]?.v ?? {}]) : Object.entries(defs ?? {}).map(([n, d]) => [n, n, d?.type, d?.v ?? {}]);
  return [...AE_PRESET_LIST[kind].map(([label, type]) => [label, type, type, {}]), ...own]; // [label, name, type, own values]
}
function tapAe(x, y) {
  const key = $("aeParam").value;
  const title = $("aeParam").selectedOptions[0].textContent;
  const near = (sy) => Math.abs(sy - yToPulse(y)) < 14 / view.zoom;
  const py = snap(measureStarts(doc.obj, chartEnd()), yToPulse(y), view.grid);
  if (key.endsWith("_param")) {
    const kind = key === "ae_fx_param" ? "fx" : "laser";
    const pc = camGet(key, false) ?? {};
    let cur = null;
    for (const [name, params] of Object.entries(pc))
      for (const [param, list] of Object.entries(params)) {
        const i = list.findIndex(([sy]) => near(sy));
        if (i >= 0) cur = { name, param, i, y: list[i][0], value: list[i][1] };
      }
    const choices = aeChoices(kind);
    if (cur && !choices.some((c) => c[1] === cur.name)) choices.push([cur.name, cur.name, cur.name, {}]);
    const eff = el("select");
    eff.replaceChildren(...choices.map(([label, name]) => new Option(label, name)));
    eff.value = cur?.name ?? choices[0][1];
    const par = el("select");
    const val = el("input");
    const fill = (keepParam) => {
      const c = choices.find((q) => q[1] === eff.value);
      const params = AE_TYPES[c?.[2]] ?? [];
      par.replaceChildren(...params.map(([n, unit]) => new Option(`${n} (${unit})`, n)));
      if (keepParam && params.some((q) => q[0] === keepParam)) par.value = keepParam;
      const pd = params.find((q) => q[0] === par.value);
      val.value = String(c?.[3]?.[par.value] ?? pd?.[2] ?? "");
    };
    eff.onchange = () => fill(par.value);
    par.onchange = () => fill(par.value);
    fill(cur?.param);
    if (cur) val.value = String(cur.value);
    const save = (keep) => {
      const before = snapshot();
      const all = camGet(key, true);
      if (cur) {
        all[cur.name][cur.param].splice(cur.i, 1);
        if (!all[cur.name][cur.param].length) delete all[cur.name][cur.param];
        if (!Object.keys(all[cur.name]).length) delete all[cur.name];
      }
      if (keep) {
        const at = cur ? cur.y : py;
        const list = ((all[eff.value] ??= {})[par.value] ??= []);
        const same = list.findIndex(([sy]) => sy === at);
        if (same >= 0) list.splice(same, 1);
        list.push([at, val.value.trim()]);
        list.sort((a, b) => a[0] - b[0]);
      }
      markCam(key);
      commit(before);
    };
    openSim(title, [el("span", { textContent: t("이펙트:") }), eff, el("span", { textContent: t("파라미터:") }), par, el("span", { textContent: t("값:") }), val], () => {
      if (!par.value || !val.value.trim()) return toast(t("값:")), false;
      save(true);
    }, cur ? () => save(false) : null, t("제거"));
    return;
  }
  if (key === "ae_laser_gain") {
    // LASER 오디오 이펙트 강도 (audio_effect.laser.legacy.filter_gain, 0-1 shown in %)
    const list = camGet(key, false) ?? [];
    const hit = list.findIndex(([sy]) => near(sy));
    const at = hit >= 0 ? list[hit][0] : py;
    const input = el("input", { value: String(Math.round((hit >= 0 ? list[hit][1] : 0.5) * 100)), inputMode: "numeric" });
    const save = (v) => {
      const before = snapshot();
      const arr = camGet(key, true);
      if (hit >= 0) arr.splice(hit, 1);
      if (v !== null) {
        const same = arr.findIndex(([sy]) => sy === at);
        if (same >= 0) arr.splice(same, 1);
        arr.push([at, v / 100]);
        arr.sort((a, b) => a[0] - b[0]);
      }
      markCam(key);
      commit(before);
    };
    openSim(title, [el("span", { textContent: t("강도 (%):") }), input], () => {
      const v = Number(input.value.replace(",", "."));
      if (!(v >= 0 && v <= 100)) return toast(t("강도 (%):")), false;
      save(v);
    }, hit >= 0 ? () => save(null) : null);
    return;
  }
  const kind = key === "ae_fx" ? "fx" : "laser";
  const pick1 = (cur, onSave) => {
    const choices = aeChoices(kind);
    if (cur && !choices.some((c) => c[1] === cur)) choices.push([cur, cur]);
    const eff = el("select");
    eff.replaceChildren(new Option(t("(없음)"), ""), ...choices.map(([label, name]) => new Option(label, name)));
    eff.value = cur ?? choices[0][1];
    openSim(title, [el("span", { textContent: t("이펙트:") }), eff], () => onSave(eff.value));
  };
  if (key === "ae_fx") {
    const { left, laneW } = lanesBox();
    const col = Math.floor((x - left) / laneW);
    if (col < 0 || col > 3) return;
    const lane = col < 2 ? 0 : 1;
    const p = yToPulse(y);
    const note = doc.notes.fx[lane].find((n) => n.l > 0 && p >= n.y - 6 / view.zoom && p <= n.y + n.l);
    if (!note) return toast(t("롱 FX 노트"));
    // the effect starts where you tap inside the long note (it can change part way); an existing one there is edited
    const ev = camGet("ae_fx", false) ?? {};
    let at = Math.min(Math.max(snap(measureStarts(doc.obj, chartEnd()), p, view.grid), note.y), note.y + note.l - 1);
    let cur = null;
    for (const [name, lanes] of Object.entries(ev)) {
      const i = (lanes?.[lane] ?? []).findIndex((e) => {
        const ey = Array.isArray(e) ? e[0] : e;
        return ey >= note.y && ey < note.y + note.l && Math.abs(ey - p) < 14 / view.zoom;
      });
      if (i >= 0) {
        cur = { name, i };
        at = Array.isArray(lanes[lane][i]) ? lanes[lane][i][0] : lanes[lane][i];
      }
    }
    return pick1(cur?.name ?? null, (name) => {
      const before = snapshot();
      const evs = camGet("ae_fx", true);
      let keep = null;
      if (cur) keep = evs[cur.name][lane].splice(cur.i, 1)[0];
      if (name) {
        const lanes = (evs[name] ??= [[], []]);
        lanes[lane].push(cur && cur.name === name ? keep : at);
        lanes[lane].sort((a, b) => (Array.isArray(a) ? a[0] : a) - (Array.isArray(b) ? b[0] : b));
      }
      for (const f of Object.keys(evs)) if (evs[f].every((l) => !l?.length)) delete evs[f];
      markCam("ae_fx");
      commit(before);
    });
  }
  const ev = camGet("ae_laser", false) ?? {};
  let curName = null;
  let at = py;
  for (const [name, ys] of Object.entries(ev)) {
    const yy = ys.find((sy) => near(sy));
    if (yy !== undefined) [curName, at] = [name, yy];
  }
  pick1(curName, (name) => {
    const before = snapshot();
    const evs = camGet("ae_laser", true);
    if (curName) evs[curName] = evs[curName].filter((sy) => sy !== at);
    if (name) (evs[name] ??= []).push(at), evs[name].sort((a, b) => a - b);
    for (const n of Object.keys(evs)) if (!evs[n].length) delete evs[n];
    markCam("ae_laser");
    commit(before);
  });
}
// Row of imgs/editor/lnote.gif for a long FX note, by its audio effect type (K-Shoot Editor colours):
// 0 none (orange), then retrigger, gate, flanger, pitch_shift, bitcrusher, phaser, wobble, tapestop, echo,
// sidechain, switch_audio — two rows each (the second is the selected look).
const FX_TYPE_ROW = {
  retrigger: 2, gate: 4, flanger: 6, pitch_shift: 8, bitcrusher: 10, phaser: 12,
  wobble: 14, tapestop: 16, echo: 18, sidechain: 20, switch_audio: 22,
};
function fxLongParts(lane, n) {
  const marks = [];
  for (const [name, lanes] of Object.entries(camGet("ae_fx", false) ?? {})) {
    const def = (camGet("ae_fx_def", false) ?? []).find((d) => d[0] === name);
    const type = def ? def[1]?.type : name;
    const row = FX_TYPE_ROW[type] ?? 0;
    for (const e of lanes?.[lane] ?? []) {
      const y = Array.isArray(e) ? e[0] : e;
      if (y >= n.y && y < n.y + n.l) marks.push([y, row, fxLabel(name, Boolean(def), type, Array.isArray(e) ? e[1] : null)]);
    }
  }
  marks.sort((p, q) => p[0] - q[0]);
  if (!marks.length || marks[0][0] > n.y) marks.unshift([n.y, 0, ""]);
  return marks.map(([y, row, label], k) => [y, k + 1 < marks.length ? marks[k + 1][0] : n.y + n.l, row, label]);
}
// Label on a long FX note, as K-Shoot Editor writes it (abbreviations from its program):
// own effect = its name, plus " N" when the note sets wave_length 1/N ("LR 16", "LR 8");
// preset = short name with N right-aligned in two places ("Re16", "Ec 6"), or the longer name without N.
const FX_ABBR = { retrigger: ["Retr", "Re"], gate: ["Ga", "Ga"], flanger: ["Flan"], pitch_shift: ["Pitc"], bitcrusher: ["BitC"], phaser: ["Phas"], wobble: ["Wobb", "Wo"], tapestop: ["TStp"], echo: ["Ec", "Ec"], sidechain: ["SiCh"] };
function fxLabel(name, own, type, params) {
  const m = /^1\/(\d+)$/.exec(params?.wave_length ?? "");
  const n = m ? m[1] : "";
  if (own) return n ? `${name} ${n}` : name;
  if (!name) return "";
  const [plain, short] = FX_ABBR[type] ?? [name];
  return n && short ? short + n.padStart(2, " ") : plain;
}
// Lines as KSE wraps them in the two-lane box: whole if it fits, else at spaces, else cut in equal parts.
function fxLabelLines(text, perLine) {
  if (text.length <= perLine) return [text];
  if (text.includes(" ")) return text.split(/\s+/);
  const parts = Math.ceil(text.length / perLine);
  const size = Math.ceil(text.length / parts);
  const out = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}
function paintFxLabels(left, laneW) {
  if (!shown("longFx")) return;
  // KSE (measured): text one lane high, 4 half-width characters across the two lanes; a phone font that is
  // wider than MS Gothic is squeezed into the same box so the lines break where KSE breaks them
  const size = Math.max(6, laneW);
  const boxW = laneW * 2 - 3;
  ctx.font = `${size}px "MS Gothic", ui-monospace, monospace`;
  const per = 4;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillStyle = "#ffffff";
  doc.notes.fx.forEach((laneNotes, i) => {
    for (const n of laneNotes) {
      if (n.l <= 0) continue;
      for (const [, b, , label] of fxLongParts(i, n)) {
        if (!label) continue;
        const yt = pulseToY(b); // top of the part (later in time is higher)
        if (yt > H + 20 || yt < -size * 3) continue;
        fxLabelLines(label, per).forEach((ln, k) =>
          ctx.fillText(ln, left + i * laneW * 2 + 2, yt + 1 + k * size, Math.min(boxW, (boxW * ln.length) / per)),
        );
      }
    }
  });
}
// 칩 FX 효과음: tap an FX chip, answer "파일명 볼륨%" (e.g. "hey.wav 75"); empty answer removes it.
// The file must be among the song's files (서버 보관함) for 재생 to sound it.
function fxSeAt(lane, y) {
  for (const [file, lanes] of Object.entries(camGet("fx_se", false) ?? {})) {
    const i = (lanes?.[lane] ?? []).findIndex((e) => (Array.isArray(e) ? e[0] : e) === y);
    if (i >= 0) return { file, i, vol: Array.isArray(lanes[lane][i]) ? lanes[lane][i][1]?.vol ?? 1 : 1 };
  }
  return null;
}
function tapFxSe(x, y) {
  const { left, laneW } = lanesBox();
  const col = Math.floor((x - left) / laneW);
  if (col < 0 || col > 3) return;
  const lane = col < 2 ? 0 : 1;
  const p = yToPulse(y);
  const tol = 14 / view.zoom;
  const note = doc.notes.fx[lane].find((n) => n.l === 0 && Math.abs(n.y - p) < tol);
  if (!note) return toast(t("칩 FX 노트"));
  const cur = fxSeAt(lane, note.y);
  const files = Object.keys(doc.songFiles ?? {}).filter((f) => /\.(wav|ogg|mp3)$/i.test(f) && f !== doc.audioName);
  if (cur && !files.includes(cur.file)) files.push(cur.file);
  if (!files.length) return toast(t("서버 보관함 곡 폴더에 효과음 파일이 없습니다"));
  const snd = el("select");
  snd.replaceChildren(...files.map((f) => new Option(f, f)));
  snd.value = cur?.file ?? files[0];
  const play = el("button", { textContent: "▶" });
  play.onclick = () => doc.songFiles?.[snd.value] && playOnce(doc.songFiles[snd.value]);
  const box = el("div", { className: "simsnd" });
  box.append(snd, play);
  const vol = el("input", { value: String(Math.round((cur?.vol ?? 1) * 100)), inputMode: "numeric" });
  const save = (file, v) => {
    const before = snapshot();
    const ev = camGet("fx_se", true);
    if (cur) ev[cur.file][lane].splice(cur.i, 1);
    if (file) {
      const lanes = (ev[file] ??= [[], []]);
      lanes[lane].push(v === 1 ? note.y : [note.y, { vol: v }]);
      lanes[lane].sort((a, b) => (Array.isArray(a) ? a[0] : a) - (Array.isArray(b) ? b[0] : b));
    }
    for (const f of Object.keys(ev)) if (ev[f].every((l) => !l?.length)) delete ev[f];
    markCam("fx_se");
    commit(before);
  };
  openSim(t("칩 FX 효과음"), [el("span", { textContent: t("사운드:") }), box, el("span", { textContent: t("볼륨 (%):") }), vol], () => {
    const v = Number(vol.value);
    if (!(v >= 0 && v <= 100)) return toast(t("볼륨 (%):")), false;
    save(snd.value, v / 100);
  }, cur ? () => save(null) : null);
}
function paintFxSe(left, laneW) {
  const ev = camGet("fx_se", false);
  if (!ev) return;
  ctx.font = view.tool === "fxse" ? `bold ${fontPx(10)}px system-ui` : `${fontPx(9)}px system-ui`;
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  ctx.fillStyle = "#ffe08a";
  for (const [file, lanes] of Object.entries(ev))
    (lanes ?? []).forEach((list, lane) => {
      for (const e of list ?? []) {
        const sy = pulseToY(Array.isArray(e) ? e[0] : e);
        if (sy < -20 || sy > H + 20) continue;
        ctx.fillText(file.replace(/\.[^.]+$/, ""), left + laneW * (lane * 2 + 1), sy - 4);
      }
    });
}
$("slamParam").onchange = () => draw();
// 직각음 종류 지정: a slam at that height plays down / up / swing / mute or a file of the song.
// 직각음 볼륨 변경: volume in % from that point (kson stores 0-1).
// small KSE-style windows (직각음 볼륨 / 직각음 종류 / 주석) instead of the browser prompt
let simDlg = null;
function openSim(title, rows, ok, del, delLabel = t("삭제")) {
  simDlg = { ok, del };
  $("simTitle").textContent = title;
  $("simBody").replaceChildren(...rows);
  $("simDel").textContent = delLabel;
  $("simDel").classList.toggle("hidden", !del);
  $("simDlg").classList.remove("hidden");
}
const closeSim = () => {
  $("simDlg").classList.add("hidden");
  simDlg = null;
};
$("simCancel").onclick = closeSim;
$("simOk").onclick = () => simDlg && simDlg.ok() !== false && closeSim();
$("simDel").onclick = () => {
  simDlg?.del();
  closeSim();
};
const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);
const SLAM_BUILTIN = ["down", "up", "swing", "mute"];
function tapSlam(y) {
  const key = $("slamParam").value;
  const py = snap(measureStarts(doc.obj, chartEnd()), yToPulse(y), view.grid);
  const near = (sy) => Math.abs(sy - yToPulse(y)) < 14 / view.zoom;
  if (key === "slam_vol") {
    // KSE: 직각음 볼륨 / 볼륨: 50%
    const list = camGet("slam_vol", false) ?? [];
    const hit = list.findIndex(([sy]) => near(sy));
    // a new one starts at 50% (as KSE)
    const input = el("input", { value: `${Math.round((hit >= 0 ? list[hit][1] : 0.5) * 100)}%`, inputMode: "numeric" });
    const save = (fn) => {
      const before = snapshot();
      const arr = camGet("slam_vol", true);
      fn(arr);
      arr.sort((a, b) => a[0] - b[0]);
      markCam("slam_vol");
      commit(before);
    };
    openSim(t("직각음 볼륨"), [el("span", { textContent: t("볼륨:") }), input], () => {
      const v = Number(input.value.replace("%", "").replace(",", ".").trim());
      if (!(v >= 0 && v <= 100)) return toast(t("직각음 볼륨")), false;
      save((arr) => (hit >= 0 ? (arr[hit][1] = v / 100) : arr.push([py, v / 100])));
    }, hit >= 0 ? () => save((arr) => arr.splice(hit, 1)) : null);
    return;
  }
  // KSE: 직각음 종류 / 사운드: 기본값, down, up, swing, mute, the song folder's sound files / ▶ (listen)
  const ev = camGet("slam_type", false) ?? {};
  let hitName = null;
  let hitY = py;
  for (const [name, ys] of Object.entries(ev)) {
    const yy = ys.find((sy) => near(sy));
    if (yy !== undefined) [hitName, hitY] = [name, yy];
  }
  const files = Object.keys(doc.songFiles ?? {}).filter((f) => /\.(wav|ogg|mp3)$/i.test(f) && f !== doc.audioName).sort();
  const names = ["", ...SLAM_BUILTIN, ...files];
  if (hitName && !names.includes(hitName)) names.push(hitName);
  const sel = el("select");
  sel.replaceChildren(...names.map((n) => new Option(n || t("기본값"), n)));
  sel.value = hitName ?? "";
  const play = el("button", { textContent: "▶" });
  play.onclick = () => {
    const n = sel.value;
    const builtIn = { down: "chokkaku_down", up: "chokkaku_up", swing: "chokkaku_swing", mute: "chokkaku_mute" }[n];
    const url = builtIn ? `skin/se/${builtIn}.wav` : (n && doc.songFiles?.[n]) || "skin/se/chokkaku.wav";
    playOnce(url);
  };
  const box = el("div", { className: "simsnd" });
  box.append(sel, play);
  const save = (name) => {
    const before = snapshot();
    const evs = camGet("slam_type", true);
    if (hitName) evs[hitName] = evs[hitName].filter((sy) => sy !== hitY);
    if (name) (evs[name] ??= []).push(hitY), evs[name].sort((a, b) => a - b);
    for (const n of Object.keys(evs)) if (!evs[n].length) delete evs[n];
    markCam("slam_type");
    commit(before);
  };
  openSim(t("직각음 종류"), [el("span", { textContent: t("사운드:") }), box], () => save(sel.value), hitName ? () => save("") : null);
}
// 주석: tap = insert / edit (editor.comment) in a KSE-like window (text box, 확인 / 취소; 삭제 for an existing one).
function tapComment(y) {
  const py = snap(measureStarts(doc.obj, chartEnd()), yToPulse(y), view.grid);
  const list = camGet("comment", false) ?? [];
  const hit = list.findIndex(([sy]) => Math.abs(sy - yToPulse(y)) < 14 / view.zoom);
  const text = el("textarea", { value: hit >= 0 ? list[hit][1] : "" });
  const save = (fn) => {
    const before = snapshot();
    const arr = camGet("comment", true);
    fn(arr);
    arr.sort((a, b) => a[0] - b[0]);
    markCam("comment");
    commit(before);
  };
  openSim(t("주석"), [text], () => {
    const t = text.value;
    if (!t.trim()) return hit >= 0 ? save((arr) => arr.splice(hit, 1)) : undefined;
    save((arr) => (hit >= 0 ? (arr[hit][1] = t) : arr.push([py, t])));
  }, hit >= 0 ? () => save((arr) => arr.splice(hit, 1)) : null);
  setTimeout(() => text.focus(), 50);
}
// 직각음 종류 (KSE): down / up / swing / mute = rows of imgs/editor/chokkakusamples.gif (59x6 each), stretched
// across the 6-lane band and added; a sound file = a box (fill #435500, edge and name #edff00). Bottom on the line.
function paintSlamTypes(left, laneW) {
  if (!shown("slamType")) return;
  const ROW = { down: 0, up: 1, swing: 2, mute: 3 };
  const img = SKIN_IMG.chokkakusamples;
  const x0 = Math.round(left - laneW);
  const w = Math.round(laneW * 6);
  const h = Math.max(4, Math.round((w * 6) / 59));
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.imageSmoothingEnabled = false;
  for (const [name, ys] of Object.entries(camGet("slam_type", false) ?? {}))
    for (const y of ys ?? []) {
      const sy = Math.round(pulseToY(y));
      if (sy < -h || sy > H + h) continue;
      if (name in ROW) {
        if (img?.complete && img.naturalWidth) ctx.drawImage(img, 0, ROW[name] * 6, 59, 6, x0, sy - h, w, h);
        continue;
      }
      const bh = h + 1;
      ctx.fillStyle = "#435500";
      ctx.fillRect(x0, sy - bh, w, bh);
      ctx.strokeStyle = "#edff00";
      ctx.lineWidth = 1;
      ctx.strokeRect(x0 + 0.5, sy - bh + 0.5, w - 1, bh - 1);
      ctx.fillStyle = "#edff00";
      ctx.font = `${Math.max(6, bh - 2)}px system-ui`;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(name, x0 + 2, sy - bh / 2, w - 4);
    }
  ctx.restore();
}
$("camParam").onchange = () => draw();
function tapCamera(y) {
  const key = $("camParam").value;
  const py = snap(measureStarts(doc.obj, chartEnd()), yToPulse(y), view.grid);
  const tol = 14 / view.zoom;
  const near = (sy) => Math.abs(sy - yToPulse(y)) < tol;
  if (key === "spin") {
    const ev = camGet("spin", false) ?? {};
    let hitType = null;
    let hitIdx = -1;
    for (const [type, list] of Object.entries(ev)) {
      const i = list.findIndex(([sy]) => near(sy));
      if (i >= 0) [hitType, hitIdx] = [type, i];
    }
    // KSE: a tap inserts 회전 이펙트 / 오른쪽 / 길이 960 at once; tapping one opens 종류 / 길이 / 방향 (KSE's 속성)
    if (!hitType) {
      const before = snapshot();
      const evs = camGet("spin", true);
      (evs.spin ??= []).push([py, 1, 960]);
      evs.spin.sort((a, b) => a[0] - b[0]);
      markCam("spin");
      commit(before);
      return;
    }
    const it = ev[hitType][hitIdx];
    const type = el("select");
    type.replaceChildren(...[["spin", t("회전 이펙트")], ["half_spin", t("반회전")], ["swing", t("용수철 이펙트")]].map(([v, t]) => new Option(t, v)));
    type.value = hitType;
    const len = el("input", { value: String(it[2]), inputMode: "numeric" });
    const dir = el("select");
    dir.replaceChildren(new Option(t("왼쪽"), "-1"), new Option(t("오른쪽"), "1"));
    dir.value = String(it[1] < 0 ? -1 : 1);
    const save = (keep) => {
      const before = snapshot();
      const evs = camGet("spin", true);
      evs[hitType].splice(hitIdx, 1);
      if (keep) {
        const l = Math.round(Number(len.value));
        const item = [it[0], Number(dir.value), l];
        if (it[3] && type.value === hitType) item.push(it[3]);
        (evs[type.value] ??= []).push(item);
        evs[type.value].sort((a, b) => a[0] - b[0]);
      }
      for (const t of Object.keys(evs)) if (!evs[t].length) delete evs[t];
      markCam("spin");
      commit(before);
    };
    openSim(t("회전 이펙트"), [el("span", { textContent: t("종류:") }), type, el("span", { textContent: t("길이:") }), len, el("span", { textContent: t("방향:") }), dir], () => {
      if (!(Number(len.value) > 0)) return toast(t("길이")), false;
      save(true);
    }, () => save(false));
    return;
  }
  const list = camGet(key, false) ?? [];
  openCamDlg(key, py, list.findIndex(([sy]) => near(sy)));
}
/** Camera value at a pulse: linear between points; a slam [v, vf] continues from vf. tilt keywords count as 0. */
function camAt(key, pulse) {
  const list = camGet(key, false);
  if (!Array.isArray(list) || !list.length) return 0;
  const num = (x) => (typeof x === "number" ? x : 0);
  const startV = (it) => (key === "tilt" && Array.isArray(it[1]) && Array.isArray(it[1][1]) ? num(it[1][0]) : Array.isArray(it[1]) ? num(it[1][0]) : num(it[1]));
  const endV = (it) => (key === "tilt" && Array.isArray(it[1]) && Array.isArray(it[1][1]) ? num(it[1][0]) : Array.isArray(it[1]) ? num(it[1][1]) : num(it[1]));
  if (pulse <= list[0][0]) return startV(list[0]);
  for (let i = 0; i + 1 < list.length; i++) {
    const a = list[i];
    const b = list[i + 1];
    if (pulse < b[0]) return endV(a) + ((startV(b) - endV(a)) * (pulse - a[0])) / (b[0] - a[0]);
  }
  return endV(list.at(-1));
}
// Values written on the chart as K-Shoot Editor shows them with every layer on (measured from its screen):
// a 1px line from 0.88 lane left of the lanes to 0.88 lane right of them, and the value just above the line, starting at the line's left end. Several at one height stack upwards.
// colours: exact from KSE PNG captures (time_sig still from a JPEG capture)
const KSE_TAG = { comment: "#dcb48c", speed: "#c88cff", tilt: "#00b43c", zoom_top: "#5064f0", zoom_bottom: "#f06450", slam_vol: "#ff3c50", ae_laser: "#3cc8c8", gain: "#3cc8c8", param: "#e1ff59", zoom_side: "#78f064", center_split: "#64c8f0", rotation_deg: "#50c8b4", bpm: "#64a0ff", time_sig: "#96f03c" };
const TILT_WORD = { zero: "ZERO", normal: "NORMAL", bigger: "BIGGER", biggest: "BIGGEST", keep_normal: "KEEP(NOR)", keep_bigger: "KEEP(ER)", keep_biggest: "KEEP(EST)" };
const LASER_AE_SHORT = { peaking_filter: "PEAK", high_pass_filter: "HPF", low_pass_filter: "LPF", bitcrusher: "BITC" };
function paintKseValues(left, right, laneW) {
  const tags = [];
  // the camera tool's own marks replace these, except in graph mode, where KSE keeps them
  const camOff = view.tool === "camera" && !graphMode();
  const pct = (x) => `${Math.round(x * 100)}%`;
  const two = (v, f) => (Array.isArray(v) && typeof v[0] === "number" && typeof v[1] === "number" ? `${f(v[0])};${f(v[1])}` : f(Array.isArray(v) ? v[0] : v));
  if (shown("zoomBottom") && !camOff) for (const [y, v] of camGet("zoom_bottom", false) ?? []) tags.push([y, "zoom_bottom", `B:${two(v, (x) => Math.round(x))}`]);
  if (shown("zoomTop") && !camOff) for (const [y, v] of camGet("zoom_top", false) ?? []) tags.push([y, "zoom_top", `T:${two(v, (x) => Math.round(x))}`]);
  if (shown("tilt") && !camOff)
    for (const [y, v] of camGet("tilt", false) ?? []) {
      const val = Array.isArray(v) && Array.isArray(v[1]) ? v[0] : v;
      tags.push([y, "tilt", typeof val === "string" ? TILT_WORD[val] ?? val.toUpperCase() : two(val, pct)]);
    }
  const num = (x) => String(Math.round(x * 1000) / 1000);
  if (shown("zoomSide") && !camOff) for (const [y, v] of camGet("zoom_side", false) ?? []) tags.push([y, "zoom_side", `S:${two(v, (x) => Math.round(x))}`]);
  if (shown("centerSplit") && !camOff) for (const [y, v] of camGet("center_split", false) ?? []) tags.push([y, "center_split", `C:${two(v, (x) => Math.round(x))}`]);
  if (shown("rotation") && !camOff) for (const [y, v] of camGet("rotation_deg", false) ?? []) tags.push([y, "rotation_deg", `R:${two(v, (x) => Math.round(x))}`]);
  if (shown("laserGain")) {
    const gains = camGet("ae_laser_gain", false) ?? [];
    for (const [y, v] of gains.length ? gains : [[0, 0.5]]) tags.push([y, "gain", String(Math.round(v * 100))]); // KSE shows the default 50 at the start when unset
  }
  if (shown("bpm") && view.tool !== "tempo") {
    const bpms = Array.isArray(doc.obj.beat?.bpm) ? doc.obj.beat.bpm : [[0, doc.obj.beat?.bpm ?? 120]];
    for (const [y, v] of bpms) tags.push([y, "bpm", num(v), true]);
    const ms = measureStarts(doc.obj, chartEnd());
    const sigs = doc.obj.beat?.time_sig?.length ? doc.obj.beat.time_sig : [[0, [4, 4]]]; // KSE shows 4/4 at the start even when unset
    for (const [idx, [n, d]] of sigs) if (ms[idx]) tags.push([ms[idx].pulse, "time_sig", `${n}/${d}`, true]);
  }
  if (shown("slamVol")) for (const [y, v] of camGet("slam_vol", false) ?? []) tags.push([y, "slam_vol", String(Math.round(v * 100))]);
  if (shown("laserAe")) {
    const defs = camGet("ae_laser_def", false) ?? [];
    for (const [name, ys] of Object.entries(camGet("ae_laser", false) ?? {}))
      for (const y of ys) tags.push([y, "ae_laser", defs.some((d) => d[0] === name) ? name : LASER_AE_SHORT[name] ?? name]);
  }
  for (const [key, layer, tag] of [["ae_laser_param", "laserAeParam", "filter"], ["ae_fx_param", "fxAeParam", "fx"]])
    if (shown(layer))
      for (const [name, params] of Object.entries(camGet(key, false) ?? {}))
        for (const [param, list] of Object.entries(params)) for (const [y, v] of list) tags.push([y, "param", `${tag}:${name}:${param}=${v}`]);
  if (shown("comment")) for (const [y, text] of camGet("comment", false) ?? []) tags.push([y, "comment", String(text)]);
  if (shown("speed") && Array.isArray(doc.obj.beat?.scroll_speed))
    for (const [y, v] of doc.obj.beat.scroll_speed) tags.push([y, "speed", `x${two(v, (x) => String(Math.round(x * 100) / 100))}`, true]);
  if (!tags.length) return;
  // KSE draws these in a proportional sans font, about 1.1-1.25 lane high (measured at two zooms)
  const size = Math.max(7, laneW * 1.15);
  const x0 = left - laneW * 0.88;
  const x1 = right + laneW * 0.88;
  ctx.font = `${size}px "Segoe UI", system-ui, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "bottom";
  // stacks upward from the line, as KSE at a chart start: left column LASER 이펙트, 강도, 직각음 볼륨, B, T, 기울기 …;
  // right column (right-aligned) BPM, then 박자 above it
  const lines = new Map(); // one line per place: BPM over 박자 over the rest (KSE)
  const texts = [];
  const stack = new Map();
  const order = ["param", "ae_laser", "gain", "slam_vol", "zoom_bottom", "zoom_top", "zoom_side", "center_split", "rotation_deg", "tilt", "comment", "bpm", "time_sig", "speed"];
  // graph mode (KSE): the graphed values go to the bottom of the stack, the chosen one first
  const graph = graphMode();
  // (also in the other value tools: the tool's own kind first — KSE PNG captures of 직각음 볼륨 / 강도 / LASER 이펙트)
  const AE_FRONT = { ae_laser: "ae_laser", ae_laser_gain: "gain", ae_fx_param: "param", ae_laser_param: "param" };
  const own = view.tool === "ae" ? AE_FRONT[$("aeParam").value] : view.tool === "slam" && $("slamParam").value === "slam_vol" ? "slam_vol" : view.tool === "comment" ? "comment" : null;
  const front = graph ? [...new Set([$("camParam").value, ...graph.lines.map((l) => l[0])])] : own ? [own] : [];
  const rank = (k) => (front.includes(k) ? front.indexOf(k) - 100 : order.indexOf(k));
  tags.sort((a, b) => a[0] - b[0] || rank(a[1]) - rank(b[1]));
  for (const [y, kind, text, right] of tags) {
    const sy = Math.round(pulseToY(y));
    if (sy < -size * 6 || sy > H + 4) continue;
    const sk = `${sy}${right ? "r" : "l"}`;
    const k = stack.get(sk) ?? 0;
    stack.set(sk, k + 1);
    const pri = kind === "bpm" ? 0 : kind === "time_sig" ? 1 : 2;
    if (!lines.has(sy) || pri < lines.get(sy).pri) lines.set(sy, { pri, kind });
    if (laneW < 14 && !right && kind !== "comment") continue; // many columns: the lines stay, the crowded texts go
    texts.push([text, kind, right, sy - k * size]);
  }
  for (const [sy, { kind }] of lines) {
    ctx.fillStyle = KSE_TAG[kind];
    ctx.fillRect(x0, sy, x1 - x0, 1);
  }
  ctx.save();
  ctx.globalCompositeOperation = "lighter"; // the texts are added, the lines are not
  for (const [text, kind, right, ty] of texts) {
    ctx.fillStyle = KSE_TAG[kind];
    ctx.textAlign = right ? "right" : "left";
    ctx.fillText(text, right ? x1 : x0, ty, kind === "param" ? x1 - x0 : undefined);
  }
  ctx.restore();
  ctx.textAlign = "left";
}

// gentle momentum after a scroll swipe
let velocity = 0;
function fling() {
  let v = velocity * 16; // px per frame
  const stepFrame = () => {
    if (Math.abs(v) < 0.5 || gesture) return;
    view.scroll = Math.max(0, view.scroll + v / view.zoom);
    v *= 0.94;
    draw();
    requestAnimationFrame(stepFrame);
  };
  if (Math.abs(v) > 2) requestAnimationFrame(stepFrame);
}

// ---------------------------------------------------------------- 멀리 이동 (asked for: 100마디 → 1마디 by dragging was too long)
// Right-edge bar: drag the thumb (bottom = 시작, top = 끝); while dragging it shows "N마디째" (KSE wording).
// ≡ 보기: 시작 지점으로 이동 / 끝 지점으로 이동 (KSE menu names), 마디 이동 (number).
const THUMB_H = 44;
const lastPulse = () => Math.max(0, chartEnd() - MEASURE * 8);
function measureAt(p) {
  const ms = measureStarts(doc.obj, chartEnd());
  let i = 0;
  while (i + 1 < ms.length && ms[i + 1].pulse <= p) i++;
  return i + 1;
}
function placeThumb() {
  if (!doc) return;
  const h = $("posbar").clientHeight;
  const f = Math.min(1, Math.max(0, view.scroll / (lastPulse() || 1)));
  const top = (1 - f) * (h - THUMB_H);
  $("posThumb").style.top = `${top}px`;
  $("posLabel").style.top = `${top + THUMB_H / 2 - 11}px`;
}
function jumpTo(p) {
  stopPlay();
  pan = 0;
  view.scroll = Math.max(0, Math.min(lastPulse(), p));
  cur = null;
  draw();
}
{
  const th = $("posThumb");
  let grab = null;
  th.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    stopPlay();
    th.setPointerCapture(e.pointerId);
    grab = e.clientY - th.getBoundingClientRect().top;
    $("posLabel").classList.remove("hidden");
  });
  th.addEventListener("pointermove", (e) => {
    if (grab === null) return;
    const r = $("posbar").getBoundingClientRect();
    const f = 1 - (e.clientY - grab - r.top) / (r.height - THUMB_H);
    pan = 0;
    view.scroll = Math.max(0, Math.min(1, f)) * lastPulse();
    $("posLabel").textContent = t("{0}마디째", measureAt(view.scroll));
    draw();
  });
  const end = () => {
    grab = null;
    $("posLabel").classList.add("hidden");
    if (cols > 1) toMeasure();
  };
  th.addEventListener("pointerup", end);
  th.addEventListener("pointercancel", end);
}
{
  const box = $("colsList");
  for (let n = 1; n <= 8; n++)
    box.append(
      el("button", {
        textContent: String(n),
        onclick: () => {
          $("colsDlg").classList.add("hidden");
          setCols(n);
        },
      }),
    );
  $("colsBtn").onclick = $("colsMenu").onclick = () => {
    $("menu").classList.add("hidden");
    [...box.children].forEach((b, i) => b.classList.toggle("on", i + 1 === cols));
    $("colsDlg").classList.toggle("hidden");
  };
}
$("toStartBtn").onclick = () => {
  $("menu").classList.add("hidden");
  jumpTo(0);
};
$("toEndBtn").onclick = () => {
  $("menu").classList.add("hidden");
  jumpTo(lastPulse());
};
$("gotoBtn").onclick = () => {
  $("menu").classList.add("hidden");
  $("gotoNum").value = String(measureAt(view.scroll));
  $("gotoDlg").classList.remove("hidden");
  $("gotoNum").select();
};
$("gotoCancel").onclick = () => $("gotoDlg").classList.add("hidden");
$("gotoOk").onclick = () => {
  const n = Math.round(Number($("gotoNum").value));
  const ms = measureStarts(doc.obj, chartEnd());
  if (!Number.isFinite(n) || n < 1) return toast(t("마디 이동"));
  $("gotoDlg").classList.add("hidden");
  jumpTo(ms[Math.min(n, ms.length) - 1].pulse);
};

// ---------------------------------------------------------------- boot
if (!inApp && "serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
// ---------------------------------------------------------------- PC 연결 (app only)
// Saved charts of songs taken from the PC go back by themselves when the PC is there; otherwise they
// wait and the song shows "PC로 보내기".
async function sendToPc(sid, loud) {
  try {
    if (loud) toast(t("보내는 중"));
    if (!(await store.pcReach())) throw new Error("off");
    const r = await store.pcSend(sid, async (name) => confirm(t("PC의 {0} 파일이 그사이 바뀌었습니다.\n덮어쓰시겠습니까?", name)));
    if (r === "sent") toast(t("PC에 보냈습니다"));
  } catch {
    if (loud) toast(t("PC에 보내지 못했습니다"));
  }
  if (!$("store").classList.contains("hidden")) refreshStore();
}
let pcDir = localStorage.getItem("kedit-pc-dir") ?? "";
let pcNew = null; // the song being sent, while its place on the PC is picked
let pcTurn = 0;
function pcPick(sid) {
  pcNew = sid;
  show("pc");
}
async function pcOpen() {
  const turn = ++pcTurn;
  const body = $("pcBody");
  body.replaceChildren(el("p", { className: "dim", textContent: t("찾는 중") }));
  $("pcName").textContent = store.pcNow()?.name || t("PC 연결");
  if (store.pcNow()) {
    const pc = await store.pcReach().catch(() => null);
    if (turn !== pcTurn) return;
    if (pc) return pcShow(pcDir);
    const again = el("button", { className: "big", textContent: t("다시 찾기"), onclick: () => pcOpen() });
    const drop = el("button", { className: "ghost", textContent: t("연결 해제"), onclick: () => (store.pcForget(), pcOpen()) });
    body.replaceChildren(el("p", { className: "dim", textContent: t("PC를 찾지 못했습니다") }), again, drop);
    return;
  }
  const found = await store.pcFind().catch(() => []);
  if (turn !== pcTurn) return;
  const host = el("input", { value: found[0]?.host ?? "", autocapitalize: "off", autocomplete: "off", spellcheck: false });
  const code = el("input", { inputMode: "numeric", maxLength: 6, autocomplete: "off" });
  const list = found.map((x) => {
    const b = el("button", { className: "big", textContent: x.name });
    b.classList.toggle("pick", x.host === host.value);
    b.onclick = () => {
      host.value = x.host;
      for (const y of list) y.classList.toggle("pick", y === b);
      code.focus();
    };
    return b;
  });
  if (!list.length) list.push(el("p", { className: "dim", textContent: t("PC를 찾지 못했습니다") }), el("button", { className: "big", textContent: t("다시 찾기"), onclick: () => pcOpen() }));
  const field = (name, input) => {
    const l = el("label", { className: "field" });
    l.append(el("span", { textContent: name }), input);
    return l;
  };
  const go = el("button", { className: "primary", textContent: t("연결") });
  go.onclick = async () => {
    go.disabled = true;
    try {
      await store.pcPair(host.value.trim(), code.value.trim());
      pcOpen();
    } catch (err) {
      toast(err?.code === 403 || err?.code === 429 ? t("숫자가 다릅니다") : t("연결하지 못했습니다"));
    }
    go.disabled = false;
  };
  body.replaceChildren(...list, field(t("주소:"), host), field(t("숫자:"), code), go);
}
async function pcShow(dir) {
  const turn = ++pcTurn;
  const body = $("pcBody");
  let list;
  try {
    list = await store.pcList(dir);
  } catch (err) {
    if (turn !== pcTurn) return;
    if (err?.code === 404 && dir) return pcShow(""); // the folder is gone
    toast(t("연결하지 못했습니다"));
    if (!store.pcNow()) pcOpen();
    return;
  }
  if (turn !== pcTurn) return;
  pcDir = dir;
  localStorage.setItem("kedit-pc-dir", dir);
  const parts = [];
  if (dir) {
    const b = el("button", { className: "ghost up", textContent: `‹ ${dir.split("/").pop()}` });
    b.onclick = () => pcShow(dir.split("/").slice(0, -1).join("/"));
    parts.push(b);
    if (pcNew) parts.push(el("button", { className: "primary", textContent: t("여기에 보내기"), onclick: (e) => pcPut(e.target, dir) }));
  }
  const rows = el("div", { className: "stack" });
  const find = el("input", { placeholder: t("검색"), className: "find", autocapitalize: "off", autocomplete: "off", spellcheck: false });
  const fill = () => {
    const k = find.value.trim().toLowerCase();
    rows.replaceChildren(
      ...list
        .filter((x) => (!pcNew || !x.song) && x.name.toLowerCase().includes(k))
        .map((x) => {
          const path = dir ? `${dir}/${x.name}` : x.name;
          const b = el("button", { className: x.song ? "big song" : "big", textContent: x.name });
          b.onclick = () => (x.song ? pcGet(b, path) : pcShow(path));
          return b;
        }),
    );
  };
  find.oninput = fill;
  fill();
  if (list.length > 12) parts.push(find);
  body.replaceChildren(...parts, rows);
  $("pc").scrollTop = 0;
}
async function pcGet(button, path) {
  for (const b of $("pcBody").querySelectorAll("button")) b.disabled = true;
  try {
    const sid = await store.pcTake(path, (i, n) => toast(t("올리는 중 {0}/{1}", i, n)));
    const song = (await listSongs()).find((x) => x.sid === sid);
    const charts = song.files.filter((f) => /\.kson$/i.test(f.name));
    if (charts.length === 1) return openRemote(song, charts[0]);
    const list = el("div", { className: "stack" });
    for (const f of charts) list.append(el("button", { className: "big song", textContent: f.name, onclick: () => openRemote(song, f) }));
    button.after(list);
    list.scrollIntoView({ block: "center" });
  } catch (err) {
    toast(err?.code === "nokson" ? t("kson 파일이 없습니다") : t("올리지 못했습니다"));
  } finally {
    for (const b of $("pcBody").querySelectorAll("button")) b.disabled = false;
  }
}
async function pcPut(button, dir) {
  button.disabled = true;
  toast(t("보내는 중"));
  try {
    await store.pcSendNew(pcNew, dir);
    pcNew = null;
    show("store");
    toast(t("PC에 보냈습니다"));
  } catch {
    toast(t("PC에 보내지 못했습니다"));
  }
  button.disabled = false;
}
if (inApp) {
  $("pcBtn").onclick = $("pcBtn2").onclick = () => ((pcNew = null), show("pc"));
  $("pcBack").onclick = () => show(pcNew ? "store" : "home");
  $("openKson").multiple = true;
  $("openKson").accept = $("storeUpload").accept = "";
  $("storeUploadDir").closest("label").classList.add("hidden");
  for (const id of window.KApp.web ? ["langBtn"] : ["pcBtn", "pcBtn2", "langBtn"]) $(id).classList.remove("hidden");
  store.turn().then((now) => {
    for (const [k, name] of [["l", t("가로")], ["p", t("세로")], ["a", t("자동 회전")]]) $("turnBtn").append(new Option(name, k, false, k === now));
    $("turnBtn").onchange = (e) => store.turn(e.target.value);
    $("turnBtn").classList.remove("hidden");
  }).catch(() => {});
  // opened from another app ("open with", share)
  window.__incoming = () => store.takeIncoming().then((files) => files.length && bringIn(files)).catch(() => toast(t("올리지 못했습니다")));
  window.__incoming();
}
for (const [k, name] of Object.entries(LANGS)) $("langBtn").append(new Option(name, k, false, k === lang));
$("langBtn").onchange = (e) => setLang(e.target.value);
window.__kedit = { get doc() { return doc; }, get pick() { return pick; }, view }; // for tests (view is mutated in place)
show("home");

// Android back button: leaves 테스트 플레이 (and only that) instead of closing the app page
// Phone 뒤로가기 (asked for): an open window closes first; on the editor it asks like 처음 화면 does;
// other screens go back to where they came from. Every screen but 처음 화면 keeps one history entry
// (the guard) so the back gesture never leaves the app with the work on screen.
window.addEventListener("popstate", () => {
  if (skipPop) {
    skipPop--;
    return;
  }
  goBack();
});
window.__back = () => {
  if (!$("home").classList.contains("hidden")) return false; // leave the app
  goBack();
  return true;
};
function goBack() {
  if (player?.game) return stopPlay(); // 테스트 플레이 has its own entry; we are back on the guard
  backGuard = false;
  const open = [...document.querySelectorAll(".sheet:not(.hidden)")];
  if (open.length) {
    open.at(-1).classList.add("hidden"); // the top one (later in the page)
    armBack();
    return;
  }
  if (player) {
    stopPlay();
    armBack();
    return;
  }
  const screen = ["form", "store", "pc", "meta", "editor"].find((id) => !$(id).classList.contains("hidden"));
  if (screen === "editor") {
    armBack();
    leaveEditor("home");
  } else if (screen === "meta") show("editor");
  else if (screen === "pc" && $("pcBody").querySelector(".up")) {
    armBack();
    $("pcBody").querySelector(".up").click(); // one folder up
  }
  else if (screen) show("home");
}

// Quick buttons down the left edge of the chart (asked for: menu → find → tap is too slow for these).
// Each one just presses the same button in the ≡ menu; pictures are K-Shoot Editor's where it has one.
const QUICK = [
  ["playBtn", t("재생"), "w3"], ["testPlayBtn", t("테스트 플레이"), "w4"], ["volBtn", t("재생 볼륨"), "w6"],
  ["stopTool", t("화면 정지"), "t14"], ["speedTool", t("채보 속도"), "t0"], ["camTool", t("카메라"), "t11"],
  ["commentTool", t("주석"), "t0"], ["slamTool", t("직각음"), "t8"], ["fxSeTool", t("칩 FX 효과음"), "t3"],
  ["aeTool", t("오디오 이펙트"), "t7"], ["layerBtn", t("레이어"), ""], ["redoBtn", t("다시 실행"), ""], ["saveBtn", t("저장"), ""],
  ["toStartBtn", t("시작 지점으로 이동"), ""], ["toEndBtn", t("끝 지점으로 이동"), ""], ["gotoBtn", t("마디 이동"), ""],
];
{
  const bar = document.createElement("div");
  bar.id = "qbar";
  bar.className = "qbar";
  for (const [id, name, icon] of QUICK) {
    const b = document.createElement("button");
    b.title = name;
    b.setAttribute("aria-label", name);
    if (icon) {
      const ic = document.createElement("span");
      ic.className = `ico q${icon}`;
      b.append(ic);
    } else b.textContent = { redoBtn: "↷", toStartBtn: t("시작"), toEndBtn: t("끝"), gotoBtn: t("마디") }[id] ?? name;
    b.onclick = () => $(id).click();
    bar.append(b);
  }
  $("editor").append(bar);
}

// ---------------------------------------------------------------- 속성 (K-Shoot Editor property panel)
// For the picked note: 레인 / Y / 길이 (+ FX long: 오디오 이펙트 종류 and 노트 개별 파라미터 덮어쓰기).
// For a picked LASER point: the segment from that point to the next (KSE edits segments):
// 레인 / Y / 길이 / 시작 X (%) / 끝 X (%) / 커브 a (%) / 커브 b (%) and the curve graph.
const LANE_NAME = { bt: ["BT-A", "BT-B", "BT-C", "BT-D"], fx: ["FX-L", "FX-R"] };
function propSeg(live) {
  const pts = absPts(live.sec);
  const i = live.idx + 1 < pts.length ? live.idx : live.idx - 1;
  return { pts, i };
}
function propRow(label, value, onSet, disabled) {
  const span = Object.assign(document.createElement("span"), { textContent: `${label}:` });
  const input = Object.assign(document.createElement("input"), { value: String(value), inputMode: "decimal", disabled: Boolean(disabled) });
  input.onchange = () => {
    const n = Number(input.value.replace(",", "."));
    if (!Number.isFinite(n) || !onSet(n)) toast(t("겹칩니다"));
    renderProp();
  };
  $("propBody").append(span, input);
}
function propText(label, text) {
  $("propBody").append(Object.assign(document.createElement("span"), { textContent: `${label}:` }), Object.assign(document.createElement("span"), { textContent: text }));
}
function propCommit(before, ok) {
  if (!ok) {
    restore(before);
    draw();
    return false;
  }
  commit(before);
  refreshKbar();
  return true;
}
function renderProp() {
  const live = pickLive();
  if (!live) return $("prop").classList.add("hidden");
  $("propBody").replaceChildren();
  $("propAe").classList.add("hidden");
  $("propCurve").classList.add("hidden");
  if (live.type === "note") {
    const { n, kind, lane } = live;
    propText(t("레인"), LANE_NAME[kind][lane]);
    propRow("Y", n.y, (v) => {
      const before = snapshot();
      const y = Math.round(v);
      if (y < 0) return false;
      live.arr.splice(live.arr.indexOf(n), 1);
      if (!canPlace(live.arr, y, n.l)) return propCommit(before, false);
      live.arr.push({ y, l: n.l });
      live.arr.sort((a, b) => a.y - b.y);
      if (kind === "fx") fxAttachMove(lane, n.y, { lane, y });
      pick = { ...pick, y };
      return propCommit(before, true);
    });
    propRow(t("길이"), n.l, (v) => {
      const before = snapshot();
      const l = Math.max(0, Math.round(v));
      live.arr.splice(live.arr.indexOf(n), 1);
      if (!canPlace(live.arr, n.y, l)) return propCommit(before, false);
      live.arr.push({ y: n.y, l });
      live.arr.sort((a, b) => a.y - b.y);
      return propCommit(before, true);
    });
    if (kind === "fx" && n.l > 0) renderPropAe(live);
  } else {
    const { sec, side } = live;
    const { pts, i } = propSeg(live);
    if (i < 0) return $("prop").classList.add("hidden");
    const a = pts[i];
    const b = pts[i + 1];
    const pct = (v) => Math.round(v * 1000) / 10;
    propText(t("레인"), side ? "LASER-R" : "LASER-L");
    const apply = (fn) => {
      const before = snapshot();
      const q = absPts(sec);
      if (fn(q) === false) return propCommit(before, false);
      for (let k = 1; k < q.length; k++) if (q[k].y < q[k - 1].y) return propCommit(before, false);
      // two points at one height = 직각; three would not be a LASER
      for (let k = 2; k < q.length; k++) if (q[k].y === q[k - 2].y) return propCommit(before, false);
      setAbs(sec, q);
      if (doc.lasers[side].some((o) => o !== sec && !(sectionEnd(o) < sec.y || o.y > sectionEnd(sec)))) return propCommit(before, false);
      pick = { ...pick, secY: sec.y };
      slamSoundsPrune();
      return propCommit(before, true);
    };
    // Y / 길이 as K-Shoot Editor does them: the segment comes loose from the rest of its LASER
    // (Y moves the whole segment; a shorter 길이 leaves the part after it where it was)
    const rebuild = (parts, keep) => {
      const before = snapshot();
      const made = parts.filter((ps) => ps.length >= 2).map((ps) => {
        const o = { w: sec.w, pts: [], dirty: true };
        setAbs(o, ps.map((p, k) => (k === ps.length - 1 ? { y: p.y, v: p.v } : { ...p })));
        return o;
      });
      const others = doc.lasers[side].filter((o) => o !== sec);
      const clash = made.some((m, k) =>
        others.some((o) => !(sectionEnd(o) < m.y || o.y > sectionEnd(m))) ||
        made.some((n, j) => j !== k && !(sectionEnd(n) < m.y || n.y > sectionEnd(m))));
      if (clash || made.some((m) => m.y < 0 || !validSection(m))) return propCommit(before, false);
      doc.lasers[side] = [...others, ...made].sort((x, y) => x.y - y.y);
      if (active?.sec === sec) active = null;
      const mine = made[keep.part];
      pick = { ...pick, secY: mine.y, idx: keep.idx };
      slamSoundsPrune();
      return propCommit(before, true);
    };
    propRow("Y", a.y, (v) => {
      const d = Math.round(v) - a.y;
      if (!d) return true;
      const left = pts.slice(0, i + 1);
      const seg = [{ ...a, y: a.y + d }, { ...b, y: b.y + d }];
      const right = pts.slice(i + 1);
      const parts = [left, seg, right];
      return rebuild(parts, { part: parts.filter((ps) => ps.length >= 2).indexOf(seg), idx: 0 });
    });
    propRow(t("길이"), b.y - a.y, (v) => {
      const l = Math.round(v);
      if (l < 0 || l === b.y - a.y) return l >= 0;
      const head = [...pts.slice(0, i + 1), { ...b, y: a.y + l }];
      const right = pts.slice(i + 1);
      const parts = i + 2 >= pts.length ? [head] : [head, right];
      return rebuild(parts, { part: 0, idx: i });
    });
    propRow(t("시작 X (%)"), pct(a.v), (v) => apply((q) => void (q[i].v = Math.min(1, Math.max(0, v / 100)))));
    propRow(t("끝 X (%)"), pct(b.v), (v) => apply((q) => void (q[i + 1].v = Math.min(1, Math.max(0, v / 100)))));
    const [ca, cb] = a.curve ?? [0, 0];
    const setCurve = (na, nb) => apply((q) => {
      if (na === nb) delete q[i].curve;
      else q[i].curve = [na, nb];
    });
    propRow(t("커브 a (%)"), pct(ca), (v) => setCurve(Math.min(1, Math.max(0, v / 100)), cb));
    propRow(t("커브 b (%)"), pct(cb), (v) => setCurve(ca, Math.min(1, Math.max(0, v / 100))));
    drawCurveBox($("propCurve"), ca, cb, (na, nb) => {
      setCurve(na, nb);
      renderProp();
    });
  }
}
// KSE's curve box: the segment from the top-left to the bottom-right corner, the handle at (1 - b, 1 - a)
function drawCurveBox(cv, ca, cb, setCurve) {
  cv.classList.remove("hidden");
  const g = cv.getContext("2d");
  const S = cv.width;
  const m = 12;
  const w = S - m * 2;
  g.fillStyle = "#222";
  g.fillRect(0, 0, S, S);
  g.strokeStyle = "#3a3a3a";
  g.lineWidth = 1;
  for (let k = 1; k < 10; k++) {
    g.beginPath();
    g.moveTo(m + (w * k) / 10, m);
    g.lineTo(m + (w * k) / 10, m + w);
    g.moveTo(m, m + (w * k) / 10);
    g.lineTo(m + w, m + (w * k) / 10);
    g.stroke();
  }
  const hx = m + (1 - cb) * w;
  const hy = m + (1 - ca) * w;
  g.strokeStyle = "#ddd";
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(m, m);
  if (ca === cb) g.lineTo(m + w, m + w);
  else g.quadraticCurveTo(hx, hy, m + w, m + w);
  g.stroke();
  g.fillStyle = "#ffeb00";
  g.beginPath();
  g.arc(hx, hy, 5, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = "#aaa";
  g.font = "10px sans-serif";
  g.fillText("a", m + w + 2, m);
  g.fillText("b", 2, m + w + 10);
  cv.onpointerdown = (e) => {
    const r = cv.getBoundingClientRect();
    const at = (ev) => {
      const x = ((ev.clientX - r.left) * (S / r.width) - m) / w;
      const y = ((ev.clientY - r.top) * (S / r.height) - m) / w;
      return [Math.round(Math.min(1, Math.max(0, 1 - y)) * 100) / 100, Math.round(Math.min(1, Math.max(0, 1 - x)) * 100) / 100];
    };
    cv.setPointerCapture(e.pointerId);
    cv.onpointerup = (ev) => {
      cv.onpointerup = null;
      const [na, nb] = at(ev);
      setCurve(na, nb);
    };
  };
}
// FX long: the effect at the note's start, and its per-note parameters ([y, {param: value}])
function fxEffectType(name) {
  const defs = getObjPath(doc.obj, ["audio", "audio_effect", "fx", "def"]);
  const list = Array.isArray(defs) ? defs : Object.entries(defs ?? {});
  return list.find(([n]) => n === name)?.[1]?.type ?? name;
}
function renderPropAe(live) {
  const { n, lane } = live;
  $("propAe").classList.remove("hidden");
  const ev = camGet("ae_fx", false) ?? {};
  let cur = null;
  for (const [name, lanes] of Object.entries(ev)) {
    const i = (lanes?.[lane] ?? []).findIndex((e) => itemY(e) === n.y);
    if (i >= 0) cur = { name, i, item: lanes[lane][i] };
  }
  const sel = $("propAeType");
  sel.replaceChildren(new Option(t("(없음)"), ""));
  for (const [label, type] of AE_PRESET_LIST.fx) sel.append(new Option(label, type));
  for (const name of aeNames("fx").filter((x) => !AE_PRESETS.includes(x))) sel.append(new Option(name, name));
  sel.value = cur?.name ?? "";
  const setItem = (name, params) => {
    const before = snapshot();
    const evs = camGet("ae_fx", true);
    if (cur) evs[cur.name][lane].splice(cur.i, 1);
    if (name) {
      const lanes = (evs[name] ??= [[], []]);
      (lanes[lane] ??= []).push(params && Object.keys(params).length ? [n.y, sortedV(params)] : n.y);
      lanes[lane].sort((x, y) => itemY(x) - itemY(y));
    }
    for (const f of Object.keys(evs)) if (evs[f].every((l) => !l?.length)) delete evs[f];
    markCam("ae_fx");
    propCommit(before, true);
    renderProp();
  };
  const params = cur && Array.isArray(cur.item) ? { ...cur.item[1] } : {};
  sel.onchange = () => setItem(sel.value, sel.value === cur?.name ? params : null);
  const box = $("propParams");
  box.replaceChildren();
  const type = cur ? fxEffectType(cur.name) : null;
  const names = (AE_TYPES[type] ?? []).map(([p]) => p);
  if (Object.keys(params).length) {
    box.append(Object.assign(document.createElement("span"), { className: "hd", textContent: t("이름") }), Object.assign(document.createElement("span"), { className: "hd", textContent: t("값") }), document.createElement("span"));
  }
  for (const [pName, pVal] of Object.entries(params)) {
    const ps = document.createElement("select");
    for (const q of new Set([pName, ...names])) ps.append(new Option(q, q));
    ps.value = pName;
    const pv = Object.assign(document.createElement("input"), { value: pVal });
    const del = Object.assign(document.createElement("button"), { textContent: "✕" });
    ps.onchange = () => {
      const next = { ...params };
      delete next[pName];
      next[ps.value] = pVal;
      setItem(cur.name, next);
    };
    pv.onchange = () => setItem(cur.name, { ...params, [pName]: pv.value.trim() });
    del.onclick = () => {
      const next = { ...params };
      delete next[pName];
      setItem(cur.name, next);
    };
    box.append(ps, pv, del);
  }
  $("propParamAdd").disabled = !cur || !names.some((q) => !(q in params));
  $("propParamAdd").onclick = () => {
    const q = names.find((x) => !(x in params));
    if (!q) return;
    const def = (AE_TYPES[type] ?? []).find(([p]) => p === q)?.[2] ?? "";
    setItem(cur.name, { ...params, [q]: def });
  };
}
$("sProp").onclick = () => {
  if (!pickLive()) return;
  renderProp();
  $("prop").classList.remove("hidden");
};
$("propClose").onclick = () => $("prop").classList.add("hidden");

// ---------------------------------------------------------------- camera point window (K-Shoot Editor's)
// 값 · 즉시 변경 (값 (변경 후)) · 커브 사용 (커브 a / b + graph). 기울기 이펙트: 자동 기울기 (종류) or
// 수동 기울기 (값 in %, 100% = the left LASER at the right end). kson: [y, v | [v, vf], [a, b]?];
// tilt: "type" | v | [v, vf] | [v, "type"] | [v, [a, b]] | [[v, vf], [a, b]].
const TILT_TYPES = [["normal", t("일반")], ["bigger", t("크게")], ["biggest", t("가장 크게")], ["keep_normal", t("유지 (일반)")], ["keep_bigger", t("유지 (크게)")], ["keep_biggest", t("유지 (가장 크게)")], ["zero", "0"]];
function camParse(key, item) {
  const x = item[1];
  if (key === "tilt") {
    if (typeof x === "string") return { auto: x };
    if (typeof x === "number") return { v: x };
    if (Array.isArray(x[0])) return { v: x[0][0], vf: x[0][1], curve: x[1] };
    if (Array.isArray(x[1])) return { v: x[0], curve: x[1] };
    return { v: x[0], vf: x[1] };
  }
  return Array.isArray(x) ? { v: x[0], vf: x[1], curve: item[2] } : { v: x, curve: item[2] };
}
function camBuild(key, y, st) {
  if (key === "tilt") {
    if (st.auto) return [y, st.auto];
    const v = st.vf !== undefined ? [st.v, st.vf] : st.v;
    return [y, st.curve ? [v, st.curve] : v];
  }
  const v = st.vf !== undefined ? [st.v, st.vf] : st.v;
  return st.curve ? [y, v, st.curve] : [y, v];
}
let camDlg = null; // { key, at, hit, st }
// the same KSE window serves 채보 속도 (beat.scroll_speed, written in %: 속도 (%):)
const dlgK = (key) => (key === "tilt" || key === "scroll_speed" ? 100 : 1);
function dlgList(key) {
  if (key !== "scroll_speed") return camGet(key, true);
  const b = beatOf();
  return (b.scroll_speed ??= [[0, 1.0]]);
}
function dlgMark(key) {
  if (key === "scroll_speed") doc.beatDirty = true;
  else markCam(key);
}
function speedAt(p) {
  let cur = 1;
  for (const it of doc.obj.beat?.scroll_speed ?? []) if (it[0] <= p) cur = Array.isArray(it[1]) ? it[1][1] : it[1];
  return cur;
}
function openCamDlg(key, py, hit) {
  const speed = key === "scroll_speed";
  const list = speed ? doc.obj.beat?.scroll_speed ?? [] : camGet(key, false) ?? [];
  const st = hit >= 0 ? camParse(key, list[hit]) : { v: speed ? speedAt(py) : camAt(key, py) };
  if (key === "tilt" && hit < 0) st.v = 0;
  camDlg = { key, at: hit >= 0 ? list[hit][0] : py, hit, st: { ...st } };
  $("cdTitle").textContent = speed ? t("채보 속도") : $("camParam").selectedOptions[0].textContent;
  $("cdVL").textContent = speed ? t("속도 (%):") : t("값:");
  $("cdVfL").textContent = speed ? t("속도 (%)(변경 후):") : t("값 (변경 후):");
  $("cdDel").classList.toggle("hidden", hit < 0 || (speed && list[hit][0] === 0));
  renderCamDlg();
  $("camDlg").classList.remove("hidden");
}
function renderCamDlg() {
  const { key, st } = camDlg;
  const tilt = key === "tilt";
  const k = dlgK(key); // 수동 기울기 and 채보 속도 are written in %
  $("cdTilt").classList.toggle("hidden", !tilt);
  $("cdAuto").checked = Boolean(st.auto);
  $("cdManual").checked = !st.auto;
  const auto = tilt && Boolean(st.auto);
  for (const id of ["cdTypeL", "cdType"]) $(id).classList.toggle("hidden", !auto);
  $("cdType").replaceChildren(...TILT_TYPES.map(([v, t]) => new Option(t, v)));
  if (auto) $("cdType").value = st.auto;
  for (const id of ["cdVL", "cdV", "cdNowL", "cdCurveL"]) $(id).classList.toggle("hidden", auto);
  $("cdHint").classList.toggle("hidden", !tilt || auto);
  $("cdV").value = auto ? "" : String(+((st.v ?? 0) * k).toFixed(4));
  $("cdNow").checked = st.vf !== undefined;
  const now = !auto && st.vf !== undefined;
  for (const id of ["cdVfL", "cdVf"]) $(id).classList.toggle("hidden", !now);
  if (now) $("cdVf").value = typeof st.vf === "number" ? String(+(st.vf * k).toFixed(4)) : "";
  $("cdCurve").checked = Boolean(st.curve);
  const cur = !auto && Boolean(st.curve);
  for (const id of ["cdAL", "cdA", "cdBL", "cdB"]) $(id).classList.toggle("hidden", !cur);
  $("cdCurveBox").classList.toggle("hidden", !cur);
  if (cur) {
    $("cdA").value = String(Math.round(st.curve[0] * 1000) / 10);
    $("cdB").value = String(Math.round(st.curve[1] * 1000) / 10);
    drawCurveBox($("cdCurveBox"), st.curve[0], st.curve[1], (a, b) => {
      st.curve = [a, b];
      renderCamDlg();
    });
  }
}
const cdNum = (id, k = 1) => {
  const n = Number($(id).value.replace(",", "."));
  return Number.isFinite(n) ? n / k : null;
};
$("cdAuto").onchange = () => {
  camDlg.st = { auto: "normal" };
  renderCamDlg();
};
$("cdManual").onchange = () => {
  camDlg.st = { v: 0 };
  renderCamDlg();
};
$("cdType").onchange = () => (camDlg.st.auto = $("cdType").value);
$("cdNow").onchange = () => {
  const k = dlgK(camDlg.key);
  camDlg.st.v = cdNum("cdV", k) ?? 0;
  if ($("cdNow").checked) camDlg.st.vf = camDlg.st.v;
  else delete camDlg.st.vf;
  renderCamDlg();
};
$("cdCurve").onchange = () => {
  const k = dlgK(camDlg.key);
  camDlg.st.v = cdNum("cdV", k) ?? 0;
  if ($("cdNow").checked) camDlg.st.vf = cdNum("cdVf", k) ?? camDlg.st.v;
  if ($("cdCurve").checked) camDlg.st.curve = [0, 0];
  else delete camDlg.st.curve;
  renderCamDlg();
};
for (const id of ["cdA", "cdB"])
  $(id).onchange = () => {
    const a = cdNum("cdA", 100);
    const b = cdNum("cdB", 100);
    if (a === null || b === null) return renderCamDlg();
    camDlg.st.curve = [Math.min(1, Math.max(0, a)), Math.min(1, Math.max(0, b))];
    renderCamDlg();
  };
function closeCamDlg() {
  $("camDlg").classList.add("hidden");
  camDlg = null;
}
$("cdCancel").onclick = closeCamDlg;
$("cdDel").onclick = () => {
  const { key, hit } = camDlg;
  const before = snapshot();
  dlgList(key).splice(hit, 1);
  dlgMark(key);
  commit(before);
  closeCamDlg();
};
$("cdOk").onclick = () => {
  const { key, at, hit, st } = camDlg;
  const k = dlgK(key);
  const out = { ...st };
  if (!out.auto) {
    const v = cdNum("cdV", k);
    if (v === null) return toast($("cdTitle").textContent);
    out.v = v;
    if ($("cdNow").checked) {
      const vf = cdNum("cdVf", k);
      if (vf === null) return toast($("cdTitle").textContent);
      out.vf = vf;
    } else delete out.vf;
    if (!$("cdCurve").checked || (out.curve && out.curve[0] === out.curve[1] && out.curve[0] === 0)) delete out.curve;
  }
  const before = snapshot();
  const arr = dlgList(key);
  const item = camBuild(key, at, out);
  if (hit >= 0) arr[hit] = item;
  else arr.push(item);
  arr.sort((a, b) => a[0] - b[0]);
  dlgMark(key);
  commit(before);
  closeCamDlg();
};

// 도구별 배경색 (KSE: BT #1e240c, FX #242003, LASER L #021822 / R #22021c, 화면 정지 #240000 …) — 넣었다가 사용자 결정으로 뺌 (b466923 참고)

// ---------------------------------------------------------------- graph mode (K-Shoot Editor, measured)
// With the camera tool on 기울기 / 레인 확대 / 레인 좌우 이동, each column gets a band 6 lanes wide
// (the 4 lanes and one more on each side) and the value as a 3px line; every point also gets a 1px line
// across the band. Scale: 기울기 100% = 2.25 lanes, 레인 확대 / 좌우 이동 / 중앙 분리 100 and 회전 각도 100° = 1.5 lanes from the middle.
// Both 레인 확대 lines show together (상단 over 하단). 다른 것을 흐리게 하는 것은 하지 않음 (사용자 결정).
const GRAPH = {
  tilt: { band: "#002018", lines: [["tilt", "#00b43c"]], unit: 2.25 },
  zoom_top: { band: "#000418", lines: [["zoom_bottom", "#f06450"], ["zoom_top", "#5064f0"]], unit: 0.015 },
  zoom_bottom: { band: "#000418", lines: [["zoom_bottom", "#f06450"], ["zoom_top", "#5064f0"]], unit: 0.015 },
  zoom_side: { band: "#001800", lines: [["zoom_side", "#78f064"]], unit: 0.015 },
  center_split: { band: "#02151a", lines: [["center_split", "#64c8f0"]], unit: 0.015 },
  rotation_deg: { band: "#021515", lines: [["rotation_deg", "#50c8b4"]], unit: 0.015 },
};
function graphMode() {
  if (view.tool !== "camera") return null;
  return GRAPH[$("camParam").value] ?? null;
}
// [y, start value, end value (after 즉시 변경), curve to the next point]; 기울기 words count as 0
function graphPoints(key) {
  return (camGet(key, false) ?? []).map((it) => {
    const st = camParse(key, it);
    const v = typeof st.v === "number" ? st.v : 0;
    const vf = typeof st.vf === "number" ? st.vf : v;
    return [it[0], v, vf, st.curve];
  });
}
function paintGraph(graph, left, laneW) {
  const mid = left + laneW * 2;
  const top = yToPulse(0);
  const bottom = yToPulse(H);
  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  ctx.beginPath();
  ctx.rect(left - laneW, 0, laneW * 6, H);
  ctx.clip();
  for (const [key, color] of graph.lines) {
    const pts = graphPoints(key);
    if (!pts.length) continue;
    const X = (v) => mid + v * graph.unit * laneW;
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.lineJoin = "round";
    ctx.beginPath();
    const at = (p) => pulseToY(p);
    // before the first point and after the last the value stays
    ctx.moveTo(X(pts[0][1]), at(Math.min(bottom, pts[0][0])));
    ctx.lineTo(X(pts[0][1]), at(pts[0][0]));
    for (let i = 0; i < pts.length; i++) {
      const [y, v, vf, curve] = pts[i];
      if (vf !== v) ctx.lineTo(X(vf), at(y));
      const next = pts[i + 1];
      if (!next) {
        ctx.lineTo(X(vf), at(Math.max(top, y) + 1));
        break;
      }
      if (next[0] < bottom || y > top) {
        const k = curve ? 24 : 1;
        for (let j = 1; j <= k; j++) {
          const t = j / k;
          ctx.lineTo(X(vf + (next[1] - vf) * curveAt(curve, t)), at(y + (next[0] - y) * t));
        }
      } else ctx.lineTo(X(next[1]), at(next[0]));
    }
    ctx.stroke();
    for (const [y] of pts) {
      const yy = Math.round(at(y));
      if (yy >= -1 && yy <= H + 1) ctx.fillRect(left - laneW, yy, laneW * 6, 1);
    }
  }
  ctx.restore();
}
