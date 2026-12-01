"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, Clock, FileText, Paperclip, RotateCcw, Send, Timer, UploadCloud, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useStudent } from "@/lib/portal/store";
import { assessmentState, attemptFor, isLate, retakesLeft, submissionFor, type AssessmentState } from "@/lib/portal/selectors";
import { fmtBytes, fmtClock, fmtDate, fmtDateLong, fmtRelative, fmtTime, MB } from "@/lib/portal/format";
import { isPhoto, photosToPdf } from "@/lib/portal/photos-pdf";
import type { Assignment } from "@/lib/portal/types";
import { Btn, EmptyRow, Label, Modal, PageHeader, RowLink, Status, Table, Td, fieldCls } from "@/components/portal/ui";
import { useTick } from "@/components/portal/classroom";
import { FeedbackPanel, FileView, WorkAndFeedbackFiles, paperFile } from "@/components/portal/work";
import { ProctorBadge, ProctorChecklist, ProctorPaused, canShareScreen, isProctored, proctorLabel, useProctor } from "@/components/portal/proctor";
import { WorkThread } from "@/components/portal/thread";

const STATE_LABEL: Record<AssessmentState, string> = {
  upcoming: "Not started",
  "in-progress": "In progress",
  grace: "Time up",
  submitted: "Submitted",
  marked: "Marked",
  missed: "Overdue",
  "time-up": "Over time",
};
const tone = (s: AssessmentState) =>
  s === "marked" || s === "submitted" ? "done" : s === "upcoming" || s === "missed" || s === "in-progress" || s === "grace" || s === "time-up" ? "attention" : "plain";

/* ---------------- the timed room ---------------- */
function Room({ a }: { a: Assignment }) {
  const { db, me, parent, startAssessment, retakeAssessment, submitWork, openAttachment, toast } = useStudent();
  const now = useTick(1000);
  const state = assessmentState(db, a, me.id, now);
  const attempt = attemptFor(db, a.id, me.id);
  const sub = submissionFor(db, a.id, me.id);
  const key = `cl-answer-${a.id}`;

  const [confirming, setConfirming] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [retaking, setRetaking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [answer, setAnswer] = useState(() => {
    try {
      return localStorage.getItem(key) ?? sub?.answerText ?? "";
    } catch {
      return sub?.answerText ?? "";
    }
  });
  const input = useRef<HTMLInputElement>(null);

  // keep a local copy of the typed answer, so a refresh or a dropped connection loses nothing
  useEffect(() => {
    try {
      localStorage.setItem(key, answer);
    } catch {
      /* storage unavailable: the answer still lives in the page */
    }
  }, [key, answer]);

  // after the clock runs out they can keep going and submit; it counts as late
  const live = state === "in-progress" || state === "grace" || state === "time-up";
  const overtime = state === "grace" || state === "time-up";
  // camera / whole screen, when the teacher asked for them
  const proctored = isProctored(a);
  const p = useProctor(a, me.id, live && !parent);
  const { stop } = p;
  useEffect(() => {
    if (state === "submitted" || state === "marked") stop();
  }, [state, stop]);
  const paused = proctored && (state === "in-progress" || state === "time-up") && !p.ready;
  const noScreenHere = !!a.proctorScreen && !canShareScreen();
  const left = attempt ? new Date(attempt.endsAt).getTime() - now : 0;
  const over = attempt ? now - new Date(attempt.endsAt).getTime() : 0;
  const tries = 1 + (a.retakes ?? 0);
  const canRetake = !parent && state === "submitted" && !!attempt && retakesLeft(db, a, me.id) > 0;
  const canSend = live && !busy && !sub && (answer.trim().length > 0 || !!file);

  const submit = async () => {
    if (!canSend) return;
    setBusy(true);
    setProgress(0);
    const ok = await submitWork({ assignmentId: a.id, studentId: me.id, file, answerText: answer, onProgress: setProgress });
    setBusy(false);
    if (!ok) return;
    setFile(null);
    try {
      localStorage.removeItem(key);
    } catch {
      /* nothing saved */
    }
    toast("Submitted");
  };

  return (
    <div>
      <Link href="/portal/student/assessments/" className="mb-5 inline-flex items-center gap-2 text-sm font-medium text-navy hover:text-gold">
        <ArrowLeft size={15} /> All assessments
      </Link>

      {/* header band: timer while live */}
      <div className={cn("rounded-2xl bg-navy-deep p-6", live && "sticky top-[7.5rem] z-30 shadow-[0_18px_40px_-20px_rgba(8,16,33,0.7)]")}>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-[12px] text-gold font-semibold">
              Timed assessment · {a.timeLimitMin} min · {a.maxMarks} marks{proctored && ` · ${proctorLabel(a)} on`}
            </p>
            <h1 className="mt-1.5 text-[1.5rem] font-bold leading-tight tracking-tight text-white">{a.title}</h1>
          </div>
          {live && (
            <div className="text-right">
              <p className="text-[12px] text-white/80 font-semibold">
                {overtime ? "Over time" : "Time left"}
              </p>
              <p className="text-[2rem] font-bold leading-none tabular-nums text-gold">{overtime ? `+${fmtClock(over)}` : fmtClock(left)}</p>
            </div>
          )}
        </div>
      </div>

      {/* not started (overdue ones can still be started; they're marked late) */}
      {(state === "upcoming" || state === "missed") && (
        <div className="mt-6 space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Fact label={state === "missed" ? "Was due" : "Start before"} value={`${fmtDate(a.dueAt)}, ${fmtTime(a.dueAt)}`} />
            <Fact label="Time once started" value={`${a.timeLimitMin} minutes`} />
            <Fact label={tries > 1 ? "Marks · attempts" : "Marks"} value={tries > 1 ? `${a.maxMarks} · ${tries}` : String(a.maxMarks)} />
          </div>
          {a.brief && (
            <div className="rounded-xl border-l-[3px] border-gold bg-navy/[0.04] p-5">
              <Label>Instructions</Label>
              <p className="mt-2 whitespace-pre-wrap text-[15px] leading-relaxed text-navy">{a.brief}</p>
            </div>
          )}
          {state === "missed" && (
            <p className="text-[15px] font-semibold text-navy">
              This was due {fmtRelative(a.dueAt, now)}. You can still take it, but it will be marked as a late submission.
            </p>
          )}
          {parent ? (
            <p className="text-[15px] font-semibold text-navy">Not started yet.</p>
          ) : noScreenHere ? (
            <p className="rounded-xl border-l-[3px] border-gold bg-navy/[0.04] p-4 text-[15px] font-semibold text-navy">
              This assessment shares your screen. Take it on a laptop or desktop computer.
            </p>
          ) : (
            <Btn variant="gold" size="lg" onClick={() => setConfirming(true)}>
              <Timer size={18} /> {state === "missed" ? "Start late" : "Start assessment"}
            </Btn>
          )}
        </div>
      )}

      {live && overtime && !sub && (
        <p className="mt-4 rounded-xl border-2 border-gold p-4 text-[15px] font-semibold text-navy">
          Time&apos;s up. You can still submit, but it will be marked as late.
        </p>
      )}

      {/* live, but the camera or screen went off: questions hidden until they're back */}
      {paused && <ProctorPaused a={a} p={p} />}
      {live && proctored && <ProctorBadge p={p} />}

      {/* live */}
      {live && !paused && (
        <div className="mt-6 space-y-6">
          {a.brief && (
            <div className="rounded-xl border-l-[3px] border-gold bg-navy/[0.04] p-5">
              <Label>Instructions</Label>
              <p className="mt-2 whitespace-pre-wrap text-[15px] leading-relaxed text-navy">{a.brief}</p>
            </div>
          )}
          {db.questions[a.id] && (
            <div className="rounded-xl border border-navy/15 p-5">
              <Label>Questions</Label>
              <p className="mt-3 whitespace-pre-wrap text-[15px] leading-relaxed text-navy">{db.questions[a.id]}</p>
            </div>
          )}
          {/* proctored: the paper opens in the page, since a new tab counts as leaving */}
          {a.attachmentFileId &&
            (proctored ? (
              <FileView file={paperFile(a)} className="[&_.doc-frame]:h-[75vh]" />
            ) : (
              <Btn variant="navy" onClick={() => openAttachment(a.id)}>
                <Paperclip size={15} /> Open question paper
              </Btn>
            ))}

          <div className="rounded-xl border border-navy/15 p-5">
            <Label>Your answer</Label>
            <textarea
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              rows={12}
              placeholder="Type your answer here, or upload your written work below."
              className={cn(fieldCls, "mt-3 resize-y leading-relaxed")}
            />
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <input
                ref={input}
                type="file"
                accept=".pdf,.doc,.docx,.jpg,.jpeg,.png,.heic"
                multiple
                className="sr-only" tabIndex={-1} aria-hidden="true"
                onChange={async (e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = "";
                  let f: File | null = files[0] ?? null;
                  if (files.length > 1) {
                    // several photos of handwritten pages → one PDF
                    if (!files.every(isPhoto)) return toast("To upload several files, choose photos only, or combine them into one PDF.");
                    try {
                      const ordered = files.sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true }));
                      f = await photosToPdf(ordered, `${a.title.replace(/[^\w\- ]+/g, "").trim().slice(0, 80) || "Answers"}.pdf`);
                    } catch (err) {
                      return toast(err instanceof Error ? err.message : "Couldn't combine the photos.");
                    }
                  }
                  if (f && f.size > 50 * MB) return toast("That file is over 50 MB.");
                  setFile(f);
                }}
              />
              {file ? (
                <span className="inline-flex items-center gap-2 rounded-full border border-gold bg-gold/10 px-3.5 py-2 text-sm font-medium text-navy">
                  <FileText size={14} /> {file.name} · {fmtBytes(file.size)}
                  <button type="button" aria-label="Remove file" onClick={() => setFile(null)} className="text-navy hover:text-gold">
                    <X size={14} />
                  </button>
                </span>
              ) : (
                <Btn variant="outline" onClick={() => input.current?.click()}>
                  <UploadCloud size={15} /> Upload file
                </Btn>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <Btn variant="gold" size="lg" disabled={!canSend} onClick={() => setFinishing(true)}>
              <Send size={16} />
              {busy ? (file ? `Uploading… ${Math.round(progress * 100)}%` : "Submitting…") : "Submit"}
            </Btn>
          </div>
        </div>
      )}

      {/* finished */}
      {(state === "submitted" || state === "marked") && (
        <div className="mt-6 space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <Status tone={tone(state)}>{STATE_LABEL[state]}</Status>
            {isLate(db, a, sub) && <Status tone="attention">Late</Status>}
            {attempt && tries > 1 && <Status>Attempt {attempt.attemptNo} of {tries}</Status>}
            {attempt && (
              <span className="text-sm text-navy">
                Started {fmtDateLong(attempt.startedAt)}, {fmtTime(attempt.startedAt)}
              </span>
            )}
          </div>
          {canRetake && (
            <Btn variant="navy" onClick={() => setRetaking(true)}>
              <RotateCcw size={15} /> Retake ({retakesLeft(db, a, me.id)} left)
            </Btn>
          )}

          {sub?.status === "marked" && <FeedbackPanel a={a} sub={sub} now={now} />}
          {sub && <WorkAndFeedbackFiles key={sub.feedbackFiles.map((f) => f.id).join()} sub={sub} student className="[&_.doc-frame]:h-[60vh]" />}
          <WorkThread assignmentId={a.id} studentId={me.id} />
        </div>
      )}

      <Modal open={retaking} onClose={() => setRetaking(false)} title="Start a retake?">
        <div className="space-y-5">
          <p className="text-[15px] leading-relaxed text-navy">
            You&apos;ll have <span className="font-semibold">{a.timeLimitMin} minutes</span> again. Your last answer will be replaced by the
            new one.
          </p>
          {proctored && <ProctorChecklist a={a} p={p} />}
          <div className="flex gap-2.5">
            <Btn
              variant="gold"
              disabled={busy || !p.ready}
              onClick={async () => {
                setBusy(true);
                const ok = await retakeAssessment(a.id);
                setBusy(false);
                setRetaking(false);
                if (!ok) return;
                setAnswer("");
                setFile(null);
                toast("Retake started. Good luck!");
              }}
            >
              <RotateCcw size={15} /> {busy ? "Starting…" : "Start retake"}
            </Btn>
            <Btn variant="ghost" onClick={() => setRetaking(false)}>
              Not now
            </Btn>
          </div>
        </div>
      </Modal>

      <Modal open={finishing} onClose={() => setFinishing(false)} title="Submit and finish?">
        <div className="space-y-5">
          <p className="text-[15px] leading-relaxed text-navy">
            Submitting ends the assessment. The timer stops and you can&apos;t change or add to your answer afterwards.
            {overtime && " The time is up, so it will be marked as late."}
          </p>
          <div className="flex gap-2.5">
            <Btn
              variant="gold"
              disabled={busy}
              onClick={() => {
                setFinishing(false);
                void submit();
              }}
            >
              <Send size={15} /> Submit and finish
            </Btn>
            <Btn variant="ghost" onClick={() => setFinishing(false)}>
              Keep working
            </Btn>
          </div>
        </div>
      </Modal>

      <Modal open={confirming} onClose={() => setConfirming(false)} title="Start now?">
        <div className="space-y-5">
          <p className="text-[15px] leading-relaxed text-navy">
            You&apos;ll have <span className="font-semibold">{a.timeLimitMin} minutes</span>. The clock keeps running even if you close this page.
            Once you submit, the assessment ends and your answer can&apos;t be changed.
          </p>
          {proctored && <ProctorChecklist a={a} p={p} />}
          <div className="flex gap-2.5">
            <Btn
              variant="gold"
              disabled={busy || !p.ready}
              onClick={async () => {
                setBusy(true);
                const ok = await startAssessment(a.id);
                setBusy(false);
                setConfirming(false);
                if (ok) toast("Assessment started. Good luck!");
              }}
            >
              <Clock size={15} /> {busy ? "Starting…" : "Start"}
            </Btn>
            <Btn variant="ghost" onClick={() => setConfirming(false)}>
              Not yet
            </Btn>
          </div>
        </div>
      </Modal>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-navy/15 p-4">
      <p className="text-[12px] text-navy font-semibold">{label}</p>
      <p className="mt-1.5 text-lg font-bold text-navy">{value}</p>
    </div>
  );
}

/* ---------------- list ---------------- */
function Assessments() {
  const { db, me, now } = useStudent();
  const router = useRouter();
  const params = useSearchParams();
  const openId = params.get("open");

  const list = db.assignments
    .filter((a) => a.cohortId === me.cohortId && a.timeLimitMin)
    .map((a) => ({ a, state: assessmentState(db, a, me.id, now), sub: submissionFor(db, a.id, me.id) }))
    .sort((x, y) => {
      const rank = (s: AssessmentState) => (s === "in-progress" || s === "grace" || s === "time-up" ? 0 : s === "upcoming" ? 1 : 2);
      return rank(x.state) - rank(y.state) || new Date(x.a.dueAt).getTime() - new Date(y.a.dueAt).getTime();
    });

  const open = openId ? list.find((r) => r.a.id === openId)?.a : undefined;
  if (open) return <Room key={open.id} a={open} />;

  return (
    <>
      <PageHeader title="Assessments" />
      <Table head={[{ label: "Assessment" }, { label: "Time" }, { label: "Start before" }, { label: "Status" }, { label: "Score", align: "right" }]}>
        {list.length === 0 ? (
          <EmptyRow cols={5}>No assessments yet.</EmptyRow>
        ) : (
          list.map(({ a, state, sub }) => (
            <RowLink key={a.id} onClick={() => router.push(`/portal/student/assessments/?open=${a.id}`)}>
              <Td className="font-medium">{a.title}</Td>
              <Td className="whitespace-nowrap">{a.timeLimitMin} min</Td>
              <Td className="whitespace-nowrap">
                {fmtDate(a.dueAt)}, {fmtTime(a.dueAt)}
              </Td>
              <Td>
                <span className="inline-flex flex-wrap gap-1.5">
                  <Status tone={tone(state)}>{STATE_LABEL[state]}</Status>
                  {isLate(db, a, sub) && <Status tone="attention">Late</Status>}
                </span>
              </Td>
              <Td align="right" className="whitespace-nowrap tabular-nums">
                {sub?.status === "marked" && !sub.seenAt ? (
                  <span className="font-medium text-navy underline decoration-gold decoration-2 underline-offset-4">New feedback</span>
                ) : sub?.status === "marked" ? (
                  <span className="font-semibold">
                    {sub.marks} / {a.maxMarks}
                  </span>
                ) : (
                  <span>– / {a.maxMarks}</span>
                )}
              </Td>
            </RowLink>
          ))
        )}
      </Table>
    </>
  );
}

export default function StudentAssessments() {
  return (
    <Suspense>
      <Assessments />
    </Suspense>
  );
}
