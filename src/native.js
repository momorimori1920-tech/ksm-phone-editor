// Bridge to the Android app (window.KApp, see app/). Calls run on a background thread there and
// come back through window.__kapp. In a normal browser KApp is absent and none of this is loaded.
const waiting = new Map();
let seq = 0;
window.__kapp = (id, ok, text) => {
  const w = waiting.get(id);
  waiting.delete(id);
  if (w) ok ? w.done(text) : w.fail(new Error(text));
};
export function native(method, ...args) {
  return new Promise((done, fail) => {
    const id = ++seq;
    waiting.set(id, { done, fail });
    window.KApp.call(id, method, args.map(String).join("\u0001"));
  });
}
const CHUNK = 3 * 256 * 1024; // a multiple of 3, so the base64 pieces join cleanly
function b64(u8) {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}
// blob: anything with .size and .slice(). Written under a temporary name first, so a half-written file never shows.
export async function writeBlob(dir, name, blob) {
  if (window.KApp.put) return window.KApp.put(dir, name, blob); // iPhone web app (iphone/phone.js)
  if (!blob.size) await native("write", dir, name, "", "new");
  for (let at = 0; at < blob.size; at += CHUNK) {
    const u8 = new Uint8Array(await blob.slice(at, at + CHUNK).arrayBuffer());
    await native("write", dir, name, b64(u8), at ? "more" : "new");
  }
  await native("done", dir, name);
}
