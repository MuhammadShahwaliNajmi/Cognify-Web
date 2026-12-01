/**
 * Proctored assessments. While a student's attempt runs, the browser sends stills
 * from their camera and shared screen to the school's Google Drive
 * (<student>/Proctoring/<assessment — date>/) and logs events (left the page,
 * stopped sharing…). Students can only write during their own attempt; teachers
 * read and clear their own students' records.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { proctorLinks, trashProctoring, uploadFile } from "./storage";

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

/** student: send one still from the camera or the shared screen (to the school's Drive) */
export async function sendStill(api: SupabaseClient, assignmentId: string, studentId: string, kind: "camera" | "screen", jpeg: Blob) {
  try {
    const up = await uploadFile(new File([jpeg], `${kind}.jpg`, { type: "image/jpeg" }), { purpose: "proctoring", assignmentId });
    await logProctorEvent(api, assignmentId, studentId, kind, up.id);
  } catch {
    /* offline or storage busy: skip this still */
  }
}

// stills from the first day were kept in a storage bucket (paths contain "/"); everything since is on Drive
const inBucket = (path: string) => path.includes("/");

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
  const links = new Map<string, string>();
  const onDrive = data.filter((e) => e.path && !inBucket(e.path)).map((e) => String(e.id));
  for (let i = 0; i < onDrive.length; i += 500) {
    const urls = await proctorLinks(onDrive.slice(i, i + 500));
    for (const [id, url] of Object.entries(urls)) links.set(id, url);
  }
  const old = data.filter((e) => e.path && inBucket(e.path));
  if (old.length) {
    const { data: signed } = await api.storage.from(BUCKET).createSignedUrls(old.map((e) => e.path as string), 3600);
    const byPath = new Map((signed ?? []).map((x) => [x.path, x.signedUrl]));
    for (const e of old) {
      const url = byPath.get(e.path);
      if (url) links.set(String(e.id), url);
    }
  }
  return data.map((e) => ({ id: String(e.id), at: e.at, kind: e.kind as ProctorKind, url: links.get(String(e.id)) }));
}

/** teacher: delete one student's stills and log for an assessment (Drive copies go to the bin) */
export async function clearProctoring(api: SupabaseClient, assignmentId: string, studentId: string) {
  await trashProctoring(assignmentId, studentId).catch(() => null);
  const dir = folder(assignmentId, studentId);
  const { data } = await api.storage.from(BUCKET).list(dir, { limit: 1000 });
  if (data?.length) await api.storage.from(BUCKET).remove(data.map((f) => `${dir}/${f.name}`));
  return api.from("proctor_events").delete().eq("assignment_id", num(assignmentId)).eq("member_id", num(studentId));
}

/** teacher, before deleting an assessment: every student's stills (the log goes with the assessment) */
export async function clearAssessmentProctoring(api: SupabaseClient, assignmentId: string) {
  await trashProctoring(assignmentId).catch(() => null);
  const { data } = await api.storage.from(BUCKET).list(assignmentId, { limit: 1000 });
  for (const f of data ?? []) {
    const dir = `${assignmentId}/${f.name}`;
    const { data: files } = await api.storage.from(BUCKET).list(dir, { limit: 1000 });
    if (files?.length) await api.storage.from(BUCKET).remove(files.map((x) => `${dir}/${x.name}`));
  }
  return { error: null };
}
