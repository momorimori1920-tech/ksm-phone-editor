// Client-upload token route (files go from the browser straight to Vercel Blob).
// Open by design: the store is public and only the owner knows the address.
import { handleUpload } from "@vercel/blob/client";

export default async function handler(request) {
  if (request.method !== "POST") return new Response("", { status: 405 });
  try {
    const body = await request.json();
    const json = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname) => {
        if (!/^songs\/[^/]+\/[^/]+\/[^/]+$/.test(pathname)) throw new Error("bad path");
        return { addRandomSuffix: false, allowOverwrite: true, maximumSizeInBytes: 60 * 1024 * 1024 };
      },
      onUploadCompleted: async () => {},
    });
    return Response.json(json);
  } catch (e) {
    return Response.json({ error: e?.message || String(e) }, { status: 400 });
  }
}
