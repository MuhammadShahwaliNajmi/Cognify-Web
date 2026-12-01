"use client";

import { Suspense, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowUpRight, CheckCircle2, Clock, FileText, Paperclip, UploadCloud, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { gradingText, isLate, resubmitsLeft, scoreText, submissionFor } from "@/lib/portal/selectors";
import { useStudent } from "@/lib/portal/store";
import { HOUR, MB, fmtBytes, fmtDate, fmtDuration, fmtRelative, fmtTime } from "@/lib/portal/format";
import { isPhoto, photosToPdf } from "@/lib/portal/photos-pdf";
import type { Assignment, Submission } from "@/lib/portal/types";
import {
  Btn,
  Chip,
  EmptyRow,
  Field,
  Label,
  Modal,
  PageHeader,
  RowLink,
  Segmented,
  Status,
  Table,
  Td,
  fieldCls,
} from "@/components/portal/ui";
import { FeedbackPanel, LastTargets, TypedAnswer, WorkAndFeedbackFiles, WorkFile, hasFile } from "@/components/portal/work";
import { WorkThread } from "@/components/portal/thread";

type Tab = "todo" | "submitted" | "marked" | "all";

/* ---------- upload form ---------- */
function SubmitForm({ a, replacing, onDone }: { a: Assignment; replacing?: boolean; onDone?: () => void }) {
  const { me, submitWork, toast } = useStudent();
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  const [pages, setPages] = useState(0); // photos combined into the PDF
  const [preparing, setPreparing] = useState(false);
  const pick = async (list: FileList | null) => {
    const files = Array.from(list ?? []);
    if (!files.length) return;
    let f = files[0];
    if (files.length > 1) {
      // several photos of handwritten pages → one PDF, in page order
      if (!files.every(isPhoto)) {
        toast("To hand in several files, choose photos only, or combine them into one PDF.");
        return;
      }
      setPreparing(true);
      try {
        const ordered = files.sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true }));
        f = await photosToPdf(
          ordered,
          `${
            a.title
              .replace(/[^\w\- ]+/g, "")
              .trim()
              .slice(0, 80) || "Work"
          }.pdf`,
        );
      } catch (e) {
        toast(e instanceof Error ? e.message : "Couldn't combine the photos.");
        return;
      } finally {
        setPreparing(false);
      }
    }
    if (f.size > 25 * MB) {
      toast("That file is over 25 MB. Please export a smaller PDF.");
      return;
    }
    setPages(files.length > 1 ? files.length : 0);
    setFile(f);
  };

  const submit = async () => {
    if (!file || busy) return;
    setBusy(true);
    setProgress(0);
    const ok = await submitWork({ assignmentId: a.id, studentId: me.id, file, note, onProgress: setProgress });
    setBusy(false);
    if (!ok) return;
    toast("Submitted. Feedback within 24 hours.");
    onDone?.();
  };

  return (
    <div>
      <input
        ref={input}
        type="file"
        accept=".pdf,.doc,.docx,.jpg,.jpeg,.png,.heic"
        multiple
        className="sr-only" tabIndex={-1} aria-hidden="true"
        onChange={(e) => {
          pick(e.target.files);
          e.target.value = "";
        }}
      />
      {file ? (
        <div className="flex items-center gap-3 rounded-2xl border border-gold bg-gold/10 p-4">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-navy-deep text-gold">
            <FileText size={17} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-navy">{file.name}</p>
            <p className="text-xs text-navy">
              {pages ? `${pages} photos in one PDF · ` : ""}
              {fmtBytes(file.size)} · ready to submit
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setFile(null);
              setPages(0);
            }}
            aria-label="Remove file"
            className="grid h-10 w-10 place-items-center rounded-full text-navy transition-colors hover:text-navy focus-gold"
          >
            <X size={15} />
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => input.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            pick(e.dataTransfer.files);
          }}
          className={cn(
            "flex w-full flex-col items-center rounded-2xl border-2 border-dashed px-6 py-9 text-center transition-colors focus-gold",
            over ? "border-gold bg-gold/10" : "border-navy/15 hover:border-gold",
          )}
        >
          <span className="grid h-12 w-12 place-items-center rounded-full bg-navy-deep text-gold">
            <UploadCloud size={20} />
          </span>
          <span className="mt-3.5 text-[15px] font-semibold tracking-tight text-navy">
            {preparing ? "Putting your photos together…" : replacing ? "Choose a replacement file" : "Choose your file, or drop it here"}
          </span>
          <span className="mt-1 text-[13px] text-navy">PDF, Word, or photos of handwritten work (pick all the pages at once)</span>
        </button>
      )}

      <div className="mt-4">
        <Field label="Note for your examiner (optional)">
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            placeholder="Anything you were unsure about?"
            className={cn(fieldCls, "resize-none")}
          />
        </Field>
      </div>
      <div className="mt-5 flex items-center gap-3">
        <Btn variant="gold" size="lg" disabled={!file || busy || preparing} onClick={submit}>
          <ArrowUpRight size={17} />
          {busy ? `Uploading… ${Math.round(progress * 100)}%` : replacing ? "Replace submission" : "Submit work"}
        </Btn>
        {replacing && (
          <Btn variant="ghost" onClick={onDone}>
            Cancel
          </Btn>
        )}
      </div>
    </div>
  );
}

/* ---------- returned work: their work beside the feedback ---------- */
function Returned({ a, sub }: { a: Assignment; sub: Submission }) {
  const { now, openAttachment } = useStudent();
  return (
    <div className="grid grid-cols-1 gap-5 md:h-[calc(94dvh-8.5rem)] md:grid-cols-[minmax(0,1fr)_420px]">
      {/* feedback first on phones */}
      <div className="min-h-0 space-y-4 md:order-2 md:overflow-y-auto md:pr-1">
        <FeedbackPanel a={a} sub={sub} now={now} />
        <details className="group rounded-2xl bg-navy/[0.04] p-4">
          <summary className="cursor-pointer list-none text-[13px] font-semibold text-navy">
            The task · {gradingText(a)}{" "}
            <span className="font-normal underline decoration-gold decoration-2 underline-offset-4 group-open:hidden">show</span>
          </summary>
          <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-navy">{a.brief}</p>
          {a.attachmentFileId && (
            <Btn variant="outline" size="sm" className="mt-3" onClick={() => openAttachment(a.id)}>
              <Paperclip size={13} /> Question paper
            </Btn>
          )}
        </details>
      </div>
      <div className="flex min-h-0 flex-col gap-4 md:order-1 md:overflow-y-auto">
        <WorkAndFeedbackFiles key={sub.feedbackFiles.map((f) => f.id).join()} sub={sub} student className="md:flex-1" />
        {sub.note && <p className="text-[13px] italic leading-relaxed text-navy">Your note: &ldquo;{sub.note}&rdquo;</p>}
      </div>
    </div>
  );
}

/* ---------- detail (inside the modal) ---------- */
function Detail({ a, sub }: { a: Assignment; sub?: Submission }) {
  const { me } = useStudent();
  return (
    <>
      {sub?.status === "marked" ? <Returned a={a} sub={sub} /> : <Pending a={a} sub={sub} />}
      <WorkThread assignmentId={a.id} studentId={me.id} className="mt-6" />
    </>
  );
}

function Pending({ a, sub }: { a: Assignment; sub?: Submission }) {
  const { db, me, now, parent, openAttachment } = useStudent();
  // the most recent returned work, to carry its next steps forward
  const last = db.submissions
    .filter((x) => x.studentId === me.id && x.status === "marked" && x.assignmentId !== a.id)
    .sort((x, y) => new Date(y.markedAt!).getTime() - new Date(x.markedAt!).getTime())
    .map((x) => ({ sub: x, a: db.assignments.find((y) => y.id === x.assignmentId)! }))
    .find((x) => x.a);
  const [replacing, setReplacing] = useState(false);
  const msLeft = new Date(a.dueAt).getTime() - now;

  const steps = sub
    ? [
        { t: isLate(db, a, sub) ? "Submitted late" : "Submitted", d: `${fmtDate(sub.submittedAt)}, ${fmtTime(sub.submittedAt)}`, done: true },
        {
          t: "With your examiner",
          d:
            sub.status === "marked"
              ? "Marked against the mark scheme"
              : `Feedback due in about ${fmtDuration(Math.max(0, new Date(sub.submittedAt).getTime() + 24 * HOUR - now))}`,
          done: sub.status === "marked",
          active: sub.status === "submitted",
        },
        {
          t: "Feedback returned",
          d: sub.markedAt ? `${fmtDate(sub.markedAt)}, ${fmtTime(sub.markedAt)}` : "You'll see your marks here",
          done: sub.status === "marked",
        },
      ]
    : [];

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <Chip tone="navy">{a.kind}</Chip>
        {a.unit && a.unit !== a.title && <Chip tone="soft">{a.unit}</Chip>}
        <Chip tone="soft">{gradingText(a)}</Chip>
        {!sub && (
          <Chip tone={msLeft < 0 ? "navy" : msLeft < 48 * HOUR ? "gold" : "outline"}>
            <Clock size={11} />
            {msLeft < 0 ? `Was due ${fmtRelative(a.dueAt, now)}` : `Due ${fmtDate(a.dueAt)}, ${fmtTime(a.dueAt)}`}
          </Chip>
        )}
        {sub && isLate(db, a, sub) && (
          <Chip tone="gold">
            <Clock size={11} />
            Handed in late
          </Chip>
        )}
      </div>

      <div className="mt-5 rounded-2xl bg-navy/[0.04] p-5">
        <Label>The task</Label>
        <p className="mt-2 text-[15px] leading-relaxed text-navy">{a.brief}</p>
        {a.attachmentFileId && (
          <button
            type="button"
            onClick={() => openAttachment(a.id)}
            className="mt-4 inline-flex items-center gap-2 rounded-full border border-navy/15 bg-white px-3.5 py-2 text-[13px] font-semibold text-navy transition-colors hover:border-gold hover:text-gold focus-gold"
          >
            <Paperclip size={13} />
            Open the question paper
          </button>
        )}
        {!a.attachmentFileId && a.attachmentUrl && (
          <a
            href={a.attachmentUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-4 inline-flex items-center gap-2 rounded-full border border-navy/15 bg-white px-3.5 py-2 text-[13px] font-semibold text-navy transition-colors hover:border-gold hover:text-gold focus-gold"
          >
            <Paperclip size={13} />
            Open the question paper
          </a>
        )}
      </div>

      {/* submitted → timeline */}
      {sub && sub.status !== "marked" && (
        <div className="mt-6">
          <div className="flex items-center justify-between gap-3">
            <Label>Your submission</Label>
            {!replacing && !parent && resubmitsLeft(a, sub) > 0 && (
              <Btn variant="ghost" size="sm" onClick={() => setReplacing(true)}>
                Replace{Number.isFinite(resubmitsLeft(a, sub)) && ` (${resubmitsLeft(a, sub)} left)`}
              </Btn>
            )}
          </div>
          {!replacing && hasFile(sub) && <WorkFile sub={sub} className="mt-3 [&_.doc-frame]:h-[55vh]" />}
          {!replacing && sub.answerText && <TypedAnswer text={sub.answerText} title="Your answer" className="mt-3" />}
          {sub.note && <p className="mt-2.5 text-[13px] italic leading-relaxed text-navy">&ldquo;{sub.note}&rdquo;</p>}

          {replacing ? (
            <div className="mt-5">
              <SubmitForm a={a} replacing onDone={() => setReplacing(false)} />
            </div>
          ) : (
            <ol className="mt-5 flex flex-col">
              {steps.map((s, i) => (
                <li key={s.t} className="relative flex gap-3.5 pb-5 last:pb-0">
                  {i < steps.length - 1 && (
                    <span className={cn("absolute left-[11px] top-6 h-[calc(100%-1.25rem)] w-px", s.done ? "bg-gold" : "bg-navy/12")} />
                  )}
                  <span
                    className={cn(
                      "relative z-10 mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full",
                      s.done ? "bg-gold text-navy-deep" : s.active ? "border-2 border-gold bg-white" : "border border-navy/20 bg-white",
                    )}
                  >
                    {s.done ? (
                      <CheckCircle2 size={14} />
                    ) : s.active ? (
                      <span className="h-2 w-2 animate-pulse-node rounded-full bg-gold" />
                    ) : null}
                  </span>
                  <div>
                    <p className={cn("text-sm font-semibold tracking-tight", s.done || s.active ? "text-navy" : "text-navy")}>{s.t}</p>
                    <p className="text-[13px] text-navy">{s.d}</p>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}

      {/* not submitted → last feedback's next steps, then upload */}
      {!sub && last && (
        <div className="mt-6">
          <LastTargets
            items={last.sub.improvements ?? []}
            reflection={last.sub.reflection}
            title={`From “${last.a.title}”, returned ${fmtDate(last.sub.markedAt!)}`}
          />
        </div>
      )}
      {!sub && parent && <p className="mt-6 text-[15px] font-semibold text-navy">Not handed in yet.</p>}
      {!sub && !parent && (
        <div className="mt-6">
          <Label>Hand in your work</Label>
          {msLeft < 0 && (
            <p className="mt-2 text-[15px] font-semibold text-navy">
              This was due {fmtRelative(a.dueAt, now)}. You can still hand it in; it will be marked as a late submission.
            </p>
          )}
          <div className="mt-3">
            <SubmitForm a={a} />
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------- page ---------- */
function Assignments() {
  const { db, me, now } = useStudent();
  const router = useRouter();
  const params = useSearchParams();
  const [openId, setOpenId] = useState<string | null>(params.get("open"));
  const [tab, setTab] = useState<Tab>("todo");

  const rows = db.assignments
    .filter((a) => a.cohortId === me.cohortId && !a.timeLimitMin)
    .map((a) => ({ a, sub: submissionFor(db, a.id, me.id) }))
    .sort((x, y) => new Date(y.a.dueAt).getTime() - new Date(x.a.dueAt).getTime());
  const groups: Record<Tab, typeof rows> = {
    todo: rows.filter((r) => !r.sub).reverse(),
    submitted: rows.filter((r) => r.sub?.status === "submitted"),
    marked: rows.filter((r) => r.sub?.status === "marked"),
    all: rows,
  };
  const open = rows.find((r) => r.a.id === openId);
  const list = groups[tab];

  const close = () => {
    setOpenId(null);
    // opened from another page: go back there; opened from an email link: stay on Assignments
    if (params.get("back")) router.back();
    else if (params.get("open")) router.replace("/portal/student/assignments/", { scroll: false });
  };

  return (
    <>
      <PageHeader title="Assignments" />

      <Segmented
        value={tab}
        onChange={setTab}
        options={[
          { value: "todo", label: "To do", count: groups.todo.length },
          { value: "submitted", label: "Submitted", count: groups.submitted.length },
          { value: "marked", label: "Graded", count: groups.marked.length },
          { value: "all", label: "All", count: groups.all.length },
        ]}
      />

      <div className="mt-4">
        <Table
          head={[{ label: "Assignment" }, { label: "Type" }, { label: "Due" }, { label: "Status" }, { label: "Score", align: "right" }]}
        >
          {list.length === 0 ? (
            <EmptyRow cols={5}>
              {tab === "todo"
                ? "Nothing to hand in. You're up to date."
                : tab === "submitted"
                  ? "Nothing waiting to be marked."
                  : tab === "marked"
                    ? "No graded work yet."
                    : "No assignments yet."}
            </EmptyRow>
          ) : (
            list.map(({ a, sub }) => {
              const ms = new Date(a.dueAt).getTime() - now;
              return (
                <RowLink key={a.id} onClick={() => setOpenId(a.id)}>
                  <Td className="font-medium text-navy">{a.title}</Td>
                  <Td className="whitespace-nowrap">{a.kind}</Td>
                  <Td className="whitespace-nowrap">
                    {fmtDate(a.dueAt)}, {fmtTime(a.dueAt)}
                  </Td>
                  <Td>
                    {sub?.status === "marked" ? (
                      sub.seenAt ? (
                        <Status tone="done">Graded</Status>
                      ) : (
                        <Status tone="attention">New feedback</Status>
                      )
                    ) : sub && isLate(db, a, sub) ? (
                      <Status tone="attention">Submitted late</Status>
                    ) : sub ? (
                      <Status>Submitted {fmtRelative(sub.submittedAt, now)}</Status>
                    ) : ms < 0 ? (
                      <Status tone="attention">Overdue</Status>
                    ) : ms < 48 * HOUR ? (
                      <Status tone="attention">Due {fmtRelative(a.dueAt, now)}</Status>
                    ) : (
                      <Status>Not submitted</Status>
                    )}
                  </Td>
                  <Td align="right" className="whitespace-nowrap font-semibold tabular-nums text-navy">
                    {sub?.status === "marked" && !sub.seenAt ? (
                      <span className="font-medium text-navy underline decoration-gold decoration-2 underline-offset-4">Read feedback</span>
                    ) : sub?.status === "marked" ? (
                      scoreText(a, sub.marks)
                    ) : (
                      <span className="font-normal text-navy">{a.grading === "marks" ? `– / ${a.maxMarks}` : gradingText(a)}</span>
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
        wide
        full={open?.sub?.status === "marked"}
        eyebrow={
          open
            ? `${open.a.kind}${open.a.unit && open.a.unit !== open.a.title ? ` · ${open.a.unit}` : ""}${open.sub?.status === "marked" ? " · returned" : ""}`
            : undefined
        }
        title={open?.a.title ?? ""}
      >
        {open && <Detail key={open.a.id} a={open.a} sub={open.sub} />}
      </Modal>
    </>
  );
}

export default function StudentAssignments() {
  return (
    <Suspense>
      <Assignments />
    </Suspense>
  );
}
