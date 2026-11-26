import "server-only";
import type { Language } from "./errors";

export interface WebSource {
  id: string;
  label: string;
  title: string;
  url: string;
  snippet: string;
  domain: string;
  imageUrl?: string;
  imageAlt?: string;
  license?: string;
  attributionUrl?: string;
}

const USER_AGENT = "FISLearning/2.0 (Educational Study Assistant; https://github.com/mohameddsalmann/chatbot_fis_learning)";
const OPEN_LICENSE_PATTERN = /^(?:cc0|cc[- ]by(?:[- ]sa)?(?:\s*\d(?:\.\d)?)?|public\s+domain|pd|gfdl|mit|bsd)/i;
const BLOCKED_LICENSE_PATTERN = /(?:nc|nd|non[- ]?commercial|no[- ]?derivatives|fair\s*use|all\s+rights\s+reserved|copyright)/i;
const ALLOWED_IMAGE_MIME = new Set(["image/jpeg", "image/png", "image/webp", "image/svg+xml"]);

function safeHttpsUrl(raw: unknown, allowedHosts?: readonly string[]): string | undefined {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 1200) return undefined;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return undefined;
    if (allowedHosts && !allowedHosts.some((host) => parsed.hostname === host || parsed.hostname.endsWith("." + host))) {
      return undefined;
    }
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function cleanText(raw: unknown, max = 240): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/<[^>]+>/gu, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, max);
}

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "web";
  }
}

function isOpenLicense(name: string): boolean {
  const cleaned = cleanText(name, 80);
  return Boolean(cleaned) && OPEN_LICENSE_PATTERN.test(cleaned) && !BLOCKED_LICENSE_PATTERN.test(cleaned);
}

async function fetchJson(url: string, signal: AbortSignal, init?: RequestInit): Promise<unknown> {
  const response = await fetch(url, {
    ...init,
    signal,
    cache: "no-store",
    redirect: "error",
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "application/json",
      ...init?.headers,
    },
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  return response.json().catch(() => null);
}

async function searchWikipedia(query: string, language: Language, signal: AbortSignal): Promise<Omit<WebSource, "id" | "label">[]> {
  const host = language === "ar" ? "ar.wikipedia.org" : "en.wikipedia.org";
  const params = new URLSearchParams({
    action: "query",
    format: "json",
    generator: "search",
    gsrsearch: query,
    gsrlimit: "4",
    prop: "extracts|info|pageimages",
    exintro: "1",
    explaintext: "1",
    exsentences: "3",
    inprop: "url",
    pithumbsize: "640",
    pilicense: "free",
  });
  const data = await fetchJson(`https://${host}/w/api.php?${params}`, signal) as {
    query?: { pages?: Record<string, Record<string, unknown>> };
  } | null;
  const pages = Object.values(data?.query?.pages ?? {});
  return pages
    .sort((a, b) => Number(a.index ?? 99) - Number(b.index ?? 99))
    .flatMap((page) => {
      const title = cleanText(page.title, 120);
      const url = safeHttpsUrl(page.fullurl, [host]);
      const snippet = cleanText(page.extract, 240);
      if (!title || !url || !snippet) return [];
      const thumb = page.thumbnail && typeof page.thumbnail === "object"
        ? safeHttpsUrl((page.thumbnail as { source?: unknown }).source, ["upload.wikimedia.org"])
        : undefined;
      return [{
        title,
        url,
        snippet,
        domain: host,
        ...(thumb ? { imageUrl: thumb, imageAlt: title, license: "Wikipedia / CC BY-SA", attributionUrl: url } : {}),
      }];
    });
}

async function searchWikimediaCommonsImages(query: string, signal: AbortSignal): Promise<Omit<WebSource, "id" | "label">[]> {
  const params = new URLSearchParams({
    action: "query",
    format: "json",
    generator: "search",
    gsrnamespace: "6",
    gsrsearch: `${query} filetype:bitmap|drawing`,
    gsrlimit: "6",
    prop: "imageinfo",
    iiprop: "url|mime|size|extmetadata",
    iiurlwidth: "640",
  });
  const data = await fetchJson(`https://commons.wikimedia.org/w/api.php?${params}`, signal) as {
    query?: { pages?: Record<string, Record<string, unknown>> };
  } | null;
  const pages = Object.values(data?.query?.pages ?? {});
  return pages
    .sort((a, b) => Number(a.index ?? 99) - Number(b.index ?? 99))
    .flatMap((page) => {
      const infoList = Array.isArray(page.imageinfo) ? page.imageinfo : [];
      const info = infoList[0] as Record<string, unknown> | undefined;
      if (!info || !ALLOWED_IMAGE_MIME.has(String(info.mime ?? ""))) return [];
      const meta = (info.extmetadata && typeof info.extmetadata === "object" ? info.extmetadata : {}) as Record<string, { value?: unknown }>;
      const license = cleanText(meta.LicenseShortName?.value, 60);
      if (!isOpenLicense(license)) return [];
      const imageUrl = safeHttpsUrl(info.thumburl ?? info.url, ["upload.wikimedia.org"]);
      const sourceUrl = safeHttpsUrl(info.descriptionurl, ["commons.wikimedia.org"]);
      if (!imageUrl || !sourceUrl) return [];
      const rawTitle = cleanText(page.title, 140).replace(/^File:/i, "").replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[_-]+/g, " ");
      const desc = cleanText(meta.ImageDescription?.value, 220) || cleanText(meta.ObjectName?.value, 160) || rawTitle;
      if (!rawTitle) return [];
      return [{
        title: rawTitle,
        url: sourceUrl,
        snippet: desc,
        domain: "commons.wikimedia.org",
        imageUrl,
        imageAlt: rawTitle,
        license,
        attributionUrl: sourceUrl,
      }];
    });
}

async function searchTavily(query: string, signal: AbortSignal): Promise<Omit<WebSource, "id" | "label">[]> {
  const apiKey = process.env.TAVILY_API_KEY?.trim();
  if (!apiKey) return [];
  const data = await fetchJson("https://api.tavily.com/search", signal, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      search_depth: "basic",
      max_results: 4,
      include_answer: false,
      include_images: false,
    }),
  }) as { results?: Array<{ title?: unknown; url?: unknown; content?: unknown }> } | null;
  return (data?.results ?? []).flatMap((item) => {
    const title = cleanText(item.title, 120);
    const url = safeHttpsUrl(item.url);
    const snippet = cleanText(item.content, 240);
    if (!title || !url || !snippet) return [];
    return [{ title, url, snippet, domain: domainOf(url) }];
  });
}

export async function searchWebAndImages(query: string, language: Language, parentSignal?: AbortSignal): Promise<WebSource[]> {
  const cleanedQuery = query.replace(/\s+/gu, " ").trim().slice(0, 220);
  if (cleanedQuery.length < 3) return [];
  const timeout = AbortSignal.timeout(5_500);
  const signal = parentSignal ? AbortSignal.any([parentSignal, timeout]) : timeout;

  const [tavily, wiki, commons] = await Promise.all([
    searchTavily(cleanedQuery, signal).catch(() => []),
    searchWikipedia(cleanedQuery, language, signal).catch(() => []),
    searchWikimediaCommonsImages(cleanedQuery, signal).catch(() => []),
  ]);

  const seenUrls = new Set<string>();
  const combined: Omit<WebSource, "id" | "label">[] = [];
  const pushUnique = (entry: Omit<WebSource, "id" | "label">) => {
    if (seenUrls.has(entry.url) || combined.length >= 6) return;
    seenUrls.add(entry.url);
    combined.push(entry);
  };

  // Interleave text/encyclopedia results with verified openly-licensed visual diagrams.
  const primaryArticles = [...tavily, ...wiki];
  const maxLen = Math.max(primaryArticles.length, commons.length);
  for (let i = 0; i < maxLen && combined.length < 6; i++) {
    if (primaryArticles[i]) pushUnique(primaryArticles[i]);
    if (commons[i]) pushUnique(commons[i]);
  }

  return combined.map((entry, index) => ({
    ...entry,
    id: `web-${index + 1}`,
    label: `W${index + 1}`,
  }));
}
