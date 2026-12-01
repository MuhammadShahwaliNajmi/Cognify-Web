"use client";

import { useEffect, useRef, useState } from "react";
import { Minus, Plus } from "lucide-react";
import { cn } from "@/lib/utils";

type PdfJs = typeof import("pdfjs-dist");
type Doc = Awaited<ReturnType<PdfJs["getDocument"]>["promise"]>;

let loader: Promise<PdfJs> | null = null;
/** pdf.js, loaded once on first use (it's large), with its worker */
function pdfjs() {
  loader ??= import("pdfjs-dist").then((m) => {
    m.GlobalWorkerOptions.workerPort = new Worker(new URL("pdfjs-dist/build/pdf.worker.min.js", import.meta.url));
    return m;
  });
  return loader;
}

/** Start loading pdf.js ahead of time (before the first PDF is opened). */
export const warmPdf = () => void pdfjs().catch(() => (loader = null));

const bytes = new Map<string, Promise<ArrayBuffer>>();
/** A PDF's bytes, fetched once per link (the last few are kept, so going back and forth is instant). */
export function pdfBytes(url: string) {
  let got = bytes.get(url);
  if (!got) {
    got = fetch(url).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`HTTP ${r.status}`))));
    got.catch(() => bytes.delete(url));
    bytes.set(url, got);
    if (bytes.size > 6) bytes.delete(bytes.keys().next().value!);
  }
  return got;
}

/** One page: drawn when it scrolls near view, at the screen's sharpness. */
function Page({ doc, n, width, ratio }: { doc: Doc; n: number; width: number; ratio: number }) {
  const holder = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(n <= 2);

  useEffect(() => {
    const el = holder.current;
    if (!el || near) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setNear(true), { rootMargin: "800px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);

  useEffect(() => {
    if (!near || !width) return;
    let task: { cancel(): void; promise: Promise<unknown> } | null = null;
    let live = true;
    doc.getPage(n).then((page) => {
      const c = canvas.current;
      if (!live || !c) return;
      const base = page.getViewport({ scale: 1 });
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const vp = page.getViewport({ scale: (width / base.width) * dpr });
      c.width = Math.floor(vp.width);
      c.height = Math.floor(vp.height);
      const ctx = c.getContext("2d");
      if (!ctx) return;
      task = page.render({ canvasContext: ctx, viewport: vp });
      task.promise.catch(() => undefined);
    });
    return () => {
      live = false;
      task?.cancel();
    };
  }, [doc, n, near, width]);

  return (
    <div ref={holder} className="mx-auto bg-white shadow-[0_6px_24px_-12px_rgba(8,16,33,0.45)]" style={{ width, height: width * ratio }}>
      <canvas ref={canvas} aria-label={`Page ${n}`} className="block h-full w-full" />
    </div>
  );
}

/**
 * A PDF shown as white pages, fitted to the width, scrolling inside the frame.
 * Calls `onFail` if it can't be read, so the caller can offer a download instead.
 */
export function PdfView({ url, title, className, onFail }: { url: string; title: string; className?: string; onFail: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<Doc | null>(null);
  const [ratios, setRatios] = useState<number[]>([]);
  const [boxWidth, setBoxWidth] = useState(0);
  const [zoom, setZoom] = useState(1);
  const failed = useRef(onFail);
  failed.current = onFail;

  useEffect(() => {
    let live = true;
    let loaded: Doc | null = null;
    setDoc(null);
    // the reader and the file load side by side
    Promise.all([pdfjs(), pdfBytes(url)])
      // a copy: pdf.js hands its buffer to the worker, and the cached one stays usable
      // isEvalSupported off: a crafted font in an uploaded PDF can't run code (CVE-2024-4367)
      .then(([m, data]) => m.getDocument({ data: data.slice(0), isEvalSupported: false }).promise)
      .then(async (d) => {
        loaded = d;
        const shape = (n: number) =>
          d.getPage(n).then((p) => {
            const v = p.getViewport({ scale: 1 });
            return v.height / v.width;
          });
        // show as soon as page 1 is read (the rest assumed the same shape), then correct the shapes
        const first = await shape(1);
        if (!live) return;
        setRatios(Array(d.numPages).fill(first));
        setDoc(d);
        const shapes = await Promise.all(Array.from({ length: d.numPages }, (_, i) => (i ? shape(i + 1) : first)));
        if (live) setRatios(shapes);
      })
      .catch(() => live && failed.current());
    return () => {
      live = false;
      void loaded?.destroy();
    };
  }, [url]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setBoxWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // pages fill the frame's width (with a margin), up to a comfortable reading width; zoom scales from there
  const width = Math.max(200, Math.round(Math.min(boxWidth - 32, 900) * zoom));

  return (
    <div className={cn("doc-frame relative bg-navy/[0.05]", className)}>
      <div ref={box} aria-label={title} className="thin-scroll h-full overflow-auto">
        {!doc ? (
          <div className="grid h-full min-h-40 place-items-center">
            <span className="h-2 w-2 animate-pulse-node rounded-full bg-gold" />
          </div>
        ) : (
          <div className="flex flex-col gap-4 px-4 py-4" style={{ width: Math.max(boxWidth, width + 32) }}>
            {ratios.map((r, i) => (
              <Page key={i} doc={doc} n={i + 1} width={width} ratio={r} />
            ))}
          </div>
        )}
      </div>
      {doc && (
        <div className="absolute bottom-3 right-5 flex items-center gap-1 rounded-full bg-navy-deep p-1 text-white shadow-lg">
          <button
            type="button"
            aria-label="Zoom out"
            disabled={zoom <= 0.5}
            onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.25).toFixed(2)))}
            className="grid h-9 w-9 place-items-center rounded-full hover:text-gold disabled:opacity-40 focus-gold"
          >
            <Minus size={15} />
          </button>
          <span className="min-w-[3.25rem] text-center text-[12px] font-semibold tabular-nums">
            {doc.numPages} {doc.numPages === 1 ? "page" : "pages"}
          </span>
          <button
            type="button"
            aria-label="Zoom in"
            disabled={zoom >= 3}
            onClick={() => setZoom((z) => Math.min(3, +(z + 0.25).toFixed(2)))}
            className="grid h-9 w-9 place-items-center rounded-full hover:text-gold disabled:opacity-40 focus-gold"
          >
            <Plus size={15} />
          </button>
        </div>
      )}
    </div>
  );
}
