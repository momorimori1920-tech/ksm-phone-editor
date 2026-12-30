// 보관함 of the Android app: songs live on the phone, nothing goes to a server.
// Same exports as store.js, plus the PC link. On the phone a song is <id>/meta.json and plain blobs:
//   meta = { title, files: { name: { b, size } }, pc?: { id, dir, files: { name: { path, hash, dirty } } } }
// `name` is the file name exactly as the chart writes it (may be "..\..\other song\bgm.ogg").
import { native, writeBlob } from "./native.js";
import { makeZip } from "./zip.js";
import { readZip } from "./unzip.js";
import { songFolders } from "./store.js";
export { songFolders };

// screen direction kept by the app: "l" across (default), "p" upright, "a" as the phone; "" only asks
export const turn = (v = "") => native("turn", v);

const KEEP = /\.(kson|ogg|mp3|wav|flac|m4a|opus|png|jpe?g|gif|bmp)$/i;
const KSON = /\.kson$/i;
const url = (id, b) => new URL(`song/${id}/${b}`, location.href).href;
let count = 0;
const fresh = () => Date.now().toString(36) + (count++).toString(36).padStart(3, "0");
const blobName = (name) => `${fresh()}.${(name.match(/\.([a-z0-9]+)$/i)?.[1] ?? "bin").toLowerCase()}`;
const metas = new Map();
const text = (s) => new Blob([s]);
const putMeta = (id, meta) => {
  metas.set(id, meta);
  return writeBlob(id, "meta.json", text(JSON.stringify(meta)));
};

export async function listSongs() {
  metas.clear();
  for (const { id, meta } of JSON.parse(await native("list"))) metas.set(id, meta);
  return [...metas]
    .map(([sid, m]) => ({
      sid,
      title: m.title,
      pc: m.pc,
      waiting: Object.values(m.pc?.files ?? {}).some((f) => f.dirty),
      files: Object.entries(m.files).map(([name, f]) => ({ name, url: url(sid, f.b), size: f.size })).sort((a, b) => a.name.localeCompare(b.name)),
    }))
    .sort((a, b) => (a.sid < b.sid ? 1 : -1));
}
async function metaOf(sid) {
  if (!metas.has(sid)) await listSongs();
  const m = metas.get(sid);
  if (!m) throw new Error("no song");
  return m;
}

async function titleFrom(files) {
  const f = files.find((x) => KSON.test(x.name));
  try {
    return JSON.parse((await (await f.blob()).text()).replace(/^\uFEFF/, "")).meta?.title || "";
  } catch {
    return "";
  }
}
// files: [{ name, blob(): Promise<Blob> }]
async function addSong(files, onStep) {
  const id = fresh();
  const meta = { title: (await titleFrom(files)) || files.find((f) => KSON.test(f.name)).name.replace(KSON, ""), files: {} };
  try {
    let i = 0;
    for (const f of files) {
      onStep?.(++i, files.length);
      const data = await f.blob();
      const b = blobName(f.name);
      await writeBlob(id, b, data);
      meta.files[f.name] = { b, size: data.size };
    }
    await putMeta(id, meta); // last: without it the song does not exist
  } catch (e) {
    await native("delete", id).catch(() => {});
    throw e;
  }
  return id;
}
const nokson = () => Object.assign(new Error("no kson"), { code: "nokson" });
export async function uploadSong(files, onStep) {
  const list = files.filter((f) => KEEP.test(f.name)).map((f) => ({ name: f.name, blob: async () => f }));
  if (!list.some((f) => KSON.test(f.name))) throw nokson();
  return addSong(list, onStep);
}
// Picked or received files: zips open into one song per folder with a .kson; loose files make one song.
export async function importFiles(files, lang, onStep) {
  const songs = [];
  const loose = [];
  for (const f of files) {
    if (!/\.zip$/i.test(f.name)) {
      if (KEEP.test(f.name)) loose.push({ name: f.name, blob: async () => f });
      continue;
    }
    const list = (await readZip(f, lang)).filter((x) => KEEP.test(x.name) && !/(^|\/)(__MACOSX|\._)/.test(x.name));
    const all = new Map(list.map((x) => [x.name.toLowerCase(), x]));
    for (const s of songFolders(list.map((x) => ({ name: x.name.split("/").pop(), webkitRelativePath: x.name, x }))).songs) {
      const out = s.files.map((y) => ({ name: y.name, blob: y.x.blob }));
      const have = new Set(out.map((y) => y.name.toLowerCase()));
      for (const k of s.files.filter((y) => KSON.test(y.name))) {
        for (const ref of await refsOf(await k.x.blob())) {
          const hit = have.has(ref.toLowerCase()) ? null : all.get(join(s.dir, ref).toLowerCase());
          if (hit) {
            have.add(ref.toLowerCase());
            out.push({ name: ref, blob: hit.blob });
          }
        }
      }
      songs.push(out);
    }
  }
  if (loose.some((f) => KSON.test(f.name))) songs.push(loose);
  if (!songs.length) throw nokson();
  const total = songs.reduce((n, s) => n + s.length, 0);
  let done = 0;
  const ids = [];
  for (const s of songs) ids.push(await addSong(s, () => onStep?.(++done, total)));
  return ids;
}
async function refsOf(blob) {
  try {
    const a = JSON.parse((await blob.text()).replace(/^\uFEFF/, "")).audio ?? {};
    return [a.bgm?.filename, ...Object.keys(a.key_sound?.fx?.chip_event ?? {}), ...Object.keys(a.key_sound?.laser?.slam_event ?? {})].filter(Boolean);
  } catch {
    return [];
  }
}
function join(dir, ref) {
  const out = dir ? dir.split("/") : [];
  for (const p of ref.replaceAll("\\", "/").split("/")) {
    if (p === "..") out.pop();
    else if (p !== ".") out.push(p);
  }
  return out.join("/");
}

export async function saveChart(sid, name, body) {
  const meta = await metaOf(sid);
  const old = meta.files[name]?.b;
  const b = blobName(name);
  const data = text(body);
  await writeBlob(sid, b, data);
  meta.files[name] = { b, size: data.size };
  if (meta.pc) meta.pc.files[name] = { path: `${meta.pc.dir}/${name}`, hash: "", ...meta.pc.files[name], dirty: true };
  await putMeta(sid, meta);
  if (old) await native("remove", sid, old).catch(() => {});
}
export const deleteSong = async (sid) => {
  await native("delete", sid);
  metas.delete(sid);
};
const get = async (u) => {
  const r = await fetch(u, { cache: "no-store" });
  if (!r.ok) throw new Error(`get ${r.status}`);
  return r;
};
export const fetchText = async (u) => (await get(u)).text();
export async function audioSeconds(u) {
  try {
    const c = new OfflineAudioContext(1, 1, 44100);
    const late = new Promise((_, no) => setTimeout(no, 10000)); // a phone that cannot read the file must still open the chart
    return (await Promise.race([c.decodeAudioData(await (await get(u)).arrayBuffer()), late])).duration;
  } catch {
    return 0;
  }
}
const safe = (s) => s.replace(/[\/\\:*?"<>|\u0000-\u001f]/g, "_").replace(/[. ]+$/, "").trim().slice(0, 60) || "song";
// Hands a zip of the song to the phone's share sheet (Discord, Drive, "save to files" …)
export async function downloadSong(song) {
  const entries = [];
  const root = safe(song.title);
  for (const f of song.files) entries.push({ name: "", data: new Uint8Array(await (await get(f.url)).arrayBuffer()) });
  // files the chart takes from other folders are put beside it, and the chart is pointed there
  const flat = new Map();
  for (const f of song.files) if (/[\/\\]/.test(f.name)) flat.set(f.name, f.name.replaceAll("\\", "/").split("/").pop());
  for (const [i, f] of song.files.entries()) {
    entries[i].name = `${root}/${flat.get(f.name) ?? f.name}`;
    if (KSON.test(f.name) && flat.size) {
      let s = new TextDecoder("utf-8", { ignoreBOM: true }).decode(entries[i].data);
      for (const [from, to] of flat) s = s.replaceAll(JSON.stringify(from), () => JSON.stringify(to));
      entries[i].data = new TextEncoder().encode(s);
    }
  }
  const zip = `${root}.zip`;
  await writeBlob("out", zip, makeZip(entries));
  await native("share", zip);
}

// ---------------------------------------------------------------- PC link (ksmlink on the PC)
const PCS = "kedit-pc"; // { id, name, host, token }
let pc = null;
try {
  pc = JSON.parse(localStorage.getItem(PCS));
} catch {}
const keepPc = (v) => {
  pc = v;
  if (v) localStorage.setItem(PCS, JSON.stringify(v));
  else localStorage.removeItem(PCS);
};
export const pcNow = () => pc;
async function http(method, path, body = "", host = pc.host, token = pc.token) {
  const r = await native("http", method, `http://${host}${path}`, token, body);
  const cut = r.indexOf("\n");
  const status = Number(r.slice(0, cut));
  let data = null;
  try {
    data = JSON.parse(r.slice(cut + 1));
  } catch {}
  return { status, data };
}
const q = encodeURIComponent;
// PCs answering on this Wi-Fi: [{ id, name, host }]
export async function pcFind() {
  return JSON.parse(await native("discover")).map((x) => ({ id: x.data.id, name: x.data.name, host: `${x.ip}:${x.data.port}` }));
}
// The known PC, at its address now (addresses change). null = off or another network.
export async function pcReach() {
  if (!pc) return null;
  const hello = await http("GET", "/hello").catch(() => null);
  if (hello?.data?.id === pc.id) return pc;
  const hit = (await pcFind().catch(() => [])).find((x) => x.id === pc?.id);
  if (!hit) return null;
  keepPc({ ...pc, host: hit.host });
  return pc;
}
export async function pcPair(host, code) {
  if (!/:\d+$/.test(host)) host += ":42619";
  const r = await http("POST", "/pair", JSON.stringify({ code, device: "" }), host, "-");
  if (r.status !== 200) throw Object.assign(new Error("pair"), { code: r.status });
  keepPc({ id: r.data.id, name: r.data.name, host, token: r.data.token });
}
export const pcForget = () => keepPc(null);
const need = (r) => {
  if (r.status === 401) keepPc(null);
  if (r.status !== 200) throw Object.assign(new Error(`pc ${r.status}`), { code: r.status });
  return r.data;
};
export const pcList = async (dir) => need(await http("GET", `/ls?dir=${q(dir)}`));

// PC folder -> phone. A song taken before is refreshed in place; charts changed here and not sent yet are kept.
export async function pcTake(dir, onStep) {
  const list = need(await http("GET", `/song?dir=${q(dir)}`));
  await listSongs();
  const known = [...metas].find(([, m]) => m.pc?.id === pc.id && m.pc.dir === dir);
  const id = known?.[0] ?? fresh();
  const old = known?.[1];
  const meta = { title: "", files: {}, pc: { id: pc.id, dir, files: {} } };
  const made = [];
  try {
    let i = 0;
    for (const f of list) {
      onStep?.(++i, list.length);
      const was = old?.files[f.name];
      const link = old?.pc.files[f.name];
      if (was && (link?.dirty || (f.hash ? link?.hash === f.hash : was.size === f.size))) {
        meta.files[f.name] = was;
        meta.pc.files[f.name] = link ?? { path: f.path };
        continue;
      }
      const b = blobName(f.name);
      made.push(b);
      const [status, size, hash] = (await native("download", `http://${pc.host}/get?path=${q(f.path)}`, pc.token, id, b)).split("\n");
      if (status !== "200") throw new Error(`pc ${status}`);
      meta.files[f.name] = { b, size: Number(size) };
      meta.pc.files[f.name] = f.hash ? { path: f.path, hash } : { path: f.path };
    }
    for (const [name, f] of Object.entries(old?.files ?? {})) if (!meta.files[name] && old.pc.files[name]?.dirty) (meta.files[name] = f), (meta.pc.files[name] = old.pc.files[name]);
    const ks = Object.keys(meta.files).find((n) => KSON.test(n));
    if (!ks) throw nokson();
    meta.title = old?.title || JSON.parse((await fetchText(url(id, meta.files[ks].b))).replace(/^\uFEFF/, "")).meta?.title || dir.split("/").pop();
    await putMeta(id, meta);
  } catch (e) {
    if (old) for (const b of made) await native("remove", id, b).catch(() => {});
    else await native("delete", id).catch(() => {});
    throw e;
  }
  const used = new Set(Object.values(meta.files).map((f) => f.b));
  for (const f of Object.values(old?.files ?? {})) if (!used.has(f.b)) await native("remove", id, f.b).catch(() => {});
  return id;
}

// Unsent charts of a song -> PC. ask(name) decides when the PC's file changed since we took it.
// -> "sent" | "none" | "kept" (the user said no) ; throws when the PC cannot be reached
let sending = Promise.resolve();
export function pcSend(sid, ask) {
  const run = sending.then(() => send(sid, ask));
  sending = run.catch(() => {});
  return run;
}
async function send(sid, ask) {
  const meta = await metaOf(sid);
  if (!pc || meta.pc?.id !== pc.id) return "none";
  const todo = Object.entries(meta.pc.files).filter(([name, f]) => f.dirty && meta.files[name]);
  let result = "none";
  for (const [name, link] of todo) {
    const { b } = meta.files[name];
    const up = async (force) => {
      const r = await native("upload", `http://${pc.host}/put?path=${q(link.path)}&base=${link.hash || ""}${force ? "&force=1" : ""}`, pc.token, sid, b);
      return { status: Number(r.slice(0, r.indexOf("\n"))), data: JSON.parse(r.slice(r.indexOf("\n") + 1) || "null") };
    };
    let r = await up(false);
    if (r.status === 409) {
      if (!(await ask(name))) {
        result = "kept";
        continue;
      }
      r = await up(true);
    }
    const { hash } = need(r);
    const now = await metaOf(sid); // saved again while sending? then it stays marked
    now.pc.files[name] = { ...now.pc.files[name], hash, dirty: now.files[name].b !== b };
    await putMeta(sid, now);
    if (result === "none") result = "sent";
  }
  return result;
}
// A song made on the phone -> a new folder on the PC, inside `into`
export async function pcSendNew(sid, into) {
  const meta = await metaOf(sid);
  const base = `${into}/${safe(meta.title)}`;
  let dir = base;
  const taken = new Set(need(await http("GET", `/ls?dir=${q(into)}`)).map((x) => x.name.toLowerCase()));
  for (let i = 2; taken.has(dir.split("/").pop().toLowerCase()); i++) dir = `${base} (${i})`;
  const files = {};
  const list = Object.entries(meta.files).filter(([n]) => !/[\/\\]/.test(n) && /\.(kson|ogg|mp3|wav|flac|m4a|opus)$/i.test(n));
  for (const [name, f] of list.sort(([a], [b]) => KSON.test(a) - KSON.test(b))) { // the chart last, so KSM never sees it without its song
    const r = await native("upload", `http://${pc.host}/put?path=${q(`${dir}/${name}`)}&base=`, pc.token, sid, f.b);
    const { hash } = need({ status: Number(r.slice(0, r.indexOf("\n"))), data: JSON.parse(r.slice(r.indexOf("\n") + 1) || "null") });
    files[name] = KSON.test(name) ? { path: `${dir}/${name}`, hash } : { path: `${dir}/${name}` };
  }
  meta.pc = { id: pc.id, dir, files };
  await putMeta(sid, meta);
  return dir;
}

// Files another app handed to us ("open with" / share)
export async function takeIncoming() {
  const out = [];
  for (const f of JSON.parse(await native("incoming"))) out.push(new File([await (await get(`incoming/${f.at}`)).blob()], f.name));
  return out;
}
