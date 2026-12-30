// Server storage (Vercel Blob). Layout: songs/<sid>/<ver>/<file>
//   sid = <base36 time>~<title>, ver "0" = uploaded from PC, "v<ms>" = saved from the editor.
import { makeZip } from "./zip.js";

const CLIENT = "https://esm.sh/@vercel/blob@2.9.0/client";

export async function listSongs() {
  const res = await fetch("api/songs", { cache: "no-store" });
  if (!res.ok) throw new Error(`list ${res.status}`);
  const { files } = await res.json();
  const songs = new Map();
  for (const f of files) {
    const [, sid, ver, name] = f.path.split("/");
    if (!name) continue;
    let s = songs.get(sid);
    if (!s) songs.set(sid, (s = { sid, title: sid.slice(sid.indexOf("~") + 1), files: new Map() }));
    const prev = s.files.get(name);
    if (!prev || ver > prev.ver) s.files.set(name, { name, ver, url: f.url, size: f.size });
  }
  return [...songs.values()]
    .map((s) => ({ ...s, files: [...s.files.values()].sort((a, b) => a.name.localeCompare(b.name)) }))
    .sort((a, b) => (a.sid < b.sid ? 1 : -1));
}

function safeTitle(t) {
  return (t || "").replace(/[\/\\?#%~\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "untitled";
}
function safeName(n) {
  return n.replace(/[\/\\?#%\u0000-\u001f]/g, "_");
}

async function put(path, body) {
  const { upload } = await import(CLIENT);
  return upload(path, body, { access: "public", handleUploadUrl: "api/upload" });
}

// files: File[] from the PC; needs at least one .kson
export async function uploadSong(files, onStep) {
  const ksons = files.filter((f) => /\.kson$/i.test(f.name));
  if (!ksons.length) throw Object.assign(new Error("no kson"), { code: "nokson" });
  let title = "";
  try {
    title = JSON.parse((await ksons[0].text()).replace(/^﻿/, "")).meta?.title || "";
  } catch {}
  const sid = `${Date.now().toString(36)}~${safeTitle(title || ksons[0].name.replace(/\.kson$/i, ""))}`;
  let i = 0;
  for (const f of files) {
    onStep?.(++i, files.length);
    await put(`songs/${sid}/0/${safeName(f.name)}`, f);
  }
  return sid;
}

// Files picked as a folder (webkitRelativePath "parent/song/x.ogg" or "song/x.ogg"): one song per folder
// that holds a .kson, with every file of that folder (audio, jacket, key sounds). Folders without .kson are skipped.
export function songFolders(files) {
  const dirs = new Map();
  for (const f of files) {
    const rel = f.webkitRelativePath || f.name;
    const dir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
    if (!dirs.has(dir)) dirs.set(dir, []);
    dirs.get(dir).push(f);
  }
  const songs = [];
  let skipped = 0;
  for (const [dir, list] of [...dirs].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (list.some((f) => /\.kson$/i.test(f.name))) songs.push({ dir, files: list });
    else skipped++;
  }
  return { songs, skipped };
}

export async function saveChart(sid, name, text) {
  await put(`songs/${sid}/v${Date.now()}/${name}`, new Blob([text], { type: "application/json" }));
  await post({ action: "prune", sid, name });
}

export async function deleteSong(sid) {
  await post({ action: "delete", sid });
}

async function post(body) {
  const res = await fetch("api/songs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`songs ${res.status}`);
  return res.json();
}

export async function fetchText(url) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`get ${res.status}`);
  return res.text();
}

export async function audioSeconds(url) {
  return new Promise((resolve) => {
    const a = new Audio();
    a.preload = "metadata";
    const done = (v) => {
      clearTimeout(t);
      a.removeAttribute("src");
      resolve(v);
    };
    const t = setTimeout(() => done(0), 8000);
    a.onloadedmetadata = () => done(Number.isFinite(a.duration) ? a.duration : 0);
    a.onerror = () => done(0);
    a.src = url;
  });
}

export async function downloadSong(song) {
  const entries = [];
  for (const f of song.files) {
    const res = await fetch(f.url, { cache: "no-store" });
    if (!res.ok) throw new Error(`get ${res.status}`);
    entries.push({ name: `${song.title}/${f.name}`, data: new Uint8Array(await res.arrayBuffer()) });
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(makeZip(entries));
  a.download = `${song.title}.zip`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
