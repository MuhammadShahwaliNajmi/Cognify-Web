"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { assessmentState, attendancePct, cohortOf, daysToExam, isScored, meetLink, scoreText, workHref } from "@/lib/portal/selectors";
import { useStudent } from "@/lib/portal/store";
import { HOUR, fmtDate, fmtDateLong, fmtRelative, fmtTime, sessionState } from "@/lib/portal/format";
import { EmptyRow, Panel, RowLink, SectionTitle, Status, Table, Td, WelcomeBand } from "@/components/portal/ui";
import { NextClassCard } from "@/components/portal/classroom";
import { BusyWeek } from "@/components/portal/busy-week";
import { onTimeStreak } from "@/lib/portal/insights";

export default function StudentDashboard() {
  const { db, me, now, markJoined, toast } = useStudent();
  const router = useRouter();

  // the reminder email's "Join class" button: /portal/student/?join=<class> → register, then Google Meet
  const joining = useRef(false);
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("join");
    if (!id || joining.current) return;
    joining.current = true;
    router.replace("/portal/student/", { scroll: false });
    const s = db.sessions.find((x) => x.id === id);
    if (!s) return toast("That class isn't on your calendar any more.");
    const state = sessionState(s.start, s.durationMin);
    if (state === "ended") return toast("That class has finished.");
    const link = meetLink(db, s);
    if (!link) return toast("Your teacher hasn't added the Meet link yet.");
    if (state === "upcoming")
      return toast(
        `The class opens at ${fmtTime(new Date(new Date(s.start).getTime() - 10 * 60_000).toISOString())}. Press Join class then.`,
      );
    markJoined(s.id, me.id).finally(() => window.location.assign(link));
  }, [db, me.id, markJoined, router, toast]);

  const next = db.sessions.find((s) => s.cohortId === me.cohortId && sessionState(s.start, s.durationMin, now) !== "ended");
  const mine = db.submissions.filter((x) => x.studentId === me.id);
  const deadlines = db.assignments
    .filter(
      (a) =>
        a.cohortId === me.cohortId &&
        !mine.some((x) => x.assignmentId === a.id) &&
        (!a.timeLimitMin || ["upcoming", "missed", "in-progress", "grace", "time-up"].includes(assessmentState(db, a, me.id, now))),
    )
    .sort((a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime());
  const notices = db.announcements.filter((a) => !a.cohortId || a.cohortId === me.cohortId).slice(0, 3);
  const graded = mine
    .filter((x) => x.status === "marked")
    .sort((a, b) => new Date(b.markedAt!).getTime() - new Date(a.markedAt!).getTime());
  // scores count once the feedback has been read (comments first)
  const read = graded.filter((x) => x.seenAt && isScored(db.assignments.find((a) => a.id === x.assignmentId) ?? {}));
  const max = read.reduce((n, x) => n + (db.assignments.find((a) => a.id === x.assignmentId)?.maxMarks ?? 0), 0);
  const got = read.reduce((n, x) => n + (x.marks ?? 0), 0);

  const examIn = daysToExam(cohortOf(db, me.cohortId), now);
  // files added to The Vault in the last week
  const fresh = db.resources
    .filter((r) => r.cohortId === me.cohortId && now - new Date(r.addedAt).getTime() < 7 * 86_400_000)
    .sort((a, b) => b.addedAt.localeCompare(a.addedAt))
    .slice(0, 4);
  const hour = new Date(now).getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";

  return (
    <>
      <WelcomeBand
        date={fmtDateLong(new Date(now).toISOString())}
        title={`${greeting}, ${me.name.split(" ")[0]}`}
        figures={[
          examIn !== null
            ? { label: "Days to exams", value: examIn }
            : { label: "On-time streak", value: onTimeStreak(db, me.id, me.cohortId, now) },
          { label: "Overall score", value: max ? `${Math.round((got / max) * 100)}%` : "–" },
          { label: "Attendance", value: `${attendancePct(db, me.id, me.cohortId, now)}%` },
          { label: "To hand in", value: deadlines.length },
        ]}
      />

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-3">
        <div className="space-y-8 lg:col-span-2">
          {next && (
            <section>
              <SectionTitle>Next class</SectionTitle>
              <NextClassCard session={next} cohortLabel={cohortOf(db, me.cohortId).isGroup ? cohortOf(db, me.cohortId).name : undefined} />
            </section>
          )}

          <section>
            <SectionTitle>This week</SectionTitle>
            <BusyWeek db={db} cohortId={me.cohortId} deadlines={deadlines} now={now} />
          </section>

          <section>
            <SectionTitle
              action={
                <Link href="/portal/student/assignments/" className="text-sm font-medium text-navy hover:text-gold">
                  All assignments
                </Link>
              }
            >
              Upcoming deadlines
            </SectionTitle>
            <Table minWidth={460} head={[{ label: "Assignment" }, { label: "Due" }, { label: "Status", align: "right" }]}>
              {deadlines.length === 0 ? (
                <EmptyRow cols={3}>All caught up.</EmptyRow>
              ) : (
                deadlines.slice(0, 6).map((a) => {
                  const ms = new Date(a.dueAt).getTime() - now;
                  return (
                    <RowLink key={a.id} onClick={() => router.push(workHref(a))}>
                      <Td className="font-medium">{a.title}</Td>
                      <Td className="whitespace-nowrap">
                        {fmtDate(a.dueAt)}, {fmtTime(a.dueAt)}
                      </Td>
                      <Td align="right">
                        {a.timeLimitMin ? (
                          <Status tone="attention">
                            {assessmentState(db, a, me.id, now) === "upcoming"
                              ? `Timed · start by ${fmtRelative(a.dueAt, now)}`
                              : assessmentState(db, a, me.id, now) === "missed"
                                ? "Timed · overdue"
                                : "In progress"}
                          </Status>
                        ) : ms < 0 ? (
                          <Status tone="attention">Overdue</Status>
                        ) : ms < 48 * HOUR ? (
                          <Status tone="attention">Due {fmtRelative(a.dueAt, now)}</Status>
                        ) : (
                          <Status>Not submitted</Status>
                        )}
                      </Td>
                    </RowLink>
                  );
                })
              )}
            </Table>
          </section>
        </div>

        <aside className="space-y-6">
          {fresh.length > 0 && (
            <Panel title="New in The Vault" link={{ href: "/portal/student/resources/", label: "Open" }}>
              <ul className="space-y-2.5">
                {fresh.map((r) => (
                  <li key={r.id} className="text-[14px] text-navy">
                    <span className="block font-semibold">{r.title}</span>
                    <span className="text-[12px]">
                      {r.type} · {fmtRelative(r.addedAt, now)}
                    </span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          <Panel title="Announcements" link={{ href: "/portal/student/announcements/", label: "View all" }}>
            {notices.length === 0 ? (
              <p className="text-sm text-navy">Nothing new.</p>
            ) : (
              <ul className="divide-y divide-navy/10">
                {notices.map((n) => (
                  <li key={n.id} className="py-3 first:pt-0 last:pb-0">
                    <p className="text-[15px] font-semibold text-navy">{n.title}</p>
                    <p className="mt-0.5 line-clamp-2 text-sm text-navy">{n.body}</p>
                    <p className="mt-1 text-[12px] font-semibold text-navy">{fmtRelative(n.at, now)}</p>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Recent grades" link={{ href: "/portal/student/grades/", label: "Gradebook" }}>
            {graded.length === 0 ? (
              <p className="text-sm text-navy">No graded work yet.</p>
            ) : (
              <ul className="divide-y divide-navy/10">
                {graded.slice(0, 4).map((x) => {
                  const a = db.assignments.find((y) => y.id === x.assignmentId);
                  if (!a) return null;
                  return (
                    <li key={x.id} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                      <span className="truncate text-sm text-navy">{a.title}</span>
                      <span className="shrink-0 text-sm font-bold tabular-nums text-navy">
                        {x.seenAt ? scoreText(a, x.marks) : "New feedback"}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>
        </aside>
      </div>
    </>
  );
}
