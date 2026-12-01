"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Camera, Check, Monitor, Paperclip, Pencil, PenLine, Plus, RotateCcw, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTeacher } from "@/lib/portal/store";
import { uploadFile } from "@/lib/portal/storage";
import { assessmentState, attemptFor, classLabel, cohortOf, isLate, overTime, submissionFor, type AssessmentState } from "@/lib/portal/selectors";
import { DAY, dateInput, fmtDate, fmtDuration, fmtTime, timeInput } from "@/lib/portal/format";
import type { Assignment, Student } from "@/lib/portal/types";
import {
  Btn,
  EmptyRow,
  Field,
  Label,
  Modal,
  MultiPick,
  PageHeader,
  Picker,
  Segmented,
  RowLink,
  Status,
  Table,
  Td,
  fieldCls,
} from "@/components/portal/ui";
import { StudentCell } from "@/components/portal/student-cell";
import { GroupStatus, GroupWorkList, groupScore, groupWork, workStage } from "@/components/portal/group-work";
import { QuestionPaperField, TypedAnswer, WorkFile, hasFile } from "@/components/portal/work";
import { ProctorRecord, isProctored, proctorLabel } from "@/components/portal/proctor";

const STATE_LABEL: Record<AssessmentState, string> = {
  upcoming: "Not started",
  "in-progress": "In progress",
  grace: "In progress",
  submitted: "To mark",
  marked: "Marked",
  missed: "Overdue",
  "time-up": "Over time",
};
const tone = (s: AssessmentState) =>
  s === "marked" ? "done" : s === "submitted" || s === "in-progress" || s === "grace" || s === "time-up" ? "attention" : "plain";

/** an on/off setting shown as a pill switch */
function Toggle({
  on,
  onChange,
  disabled,
  icon,
  children,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={cn(
        "inline-flex min-h-11 items-center gap-2.5 rounded-full border px-4 py-2 text-[15px] font-semibold transition-colors focus-gold disabled:opacity-60",
        on ? "border-navy-deep bg-navy-deep text-white" : "border-navy/20 bg-white text-navy hover:border-gold",
      )}
    >
      {icon}
      {children}
      <span className={cn("grid h-5 w-5 place-items-center rounded-full border", on ? "border-gold bg-gold text-navy-deep" : "border-navy/30")}>
        {on && <Check size={13} strokeWidth={3} />}
      </span>
    </button>
  );
}

/* ---------------- create / edit ---------------- */
function AssessmentForm({
  cohorts,
  initial,
  editing,
  onDone,
}: {
  cohorts: { id: string; name: string }[];
  /** the student picked on the page (pre-selected for a new assessment) */
  initial?: string;
  editing?: Assignment;
  onDone: () => void;
}) {
  const { db, addAssessment, updateAssessment, deleteAssignment, toast } = useTeacher();
  const startBy = editing ? new Date(editing.dueAt) : null;
  const [f, setF] = useState({
    cohortId: editing?.cohortId ?? cohorts[0]?.id ?? "",
    title: editing?.title ?? "",
    unit: editing?.unit ?? "",
    brief: editing?.brief ?? "",
    questions: editing ? (db.questions[editing.id] ?? "") : "",
    date: dateInput(startBy ?? new Date(Date.now() + 2 * DAY)),
    time: startBy ? timeInput(startBy) : "21:00",
    limit: String(editing?.timeLimitMin ?? 60),
    maxMarks: String(editing?.maxMarks ?? 20),
    camera: !!editing?.proctorCamera,
    screen: !!editing?.proctorScreen,
    retakes: String(editing?.retakes ?? 0),
  });
  const [deleting, setDeleting] = useState(false);
  // a new assessment can go to several students at once
  const [forIds, setForIds] = useState<string[]>(initial ? [initial] : cohorts[0] ? [cohorts[0].id] : []);
  // a clock that is already running keeps its length; a mark already given keeps its total
  const started = !!editing && db.attempts.some((t) => t.assignmentId === editing.id);
  const marked = !!editing && db.submissions.some((x) => x.assignmentId === editing.id && x.status === "marked");
  const [paper, setPaper] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));

  const limit = Number(f.limit);
  const marks = Number(f.maxMarks);
  const due = new Date(`${f.date}T${f.time}`);
  const ok =
    (editing ? f.cohortId : forIds.length > 0) &&
    f.title.trim() &&
    limit >= 5 &&
    limit <= 600 &&
    marks > 0 &&
    (editing ? !Number.isNaN(due.getTime()) : due.getTime() > Date.now()) &&
    (f.questions.trim() || paper || editing?.attachmentFileId);

  return (
    <div className="space-y-5">
      {!editing && (
        <MultiPick
          single
          label="Student"
          value={forIds}
          onChange={setForIds}
          options={cohorts.map((c) => ({ value: c.id, label: classLabel(c) }))}
        />
      )}
      <Field label="Title">
        <input
          value={f.title}
          onChange={(e) => set("title", e.target.value)}
          placeholder="Unit 2 test: market failure"
          className={fieldCls}
        />
      </Field>
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        <Field label="Marks">
          <input
            value={f.maxMarks}
            onChange={(e) => set("maxMarks", e.target.value.replace(/\D/g, ""))}
            inputMode="numeric"
            disabled={marked}
            className={cn(fieldCls, marked && "opacity-60")}
          />
        </Field>
      </div>
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-3">
        <Field label="Start before (date)">
          <input type="date" value={f.date} onChange={(e) => set("date", e.target.value)} className={fieldCls} />
        </Field>
        <Field label="Start before (time)">
          <input type="time" value={f.time} onChange={(e) => set("time", e.target.value)} className={fieldCls} />
        </Field>
        <Field label="Time limit (minutes)">
          <input
            value={f.limit}
            onChange={(e) => set("limit", e.target.value.replace(/\D/g, ""))}
            inputMode="numeric"
            disabled={started}
            className={cn(fieldCls, started && "opacity-60")}
          />
        </Field>
      </div>
      <Field label="Retakes the student can start themselves">
        <select value={f.retakes} onChange={(e) => set("retakes", e.target.value)} className={fieldCls}>
          {["0", "1", "2", "3", "4", "5"].map((n) => (
            <option key={n} value={n}>
              {n === "0" ? "None (one attempt)" : `${n} (${Number(n) + 1} attempts in all)`}
            </option>
          ))}
        </select>
      </Field>
      <div>
        <p className="block text-[13px] font-semibold text-navy">While the student takes it</p>
        <div className="mt-2 flex flex-wrap gap-2.5">
          <Toggle on={f.camera} onChange={(v) => set("camera", v)} disabled={started} icon={<Camera size={16} />}>
            Camera on
          </Toggle>
          <Toggle on={f.screen} onChange={(v) => set("screen", v)} disabled={started} icon={<Monitor size={16} />}>
            Share screen
          </Toggle>
        </div>
      </div>
      <Field label="Instructions (optional, visible before starting)">
        <textarea
          value={f.brief}
          onChange={(e) => set("brief", e.target.value)}
          rows={3}
          placeholder="Answer all questions. Show your working."
          className={cn(fieldCls, "resize-none")}
        />
      </Field>
      <Field label="Questions (hidden until the student starts)">
        <textarea value={f.questions} onChange={(e) => set("questions", e.target.value)} rows={6} className={cn(fieldCls, "resize-y")} />
      </Field>
      {editing && <QuestionPaperField a={editing} label="Question paper (hidden until the student starts)" />}
      {!editing && (
        <Field label="Question paper (optional, hidden until the student starts)">
          <input
            type="file"
            onChange={(e) => setPaper(e.target.files?.[0] ?? null)}
            className="block w-full text-sm text-navy file:mr-3 file:rounded-full file:border-0 file:bg-navy-deep file:px-4 file:py-2 file:text-sm file:font-semibold file:text-gold"
          />
        </Field>
      )}
      {progress !== null && (
        <div className="-mt-2 h-1.5 overflow-hidden rounded-full bg-navy/10">
          <div className="h-full rounded-full bg-gold" style={{ width: `${Math.max(3, progress * 100)}%` }} />
        </div>
      )}
      <Btn
        variant="gold"
        size="lg"
        disabled={!ok || busy}
        onClick={async () => {
          setBusy(true);
          if (editing) {
            const saved = await updateAssessment(editing.id, {
              title: f.title.trim(),
              unit: f.title.trim(),
              brief: f.brief.trim(),
              dueAt: due.toISOString(),
              maxMarks: marks,
              timeLimitMin: limit,
              questions: f.questions,
              proctorCamera: f.camera,
              proctorScreen: f.screen,
              retakes: Number(f.retakes),
            });
            setBusy(false);
            if (!saved) return;
            toast("Assessment saved");
            onDone();
            return;
          }
          let attachment: Partial<Pick<Assignment, "attachmentFileId" | "attachmentName" | "attachmentMime">> = {};
          if (paper) {
            try {
              setProgress(0);
              // one upload; every student's copy points to the same file
              const up = await uploadFile(paper, { purpose: "assignment", cohortId: forIds[0] }, setProgress);
              attachment = { attachmentFileId: up.id, attachmentName: paper.name, attachmentMime: up.mimeType || paper.type };
            } catch (e) {
              setBusy(false);
              setProgress(null);
              toast(e instanceof Error ? e.message : "Upload failed");
              return;
            }
          }
          let saved = true;
          for (const cohortId of forIds)
            saved =
              (await addAssessment({
                cohortId,
                title: f.title.trim(),
                kind: "Assessment",
                strand: null,
                unit: f.title.trim(),
                brief: f.brief.trim(),
                dueAt: due.toISOString(),
                maxMarks: marks,
                grading: "marks",
                timeLimitMin: limit,
                questions: f.questions,
                proctorCamera: f.camera,
                proctorScreen: f.screen,
                retakes: Number(f.retakes),
                ...attachment,
              })) && saved;
          setBusy(false);
          if (!saved) return;
          toast(forIds.length > 1 ? `Assessment set for ${forIds.length} students` : "Assessment set");
          onDone();
        }}
      >
        {!editing && <Plus size={16} />}
        {busy ? "Saving…" : editing ? "Save changes" : "Set assessment"}
      </Btn>

      {editing &&
        (deleting ? (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border-l-[3px] border-gold bg-navy/[0.04] p-4">
            <p className="flex-1 text-[15px] font-semibold text-navy">Delete this assessment, its attempt and answer?</p>
            <Btn
              variant="navy"
              size="sm"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                const ok = await deleteAssignment(editing.id);
                setBusy(false);
                if (!ok) return;
                toast("Assessment deleted");
                onDone();
              }}
            >
              <Trash2 size={14} /> Delete
            </Btn>
            <Btn variant="ghost" size="sm" onClick={() => setDeleting(false)}>
              Keep
            </Btn>
          </div>
        ) : (
          <div>
            <Btn variant="ghost" size="sm" onClick={() => setDeleting(true)}>
              <Trash2 size={14} /> Delete assessment
            </Btn>
          </div>
        ))}
    </div>
  );
}

/* ---------------- one student's attempt ---------------- */
function AttemptDetail({ a, student, onClose }: { a: Assignment; student: Student | undefined; onClose: () => void }) {
  const { db, now, openAttachment, allowRetake, toast } = useTeacher();
  const router = useRouter();
  const [confirm, setConfirm] = useState(false);
  const attempt = student ? attemptFor(db, a.id, student.id) : undefined;
  const sub = student ? submissionFor(db, a.id, student.id) : undefined;
  const state = student ? assessmentState(db, a, student.id, now) : "upcoming";
  const used = attempt && sub ? new Date(sub.submittedAt).getTime() - new Date(attempt.startedAt).getTime() : null;
  const late = attempt && sub ? new Date(sub.submittedAt).getTime() > new Date(attempt.endsAt).getTime() : false;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <Status tone={tone(state)}>{student ? STATE_LABEL[state] : "No student yet"}</Status>
        {isLate(db, a, sub) && <Status tone="attention">Late</Status>}
        <Status>{a.timeLimitMin} min</Status>
        {attempt && (a.retakes ?? 0) > 0 && (
          <Status>
            Attempt {attempt.attemptNo} of {1 + (a.retakes ?? 0)}
          </Status>
        )}
        <Status>
          Start before {fmtDate(a.dueAt)}, {fmtTime(a.dueAt)}
        </Status>
      </div>

      {attempt && (
        <dl className="grid grid-cols-2 gap-4 rounded-xl border border-navy/15 p-4 sm:grid-cols-3">
          <div>
            <dt className="text-[12px] text-navy font-semibold">Started</dt>
            <dd className="mt-1 text-sm font-semibold text-navy">
              {fmtDate(attempt.startedAt)}, {fmtTime(attempt.startedAt)}
            </dd>
          </div>
          <div>
            <dt className="text-[12px] text-navy font-semibold">Submitted</dt>
            <dd className="mt-1 text-sm font-semibold text-navy">
              {sub ? `${fmtTime(sub.submittedAt)}${overTime(db, a, sub) ? " (over time)" : late ? " (grace period)" : ""}` : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-[12px] text-navy font-semibold">Time used</dt>
            <dd className="mt-1 text-sm font-semibold text-navy">{used !== null ? fmtDuration(used) : "—"}</dd>
          </div>
        </dl>
      )}

      {a.brief && (
        <div>
          <Label>Instructions</Label>
          <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-navy">{a.brief}</p>
        </div>
      )}
      {db.questions[a.id] && (
        <div>
          <Label>Questions</Label>
          <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-navy">{db.questions[a.id]}</p>
        </div>
      )}
      {a.attachmentFileId && (
        <Btn variant="outline" size="sm" onClick={() => openAttachment(a.id)}>
          <Paperclip size={14} /> Question paper
        </Btn>
      )}

      {student && attempt && isProctored(a) && <ProctorRecord a={a} studentId={student.id} />}

      {sub?.answerText && <TypedAnswer text={sub.answerText} />}
      {sub && hasFile(sub) && <WorkFile sub={sub} className="[&_.doc-frame]:h-[60vh]" />}

      <div className="flex flex-wrap gap-2.5 border-t border-navy/10 pt-5">
        {sub && (
          <Btn variant="gold" onClick={() => router.push(`/portal/teacher/submissions/?back=1&open=${sub.id}`)}>
            <PenLine size={15} /> {sub.status === "marked" ? "Edit mark" : "Mark"}
          </Btn>
        )}
        {student && (attempt || sub) && (
          <Btn variant="ghost" onClick={() => setConfirm(true)}>
            <RotateCcw size={15} /> Allow retake
          </Btn>
        )}
      </div>

      <Modal open={confirm} onClose={() => setConfirm(false)} title="Allow a retake?">
        <div className="space-y-5">
          <p className="text-[15px] text-navy">
            {student?.name}&apos;s {["attempt", sub && "answer", isProctored(a) && "camera and screen record"].filter(Boolean).join(", ")} will be
            cleared. They can start again before {fmtDate(a.dueAt)},{" "}
            {fmtTime(a.dueAt)}.
          </p>
          <div className="flex gap-2.5">
            <Btn
              variant="navy"
              onClick={async () => {
                if (student && (await allowRetake(a.id, student.id))) {
                  toast("Retake allowed");
                  setConfirm(false);
                  onClose();
                }
              }}
            >
              <RotateCcw size={15} /> Allow retake
            </Btn>
            <Btn variant="ghost" onClick={() => setConfirm(false)}>
              Cancel
            </Btn>
          </div>
        </div>
      </Modal>
    </div>
  );
}

/* ---------------- page ---------------- */
export default function TeacherAssessments() {
  const { db, now } = useTeacher();
  const [who, setWho] = useState("all");
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const editing = db.assignments.find((a) => a.id === editId);

  const cohorts = [...db.cohorts].sort((a, b) => a.name.localeCompare(b.name));
  // one row per assessment; a group's row sums up its students (each attempt one click away)
  const rows = db.assignments
    .filter((a) => a.timeLimitMin && (who === "all" || a.cohortId === who))
    .map((a) => {
      const group = cohortOf(db, a.cohortId).isGroup;
      const student = group ? undefined : db.students.find((s) => s.cohortId === a.cohortId);
      return { a, group, student, state: student ? assessmentState(db, a, student.id, now) : ("upcoming" as AssessmentState) };
    })
    .sort((x, y) => new Date(y.a.dueAt).getTime() - new Date(x.a.dueAt).getTime());
  const rowKey = (r: { a: { id: string }; student?: { id: string } }) => `${r.a.id}|${r.student?.id ?? ""}`;
  const [groupOpen, setGroupOpen] = useState<string | null>(null);
  const groupA = db.assignments.find((a) => a.id === groupOpen);
  // the attempt being looked at: "assessment|student"
  const open = (() => {
    if (!openId) return undefined;
    const [aid, sid] = openId.split("|");
    const a = db.assignments.find((x) => x.id === aid);
    return a ? { a, student: db.students.find((s) => s.id === sid) } : undefined;
  })();
  // same filters as Assignments (marking lives in Submissions)
  // tabs by where the work is: still open, past due with work missing, or handed in
  const [tab, setTab] = useState<"open" | "closed" | "in" | "all">("open");
  const stage = new Map(rows.map((r) => [r.a.id, workStage(db, r.a, now)]));
  const upcoming = rows.filter((r) => stage.get(r.a.id) === "open").reverse();
  const past = rows.filter((r) => stage.get(r.a.id) === "past");
  const handedIn = rows.filter((r) => stage.get(r.a.id) === "in");
  const shown = tab === "open" ? upcoming : tab === "closed" ? past : tab === "in" ? handedIn : rows;

  return (
    <>
      <PageHeader
        title="Assessments"
        actions={
          <Btn variant="navy" onClick={() => setCreating(true)}>
            <Plus size={15} /> New assessment
          </Btn>
        }
      />

      <div className="mb-5">
        <Picker
          label="Student"
          value={who}
          onChange={setWho}
          options={[{ value: "all", label: "All students" }, ...cohorts.map((c) => ({ value: c.id, label: classLabel(c) }))]}
        />
      </div>

      <Segmented
        value={tab}
        onChange={setTab}
        className="mb-4"
        options={[
          { value: "open", label: "Upcoming", count: upcoming.length },
          { value: "closed", label: "Past due", count: past.length },
          { value: "in", label: "Handed in", count: handedIn.length },
          { value: "all", label: "All", count: rows.length },
        ]}
      />
      <Table
        minWidth={680}
        head={[
          { label: "Student" },
          { label: "Assessment" },
          { label: "Start before" },
          { label: "Status" },
          { label: "Score", align: "right" },
          { label: " ", align: "right" },
        ]}
      >
        {shown.length === 0 ? (
          <EmptyRow cols={6}>{tab === "open" ? "No upcoming assessments. Use New assessment to set one." : "Nothing here yet."}</EmptyRow>
        ) : (
          shown.map(({ a, group, student, state }) => {
            const sub = student ? submissionFor(db, a.id, student.id) : undefined;
            const work = group ? groupWork(db, a, now) : [];
            return (
              <RowLink key={a.id} onClick={() => (group ? setGroupOpen(a.id) : setOpenId(rowKey({ a, student })))}>
                <Td>
                  <StudentCell db={db} cohortId={a.cohortId} name={student?.name} />
                </Td>
                <Td className="text-navy">
                  <span className="block font-medium">{a.title}</span>
                  <span className="block text-[12px]">
                    {a.timeLimitMin} min{isProctored(a) && ` · ${proctorLabel(a)}`}
                  </span>
                </Td>
                <Td className="whitespace-nowrap">
                  {fmtDate(a.dueAt)}, {fmtTime(a.dueAt)}
                </Td>
                <Td>
                  {group ? (
                    <GroupStatus work={work} />
                  ) : (
                    <span className="inline-flex flex-wrap items-center gap-1.5">
                      <Status tone={tone(state)}>{student ? STATE_LABEL[state] : "Not joined"}</Status>
                      {isLate(db, a, sub) && <Status tone="attention">Late</Status>}
                    </span>
                  )}
                </Td>
                <Td align="right" className="whitespace-nowrap tabular-nums">
                  {group ? (
                    <span className={work.some((w) => w.sub?.status === "marked") ? "font-semibold text-navy" : "text-navy"}>
                      {groupScore(a, work)}
                    </span>
                  ) : sub?.status === "marked" ? (
                    <span className="font-semibold">
                      {sub.marks} / {a.maxMarks}
                    </span>
                  ) : (
                    <span>– / {a.maxMarks}</span>
                  )}
                </Td>
                <Td align="right">
                  <button
                    type="button"
                    aria-label={`Edit ${a.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditId(a.id);
                    }}
                    onKeyDown={(e) => e.stopPropagation()}
                    className="grid h-10 w-10 place-items-center rounded-md text-navy hover:bg-navy/[0.06] focus-gold"
                  >
                    <Pencil size={14} />
                  </button>
                </Td>
              </RowLink>
            );
          })
        )}
      </Table>

      <Modal open={creating} onClose={() => setCreating(false)} wide title="New assessment">
        <AssessmentForm cohorts={cohorts} initial={who === "all" ? undefined : who} onDone={() => setCreating(false)} />
      </Modal>

      <Modal
        open={!!editing}
        onClose={() => setEditId(null)}
        wide
        eyebrow={editing ? cohortOf(db, editing.cohortId).name : undefined}
        title="Edit assessment"
      >
        {editing && <AssessmentForm key={editing.id} cohorts={cohorts} editing={editing} onDone={() => setEditId(null)} />}
      </Modal>

      <Modal
        open={!!groupA}
        onClose={() => setGroupOpen(null)}
        eyebrow={groupA ? `${cohortOf(db, groupA.cohortId).name} · start before ${fmtDate(groupA.dueAt)}` : undefined}
        title={groupA?.title ?? ""}
        actions={
          groupA && (
            <Btn
              variant="outline"
              size="sm"
              onClick={() => {
                setGroupOpen(null);
                setEditId(groupA.id);
              }}
            >
              <Pencil size={13} /> Edit
            </Btn>
          )
        }
      >
        {groupA && (
          <GroupWorkList
            a={groupA}
            work={groupWork(db, groupA, now)}
            now={now}
            onPick={(w) => {
              setGroupOpen(null);
              setOpenId(`${groupA.id}|${w.st.id}`);
            }}
          />
        )}
      </Modal>

      <Modal open={!!open} onClose={() => setOpenId(null)} wide eyebrow={open?.student?.name} title={open?.a.title ?? ""}>
        {open && <AttemptDetail key={open.a.id} a={open.a} student={open.student} onClose={() => setOpenId(null)} />}
      </Modal>
    </>
  );
}
