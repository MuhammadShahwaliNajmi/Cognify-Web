/**
 * Supabase proxy for the Concept Lab portal (Cloudflare Worker).
 *
 * 1. Reachability: some ISPs and school networks block *.supabase.co, which shows
 *    up in the portal as "Google sign-in failed: Failed to fetch". Every request
 *    (REST, auth, edge functions, realtime websockets) is forwarded to the real
 *    project from a Cloudflare address those networks don't block.
 * 2. Bandwidth: portal files (The Vault, submissions, proctoring stills) are
 *    streamed from Google Drive here instead of through the drive edge function,
 *    so file downloads don't count against Supabase's egress quota. The drive
 *    function's /grant route checks each signed link and hands back a Google token.
 *
 * Secret: FILE_PROXY_KEY (= drive_auth.proxy_key). Without it, files fall back to
 * streaming through Supabase. Deploy from this folder with `npx wrangler deploy`.
 */
const UPSTREAM = "https://shrgjfevwjbqlzpqqfck.supabase.co";
const ORIGINS = new Set(["https://cognifypk.com", "http://localhost:3002"]);

/** signed link → Google token, for this Worker instance (a video makes many range requests) */
const grants = new Map();

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/functions/v1/drive/file" && env.FILE_PROXY_KEY) {
      const res = await serveFile(request, url, env).catch(() => null);
      if (res) return res;
    }
    // everything else (and any file the proxy couldn't serve) goes straight through, websockets included
    return fetch(new Request(UPSTREAM + url.pathname + url.search, request));
  },
};

function cors(request) {
  const origin = request.headers.get("origin") ?? "";
  return ORIGINS.has(origin)
    ? { "Access-Control-Allow-Origin": origin, "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges", Vary: "Origin" }
    : {};
}

/** Returns null to fall back to Supabase. */
async function serveFile(request, url, env) {
  const p = url.searchParams;
  const f = p.get("f") ?? "";
  const e = p.get("e") ?? "";
  const d = p.get("d") === "1" ? "1" : "0";
  const n = p.get("n") ?? "file";
  const s = p.get("s") ?? "";
  const link = `${f}.${e}.${d}.${s}`;

  let grant = grants.get(link);
  if (!grant || grant.exp < Date.now() + 60_000) {
    const res = await fetch(`${UPSTREAM}/functions/v1/drive/grant`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-proxy-key": env.FILE_PROXY_KEY },
      body: JSON.stringify({ f, e, d, s }),
    });
    if (res.status === 403) {
      return new Response("This link has expired. Open the file again from the portal.", { status: 403, headers: cors(request) });
    }
    if (!res.ok) return null;
    grant = await res.json();
    if (grants.size > 500) grants.clear();
    grants.set(link, grant);
  }

  const range = request.headers.get("range");
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(f)}?alt=media`, {
    headers: { Authorization: `Bearer ${grant.token}`, ...(range ? { Range: range } : {}) },
  });
  if (res.status === 401) {
    grants.delete(link);
    return null;
  }
  if (!res.ok && res.status !== 206) return new Response("File not found", { status: 404, headers: cors(request) });

  // same headers the drive function sends
  const headers = new Headers(cors(request));
  for (const h of ["content-type", "content-length", "content-range"]) {
    const v = res.headers.get(h);
    if (v) headers.set(h, v);
  }
  headers.set("Accept-Ranges", "bytes");
  headers.set("Cache-Control", `private, max-age=${Math.max(0, Number(e) - Math.floor(Date.now() / 1000))}`);
  headers.set("Content-Disposition", `${d === "1" ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(n)}`);
  return new Response(res.body, { status: res.status, headers });
}
