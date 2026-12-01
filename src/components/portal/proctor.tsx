"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, CameraOff, Check, LogOut, Monitor, MonitorOff, RotateCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { getSupabase } from "@/lib/supabase/client";
import { usePortal } from "@/lib/portal/store";
import { fmtTime } from "@/lib/portal/format";
import { loadProctoring, logProctorEvent, sendStill, type ProctorEvent } from "@/lib/portal/proctoring";
import type { Assignment } from "@/lib/portal/types";
import { Btn, Label } from "./ui";

export const isProctored = (a: Assignment) => !!(a.proctorCamera || a.proctorScreen);

/** "Camera and screen" / "Camera" / "Screen" */
export const proctorLabel = (a: Assignment) =>
  a.proctorCamera && a.proctorScreen ? "Camera and screen" : a.proctorCamera ? "Camera" : a.proctorScreen ? "Screen" : "";

/** phones and tablets can't share their screen from a browser */
export const canShareScreen = () => typeof navigator !== "undefined" && !!navigator.mediaDevices?.getDisplayMedia;

const CAMERA_EVERY = 30_000;
const SCREEN_EVERY = 60_000;

type Grab = { video: HTMLVideoElement; stream: MediaStream };

function attach(stream: MediaStream): Grab {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  void video.play().catch(() => undefined);
  return { video, stream };
}

/** one JPEG frame, at most `maxWidth` wide */
async function still(g: Grab, maxWidth: number, quality: number): Promise<Blob | null> {
  const track = g.stream.getVideoTracks()[0];
  if (!track || track.readyState !== "live") return null;
  let source: CanvasImageSource = g.video;
  let w = g.video.videoWidth;
  let h = g.video.videoHeight;
  // ImageCapture keeps working while the tab is in the background (Chrome, Edge)
  const IC = (window as unknown as { ImageCapture?: new (t: MediaStreamTrack) => { grabFrame(): Promise<ImageBitmap> } }).ImageCapture;
  if (IC) {
    try {
      const bmp = await new IC(track).grabFrame();
      source = bmp;
      w = bmp.width;
      h = bmp.height;
    } catch {
      /* fall back to the video element */
    }
  }
  if (!w || !h) return null;
  const scale = Math.min(1, maxWidth / w);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext("2d")?.drawImage(source, 0, 0, canvas.width, canvas.height);
  if (source instanceof ImageBitmap) source.close();
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), "image/jpeg", quality));
}

/**
 * Student side: the camera and the shared screen for one assessment. Turning
 * each on needs a click (browsers insist). While `active` (the clock is running)
 * it sends stills and logs leaving the page or turning either off.
 */
export function useProctor(a: Assignment, studentId: string, active: boolean) {
  const [camera, setCamera] = useState<MediaStream | null>(null);
  const [screen, setScreen] = useState<MediaStream | null>(null);
  const [error, setError] = useState<string | null>(null);
  const grabs = useRef<{ camera?: Grab; screen?: Grab }>({});
  const activeRef = useRef(active);
  activeRef.current = active;

  const log = useCallback(
    (kind: Parameters<typeof logProctorEvent>[3]) => {
      const api = getSupabase();
      if (api && activeRef.current) void logProctorEvent(api, a.id, studentId, kind);
    },
    [a.id, studentId],
  );
  const snap = useCallback(
    async (kind: "camera" | "screen") => {
      const g = grabs.current[kind];
      const api = getSupabase();
      if (!g || !api || !activeRef.current) return;
      const jpeg = await still(g, kind === "camera" ? 320 : 1280, kind === "camera" ? 0.6 : 0.55);
      if (jpeg) await sendStill(api, a.id, studentId, kind, jpeg);
    },
    [a.id, studentId],
  );

  const turnOnCamera = async () => {
    setError(null);
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
        audio: false,
      });
      s.getVideoTracks()[0]?.addEventListener("ended", () => {
        setCamera(null);
        log("camera_off");
      });
      grabs.current.camera = attach(s);
      setCamera(s);
    } catch (e) {
      setError(
        e instanceof DOMException && e.name === "NotAllowedError"
          ? "Camera blocked. Allow the camera for this site in the address bar, then try again."
          : e instanceof DOMException && e.name === "NotFoundError"
            ? "No camera found on this device."
            : "The camera couldn't start. Close other apps using it, then try again.",
      );
    }
  };

  const shareScreen = async () => {
    setError(null);
    if (!canShareScreen()) return setError("This device can't share its screen. Use Chrome or Edge on a laptop or desktop computer.");
    try {
      const s = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: "monitor" },
        audio: false,
        // Chrome: offer whole screens first, never this tab
        selfBrowserSurface: "exclude",
        surfaceSwitching: "exclude",
        monitorTypeSurfaces: "include",
      } as DisplayMediaStreamOptions);
      const track = s.getVideoTracks()[0];
      const surface = (track?.getSettings() as { displaySurface?: string }).displaySurface;
      if (surface && surface !== "monitor") {
        s.getTracks().forEach((t) => t.stop());
        return setError("Choose Entire screen, not a window or a tab.");
      }
      track?.addEventListener("ended", () => {
        setScreen(null);
        log("screen_off");
      });
      grabs.current.screen = attach(s);
      setScreen(s);
    } catch (e) {
      setError(e instanceof DOMException && e.name === "NotAllowedError" ? "Screen sharing was cancelled." : "Screen sharing couldn't start.");
    }
  };

  const stop = useCallback(() => {
    for (const g of Object.values(grabs.current)) g?.stream.getTracks().forEach((t) => t.stop());
    grabs.current = {};
    setCamera(null);
    setScreen(null);
  }, []);
  useEffect(() => stop, [stop]);

  // while the clock runs: record each stream as it comes on, then stills on a timer
  useEffect(() => {
    if (!active || !camera) return;
    log("camera_on");
    const first = setTimeout(() => void snap("camera"), 3000);
    const every = setInterval(() => void snap("camera"), CAMERA_EVERY);
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }, [active, camera, log, snap]);
  useEffect(() => {
    if (!active || !screen) return;
    log("screen_on");
    const first = setTimeout(() => void snap("screen"), 4000);
    const every = setInterval(() => void snap("screen"), SCREEN_EVERY);
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }, [active, screen, log, snap]);

  // leaving the page: another tab, another app, minimised. A still of the screen
  // shortly after shows where they went. Clicking into the question paper is not leaving.
  useEffect(() => {
    if (!active) return;
    let away = false;
    let lastExtra = 0;
    let pending: ReturnType<typeof setTimeout> | undefined;
    const left = () => {
      if (away) return;
      away = true;
      log("left");
      if (Date.now() - lastExtra > 10_000) {
        lastExtra = Date.now();
        pending = setTimeout(() => void snap("screen"), 1500);
      }
    };
    const back = () => {
      if (!away || document.visibilityState !== "visible" || !document.hasFocus()) return;
      away = false;
      log("back");
    };
    const onVisibility = () => (document.visibilityState === "hidden" ? left() : back());
    const onBlur = () =>
      setTimeout(() => {
        if (document.activeElement?.tagName !== "IFRAME" && !document.hasFocus()) left();
      }, 0);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", back);
    return () => {
      clearTimeout(pending);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", back);
    };
  }, [active, log, snap]);

  const missing = { camera: !!a.proctorCamera && !camera, screen: !!a.proctorScreen && !screen };
  return { camera, screen, error, turnOnCamera, shareScreen, stop, missing, ready: !missing.camera && !missing.screen };
}

export type Proctor = ReturnType<typeof useProctor>;

function Preview({ stream, className }: { stream: MediaStream; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream;
  }, [stream]);
  return <video ref={ref} autoPlay muted playsInline className={cn("-scale-x-100 rounded-xl bg-navy-deep object-cover", className)} />;
}

/** Before starting, and whenever one goes off mid-test: turn on what's required. */
export function ProctorChecklist({ a, p }: { a: Assignment; p: Proctor }) {
  return (
    <div className="space-y-3">
      {a.proctorCamera && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-navy/15 p-3.5">
          <Camera size={18} className="shrink-0 text-navy" />
          <span className="flex-1 text-[15px] font-semibold text-navy">Camera</span>
          {p.camera ? (
            <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-navy">
              <Check size={15} className="text-gold" /> On
            </span>
          ) : (
            <Btn variant="navy" size="sm" onClick={p.turnOnCamera}>
              Turn on camera
            </Btn>
          )}
        </div>
      )}
      {a.proctorScreen && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-navy/15 p-3.5">
          <Monitor size={18} className="shrink-0 text-navy" />
          <span className="flex-1 text-[15px] font-semibold text-navy">Entire screen</span>
          {p.screen ? (
            <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-navy">
              <Check size={15} className="text-gold" /> Shared
            </span>
          ) : (
            <Btn variant="navy" size="sm" onClick={p.shareScreen}>
              Share screen
            </Btn>
          )}
        </div>
      )}
      {p.camera && <Preview stream={p.camera} className="h-40 w-full max-w-[240px]" />}
      {p.error && <p className="rounded-xl border-l-[3px] border-gold bg-navy/[0.04] p-3 text-sm font-semibold text-navy">{p.error}</p>}
    </div>
  );
}

/** Mid-test: the questions are hidden until the camera / screen are back on. */
export function ProctorPaused({ a, p }: { a: Assignment; p: Proctor }) {
  return (
    <div className="mt-6 rounded-2xl border-2 border-gold p-6">
      <p className="flex items-center gap-2 text-lg font-bold text-navy">
        {p.missing.screen ? <MonitorOff size={20} /> : <CameraOff size={20} />}
        {p.missing.camera && p.missing.screen
          ? "Camera and screen sharing are off"
          : p.missing.camera
            ? "Your camera is off"
            : "Screen sharing stopped"}
      </p>
      <p className="mt-1.5 text-[15px] text-navy">The clock is still running. Your teacher can see this.</p>
      <div className="mt-4 max-w-md">
        <ProctorChecklist a={a} p={p} />
      </div>
    </div>
  );
}

/** Mid-test: a small self-view in the corner, so the student knows they're on camera. */
export function ProctorBadge({ p }: { p: Proctor }) {
  if (!p.camera && !p.screen) return null;
  return (
    <div className="fixed bottom-4 right-4 z-40 overflow-hidden rounded-2xl bg-navy-deep shadow-[0_18px_40px_-16px_rgba(8,16,33,0.7)]">
      {p.camera && <Preview stream={p.camera} className="h-24 w-32 rounded-none sm:h-28 sm:w-36" />}
      <div className="flex items-center gap-2 px-3 py-1.5 text-[12px] font-semibold text-white">
        <span className="h-2 w-2 animate-pulse-node rounded-full bg-gold" />
        {p.camera && p.screen ? "Camera · Screen" : p.camera ? "Camera" : "Screen"}
      </div>
    </div>
  );
}

/* ---------------- teacher: the record of one attempt ---------------- */
const EVENT_TEXT: Partial<Record<ProctorEvent["kind"], string>> = {
  camera_on: "Camera on",
  camera_off: "Camera turned off",
  screen_on: "Screen shared",
  screen_off: "Stopped sharing screen",
  left: "Left the assessment page",
  back: "Came back",
};

export function ProctorRecord({ a, studentId }: { a: Assignment; studentId: string }) {
  const { toast } = usePortal();
  const [events, setEvents] = useState<ProctorEvent[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const api = getSupabase();
    if (!api) return setEvents([]);
    let live = true;
    setFailed(false);
    loadProctoring(api, a.id, studentId)
      .then((e) => live && setEvents(e))
      .catch(() => {
        if (!live) return;
        setFailed(true);
        toast("Couldn't load the camera and screen record");
      });
    return () => {
      live = false;
    };
  }, [a.id, studentId, tick, toast]);

  const stills = (events ?? []).filter((e) => (e.kind === "camera" || e.kind === "screen") && e.url);
  const log = (events ?? []).filter((e) => EVENT_TEXT[e.kind]);
  const leftCount = log.filter((e) => e.kind === "left").length;
  const offCount = log.filter((e) => e.kind === "camera_off" || e.kind === "screen_off").length;
  const cams = stills.filter((e) => e.kind === "camera").length;
  const screens = stills.filter((e) => e.kind === "screen").length;

  return (
    <div className="rounded-xl border border-navy/15 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label>{proctorLabel(a)}</Label>
        <Btn variant="ghost" size="sm" onClick={() => setTick((t) => t + 1)}>
          <RotateCw size={13} /> Refresh
        </Btn>
      </div>

      {events === null ? (
        failed ? (
          <p className="mt-2 text-sm text-navy">Couldn&apos;t load. Try Refresh.</p>
        ) : (
          <span className="mt-3 block h-2 w-2 animate-pulse-node rounded-full bg-gold" />
        )
      ) : events.length === 0 ? (
        <p className="mt-2 text-sm font-semibold text-navy">Nothing recorded.</p>
      ) : (
        <div className="mt-3 space-y-4">
          <div className="flex flex-wrap gap-2 text-[13px] font-semibold text-navy">
            {a.proctorCamera && <span className="rounded-full border border-navy/20 px-3 py-1">{cams} camera photos</span>}
            {a.proctorScreen && <span className="rounded-full border border-navy/20 px-3 py-1">{screens} screenshots</span>}
            <span className={cn("rounded-full px-3 py-1", leftCount ? "bg-gold text-navy-deep" : "border border-navy/20")}>
              Left the page {leftCount} {leftCount === 1 ? "time" : "times"}
            </span>
            {offCount > 0 && (
              <span className="rounded-full bg-gold px-3 py-1 text-navy-deep">
                Turned off {offCount} {offCount === 1 ? "time" : "times"}
              </span>
            )}
          </div>

          {log.length > 0 && (
            <ul className="thin-scroll max-h-48 space-y-1 overflow-y-auto text-sm text-navy">
              {log.map((e) => (
                <li key={e.id} className="flex gap-3">
                  <span className="w-20 shrink-0 tabular-nums">{fmtTime(e.at)}</span>
                  <span className={cn("inline-flex items-center gap-1.5", (e.kind === "left" || e.kind.endsWith("_off")) && "font-semibold")}>
                    {e.kind === "left" && <LogOut size={13} />}
                    {EVENT_TEXT[e.kind]}
                  </span>
                </li>
              ))}
            </ul>
          )}

          {stills.length > 0 && (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {stills.map((e) => (
                <a
                  key={e.id}
                  href={e.url}
                  target="_blank"
                  rel="noreferrer"
                  className="group overflow-hidden rounded-lg border border-navy/15 focus-gold"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={e.url} alt={`${e.kind === "camera" ? "Camera" : "Screen"} at ${fmtTime(e.at)}`} loading="lazy" className="aspect-video w-full bg-navy-deep object-cover" />
                  <span className="flex items-center gap-1.5 px-2 py-1 text-[12px] font-semibold text-navy group-hover:text-gold">
                    {e.kind === "camera" ? <Camera size={12} /> : <Monitor size={12} />}
                    {fmtTime(e.at)}
                  </span>
                </a>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
