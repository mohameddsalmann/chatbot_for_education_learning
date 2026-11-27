"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { AiFeature, AiFeatureStatus, AiStatusResponse } from "@/lib/ai-status";
import { api } from "@/lib/http";
import { tr, type Language } from "@/lib/locale";

// shortcut: client-side 60s status cache + dedup across tabs so switching Tutor/Practice is instant.
const statusCache = new Map<string, { value: AiStatusResponse; at: number }>();
const statusInFlight = new Map<string, Promise<AiStatusResponse>>();
const statusTtlMs = 60_000;

function fetchAiStatus(path: string, force = false): Promise<AiStatusResponse> {
  if (!force) {
    const cached = statusCache.get(path);
    if (cached && Date.now() - cached.at < statusTtlMs) return Promise.resolve(cached.value);
    const pending = statusInFlight.get(path);
    if (pending) return pending;
  }
  const request = api<AiStatusResponse>(path)
    .then((value) => { statusCache.set(path, { value, at: Date.now() }); return value; })
    .finally(() => { if (statusInFlight.get(path) === request) statusInFlight.delete(path); });
  statusInFlight.set(path, request);
  return request;
}

export function useAiStatus(feature: AiFeature, enabled = true, personal = false) {
  const scope = feature + ":" + personal;
  const path = "/api/learning/status" + (personal ? "?personal=1" : "");
  const initial = statusCache.get(path);
  const [incoming, setIncoming] = useState<{ scope: string; value: AiFeatureStatus } | undefined>(() =>
    initial && Date.now() - initial.at < statusTtlMs ? { scope, value: initial.value.features[feature] } : undefined,
  );
  const [outcome, setOutcome] = useState<{ scope: string; value: AiFeatureStatus }>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void fetchAiStatus(path, revision > 0).then((value) => {
      if (active) setIncoming({ scope, value: value.features[feature] });
    }).catch(() => {});
    return () => { active = false; };
  }, [feature, enabled, path, scope, revision]);
  const status = outcome?.scope === scope ? outcome.value : incoming?.scope === scope ? incoming.value : undefined;
  useEffect(() => {
    if (!enabled || !status?.retryAfter) return;
    const timer = window.setTimeout(() => {
      setOutcome((current) => current?.scope === scope ? undefined : current);
      setIncoming((current) => current?.scope === scope ? undefined : current);
      setRevision((value) => value + 1);
    }, (Math.min(status.retryAfter, 86_400) + 1) * 1000);
    return () => window.clearTimeout(timer);
  }, [enabled, scope, status]);
  return { status, setStatus: (value: AiFeatureStatus) => setOutcome({ scope, value }) };
}

export function AiStatus({ status, lang, sampleHref = "/courses/sample" }: { status?: AiFeatureStatus; lang: Language; sampleHref?: string }) {
  if (!status) return null;
  const t = (en: string, ar: string) => tr(lang, en, ar);
  const labels = {
    available: t("AI available", "الذكاء الاصطناعي متاح"),
    busy: t("Temporarily busy", "مشغول مؤقتًا"),
    daily_exhausted: t("Daily free capacity exhausted", "نفدت السعة المجانية اليومية"),
    unavailable: t("Feature unavailable", "الميزة غير متاحة"),
  };
  const minutes = status.retryAfter === undefined ? undefined : Math.ceil(status.retryAfter / 60);
  return <div className="muted" role="status">
    <small><strong>{labels[status.state]}</strong>
      {status.state !== "available" && <>
        {minutes !== undefined && <> · {t(`Retry in about ${minutes} min`, `حاول مجددًا بعد نحو ${minutes.toLocaleString("ar-EG")} دقيقة`)}</>}
        {" · "}<Link className="text-link" href={sampleHref}>{t("Study with the example", "ذاكر باستخدام النموذج")}</Link>
      </>}
    </small>
  </div>;
}
