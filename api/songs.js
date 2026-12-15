// Server storage for songs: songs/<sid>/<ver>/<file>.
// ver "0" = files as uploaded from PC, "v<ms>" = chart saved from the editor (newest wins).
import { del, list } from "@vercel/blob";

// The store was connected with the "SONGS" prefix, so its token is SONGS_READ_WRITE_TOKEN.
const token = process.env.SONGS_READ_WRITE_TOKEN || process.env.BLOB_READ_WRITE_TOKEN;
const SID = /^[0-9a-z]+~[^/]{0,80}$/;

async function listAll(prefix) {
  const out = [];
  let cursor;
  do {
    const r = await list({ prefix, cursor, limit: 1000, token });
    out.push(...r.blobs);
    cursor = r.hasMore ? r.cursor : undefined;
  } while (cursor);
  return out;
}

async function handler(request) {
  try {
    if (request.method === "GET") {
      const blobs = await listAll("songs/");
      return Response.json(
        { files: blobs.map((b) => ({ path: b.pathname, url: b.url, size: b.size, at: b.uploadedAt })) },
        { headers: { "cache-control": "no-store" } },
      );
    }
    if (request.method !== "POST") return new Response("", { status: 405 });
    const { action, sid, name } = await request.json();
    if (!SID.test(String(sid))) return Response.json({ error: "bad sid" }, { status: 400 });
    const blobs = await listAll(`songs/${sid}/`);
    let doomed = [];
    if (action === "delete") {
      doomed = blobs;
    } else if (action === "prune") {
      const same = blobs.filter((b) => b.pathname.split("/")[3] === name);
      const newest = same.reduce((m, b) => (!m || b.pathname.split("/")[2] > m.pathname.split("/")[2] ? b : m), null);
      doomed = same.filter((b) => b !== newest);
    } else {
      return Response.json({ error: "bad action" }, { status: 400 });
    }
    if (doomed.length) await del(doomed.map((b) => b.url), { token });
    return Response.json({ deleted: doomed.length });
  } catch (e) {
    return Response.json({ error: e?.message || String(e) }, { status: 500 });
  }
}

export const GET = handler;
export const POST = handler;
