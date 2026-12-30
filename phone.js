// iPhone (web app on the home screen): stands in for the Android app's KApp. Songs live in this
// browser's own storage (IndexedDB) and nothing is sent anywhere. Loaded before src/app.js.
(() => {
  const db = new Promise((done, fail) => {
    const r = indexedDB.open("kedit", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("files"); // "<song id>/<file>" -> ArrayBuffer (Safari has lost Blobs)
    r.onsuccess = () => done(r.result);
    r.onerror = () => fail(r.error);
  });
  const run = async (mode, act) => {
    const tx = (await db).transaction("files", mode);
    const q = act(tx.objectStore("files"));
    return new Promise((done, fail) => {
      tx.oncomplete = () => done(q?.result);
      tx.onerror = tx.onabort = () => fail(tx.error ?? new Error("db"));
    });
  };
  const under = (id) => IDBKeyRange.bound(`${id}/`, `${id}/\uffff`);
  const read = (key) => run("readonly", (s) => s.get(key));
  const does = {
    async list() {
      const keys = (await run("readonly", (s) => s.getAllKeys())).filter((k) => k.endsWith("/meta.json"));
      const out = [];
      for (const k of keys) out.push({ id: k.split("/")[0], meta: JSON.parse(new TextDecoder().decode(await read(k))) });
      return JSON.stringify(out);
    },
    delete: (id) => run("readwrite", (s) => s.delete(under(id))).then(() => ""),
    remove: (id, name) => run("readwrite", (s) => s.delete(`${id}/${name}`)).then(() => ""),
    incoming: async () => "[]",
    async share(name) {
      const file = new File([await read(`out/${name}`)], name, { type: "application/zip" });
      await does.delete("out");
      if (!navigator.canShare?.({ files: [file] })) {
        const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(file), download: name });
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
        return "";
      }
      const go = () => navigator.share({ files: [file] });
      try {
        await go();
      } catch (e) {
        if (e.name !== "NotAllowedError") return ""; // closed by the user
        // a big song took longer than the tap counts for: ask for one more tap
        const b = Object.assign(document.createElement("button"), { className: "primary sharego", textContent: words().share });
        b.onclick = () => (b.remove(), go().catch(() => {}));
        document.body.append(b);
      }
      return "";
    },
  };
  const WORDS = {
    ko: { name: "채보 에디터", share: "공유", add: "Safari의 공유 버튼 → 홈 화면에 추가" },
    ja: { name: "譜面エディタ", share: "共有", add: "Safariの共有ボタン → ホーム画面に追加" },
    zh: { name: "譜面編輯器", share: "分享", add: "Safari 的分享按鈕 → 加入主畫面" },
    en: { name: "Chart Editor", share: "Share", add: "Safari's Share button → Add to Home Screen" },
  };
  const words = () => WORDS[document.documentElement.lang.slice(0, 2)] ?? WORDS.en;

  // ---- sound: iPhones before iOS 18.4 cannot play .ogg, so it is decoded here
  const isOgg = (b) => String.fromCharCode(...new Uint8Array(b, 0, Math.min(4, b.byteLength))) === "OggS";
  let lib = null;
  const ogg = async (buf) => {
    lib ??= new Promise((done, fail) => {
      document.head.append(Object.assign(document.createElement("script"), { src: "ogg-vorbis-decoder.min.js", onload: done, onerror: fail }));
    });
    await lib;
    const d = new window["ogg-vorbis-decoder"].OggVorbisDecoder();
    await d.ready;
    try {
      return await d.decodeFile(new Uint8Array(buf));
    } finally {
      d.free();
    }
  };
  function wav({ channelData, samplesDecoded: n, sampleRate }) {
    const ch = channelData.slice(0, 2);
    const v = new DataView(new ArrayBuffer(44 + n * ch.length * 2));
    const str = (at, s) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
    str(0, "RIFF"), v.setUint32(4, 36 + n * ch.length * 2, true), str(8, "WAVEfmt "), v.setUint32(16, 16, true), v.setUint16(20, 1, true);
    v.setUint16(22, ch.length, true), v.setUint32(24, sampleRate, true), v.setUint32(28, sampleRate * ch.length * 2, true);
    v.setUint16(32, ch.length * 2, true), v.setUint16(34, 16, true), str(36, "data"), v.setUint32(40, n * ch.length * 2, true);
    const out = new Int16Array(v.buffer, 44);
    ch.forEach((c, k) => {
      for (let i = 0; i < n; i++) out[i * ch.length + k] = Math.max(-1, Math.min(1, c[i])) * 32767;
    });
    return new Blob([v.buffer], { type: "audio/wav" });
  }
  const Base = window.BaseAudioContext ?? window.AudioContext;
  const nativeDecode = Base.prototype.decodeAudioData;
  Base.prototype.decodeAudioData = async function (buf) {
    const keep = isOgg(buf) ? buf.slice(0) : null;
    try {
      return await nativeDecode.call(this, buf);
    } catch (e) {
      if (!keep) throw e;
      const { channelData, samplesDecoded, sampleRate } = await ogg(keep);
      const out = this.createBuffer(channelData.length, samplesDecoded, sampleRate);
      channelData.forEach((c, i) => out.copyToChannel(c, i));
      return out;
    }
  };
  // An iPhone lets a sound start only from a tap; one that has started once may start again later.
  const player = new Audio();
  player.src = URL.createObjectURL(wav({ channelData: [new Float32Array(800)], samplesDecoded: 800, sampleRate: 8000 }));
  const unlock = () => player.play().then(() => ["touchend", "click"].forEach((k) => document.removeEventListener(k, unlock, true)), () => {});
  for (const k of ["touchend", "click"]) document.addEventListener(k, unlock, true);

  // ---- song/<id>/<file> is read from the storage
  const net = window.fetch.bind(window);
  window.fetch = async (what, opt) => {
    const at = new URL(typeof what === "string" ? what : what.url ?? what, location.href);
    const hit = at.origin === location.origin && at.pathname.match(/\/song\/([^/]+)\/([^/]+)$/);
    if (!hit) return net(what, opt);
    const buf = await read(`${hit[1]}/${decodeURIComponent(hit[2])}`);
    return buf ? new Response(buf) : new Response("", { status: 404 });
  };

  window.KApp = {
    web: true,
    player,
    call(id, method, args) {
      Promise.resolve()
        .then(() => (does[method] ?? (() => Promise.reject(new Error(method))))(...args.split("\u0001")))
        .then((r) => window.__kapp(id, true, r), (e) => window.__kapp(id, false, String(e)));
    },
    put: async (dir, name, blob) => {
      const buf = await blob.arrayBuffer();
      await run("readwrite", (s) => s.put(buf, `${dir}/${name}`));
    },
    async sound(blob) {
      const head = await blob.slice(0, 4).arrayBuffer();
      if (!isOgg(head) || player.canPlayType('audio/ogg; codecs="vorbis"')) return blob;
      return wav(await ogg(await blob.arrayBuffer()));
    },
  };

  navigator.storage?.persist?.().catch(() => {});
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  addEventListener("load", () => {
    document.title = words().name;
    document.querySelector("meta[name=apple-mobile-web-app-title]").content = words().name;
    // a Safari tab and the home-screen app keep separate songs, so point there before anything is made
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    if (ios && !navigator.standalone) document.querySelector(".home-top").after(Object.assign(document.createElement("p"), { className: "addhome", textContent: words().add }));
  });
})();
