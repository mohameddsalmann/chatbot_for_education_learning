"use client";

import { Image as ImageIcon } from "lucide-react";
import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import { responseError, type StudyLanguage } from "./client";
import styles from "./teaching.module.css";
import study from "./study.module.css";

export function StudyIllustration({ description, prompt, language, fetchImage, autoStart = false, aspectRatio }: {
  description: string; prompt: string; language: StudyLanguage;
  fetchImage: (prompt: string, signal: AbortSignal, aspectRatio?: "1:1" | "16:9") => Promise<Response>;
  autoStart?: boolean;
  aspectRatio?: "1:1" | "16:9";
}) {
  const [image, setImage] = useState("");
  const [modelUsed, setModelUsed] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const url = useRef("");
  const started = useRef(false);
  const ar = language === "ar";
  const unavailable = ar ? "تعذّر إنشاء الرسم التوضيحي." : "The illustration could not be created.";
  useEffect(() => () => {
    request.current?.abort();
    if (url.current) URL.revokeObjectURL(url.current);
  }, []);

  const generate = useCallback(async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      const response = await fetchImage(prompt, controller.signal, aspectRatio);
      if (!response.ok) throw new Error(await responseError(response, unavailable));
      const model = response.headers.get("X-FIS-Model") ?? "";
      const blob = await response.blob();
      if (!["image/png", "image/jpeg", "image/webp"].includes(blob.type) || !blob.size) throw new Error(unavailable);
      if (!controller.signal.aborted) {
        url.current = URL.createObjectURL(blob);
        setImage(url.current);
        setModelUsed(model);
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : unavailable);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }, [aspectRatio, fetchImage, prompt, unavailable]);

  useEffect(() => {
    if (!autoStart || started.current || image) return;
    started.current = true;
    const frame = requestAnimationFrame(() => void generate());
    return () => cancelAnimationFrame(frame);
  }, [autoStart, generate, image]);

  return <figure className={styles.visual}>
    <figcaption>
      <strong>{ar ? "رسم توضيحي بالذكاء الاصطناعي" : "AI-generated illustration"}</strong>
      <p className={styles.meta}>
        {ar ? "رسم مولّد بالذكاء الاصطناعي" : "Generated visual · Illustrative"}
        {modelUsed && <> · <bdi>{modelUsed}</bdi></>}
      </p>
      <p>{description}</p>
    </figcaption>
    {image ? <div className={study.stack}>
      <Image src={image} alt={description} width={480} height={aspectRatio === "16:9" ? 270 : 480} unoptimized className={styles.illustration} />
      <a className={study.secondaryButton} href={image} download="fis-illustration">{ar ? "تنزيل الرسم" : "Download illustration"}</a>
    </div>
      : <button type="button" className={study.secondaryButton} disabled={busy} onClick={() => void generate()}>
        <ImageIcon size={16} aria-hidden />{busy ? (ar ? "جارٍ إنشاء الرسم…" : "Creating illustration…") : (ar ? "أنشئ رسماً توضيحياً" : "Create illustration")}
      </button>}
    {error && <p className={study.error} role="alert">{error}</p>}
  </figure>;
}
