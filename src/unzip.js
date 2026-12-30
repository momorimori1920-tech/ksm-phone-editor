// ZIP reader (stored / deflate). Names: UTF-8 when flagged or valid, else Shift_JIS, CP949 or Big5,
// because song zips made on Japanese, Korean and Taiwanese Windows carry those.
const strict = (enc, u8) => {
  try {
    return new TextDecoder(enc, { fatal: true }).decode(u8);
  } catch {
    return null;
  }
};
function namer(raws, prefer) {
  for (const enc of ["utf-8", ...({ ja: ["shift_jis", "euc-kr"], zh: ["big5", "shift_jis", "euc-kr"] }[prefer] ?? ["euc-kr", "shift_jis"])]) {
    const all = raws.map((r) => strict(enc, r));
    if (all.every((x) => x !== null)) {
      // Shift_JIS bytes often pass as Korean too: kana in the Shift_JIS reading settles it
      if (enc === "euc-kr" || enc === "big5") {
        const sj = raws.map((r) => strict("shift_jis", r));
        if (sj.every((x) => x !== null) && sj.some((x) => /[ぁ-んァ-ヴ]{2}/.test(x))) return sj;
      }
      return all;
    }
  }
  return raws.map((r) => new TextDecoder("utf-8").decode(r));
}
// -> [{ name, size, blob(): Promise<Blob> }]
export async function readZip(file, prefer = "ko") {
  const tail = new DataView(await file.slice(Math.max(0, file.size - 65557)).arrayBuffer());
  let e = tail.byteLength - 22;
  while (e >= 0 && tail.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error("zip");
  const count = tail.getUint16(e + 10, true);
  const size = tail.getUint32(e + 12, true);
  const at = tail.getUint32(e + 16, true);
  if (at + size > file.size) throw new Error("zip");
  const buf = await file.slice(at, at + size).arrayBuffer();
  const d = new DataView(buf);
  const list = [];
  for (let p = 0, i = 0; i < count && p + 46 <= buf.byteLength && d.getUint32(p, true) === 0x02014b50; i++) {
    const n = d.getUint16(p + 28, true);
    list.push({
      utf8: Boolean(d.getUint16(p + 8, true) & 0x800),
      locked: Boolean(d.getUint16(p + 8, true) & 1),
      method: d.getUint16(p + 10, true),
      packed: d.getUint32(p + 20, true),
      size: d.getUint32(p + 24, true),
      at: d.getUint32(p + 42, true),
      raw: new Uint8Array(buf, p + 46, n),
    });
    p += 46 + n + d.getUint16(p + 30, true) + d.getUint16(p + 32, true);
  }
  if (list.length !== count) throw new Error("zip");
  const names = list.every((x) => x.utf8) ? list.map((x) => new TextDecoder().decode(x.raw)) : namer(list.map((x) => x.raw), prefer);
  return list
    .map((x, i) => ({
      name: names[i].replaceAll("\\", "/"),
      size: x.size,
      async blob() {
        if (x.locked || (x.method !== 0 && x.method !== 8)) throw new Error("zip method");
        const h = new DataView(await file.slice(x.at, x.at + 30).arrayBuffer());
        if (h.getUint32(0, true) !== 0x04034b50) throw new Error("zip");
        const from = x.at + 30 + h.getUint16(26, true) + h.getUint16(28, true);
        const body = file.slice(from, from + x.packed);
        if (x.method === 0) return body;
        return new Response(body.stream().pipeThrough(new DecompressionStream("deflate-raw"))).blob();
      },
    }))
    .filter((x) => !x.name.endsWith("/"));
}
