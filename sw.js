// Offline: cache the app shell; update in the background when online.
const CACHE = "kedit-v34";
const FILES = ["./", "index.html", "manifest.webmanifest", "icon-192.png", "icon-512.png",
  "src/style.css", "src/app.js", "src/kson.js", "src/timing.js", "src/store.js", "src/zip.js",
  "skin/note.gif", "skin/note2.gif", "skin/lnote.gif", "skin/lnote2.gif", "skin/lnote2_se.gif", "skin/laser.gif", "skin/spin.gif", "skin/stop.gif", "skin/chokkakusamples.gif", "skin/targets.gif", "skin/tools.gif", "skin/toolbar.gif", "skin/se/chokkaku.wav", "skin/se/chokkaku_down.wav", "skin/se/chokkaku_up.wav", "skin/se/chokkaku_swing.wav", "skin/se/chokkaku_mute.wav", "skin/se/tick.wav", "src/game.js",
  "skin/game/base.gif", "skin/game/bt_chip.gif", "skin/game/bt_long.gif", "skin/game/fx_chip.gif", "skin/game/fx_long.gif", "skin/game/cline.png", "skin/game/bg.jpg"];
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || url.pathname.startsWith("/api/")) return; // server data: always network
  e.respondWith(
    caches.match(e.request).then((hit) => {
      const net = fetch(e.request).then((res) => {
        if (res.ok) caches.open(CACHE).then((c) => c.put(e.request, res.clone()));
        return res;
      }).catch(() => hit);
      return hit || net;
    }),
  );
});
