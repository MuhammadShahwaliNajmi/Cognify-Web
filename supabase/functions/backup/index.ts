// Daily backup of the portal's data to the school Google Drive.
//
// Called once a night by pg_cron (private.request_backup) with a one-time token.
// The token is traded for a full export (public.backup_export, service role only),
// which is saved as "Concept Lab Portal/Backups/backup-<date>.json"; the last 30
// are kept. Callers without a fresh token get nothing, so verify_jwt is off.
// Secrets: GOOGLE_CLIENT_SECRET (shared with the drive function).

import { createClient } from "npm:@supabase/supabase-js@2";

const CLIENT_ID =
  Deno.env.get("GOOGLE_CLIENT_ID") ?? "693012559122-tkcqq354iqifu4mdmp3poet5deskp97n.apps.googleusercontent.com";
const ROOT_NAME = "Concept Lab Portal";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const KEEP = 30;

const keyFrom = (name: string): string | undefined => {
  try {
    return JSON.parse(Deno.env.get(name) ?? "{}").default;
  } catch {
    return undefined;
  }
};
const admin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  keyFrom("SUPABASE_SECRET_KEYS") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

async function googleToken(refreshToken: string): Promise<string> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: CLIENT_ID,
      client_secret: Deno.env.get("GOOGLE_CLIENT_SECRET") ?? "",
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`Drive sign-in failed (${body.error ?? res.status})`);
  return body.access_token;
}

Deno.serve(async (req) => {
  try {
    const { token } = await req.json().catch(() => ({ token: "" }));
    const { data: dump, error } = await admin.rpc("backup_export", { p_token: String(token ?? "") });
    if (error) return new Response("Forbidden", { status: 403 });

    const { data: auth } = await admin.from("drive_auth").select("refresh_token, root_folder_id, backups_folder_id").eq("id", 1).maybeSingle();
    if (!auth) return new Response("Drive is not connected", { status: 503 });
    const access = await googleToken(auth.refresh_token);
    const drive = async (path: string, init: RequestInit = {}) => {
      const res = await fetch(`https://www.googleapis.com/${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${access}`, ...(init.headers ?? {}) },
      });
      if (!res.ok) throw new Error(`Drive error ${res.status}: ${(await res.text()).slice(0, 200)}`);
      return res.json();
    };
    const newFolder = async (name: string, parent?: string): Promise<string> =>
      (
        await drive("drive/v3/files?fields=id", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, mimeType: FOLDER_MIME, ...(parent ? { parents: [parent] } : {}) }),
        })
      ).id;

    let root = auth.root_folder_id as string | null;
    if (!root) {
      root = await newFolder(ROOT_NAME);
      await admin.from("drive_auth").update({ root_folder_id: root }).eq("id", 1);
    }
    let folder = auth.backups_folder_id as string | null;
    if (!folder) {
      folder = await newFolder("Backups", root);
      await admin.from("drive_auth").update({ backups_folder_id: folder }).eq("id", 1);
    }

    // one multipart upload: metadata + the JSON file
    const name = `backup-${new Date().toISOString().slice(0, 10)}.json`;
    const boundary = `b${crypto.randomUUID()}`;
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
      JSON.stringify({ name, parents: [folder], mimeType: "application/json" }) +
      `\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n` +
      JSON.stringify(dump) +
      `\r\n--${boundary}--`;
    const saved = await drive("upload/drive/v3/files?uploadType=multipart&fields=id,size", {
      method: "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body,
    });

    // keep the newest KEEP backups; older ones go to the Drive bin
    const list = await drive(
      `drive/v3/files?q=${encodeURIComponent(`'${folder}' in parents and trashed = false`)}&orderBy=createdTime desc&fields=files(id)&pageSize=200`,
    );
    for (const f of (list.files ?? []).slice(KEEP)) {
      await drive(`drive/v3/files/${f.id}?fields=id`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trashed: true }),
      });
    }
    return Response.json({ saved: name, id: saved.id, bytes: Number(saved.size ?? 0) });
  } catch (e) {
    return new Response(e instanceof Error ? e.message : "Backup failed", { status: 500 });
  }
});
