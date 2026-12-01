"use client";

import { useCallback, useEffect, useState } from "react";
import { Inbox, Mail, MessageCircle, Trash2 } from "lucide-react";
import { getSupabase } from "@/lib/supabase/client";
import { useTeacher } from "@/lib/portal/store";
import { fmtDate, fmtRelative, fmtTime } from "@/lib/portal/format";
import type { Application } from "@/lib/portal/types";
import { Btn, Empty, Modal, PageHeader, RowLink, Status, Table, Td } from "@/components/portal/ui";

const BOARD: Record<string, string> = { Cambridge: "Cambridge", Pearson: "Pearson Edexcel", IB: "IB Diploma" };
const course = (a: Application) => [BOARD[a.board] ?? a.board, a.subject === "Both" ? "Economics & Business" : a.subject, a.level].filter(Boolean).join(" · ");
const NEW_FOR = 3 * 86_400_000;

/** WhatsApp link for a typed phone number ("0300 1234567" → Pakistan's +92). */
function whatsApp(phone: string | null) {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length < 7) return null;
  return `https://wa.me/${digits.startsWith("0") ? `92${digits.slice(1)}` : digits}`;
}

/** Admin: applications sent from cognifypk.com/apply, newest first. */
export default function TeacherApplications() {
  const { me, now, toast } = useTeacher();
  const [rows, setRows] = useState<Application[] | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const [removing, setRemoving] = useState(false);

  const load = useCallback(async () => {
    // local development preview (/portal/?demo=teacher): made-up applications
    if (process.env.NODE_ENV === "development" && sessionStorage.getItem("cl-demo")) {
      const { demoApplications } = await import("@/lib/portal/demo");
      return demoApplications();
    }
    const { data, error } = (await getSupabase()?.from("applications").select("*").order("created_at", { ascending: false })) ?? {};
    if (error) toast(`Couldn't load applications: ${error.message}`);
    return (data as Application[] | null) ?? [];
  }, [toast]);

  useEffect(() => {
    let alive = true;
    load().then((r) => alive && setRows(r));
    return () => {
      alive = false;
    };
  }, [load]);

  const open = rows?.find((a) => a.id === openId) ?? null;
  const wa = open && whatsApp(open.phone);

  if (!me.isAdmin) return <PageHeader title="Applications" />;

  return (
    <>
      <PageHeader title="Applications" />

      {rows !== null && rows.length === 0 ? (
        <Empty icon={<Inbox size={20} />} title="No applications yet" text="Applications from cognifypk.com/apply appear here." />
      ) : (
        <Table
          head={[{ label: "Applicant" }, { label: "Course" }, { label: "Plan" }, { label: "Scholarship" }, { label: "Received", align: "right" }]}
        >
          {(rows ?? []).map((a) => (
            <RowLink key={a.id} onClick={() => setOpenId(a.id)}>
              <Td>
                <span className="block font-medium text-navy">{a.name}</span>
                <span className="block break-all text-[13px] text-navy">{a.email}</span>
              </Td>
              <Td>{course(a)}</Td>
              <Td>{a.plan ?? "—"}</Td>
              <Td>{a.scholarship && a.scholarship !== "Not interested / None" ? a.scholarship : "—"}</Td>
              <Td align="right" className="whitespace-nowrap">
                {now - new Date(a.created_at).getTime() < NEW_FOR ? (
                  <Status tone="attention">New · {fmtRelative(a.created_at, now)}</Status>
                ) : (
                  fmtDate(a.created_at)
                )}
              </Td>
            </RowLink>
          ))}
        </Table>
      )}

      <Modal
        open={!!open}
        onClose={() => {
          setOpenId(null);
          setRemoving(false);
        }}
        eyebrow={open ? `${fmtDate(open.created_at)}, ${fmtTime(open.created_at)}` : undefined}
        title={open?.name ?? ""}
      >
        {open && (
          <div className="space-y-5">
            <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-[15px] text-navy sm:grid-cols-[9rem_1fr]">
              <dt className="font-semibold">Email</dt>
              <dd className="break-all">{open.email}</dd>
              <dt className="font-semibold">WhatsApp</dt>
              <dd>{open.phone ?? "—"}</dd>
              <dt className="font-semibold">Course</dt>
              <dd>{course(open)}</dd>
              <dt className="font-semibold">Plan</dt>
              <dd>{open.plan ?? "—"}</dd>
              <dt className="font-semibold">Scholarship</dt>
              <dd>{open.scholarship ?? "—"}</dd>
              {open.message && (
                <>
                  <dt className="font-semibold">Message</dt>
                  <dd className="whitespace-pre-wrap">{open.message}</dd>
                </>
              )}
            </dl>

            <div className="flex flex-wrap gap-2.5">
              <Btn variant="gold" href={`mailto:${open.email}?subject=${encodeURIComponent("Your Concept Lab application")}`} external>
                <Mail size={15} /> Email
              </Btn>
              {wa && (
                <Btn variant="outline" href={wa} external>
                  <MessageCircle size={15} /> WhatsApp
                </Btn>
              )}
            </div>

            <div className="border-t border-navy/10 pt-5">
              {!removing ? (
                <Btn variant="ghost" size="sm" onClick={() => setRemoving(true)}>
                  <Trash2 size={14} /> Delete application
                </Btn>
              ) : (
                <div className="flex flex-wrap items-center gap-3 rounded-xl border-l-[3px] border-gold bg-navy/[0.04] p-4">
                  <p className="flex-1 text-[15px] font-semibold text-navy">Delete {open.name}&apos;s application?</p>
                  <Btn
                    variant="navy"
                    size="sm"
                    onClick={async () => {
                      const { error } = (await getSupabase()?.from("applications").delete().eq("id", open.id)) ?? { error: null };
                      if (error) return toast(`Couldn't delete: ${error.message}`);
                      toast("Application deleted");
                      setOpenId(null);
                      setRemoving(false);
                      setRows(await load());
                    }}
                  >
                    <Trash2 size={14} /> Delete
                  </Btn>
                  <Btn variant="ghost" size="sm" onClick={() => setRemoving(false)}>
                    Keep
                  </Btn>
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
