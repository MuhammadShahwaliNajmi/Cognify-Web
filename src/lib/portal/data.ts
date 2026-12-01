/**
 * Loads the portal's data: one request to `portal_snapshot()`, which returns
 * every row the signed-in member may see (row-level security decides), then
 * maps those rows into the shapes in types.ts.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fmtBytes } from "./format";
import type { AssignmentKind, DB, Grading, Plan, Progress, ResourceType, Role, Strand, Student, Submission, Teacher } from "./types";

type Id = number;

export type Snapshot = {
  me: Id | null;
  members: {
    id: Id;
    email: string;
    role: Role;
    full_name: string;
    title: string | null;
    plan: Plan | null;
    cohort_id: Id | null;
    predicted: string | null;
    target: string | null;
    is_admin: boolean;
    /** false: a student whose access is turned off (only teachers get these) */
    active?: boolean;
  }[];
  cohorts: {
    id: Id;
    name: string;
    board: string | null;
    subject: string | null;
    meet_url: string | null;
    join_code: string;
    teacher_id: Id | null;
    /** every teacher of the class, main first (teachers only; [] for students) */
    teacher_ids?: Id[] | null;
    archived_at: string | null;
    exam_on?: string | null;
    is_group?: boolean | null;
  }[];
  timetable: {
    cohort_id: Id;
    weekday: number;
    start_time: string;
    duration_min: number;
    id?: Id;
    series_id?: string;
    title?: string | null;
    unit?: string | null;
    starts_on?: string | null;
    ends_on?: string | null;
    every_weeks?: number;
  }[];
  sessions: {
    id: Id;
    cohort_id: Id;
    title: string;
    strand: Strand | null;
    unit: string | null;
    starts_at: string;
    duration_min: number;
    meet_url: string | null;
    recording_url: string | null;
    notes?: string | null;
    timetable_id?: Id | null;
    attendance: Record<string, boolean>;
  }[];
  resources: {
    id: Id;
    cohort_id: Id;
    folder_id: Id | null;
    session_id: Id | null;
    title: string;
    type: ResourceType;
    strand: Strand | null;
    unit: string;
    drive_url: string | null;
    drive_file_id: string | null;
    mime_type: string | null;
    size_bytes: number | null;
    created_at: string;
  }[];
  folders: { id: Id; cohort_id: Id; parent_id: Id | null; name: string }[];
  assignments: {
    id: Id;
    cohort_id: Id;
    title: string;
    kind: AssignmentKind;
    strand: Strand | null;
    unit: string;
    brief: string;
    due_at: string;
    max_marks: number;
    time_limit_min: number | null;
    grading?: Grading | null;
    proctor_camera?: boolean;
    proctor_screen?: boolean;
    retakes?: number | null;
    attachment_url: string | null;
    attachment_file_id: string | null;
    attachment_name: string | null;
    attachment_mime: string | null;
  }[];
  submissions: {
    id: Id;
    assignment_id: Id;
    member_id: Id;
    file_name: string | null;
    file_size: number | null;
    file_path: string | null;
    drive_file_id: string | null;
    mime_type?: string | null;
    answer_text: string | null;
    note: string | null;
    submitted_at: string;
    hand_ins?: number;
    // from feedback; all null until the work is marked
    marks: number | null;
    feedback: string | null;
    strengths: string[] | null;
    improvements: string[] | null;
    marked_at: string | null;
    seen_at?: string | null;
    reflection?: string | null;
    feedback_files?: { id: Id; name: string; mime: string | null; size: number | null }[];
  }[];
  announcements: { id: Id; cohort_id: Id | null; title: string; body: string; created_at: string }[];
  mastery: { member_id: Id; unit: string; strand: Strand; score: number; fix: string }[];
  requests: {
    id: Id;
    session_id: Id;
    member_id: Id;
    kind: "reschedule" | "cancel";
    proposed_start: string | null;
    note: string | null;
    status: "pending" | "approved" | "declined";
    created_at: string;
  }[]; // timed assessments (also: assignments.time_limit_min, submissions.answer_text / mime_type)
  attempts: { assignment_id: Id; member_id: Id; started_at: string; ends_at: string; attempt_no?: number }[];
  questions: { assignment_id: Id; body: string }[];
};

export type Portal = { db: DB; me: Student | Teacher | null };

const id = (v: Id | null) => (v === null ? "" : String(v));
const shortDate = (iso: string) => new Date(iso).toLocaleDateString([], { day: "numeric", month: "short" });

/** Archived students stay in the database but out of every screen (except the Archived list). */
function withoutArchived(snap: Snapshot): Snapshot {
  const gone = new Set(snap.cohorts.filter((c) => c.archived_at).map((c) => c.id));
  if (!gone.size) return snap;
  const live = <T extends { cohort_id: Id | null }>(rows: T[]) => rows.filter((r) => r.cohort_id === null || !gone.has(r.cohort_id));
  const sessions = live(snap.sessions);
  const assignments = live(snap.assignments);
  const sessionIds = new Set(sessions.map((s) => s.id));
  const assignmentIds = new Set(assignments.map((a) => a.id));
  return {
    ...snap,
    sessions,
    assignments,
    resources: live(snap.resources),
    folders: live(snap.folders),
    announcements: live(snap.announcements),
    timetable: live(snap.timetable),
    requests: snap.requests.filter((r) => sessionIds.has(r.session_id)),
    submissions: snap.submissions.filter((x) => assignmentIds.has(x.assignment_id)),
    attempts: snap.attempts.filter((x) => assignmentIds.has(x.assignment_id)),
    questions: snap.questions.filter((x) => assignmentIds.has(x.assignment_id)),
  };
}

export function toPortal(all: Snapshot): Portal {
  const snap = withoutArchived(all);
  const toCohort = (c: Snapshot["cohorts"][number]) => ({
    id: id(c.id),
    name: c.name,
    board: c.board ?? "",
    subject: c.subject ?? "",
    meetUrl: c.meet_url ?? "",
    joinCode: c.join_code,
    teacherId: id(c.teacher_id),
    teacherIds: c.teacher_ids?.length ? c.teacher_ids.map(id) : c.teacher_id != null ? [id(c.teacher_id)] : [],
    examOn: c.exam_on ?? "",
    isGroup: !!c.is_group,
  });
  const toStudent = (m: Snapshot["members"][number]): Student => ({
    id: id(m.id),
    name: m.full_name,
    email: m.email,
    plan: m.plan ?? "Core",
    cohortId: id(m.cohort_id),
    predicted: m.predicted ?? "",
    target: m.target ?? "",
  });
  const students: Student[] = snap.members.filter((m) => m.role === "student" && m.active !== false).map(toStudent);
  const inactive: Student[] = snap.members.filter((m) => m.role === "student" && m.active === false).map(toStudent);

  const submissions: Submission[] = snap.submissions.map((s) => {
    const marked = s.marked_at !== null;
    return {
      id: id(s.id),
      assignmentId: id(s.assignment_id),
      studentId: id(s.member_id),
      submittedAt: s.submitted_at,
      handIns: s.hand_ins ?? 1,
      fileName: s.file_name ?? "",
      fileSize: fmtBytes(s.file_size),
      filePath: s.file_path ?? undefined,
      driveFileId: s.drive_file_id ?? undefined,
      mimeType: s.mime_type ?? undefined,
      answerText: s.answer_text ?? undefined,
      note: s.note ?? undefined,
      status: marked ? "marked" : "submitted",
      marks: marked ? Number(s.marks) : undefined,
      feedback: marked ? (s.feedback ?? "") : undefined,
      strengths: marked ? (s.strengths ?? []) : undefined,
      improvements: marked ? (s.improvements ?? []) : undefined,
      markedAt: s.marked_at ?? undefined,
      seenAt: s.seen_at ?? undefined,
      reflection: s.reflection ?? undefined,
      feedbackFiles: (s.feedback_files ?? []).map((f) => ({
        id: id(f.id),
        name: f.name,
        mimeType: f.mime ?? undefined,
        sizeBytes: f.size ?? undefined,
      })),
    };
  });

  // a student sees a score only after reading the feedback (comments first), so their own
  // trend and topic scores leave out work they haven't opened yet
  const viewer = snap.members.find((m) => m.id === snap.me);
  const counts = (x: Submission) => !!x.markedAt && (viewer?.role !== "student" || !!x.seenAt);

  // predicted-grade trend: one point per marked piece of work, oldest first
  // only work marked out of a total feeds the trend and topic scores (not pass/fail, complete or feedback only)
  const maxMarks = new Map(snap.assignments.filter((a) => (a.grading ?? "marks") === "marks").map((a) => [id(a.id), a.max_marks]));
  const unitOf = new Map(snap.assignments.map((a) => [id(a.id), { unit: a.unit, strand: a.strand }]));
  /** topic scores from marked work (average % per topic, latest "next step" as what to work on);
   *  a teacher's own entry for a topic replaces it */
  const topics = (studentId: string, own: Progress["mastery"]) => {
    const by = new Map<string, { strand: Strand; pcts: number[]; fix: string; at: number }>();
    for (const x of submissions) {
      if (x.studentId !== studentId || !counts(x)) continue;
      const u = unitOf.get(x.assignmentId);
      const max = maxMarks.get(x.assignmentId);
      const unit = u?.unit?.trim();
      if (!unit || !max) continue;
      const t = by.get(unit) ?? { strand: u?.strand ?? "Micro", pcts: [], fix: "", at: 0 };
      t.pcts.push(((x.marks ?? 0) / max) * 100);
      const at = new Date(x.markedAt!).getTime();
      if (at >= t.at) {
        t.at = at;
        t.fix = x.improvements?.[0] ?? t.fix;
      }
      by.set(unit, t);
    }
    const mine = new Set(own.map((m) => m.unit.toLowerCase()));
    const derived = Array.from(by.entries())
      .filter(([unit]) => !mine.has(unit.toLowerCase()))
      .map(([unit, t]) => ({ unit, strand: t.strand, score: Math.round(t.pcts.reduce((a, b) => a + b, 0) / t.pcts.length), fix: t.fix }));
    return [...own, ...derived];
  };
  const progress: Progress[] = students.map((st) => ({
    studentId: st.id,
    history: submissions
      .filter((x) => x.studentId === st.id && counts(x) && maxMarks.has(x.assignmentId))
      .sort((a, b) => new Date(a.markedAt!).getTime() - new Date(b.markedAt!).getTime())
      .map((x) => {
        const max = maxMarks.get(x.assignmentId);
        return { label: shortDate(x.markedAt!), pct: max ? Math.round(((x.marks ?? 0) / max) * 100) : 0 };
      }),
    mastery: topics(
      st.id,
      snap.mastery.filter((m) => id(m.member_id) === st.id).map((m) => ({ unit: m.unit, strand: m.strand, score: m.score, fix: m.fix })),
    ),
  }));

  const mine = snap.members.find((m) => m.id === snap.me);
  const me: Portal["me"] = !mine
    ? null
    : mine.role === "teacher"
      ? { id: id(mine.id), name: mine.full_name, email: mine.email, title: mine.title ?? "", isAdmin: !!mine.is_admin }
      : (students.find((s) => s.id === id(mine.id)) ?? null);

  return {
    me,
    db: {
      students,
      inactive,
      teachers: snap.members
        .filter((m) => m.role === "teacher")
        .map((m) => ({ id: id(m.id), name: m.full_name, email: m.email, title: m.title ?? "", isAdmin: !!m.is_admin })),
      submissions,
      progress,
      cohorts: snap.cohorts.filter((c) => !c.archived_at).map(toCohort),
      archived: snap.cohorts.filter((c) => c.archived_at).map(toCohort),
      timetable: snap.timetable.map((t) => ({
        cohortId: id(t.cohort_id),
        weekday: t.weekday,
        start: t.start_time.slice(0, 5),
        durationMin: t.duration_min,
        id: t.id === undefined ? undefined : id(t.id),
        seriesId: t.series_id,
        title: t.title ?? null,
        unit: t.unit ?? null,
        startsOn: t.starts_on ?? null,
        endsOn: t.ends_on ?? null,
        everyWeeks: t.every_weeks ?? 1,
      })),
      sessions: snap.sessions.map((s) => ({
        id: id(s.id),
        cohortId: id(s.cohort_id),
        title: s.title,
        strand: s.strand,
        unit: s.unit,
        start: s.starts_at,
        durationMin: s.duration_min,
        meetUrl: s.meet_url ?? undefined,
        recordingUrl: s.recording_url ?? undefined,
        notes: s.notes ?? undefined,
        timetableId: s.timetable_id === null || s.timetable_id === undefined ? undefined : id(s.timetable_id),
        attendance: s.attendance,
      })),
      resources: snap.resources.map((r) => ({
        id: id(r.id),
        cohortId: id(r.cohort_id),
        title: r.title,
        type: r.type,
        strand: r.strand,
        unit: r.unit,
        driveUrl: r.drive_url ?? "",
        sessionId: id(r.session_id) || undefined,
        addedAt: r.created_at,
        folderId: id(r.folder_id) || undefined,
        driveFileId: r.drive_file_id ?? undefined,
        mimeType: r.mime_type ?? undefined,
        sizeBytes: r.size_bytes ?? undefined,
      })),
      folders: snap.folders.map((f) => ({
        id: id(f.id),
        cohortId: id(f.cohort_id),
        parentId: f.parent_id === null ? null : id(f.parent_id),
        name: f.name,
      })),
      assignments: snap.assignments.map((a) => ({
        id: id(a.id),
        cohortId: id(a.cohort_id),
        title: a.title,
        kind: a.kind,
        strand: a.strand,
        unit: a.unit,
        brief: a.brief,
        dueAt: a.due_at,
        maxMarks: a.max_marks,
        grading: a.grading ?? "marks",
        attachmentUrl: a.attachment_url ?? undefined,
        attachmentFileId: a.attachment_file_id ?? undefined,
        attachmentName: a.attachment_name ?? undefined,
        attachmentMime: a.attachment_mime ?? undefined,
        timeLimitMin: a.time_limit_min ?? undefined,
        proctorCamera: !!a.proctor_camera,
        proctorScreen: !!a.proctor_screen,
        retakes: a.retakes ?? null,
      })),
      attempts: snap.attempts.map((t) => ({
        assignmentId: id(t.assignment_id),
        studentId: id(t.member_id),
        startedAt: t.started_at,
        endsAt: t.ends_at,
        attemptNo: t.attempt_no ?? 1,
      })),
      questions: Object.fromEntries(snap.questions.map((q) => [id(q.assignment_id), q.body])),
      announcements: snap.announcements.map((a) => ({
        id: id(a.id),
        cohortId: a.cohort_id === null ? null : id(a.cohort_id),
        title: a.title,
        body: a.body,
        at: a.created_at,
      })),
      requests: snap.requests.map((r) => ({
        id: id(r.id),
        sessionId: id(r.session_id),
        studentId: id(r.member_id),
        kind: r.kind,
        proposedStart: r.proposed_start,
        note: r.note ?? "",
        status: r.status,
        createdAt: r.created_at,
      })),
    },
  };
}

export async function loadPortal(sb: SupabaseClient): Promise<Portal | { error: string }> {
  const { data, error } = await sb.rpc("portal_snapshot");
  return error ? { error: error.message } : toPortal(data as Snapshot);
}
