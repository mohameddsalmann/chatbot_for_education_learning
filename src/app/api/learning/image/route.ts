import { z } from "zod";
import { AiError } from "@/server/ai/errors";
import { inspectUserPrompt } from "@/server/ai/guardrails";
import { authorizedAi, jsonBody, languageSchema, modelSchema, validate } from "@/server/ai/requests";
import { generateImage } from "@/server/ai/services";

export const runtime = "nodejs";
export const maxDuration = 60;
const schema = z.object({
  prompt: z.string().trim().min(1).max(2000),
  model: modelSchema,
  aspectRatio: z.enum(["1:1", "16:9", "4:3"]).optional(),
  language: languageSchema.optional(),
}).strict();

export const POST = authorizedAi(async (request, _actor, options, setLanguage) => {
  const input = validate(schema, await jsonBody(request));
  setLanguage(input.language);
  if (inspectUserPrompt(input.prompt, input.language ?? "en").blocked) throw new AiError("content_blocked");
  const { result, model } = await generateImage(input.prompt, { ...options, model: input.model, aspectRatio: input.aspectRatio });
  return new Response(Uint8Array.from(result.bytes), {
    headers: { "Content-Type": result.format, "Cache-Control": "no-store", "X-FIS-Model": model.id },
  });
});
