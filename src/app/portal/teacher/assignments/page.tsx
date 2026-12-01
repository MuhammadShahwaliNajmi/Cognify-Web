"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CopyPlus, Paperclip, Pencil, Plus, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTeacher } from "@/lib/portal/store";
import { StudentCell } from "@/components/portal/student-cell";
import { uploadFile } from "@/lib/portal/storage";
import { DAY, dateInput, fmtDate, fmtRelative, fmtTime, timeInput } from "@/lib/portal/format";
import { ASSIGNMENT_KINDS, GRADINGS, type Assignment, type AssignmentKind, type Grading } from "@/lib/portal/types";
import { classLabel, cohortOf, gradingText, isLate, scoreText, studentsIn } from "@/lib/portal/selectors";
import { QuestionPaperField } from "@/components/portal/work";
import { GroupStatus, GroupWorkList, groupScore, groupWork, workStage } from "@/components/portal/group-work";
import {
  Btn,
  EmptyRow,
  Field,
  Modal,
  MultiPick,
  PageHeader,
  Picker,
  RowLink,
  Segmented,
  Status,
  Table,
  Td,
  fieldCls,
} from "@/components/portal/ui";

/** Set a new assignment, or change / delete an existing one. */
function AssignmentForm({
  cohortId,
  editing,
  copyFrom,
  onDone,
  onSetAgain,
}: {
  cohortId: string;
  editing?: Assignment;
  copyFrom?: Assignment;
  onDone: () => void;
  onSetAgain?: (a: Assignment) => void;
}) {
  const { db, addAssignment, updateAssignment, deleteAssignment, toast } = useTeacher();
  const due = editing ? new Date(editing.dueAt) : null;
  // "Set again" starts from another piece of work (same paper), with a new date
  const src = editing ?? copyFrom;
  const [f, setF] = useState({
    title: src?.title ?? "",
    kind: src?.kind ?? ("Essay" as AssignmentKind),
    grading: src?.grading ?? ("marks" as Grading),
    brief: src?.brief ?? "",
    date: dateInput(due ?? new Date(Date.now() + 7 * DAY)),
    time: due ? timeInput(due) : "23:59",
    maxMarks: String(src?.maxMarks ?? 20),
    // how many times work can be handed in again ("" = as often as they like until it's marked)
    retakes: src?.retakes == null ? "" : String(src.retakes),
  });
  const [deleting, setDeleting] = useState(false);
  // a new assignment can go to several students at once
  const [forIds, setForIds] = useState<string[]>(cohortId ? [cohortId] : []);
  // once work has been marked out of this total, the total stays
  const marked = !!editing && db.submissions.some((x) => x.assignmentId === editing.id && x.status === "marked");
  const [paper, setPaper] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  // pass / fail and complete are stored as 1 or 0 out of 1; feedback-only work keeps a nominal 1
  const marks = f.grading === "marks" ? Number(f.maxMarks) : 1;
  const ok = f.title.trim() && marks > 0 && (editing || forIds.length > 0);

  return (
    <div className="space-y-5">
      {!editing && db.cohorts.length > 1 && (
        <MultiPick
          single
          label="Student"
          value={forIds}
          onChange={setForIds}
          options={db.cohorts.map((c) => ({ value: c.id, label: classLabel(c) }))}
        />
      )}
      <Field label="Title">
        <input
          value={f.title}
          onChange={(e) => set("title", e.target.value)}
          placeholder="Evaluate the case for a minimum wage"
          className={fieldCls}
        />
      </Field>
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        <Field label="Type">
          <select value={f.kind} onChange={(e) => set("kind", e.target.value as AssignmentKind)} className={fieldCls}>
            {ASSIGNMENT_KINDS.map((k) => (
              <option key={k}>{k}</option>
            ))}
            {f.kind === "Assessment" && <option>Assessment</option>}
          </select>
        </Field>
        <Field label="Graded by">
          <select
            value={f.grading}
            onChange={(e) => set("grading", e.target.value as Grading)}
            disabled={marked}
            className={cn(fieldCls, marked && "opacity-60")}
          >
            {GRADINGS.map((g) => (
              <option key={g.value} value={g.value}>
                {g.label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {f.grading === "marks" && (
        <Field label="Out of (marks)">
          <input
            value={f.maxMarks}
            onChange={(e) => set("maxMarks", e.target.value.replace(/\D/g, ""))}
            inputMode="numeric"
            disabled={marked}
            className={cn(fieldCls, "sm:max-w-[12rem]", marked && "opacity-60")}
          />
        </Field>
      )}
      <Field label="Resubmissions">
        <select value={f.retakes} onChange={(e) => set("retakes", e.target.value)} className={cn(fieldCls, "sm:max-w-[22rem]")}>
          <option value="">Any number until it&apos;s marked</option>
          <option value="0">None (hand in once)</option>
          {["1", "2", "3", "4", "5"].map((n) => (
            <option key={n} value={n}>
              {n} {n === "1" ? "resubmission" : "resubmissions"}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Instructions (optional)">
        <textarea value={f.brief} onChange={(e) => set("brief", e.target.value)} rows={4} className={cn(fieldCls, "resize-none")} />
      </Field>
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        <Field label="Due date">
          <input type="date" value={f.date} onChange={(e) => set("date", e.target.value)} className={fieldCls} />
        </Field>
        <Field label="Due time">
          <input type="time" value={f.time} onChange={(e) => set("time", e.target.value)} className={fieldCls} />
        </Field>
      </div>
      {editing && <QuestionPaperField a={editing} />}
      {!editing && (
        <Field label="Question paper (optional)">
          {copyFrom?.attachmentFileId && !paper && (
            <p className="mb-2 text-[13px] font-semibold text-navy">
              Uses the same paper: {copyFrom.attachmentName || "question paper"}. Choose a file to replace it.
            </p>
          )}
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
            const saved = await updateAssignment(editing.id, {
              title: f.title.trim(),
              kind: f.kind,
              unit: f.title.trim(),
              brief: f.brief.trim(),
              dueAt: new Date(`${f.date}T${f.time}`).toISOString(),
              maxMarks: marks,
              grading: f.grading,
              retakes: f.retakes === "" ? null : Number(f.retakes),
            });
            setBusy(false);
            if (!saved) return;
            toast("Assignment saved");
            onDone();
            return;
          }
          let attachment: {
            attachmentFileId?: string;
            attachmentName?: string;
            attachmentMime?: string;
          } = copyFrom?.attachmentFileId
            ? {
                attachmentFileId: copyFrom.attachmentFileId,
                attachmentName: copyFrom.attachmentName,
                attachmentMime: copyFrom.attachmentMime,
              }
            : {};
          if (paper) {
            try {
              setProgress(0);
              // one upload; every student's copy points to the same file
              const up = await uploadFile(paper, { purpose: "assignment", cohortId: forIds[0] }, setProgress);
              attachment = {
                attachmentFileId: up.id,
                attachmentName: paper.name,
                attachmentMime: up.mimeType || paper.type,
              };
            } catch (e) {
              setBusy(false);
              setProgress(null);
              toast(e instanceof Error ? e.message : "Upload failed");
              return;
            }
          }
          let saved = true;
          for (const id of forIds)
            saved =
              (await addAssignment({
                cohortId: id,
                title: f.title.trim(),
                kind: f.kind,
                strand: null,
                unit: f.title.trim(),
                brief: f.brief.trim(),
                dueAt: new Date(`${f.date}T${f.time}`).toISOString(),
                maxMarks: marks,
                grading: f.grading,
                retakes: f.retakes === "" ? null : Number(f.retakes),
                ...attachment,
              })) && saved;
          setBusy(false);
          if (!saved) return;
          toast(forIds.length > 1 ? `Assignment set for ${forIds.length} students` : "Assignment set");
          onDone();
        }}
      >
        {!editing && <Plus size={16} />}
        {busy ? "Saving…" : editing ? "Save changes" : "Set assignment"}
      </Btn>

      {editing &&
        (deleting ? (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border-l-[3px] border-gold bg-navy/[0.04] p-4">
            <p className="flex-1 text-[15px] font-semibold text-navy">Delete this assignment and its hand-ins?</p>
            <Btn
              variant="navy"
              size="sm"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                const ok = await deleteAssignment(editing.id);
                setBusy(false);
                if (!ok) return;
                toast("Assignment deleted");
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
          <div className="flex flex-wrap gap-2">
            {onSetAgain && editing && (
              <Btn variant="outline" size="sm" onClick={() => onSetAgain(editing)}>
                <CopyPlus size={14} /> Set again
              </Btn>
            )}
            <Btn variant="ghost" size="sm" onClick={() => setDeleting(true)}>
              <Trash2 size={14} /> Delete assignment
            </Btn>
          </div>
        ))}
    </div>
  );
}

export default function TeacherAssignments() {
  const { db, now } = useTeacher();
  const router = useRouter();
  const [cohortId, setCohortId] = useState("all");
  const [tab, setTab] = useState<"open" | "closed" | "in" | "all">("open");
  const [creating, setCreating] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [copyFrom, setCopyFrom] = useState<Assignment | null>(null);
  const [groupOpen, setGroupOpen] = useState<string | null>(null);
  const groupA = db.assignments.find((a) => a.id === groupOpen);
  const editing = db.assignments.find((a) => a.id === editId);

  // all students by default; pick one to narrow it down
  const cohort = cohortId === "all" ? undefined : db.cohorts.find((c) => c.id === cohortId);
  const all = db.assignments
    .filter((a) => (!cohort || a.cohortId === cohort.id) && !a.timeLimitMin && db.cohorts.some((c) => c.id === a.cohortId))
    .sort((a, b) => new Date(b.dueAt).getTime() - new Date(a.dueAt).getTime());
  // tabs by where the work is: open, past due with work missing, or handed in by everyone
  const stage = new Map(all.map((a) => [a.id, workStage(db, a, now)]));
  const open = all.filter((a) => stage.get(a.id) === "open").reverse();
  const closed = all.filter((a) => stage.get(a.id) === "past");
  const handedIn = all.filter((a) => stage.get(a.id) === "in");
  const list = tab === "open" ? open : tab === "closed" ? closed : tab === "in" ? handedIn : all;

  return (
    <>
      <PageHeader
        title="Assignments"
        actions={
          <Btn variant="navy" onClick={() => setCreating(true)}>
            <Plus size={15} />
            New assignment
          </Btn>
        }
      />

      <div className="mb-5">
        <Picker
          label="Student"
          value={cohortId}
          onChange={setCohortId}
          options={[
            { value: "all", label: "All students" },
            ...[...db.cohorts].sort((a, b) => a.name.localeCompare(b.name)).map((c) => ({ value: c.id, label: classLabel(c) })),
          ]}
        />
      </div>

      <Segmented
        value={tab}
        onChange={setTab}
        options={[
          { value: "open", label: "Open", count: open.length },
          { value: "closed", label: "Past due", count: closed.length },
          { value: "in", label: "Handed in", count: handedIn.length },
          { value: "all", label: "All", count: all.length },
        ]}
      />

      <div className="mt-4">
        <Table
          head={[
            { label: "Student" },
            { label: "Assignment" },
            { label: "Due" },
            { label: "Status" },
            { label: "Score", align: "right" },
            { label: " ", align: "right" },
          ]}
        >
          {list.length === 0 ? (
            <EmptyRow cols={6}>{tab === "open" ? "No open assignments. Use New assignment to set one." : "Nothing here yet."}</EmptyRow>
          ) : (
            list.map((a) => {
              // a group class: one row for the group, each student's hand-in one click away
              const group = cohortOf(db, a.cohortId).isGroup;
              const work = group ? groupWork(db, a, now) : [];
              const st = group ? undefined : studentsIn(db, a.cohortId)[0];
              const sub = st ? db.submissions.find((x) => x.assignmentId === a.id && x.studentId === st.id) : undefined;
              const due = new Date(a.dueAt).getTime() - now;
              const cells = (
                <>
                  <Td>
                    <StudentCell db={db} cohortId={a.cohortId} name={st?.name} />
                  </Td>
                  <Td className="text-navy">
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      {a.title}
                      {(a.attachmentFileId || a.attachmentUrl) && (
                        <Paperclip size={13} aria-label="Question paper attached" className="shrink-0" />
                      )}
                    </span>
                    <span className="block text-[12px]">{a.kind}</span>
                  </Td>
                  <Td className="whitespace-nowrap">
                    {fmtDate(a.dueAt)}, {fmtTime(a.dueAt)}
                  </Td>
                  <Td>
                    <span className="inline-flex flex-wrap items-center gap-1.5">
                      {group ? (
                        <GroupStatus work={work} />
                      ) : sub?.status === "marked" ? (
                        <Status tone="done">Returned</Status>
                      ) : sub ? (
                        <Status tone="attention">To mark</Status>
                      ) : due < 0 ? (
                        <Status tone="attention">Overdue</Status>
                      ) : (
                        <span className="text-navy">Due {fmtRelative(a.dueAt, now)}</span>
                      )}
                      {!group && isLate(db, a, sub) && <Status tone="attention">Late</Status>}
                    </span>
                  </Td>
                  <Td align="right" className="whitespace-nowrap tabular-nums">
                    {group ? (
                      <span className={work.some((w) => w.sub?.status === "marked") ? "font-semibold text-navy" : "text-navy"}>
                        {groupScore(a, work)}
                      </span>
                    ) : sub?.status === "marked" ? (
                      <span className="font-semibold text-navy">{scoreText(a, sub.marks)}</span>
                    ) : (
                      <span className="text-navy">{a.grading === "marks" ? `– / ${a.maxMarks}` : gradingText(a)}</span>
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
                </>
              );
              return group ? (
                <RowLink key={a.id} onClick={() => setGroupOpen(a.id)}>
                  {cells}
                </RowLink>
              ) : sub ? (
                <RowLink key={`${a.id}-${st?.id ?? ""}`} onClick={() => router.push(`/portal/teacher/submissions/?back=1&open=${sub.id}`)}>
                  {cells}
                </RowLink>
              ) : (
                <RowLink key={`${a.id}-${st?.id ?? ""}`} onClick={() => setEditId(a.id)}>
                  {cells}
                </RowLink>
              );
            })
          )}
        </Table>
      </div>

      <Modal
        open={!!groupA}
        onClose={() => setGroupOpen(null)}
        eyebrow={groupA ? `${cohortOf(db, groupA.cohortId).name} · due ${fmtDate(groupA.dueAt)}` : undefined}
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
            onPick={(w) => w.sub && router.push(`/portal/teacher/submissions/?back=1&open=${w.sub.id}`)}
          />
        )}
      </Modal>

      <Modal open={creating} onClose={() => setCreating(false)} title="New assignment">
        <AssignmentForm cohortId={cohort?.id ?? ""} onDone={() => setCreating(false)} />
      </Modal>
      <Modal open={!!copyFrom} onClose={() => setCopyFrom(null)} title="Set again">
        {copyFrom && <AssignmentForm key={`copy-${copyFrom.id}`} cohortId="" copyFrom={copyFrom} onDone={() => setCopyFrom(null)} />}
      </Modal>
      <Modal
        open={!!editing}
        onClose={() => setEditId(null)}
        eyebrow={editing ? db.cohorts.find((c) => c.id === editing.cohortId)?.name : undefined}
        title="Edit assignment"
      >
        {editing && (
          <AssignmentForm
            key={editing.id}
            cohortId={editing.cohortId}
            editing={editing}
            onDone={() => setEditId(null)}
            onSetAgain={(a) => {
              setEditId(null);
              setCopyFrom(a);
            }}
          />
        )}
      </Modal>
    </>
  );
}
