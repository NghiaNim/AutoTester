"use client";

import { useEffect, useState } from "react";
import { api } from "./api";
import type { SlideState } from "./api";

/** One slide: the original page (PDFs and pictures) and the text the app read from it. */
export function SlideViewer({ chunkId, onQuizTopic }: { chunkId: string; onQuizTopic: (topicId: string) => void }) {
  const [state, setState] = useState<SlideState | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api<SlideState>(`/api/learn/slides/${encodeURIComponent(chunkId)}`)
      .then((s) => live && setState(s))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [chunkId]);

  if (error) return <p className="rounded-md bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-300" role="alert">{error}</p>;
  if (!state) return <p className="p-3 text-sm opacity-60">Loading slide…</p>;

  const { slide, material, topic } = state;
  const fileUrl = material ? `/api/learn/materials/${material.id}` : null;
  const isPdf = material?.mime === "application/pdf";
  const isImage = material?.mime.startsWith("image/") ?? false;

  return (
    <article className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-xs uppercase tracking-wide opacity-60">{topic ? `${topic.unit} · ${topic.name}` : "Slide"}</p>
          <h2 className="text-xl font-semibold">{slide.title || slide.label}</h2>
          <p className="text-sm opacity-70">
            {slide.file ?? slide.url} · {slide.label}
            {fileUrl && (
              <>
                {" · "}
                <a href={isPdf && slide.page ? `${fileUrl}#page=${slide.page}` : fileUrl} target="_blank" rel="noreferrer" className="text-blue-700 underline dark:text-blue-300">
                  open the file
                </a>
              </>
            )}
          </p>
        </div>
        {topic && (
          <button type="button" onClick={() => onQuizTopic(topic.id)} className="rounded-md border border-blue-600 px-3 py-1.5 text-sm font-medium text-blue-700 hover:bg-blue-500/10 dark:text-blue-300">
            Quiz me on this topic
          </button>
        )}
      </header>

      {fileUrl && isPdf && (
        <iframe key={`${fileUrl}-${slide.page}`} title={`${slide.file} ${slide.label}`} src={`${fileUrl}#page=${slide.page ?? 1}&view=FitH`} className="h-[70vh] w-full rounded-lg border border-foreground/15 bg-white" />
      )}
      {fileUrl && isImage && (
        // A local upload served by this app; next/image adds nothing here.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={fileUrl} alt={slide.title || slide.label} className="max-h-[70vh] w-full rounded-lg border border-foreground/15 object-contain" />
      )}

      <section className="rounded-lg border border-foreground/15 p-4">
        <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide opacity-60">{isPdf || isImage ? "Text the app read from this page" : "Slide text"}</h3>
        <div className="learn-prose text-sm leading-6" dangerouslySetInnerHTML={{ __html: state.text_html }} />
      </section>
    </article>
  );
}
