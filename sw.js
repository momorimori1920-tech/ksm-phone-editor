// Works without internet: every file is kept at install; a new version is taken whole and used from the next start.
const CACHE = "kedit-phone-11a5def4d8";
const FILES = ["./", "icon-192.png", "icon-512.png", "index.html", "manifest.webmanifest", "ogg-vorbis-decoder.min.js", "phone.js", "skin/chokkakusamples.gif", "skin/game/base.gif", "skin/game/bg.jpg", "skin/game/bt_chip.gif", "skin/game/bt_long.gif", "skin/game/cline.png", "skin/game/fx_chip.gif", "skin/game/fx_long.gif", "skin/laser.gif", "skin/lnote.gif", "skin/lnote2.gif", "skin/lnote2_se.gif", "skin/note.gif", "skin/note2.gif", "skin/se/chokkaku.wav", "skin/se/chokkaku_down.wav", "skin/se/chokkaku_mute.wav", "skin/se/chokkaku_swing.wav", "skin/se/chokkaku_up.wav", "skin/se/tick.wav", "skin/spin.gif", "skin/stop.gif", "skin/targets.gif", "skin/toolbar.gif", "skin/tools.gif", "src/app.js", "src/game.js", "src/i18n.js", "src/kson.js", "src/lang-en.js", "src/lang-zh.js", "src/native.js", "src/store-app.js", "src/store.js", "src/style.css", "src/timing.js", "src/unzip.js", "src/zip.js"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" }))))));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith("kedit-phone-") && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then((c) => c.match(e.request, { ignoreSearch: true })).then((hit) => hit || fetch(e.request)));
});
