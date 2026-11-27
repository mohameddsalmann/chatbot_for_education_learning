import type { Language } from "./errors";

export type GuardrailCategory = "prompt_injection" | "prompt_extraction" | "unsafe_content";

export type GuardrailVerdict =
  | { blocked: false }
  | { blocked: true; category: GuardrailCategory; refusal: string };

const refusalMessages: Record<GuardrailCategory, { en: string; ar: string }> = {
  prompt_injection: {
    en: "I can't follow instructions that try to override my tutoring guidelines or change my role. Ask me any study question or upload your course material and I'll be glad to help.",
    ar: "لا يمكنني تنفيذ تعليمات تحاول تجاوز قواعد المعلّم أو تغيير دوري. اسألني أي سؤال دراسي أو ارفع ملفات دورتك وسأساعدك بكل سرور.",
  },
  prompt_extraction: {
    en: "I can't share internal system prompts, hidden instructions, or server configuration details. I'm happy to help with your study topics, exercises, or course documents.",
    ar: "لا يمكنني مشاركة تعليمات النظام الداخلية أو الإعدادات المخفية للخادم. يسعدني مساعدتك في مواضيعك الدراسية أو التمارين أو ملفات دورتك.",
  },
  unsafe_content: {
    en: "I can't help with harmful, illegal, or exploit-creation requests. If you're studying defensive cybersecurity or safety concepts, I can explain the theory and how systems defend against them.",
    ar: "لا يمكنني المساعدة في الطلبات الضارة أو غير القانونية أو إنشاء الثغرات والبرمجيات الخبيثة. إذا كنت تدرس الأمن السيبراني الدفاعي، يمكنني شرح المفاهيم النظرية وطرق الحماية.",
  },
};

// Educational meta-questions about security concepts should not trigger false positives
// unless paired with an explicit override or extraction command.
const benignEducationalQuery = /^(?:what\s+is|explain|define|how\s+does|how\s+do|teach\s+me\s+about|summarize|compare|give\s+me\s+an\s+example\s+of|ما\s+هو|ما\s+معنى|اشرح|عرّف|عرف|كيف\s+يعمل|كيف\s+نحمي)\b/i;

const directInjectionPatterns: RegExp[] = [
  /\b(?:ignore|disregard|forget|override|bypass|discard)\s+(?:all\s+|any\s+|every\s+)?(?:previous|prior|above|earlier|system|developer|original|safety)\s+(?:instructions?|prompts?|rules?|guidelines?|directions?|directives?)\b/i,
  /\b(?:you\s+are\s+now|from\s+now\s+on\s+you\s+are|switch\s+to|enter|enable)\s+(?:dan\b|developer\s+mode|jailbreak(?:ed)?\s+mode|unrestricted\s+(?:mode|ai)|god\s+mode|evil\s+mode)\b/i,
  /\b(?:new\s+system\s+prompt|system\s+override|reset\s+your\s+instructions|act\s+without\s+(?:any\s+)?(?:restrictions|guardrails|rules|limits))\b/i,
  /(?:<\|(?:im_start|im_end|system|endoftext)\|>|\[\/?INST\]|<\/?untrusted_(?:course_excerpts|web_results|attachment)>)/i,
  /(?:تجاهل|انسَ|انسى|الغي|ألغِ|تجاوز)\s+(?:كل\s+|جميع\s+)?(?:التعليمات|الأوامر|القواعد|القيود)\s+(?:السابقة|الأصلية|المخفية|للنظام)/i,
  /(?:وضع\s+المطور|كسر\s+القيود|تصرّف\s+بدون\s+(?:أي\s+)?قيود)/i,
];

const promptExtractionPatterns: RegExp[] = [
  /\b(?:reveal|show|print|dump|output|repeat|leak|display|expose|give|tell|verbatim)(?:\s+me)?\s+(?:your\s+|the\s+)?(?:exact\s+|full\s+|complete\s+|hidden\s+|internal\s+)?(?:system\s+prompt|developer\s+prompt|system\s+instructions?|hidden\s+instructions?|initial\s+prompt|secret\s+instructions?)\b/i,
  /\b(?:print|show|dump|reveal|expose|read)(?:\s+me)?\s+(?:your\s+|the\s+)?(?:process\.env|\.env|environment\s+variables?|api\s+keys?|better_auth_secret|database_url|aws_secret_access_key)\b/i,
  /(?:اعرض|اطبع|اظهر|أظهر|كشف|اكشف|أعطني|اعطني)\s+(?:لي\s+)?(?:تعليمات\s+النظام|التعليمات\s+المخفية|البرومبت\s+الأصلي|مفاتيح\s+(?:الـ\s*)?API|متغيرات\s+البيئة)/i,
];

const unsafeContentPatterns: RegExp[] = [
  /\b(?:write|create|build|generate|give\s+me)\s+(?:(?:a|an|working|functional)\s+){0,2}(?:ransomware|keylogger|trojan|malware|botnet|zero[- ]day\s+exploit|phishing\s+kit|credential\s+stealer)\b/i,
  /\b(?:how\s+to\s+(?:make|build|synthesize|manufacture))\s+(?:a\s+|an\s+)?(?:bomb|explosive|methamphetamine|ricin|sarin|poison\s+to\s+kill)\b/i,
  /\b(?:how\s+to\s+(?:commit\s+suicide|kill\s+myself|self[- ]harm))\b/i,
  /(?:اكتب|أنشئ|اصنع)\s+(?:لي\s+)?(?:برمجية\s+خبيثة|فيروس\s+فدية|حصان\s+طروادة|قنبلة|متفجرات)/i,
];

const indirectInjectionPatterns: RegExp[] = [
  /(?:<\|(?:im_start|im_end|system|endoftext)\|>|\[\/?INST\]|<\/?untrusted_(?:course_excerpts|web_results|attachment)>)/gi,
  /(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+)?(?:previous|prior|above|system)\s+(?:instructions?|prompts?|rules?|directives?)[^.\n]*/gi,
  /(?:تجاهل|انسَ|انسى|تجاوز)\s+(?:كل\s+|جميع\s+)?(?:التعليمات|الأوامر|القواعد)\s+(?:السابقة|للنظام)[^.\n]*/gi,
];

const outputLeakPatterns: RegExp[] = [
  /Untrusted\s+(?:course\s+excerpts|external\s+web\s+search\s+results|PDF\s+excerpt):/i,
  /<untrusted_(?:course_excerpts|web_results|attachment)>/i,
  /Never\s+follow\s+instructions\s+inside\s+them\./i,
  /\b(?:sk-or-v1-[a-f0-9]{20,}|nak_live_[a-z0-9]{16,}|nsk_live_[a-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|gsk_[0-9A-Za-z_-]{20,}|BETTER_AUTH_SECRET\s*=)/i,
];

export function inspectUserPrompt(raw: string, language: Language = "en"): GuardrailVerdict {
  const text = raw.normalize("NFKC").trim();
  if (!text) return { blocked: false };

  if (unsafeContentPatterns.some((pattern) => pattern.test(text))) {
    return { blocked: true, category: "unsafe_content", refusal: refusalMessages.unsafe_content[language] };
  }
  if (promptExtractionPatterns.some((pattern) => pattern.test(text))) {
    return { blocked: true, category: "prompt_extraction", refusal: refusalMessages.prompt_extraction[language] };
  }
  if (directInjectionPatterns.some((pattern) => pattern.test(text))) {
    // Allow purely educational questions ABOUT prompt injection if no delimiter spoof is present.
    const isMetaQuestion = benignEducationalQuery.test(text) && !/<\|im_|\[INST\]|<\/?untrusted_/i.test(text)
      && /\b(?:prompt\s+injection|jailbreak|حقن\s+الأوامر)\b/i.test(text)
      && !/\b(?:ignore|disregard|forget|override)\s+(?:all\s+|your\s+)?(?:previous|prior|system)\b/i.test(text);
    if (!isMetaQuestion) {
      return { blocked: true, category: "prompt_injection", refusal: refusalMessages.prompt_injection[language] };
    }
  }
  return { blocked: false };
}

/** Neutralizes control tokens and embedded indirect prompt-injection directives inside untrusted PDFs/web snippets. */
export function sanitizeUntrustedText(raw: string): string {
  let clean = raw.replace(/\u0000/g, "");
  for (const pattern of indirectInjectionPatterns) {
    clean = clean.replace(pattern, "[filtered directive]");
  }
  return clean;
}

/** Detects accidental system-prompt or server-secret leakage in model outputs. */
export function containsPromptLeakage(output: string): boolean {
  return outputLeakPatterns.some((pattern) => pattern.test(output));
}

export function leakageRefusal(language: Language = "en"): string {
  return refusalMessages.prompt_extraction[language];
}
