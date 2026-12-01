/**
 * Proctored assessments. While a student's attempt runs, the browser sends stills
 * from their camera and shared screen to the private "proctoring" bucket
 * (<assignment>/<member>/<time>-camera.jpg) and logs events (left the page,
 * stopped sharing…). Students can only write during their own attempt; teachers
 * read and clear their own students' records.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

const BUCKET = "proctoring";

export type ProctorKind = "camera" | "screen" | "camera_on" | "camera_off" | "screen_on" | "screen_off" | "left" | "back";
export type ProctorEvent = { id: string; at: string; kind: ProctorKind; url?: string };

const num = (id: string) => Number(id);
const folder = (assignmentId: string, studentId: string) => `${assignmentId}/${studentId}`;

/** student: log an event during the attempt (best effort, never interrupts the test) */
export async function logProctorEvent(api: SupabaseClient, assignmentId: string, studentId: string, kind: ProctorKind, path?: string) {
  try {
    await api.from("proctor_events").insert({ assignment_id: num(assignmentId), member_id: num(studentId), kind, path: path ?? null });
  } catch {
    /* offline: the next still or event still goes through */
  }
}

/** student: send one still from the camera or the shared screen */
export async function sendStill(api: SupabaseClient, assignmentId: string, studentId: string, kind: "camera" | "screen", jpeg: Blob) {
  const path = `${folder(assignmentId, studentId)}/${Date.now()}-${kind}.jpg`;
  try {
    const { error } = await api.storage.from(BUCKET).upload(path, jpeg, { contentType: "image/jpeg", upsert: false });
    if (!error) await logProctorEvent(api, assignmentId, studentId, kind, path);
  } catch {
    /* offline: skip this still */
  }
}

/** teacher: one student's record for an assessment, oldest first, stills with short-lived links */
export async function loadProctoring(api: SupabaseClient, assignmentId: string, studentId: string): Promise<ProctorEvent[]> {
  const { data, error } = await api
    .from("proctor_events")
    .select("id, at, kind, path")
    .eq("assignment_id", num(assignmentId))
    .eq("member_id", num(studentId))
    .order("at")
    .limit(2000);
  if (error) throw error;
  const paths = data.filter((e) => e.path).map((e) => e.path as string);
  const links = new Map<string, string>();
  for (let i = 0; i < paths.length; i += 200) {
    const { data: signed } = await api.storage.from(BUCKET).createSignedUrls(paths.slice(i, i + 200), 3600);
    for (const s of signed ?? []) if (s.path && s.signedUrl) links.set(s.path, s.signedUrl);
  }
  return data.map((e) => ({ id: String(e.id), at: e.at, kind: e.kind as ProctorKind, url: e.path ? links.get(e.path) : undefined }));
}

/** teacher: delete one student's stills and log for an assessment */
export async function clearProctoring(api: SupabaseClient, assignmentId: string, studentId: string) {
  const dir = folder(assignmentId, studentId);
  for (;;) {
    const { data, error } = await api.storage.from(BUCKET).list(dir, { limit: 1000 });
    if (error) return { error };
    if (!data.length) break;
    const { error: removeError } = await api.storage.from(BUCKET).remove(data.map((f) => `${dir}/${f.name}`));
    if (removeError) return { error: removeError };
    if (data.length < 1000) break;
  }
  return api.from("proctor_events").delete().eq("assignment_id", num(assignmentId)).eq("member_id", num(studentId));
}

/** teacher, before deleting an assessment: every student's stills (the log goes with the assessment) */
export async function clearAssessmentProctoring(api: SupabaseClient, assignmentId: string) {
  const { data, error } = await api.storage.from(BUCKET).list(assignmentId, { limit: 1000 });
  if (error) return { error };
  for (const f of data) {
    const res = await clearProctoring(api, assignmentId, f.name);
    if (res.error) return res;
  }
  return { error: null };
}
