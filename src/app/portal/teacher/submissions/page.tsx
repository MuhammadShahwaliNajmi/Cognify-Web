"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronLeft, ChevronRight, Paperclip, Send, Upload, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { classLabel, cohortOf, isLate, scoreText } from "@/lib/portal/selectors";
import { useTeacher } from "@/lib/portal/store";
import { HOUR, fmtBytes, fmtDate, fmtDuration, fmtRelative, fmtTime } from "@/lib/portal/format";
import { TaskDetails, WorkAndFeedbackFiles, cleanPoint, prefetchWork } from "@/components/portal/work";
import type { Submission } from "@/lib/portal/types";
import {
  Avatar,
  Btn,
  Chip,
  EmptyRow,
  AutoTextarea,
  Field,
  Label,
  Modal,
  PageHeader,
  Picker,
  RowLink,
  Segmented,
  Status,
  Table,
  Td,
  fieldCls,
  labelCls,
} from "@/components/portal/ui";
import { CommentBank, WorkThread } from "@/components/portal/thread";
import { StudentCell } from "@/components/portal/student-cell";

const navBtn =
  "grid h-9 w-9 place-items-center rounded-full border border-navy/12 text-navy transition-colors hover:border-gold disabled:opacity-30 focus-gold";

const lines = (s: string) => s.split("\n").map(cleanPoint).filter(Boolean);

function MarkForm({ sub, onReturned }: { sub: Submission; onReturned: () => void }) {
  const { db, now, markWork, toast } = useTeacher();
  const [busy, setBusy] = useState(false);
  const a = db.assignments.find((x) => x.id === sub.assignmentId)!;
  const st = db.students.find((s) => s.id === sub.studentId)!;
  const [marks, setMarks] = useState(sub.marks !== undefined ? String(sub.marks) : "");
  const [feedback, setFeedback] = useState(sub.feedback ?? "");
  const [strengths, setStrengths] = useState((sub.strengths ?? []).map(cleanPoint).join("\n"));
  const [improvements, setImprovements] = useState((sub.improvements ?? []).map(cleanPoint).join("\n"));

  // feedback-only work stores a nominal 1; pass/fail and complete are 1 or 0
  const n = a.grading === "none" ? 1 : Number(marks);
  const marksOk = a.grading === "none" || (marks.trim() !== "" && Number.isFinite(n) && n >= 0 && n <= a.maxMarks);
  const ok = marksOk && feedback.trim().length > 0;
  const late = isLate(db, a, sub);

  return (
    <div className="grid grid-cols-1 gap-5 md:h-[calc(94dvh-8.5rem)] md:grid-cols-[minmax(0,1fr)_400px]">
      {/* the work, large (and any files returned with the feedback) */}
      <WorkAndFeedbackFiles key={sub.feedbackFiles.map((f) => f.id).join()} sub={sub} className="md:overflow-y-auto" />

      {/* the mark */}
      <div className="min-h-0 space-y-5 md:overflow-y-auto md:pr-1">
        <div className="flex items-center gap-3">
          <Avatar name={st.name} />
          <div className="min-w-0">
            <p className="text-[15px] font-semibold tracking-tight text-navy">{st.name}</p>
            <p className="text-[13px] text-navy">
              Handed in {fmtDate(sub.submittedAt)}, {fmtTime(sub.submittedAt)}
              {late && (
                <span className="ml-2 align-middle">
                  <Status tone="attention">Late</Status>
                </span>
              )}
            </p>
          </div>
        </div>

        {sub.note && (
          <div className="rounded-2xl bg-gold/15 p-4">
            <Label>Note from {st.name.split(" ")[0]}</Label>
            <p className="mt-1.5 text-sm italic leading-relaxed text-navy">&ldquo;{sub.note}&rdquo;</p>
          </div>
        )}

        <TaskDetails a={a}>
          {db.questions[a.id] && (
            <p className="mt-3 whitespace-pre-wrap border-t border-navy/10 pt-3 text-sm leading-relaxed text-navy">{db.questions[a.id]}</p>
          )}
        </TaskDetails>

        {(a.grading === "pass_fail" || a.grading === "complete") && (
          <Field label="Result">
            <div className="mt-2 flex gap-2">
              {(a.grading === "pass_fail" ? ["Pass", "Fail"] : ["Complete", "Incomplete"]).map((label, i) => {
                const v = i === 0 ? "1" : "0";
                return (
                  <button
                    key={label}
                    type="button"
                    aria-pressed={marks === v}
                    onClick={() => setMarks(v)}
                    className={cn(
                      "min-h-[44px] rounded-full border px-5 text-[14px] font-semibold transition-colors focus-gold",
                      marks === v ? "border-navy bg-navy-deep text-white" : "border-navy/20 text-navy hover:border-gold",
                    )}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </Field>
        )}
        {a.grading === "marks" && (
          <Field label={`Marks (out of ${a.maxMarks})`}>
            <div className="mt-2 flex items-center gap-3">
              <input
                value={marks}
                onChange={(e) => setMarks(e.target.value.replace(/[^\d.]/g, ""))}
                inputMode="decimal"
                placeholder="0"
                aria-invalid={marks !== "" && !marksOk}
                className={cn(fieldCls, "!mt-0 w-28 text-center text-xl font-semibold tabular-nums")}
              />
              <span className="text-lg font-medium text-navy">/ {a.maxMarks}</span>
              {marksOk && <Chip tone="navy">{Math.round((n / a.maxMarks) * 100)}%</Chip>}
            </div>
          </Field>
        )}
        {a.grading === "marks" && marks !== "" && !marksOk && (
          <p className="-mt-2 text-xs font-medium text-navy">Enter a mark between 0 and {a.maxMarks}.</p>
        )}

        <Field label="Overall feedback">
          <AutoTextarea
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            minRows={5}
            placeholder="What level is this, and why?"
          />
          <CommentBank value={feedback} onInsert={(t) => setFeedback((v) => (v.trim() ? `${v.trim()} ${t}` : t))} />
        </Field>
        <Field label="What they did well">
          <AutoTextarea value={strengths} onChange={(e) => setStrengths(e.target.value)} placeholder="One point per line" />
          <CommentBank value={strengths} onInsert={(t) => setStrengths((v) => (v.trim() ? `${v.trim()}\n${t}` : t))} />
        </Field>
        <Field label={a.grading === "marks" ? "To gain more marks" : "To improve"}>
          <AutoTextarea value={improvements} onChange={(e) => setImprovements(e.target.value)} placeholder="One point per line" />
          <CommentBank value={improvements} onInsert={(t) => setImprovements((v) => (v.trim() ? `${v.trim()}\n${t}` : t))} />
        </Field>

        <ReturnFiles sub={sub} />

        <WorkThread assignmentId={a.id} studentId={sub.studentId} />

        {sub.status === "marked" && sub.reflection && (
          <div className="rounded-2xl bg-navy/[0.04] p-4">
            <Label>Their next step</Label>
            <p className="mt-1.5 text-sm italic leading-relaxed text-navy">&ldquo;{sub.reflection}&rdquo;</p>
          </div>
        )}

        <div className="sticky bottom-0 -mx-1 bg-white px-1 pb-1 pt-2">
          <Btn
            variant="gold"
            size="lg"
            className="w-full"
            disabled={!ok || busy}
            onClick={async () => {
              setBusy(true);
              const saved = await markWork(sub.id, {
                marks: n,
                feedback: feedback.trim(),
                strengths: lines(strengths),
                improvements: lines(improvements),
              });
              setBusy(false);
              if (!saved) return;
              toast(sub.status === "marked" ? "Feedback updated" : `Returned to ${st.name.split(" ")[0]}`);
              onReturned();
            }}
          >
            <Send size={16} />
            {busy ? "Saving…" : sub.status === "marked" ? "Update feedback" : "Return to student"}
          </Btn>
          {sub.status === "marked" && sub.markedAt && (
            <p className="mt-2 text-center text-xs text-navy">Returned {fmtRelative(sub.markedAt, now)}</p>
          )}
        </div>
      </div>
    </div>
  );
}

/** Files returned with the feedback: a marked copy, a model answer, a mark scheme… */
function ReturnFiles({ sub }: { sub: Submission }) {
  const { addFeedbackFiles, removeFeedbackFile, toast } = useTeacher();
  const input = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  const add = async (files: File[]) => {
    if (!files.length) return;
    setProgress(0);
    const ok = await addFeedbackFiles(sub.id, files, setProgress);
    setProgress(null);
    if (ok) toast(files.length === 1 ? "File attached" : `${files.length} files attached`);
  };

  return (
    <div>
      <span className={labelCls}>Return files</span>
      <p className="mt-1 text-[13px] text-navy">A marked copy, model answer or mark scheme. The student sees it with the feedback.</p>
      {sub.feedbackFiles.length > 0 && (
        <ul className="mt-2.5 space-y-2">
          {sub.feedbackFiles.map((f) => (
            <li key={f.id} className="flex items-center gap-2.5 rounded-xl border border-navy/12 px-3 py-2">
              <Paperclip size={14} className="shrink-0 text-navy" />
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-navy">{f.name}</span>
              {f.sizeBytes ? <span className="text-xs text-navy">{fmtBytes(f.sizeBytes)}</span> : null}
              <button
                type="button"
                aria-label={`Remove ${f.name}`}
                disabled={removing === f.id}
                onClick={async () => {
                  setRemoving(f.id);
                  const ok = await removeFeedbackFile(f.id);
                  setRemoving(null);
                  if (ok) toast("File removed");
                }}
                className="grid h-9 w-9 place-items-center rounded-full text-navy transition-colors hover:bg-navy/[0.06] focus-gold disabled:opacity-40"
              >
                <X size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <input
        ref={input}
        type="file"
        multiple
        className="sr-only" tabIndex={-1} aria-hidden="true"
        accept=".pdf,.doc,.docx,.jpg,.jpeg,.png,.heic,.xlsx,.pptx"
        onChange={(e) => {
          add(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      <Btn variant="outline" size="sm" className="mt-2.5" disabled={progress !== null} onClick={() => input.current?.click()}>
        <Upload size={14} />
        {progress !== null ? `Uploading… ${Math.round(progress * 100)}%` : "Attach a file"}
      </Btn>
    </div>
  );
}

type Tab = "queue" | "returned" | "all";

function Submissions() {
  const { db, now } = useTeacher();
  const router = useRouter();
  const params = useSearchParams();
  const [tab, setTab] = useState<Tab>("queue");
  const [who, setWho] = useState("all");
  const [openId, setOpenId] = useState<string | null>(params.get("open"));

  // a student, or a whole group ("g:<class id>")
  const inGroup = (studentId: string) => db.students.find((s) => s.id === studentId)?.cohortId === who.slice(2);
  const subs = db.submissions.filter((x) => who === "all" || x.studentId === who || (who.startsWith("g:") && inGroup(x.studentId)));
  const queue = subs
    .filter((x) => x.status === "submitted")
    .sort((a, b) => new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime());
  const returned = subs
    .filter((x) => x.status === "marked")
    .sort((a, b) => new Date(b.markedAt!).getTime() - new Date(a.markedAt!).getTime());
  const all = [...subs].sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
  const list = tab === "queue" ? queue : tab === "returned" ? returned : all;

  const open = db.submissions.find((x) => x.id === openId) ?? null;
  const openA = open && db.assignments.find((a) => a.id === open.assignmentId);
  const openSt = open && db.students.find((x) => x.id === open.studentId);
  // step through the list on screen (opened from elsewhere: just this one)
  const at = open ? list.findIndex((x) => x.id === open.id) : -1;
  const prev = at > 0 ? list[at - 1] : null;
  const next = at >= 0 && at < list.length - 1 ? list[at + 1] : null;
  // the neighbours' work loads in the background, so the arrows open it at once
  useEffect(() => {
    prefetchWork(next ?? undefined);
    prefetchWork(prev ?? undefined);
  }, [next?.id, prev?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => {
    setOpenId(null);
    // opened from another page: go back there; opened from an email link: stay on Submissions
    if (params.get("back")) router.back();
    else if (params.get("open")) router.replace("/portal/teacher/submissions/", { scroll: false });
  };
  // after returning one from "To mark", go straight to the next
  const afterReturn = () => (tab === "queue" && next ? setOpenId(next.id) : close());

  return (
    <>
      <PageHeader title="Submissions" />

      <div className="mb-5">
        <Picker
          label="Student"
          value={who}
          onChange={setWho}
          options={[
            { value: "all", label: "All students" },
            // a group class is one entry; its students aren't listed on their own
            ...[
              ...db.cohorts.filter((c) => c.isGroup).map((c) => ({ value: `g:${c.id}`, label: classLabel(c) })),
              ...db.students
                .filter((s) => !cohortOf(db, s.cohortId).isGroup)
                .map((s) => ({ value: s.id, label: s.name })),
            ].sort((a, b) => a.label.localeCompare(b.label)),
          ]}
        />
      </div>

      <Segmented
        value={tab}
        onChange={setTab}
        options={[
          { value: "queue", label: "To mark", count: queue.length },
          { value: "returned", label: "Returned", count: returned.length },
          { value: "all", label: "All", count: all.length },
        ]}
      />

      <div className="mt-4">
        <Table
          head={[{ label: "Student" }, { label: "Work" }, { label: "Handed in" }, { label: "Status" }, { label: "Score", align: "right" }]}
        >
          {list.length === 0 ? (
            <EmptyRow cols={5}>
              {tab === "queue" ? "Nothing to mark. New work appears here the moment a student hands it in." : "Nothing here yet."}
            </EmptyRow>
          ) : (
            list.map((x) => {
              const st = db.students.find((s) => s.id === x.studentId);
              const a = db.assignments.find((y) => y.id === x.assignmentId);
              if (!st || !a) return null;
              const left = new Date(x.submittedAt).getTime() + 24 * HOUR - now;
              return (
                <RowLink key={x.id} onClick={() => setOpenId(x.id)} onHover={() => prefetchWork(x)}>
                  <Td>
                    <StudentCell db={db} cohortId={st.cohortId} name={st.name} />
                  </Td>
                  <Td className="text-navy">
                    <span className="block font-medium">{a.title}</span>
                    <span className="block text-[12px]">{a.timeLimitMin ? "Timed assessment" : a.kind}</span>
                  </Td>
                  <Td className="whitespace-nowrap">
                    <span title={`${fmtDate(x.submittedAt)}, ${fmtTime(x.submittedAt)}`}>{fmtRelative(x.submittedAt, now)}</span>
                    {isLate(db, a, x) && (
                      <span className="ml-2 align-middle">
                        <Status tone="attention">Late</Status>
                      </span>
                    )}
                  </Td>
                  <Td>
                    {x.status === "marked" ? (
                      <Status tone="done">Returned</Status>
                    ) : left < 0 ? (
                      <Status tone="attention">Marking overdue {fmtDuration(-left)}</Status>
                    ) : left < 6 * HOUR ? (
                      <Status tone="attention">{fmtDuration(left)} left</Status>
                    ) : (
                      <Status>{fmtDuration(left)} left</Status>
                    )}
                  </Td>
                  <Td align="right" className="whitespace-nowrap tabular-nums">
                    {x.status === "marked" ? (
                      <span className="font-semibold text-navy">{scoreText(a, x.marks)}</span>
                    ) : (
                      <span className="font-medium text-navy underline decoration-gold decoration-2 underline-offset-4">Mark</span>
                    )}
                  </Td>
                </RowLink>
              );
            })
          )}
        </Table>
      </div>

      <Modal
        open={!!open}
        onClose={close}
        full
        eyebrow={openA ? `${openA.title} · ${openA.kind}` : undefined}
        title={openSt?.name ?? ""}
        actions={
          at >= 0 && list.length > 1 ? (
            <div className="hidden items-center gap-1 md:flex">
              <button type="button" aria-label="Previous" disabled={!prev} onClick={() => prev && setOpenId(prev.id)} className={navBtn}>
                <ChevronLeft size={16} />
              </button>
              <span className="px-1 text-[13px] font-semibold tabular-nums text-navy">
                {at + 1} of {list.length}
              </span>
              <button type="button" aria-label="Next" disabled={!next} onClick={() => next && setOpenId(next.id)} className={navBtn}>
                <ChevronRight size={16} />
              </button>
            </div>
          ) : null
        }
      >
        {open && <MarkForm key={open.id} sub={open} onReturned={afterReturn} />}
      </Modal>
    </>
  );
}

export default function TeacherSubmissions() {
  return (
    <Suspense>
      <Submissions />
    </Suspense>
  );
}
