import { createHmac } from "node:crypto";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { anonymous } from "better-auth/plugins";
import { database } from "../db/client";
import { lockOwner } from "../db/ownership";
import { WorkspaceError } from "../workspace/errors";

function guestRateLimitMax() {
  const configured = Number(process.env.FIS_GUEST_RATE_LIMIT_MAX);
  return Number.isSafeInteger(configured) && configured >= 4 && configured <= 120 ? configured : 24;
}

function passwordResetSender() {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim();
  if (!apiKey || !from) return undefined;
  return async ({ user, url }: { user: { email: string }; url: string }) => {
    if (user.email.toLowerCase().endsWith("@guests.fis.invalid")) return;
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({
        from,
        to: [user.email],
        subject: "Reset your FIS Learning password",
        text: `Use this link to reset your FIS Learning password:\n\n${url}\n\nIf you did not request this, you can safely ignore this email.`,
      }),
    });
    if (!response.ok) {
      throw new WorkspaceError(503, "Could not deliver the password reset email. Try again later.");
    }
  };
}

const https = (host?: string) => host?.trim() ? `https://${host.trim().replace(/^https?:\/\//, "").replace(/\/+$/, "")}` : undefined;
const origin = (url?: string) => { try { return url?.trim() ? new URL(url.trim()).origin : undefined; } catch { return undefined; } };

/** Canonical auth origin: explicit setting, then the Vercel production domain, then the deployment URL. */
export function authBaseURL(env: NodeJS.ProcessEnv = process.env) {
  return origin(env.BETTER_AUTH_URL) || origin(env.APP_URL)
    || (env.VERCEL_ENV === "production" ? https(env.VERCEL_PROJECT_PRODUCTION_URL) : undefined)
    || https(env.VERCEL_BRANCH_URL) || https(env.VERCEL_URL)
    || `http://localhost:${env.PORT || 3000}`;
}

/** Every origin this deployment is legitimately served from, so Better Auth's origin check accepts them all. */
export function authTrustedOrigins(env: NodeJS.ProcessEnv = process.env) {
  const local = env.NODE_ENV === "production" && env.VERCEL ? [] : [3000, 3100, Number(env.PORT) || 3000]
    .flatMap((port) => [`http://localhost:${port}`, `http://127.0.0.1:${port}`]);
  return [...new Set([
    authBaseURL(env), origin(env.BETTER_AUTH_URL), origin(env.APP_URL),
    https(env.VERCEL_PROJECT_PRODUCTION_URL), https(env.VERCEL_BRANCH_URL), https(env.VERCEL_URL), ...local,
  ].filter((value): value is string => Boolean(value)))];
}

/**
 * Resolves the Better Auth signing secret. Prefers an explicit BETTER_AUTH_SECRET / AUTH_SECRET
 * (32+ chars); when omitted on a deployment that already has a credentialed DATABASE_URL, derives
 * a deterministic 256-bit HMAC secret from server-only credentials so guest sessions work out of the box.
 */
export function resolveAuthSecret(env: NodeJS.ProcessEnv = process.env) {
  const explicit = (env.BETTER_AUTH_SECRET || env.AUTH_SECRET)?.trim();
  if (explicit && explicit.length >= 32) return explicit;
  const dbUrl = env.DATABASE_URL?.trim();
  if (dbUrl) {
    try {
      const parsed = new URL(dbUrl);
      const password = decodeURIComponent(parsed.password || "");
      if (password.length >= 8) {
        return createHmac("sha256", "fis-learning-better-auth-v2")
          .update(`${dbUrl}|${env.VERCEL_PROJECT_ID ?? ""}`)
          .digest("hex");
      }
    } catch { /* Fall through to unconfigured error. */ }
  }
  throw new WorkspaceError(503, "Guest sign-in is not configured on this server: set BETTER_AUTH_SECRET (32+ characters).");
}

function createAuth() {
  const secret = resolveAuthSecret();
  const sendResetPassword = passwordResetSender();
  return betterAuth({
    appName: "FIS Learning",
    baseURL: authBaseURL(),
    trustedOrigins: authTrustedOrigins(),
    secret,
    database: prismaAdapter(database(), { provider: "postgresql" }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 12,
      revokeSessionsOnPasswordReset: true,
      ...(sendResetPassword ? { sendResetPassword } : {}),
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 40,
      customRules: {
        "/sign-in/anonymous": { window: 3600, max: guestRateLimitMax() },
        "/request-password-reset": { window: 3600, max: 6 },
      },
    },
    plugins: [anonymous({
      emailDomainName: "guests.fis.invalid",
      disableDeleteAnonymousUser: true,
      async onLinkAccount({ anonymousUser, newUser }) {
        const guestId = anonymousUser.user.id;
        const targetId = newUser.user.id;
        if (guestId === targetId) return;
        await database().$transaction(async (tx) => {
          for (const id of [guestId, targetId].sort()) await lockOwner(tx, id);
          await tx.course.updateMany({ where: { ownerId: guestId }, data: { ownerId: targetId } });
          await tx.conversation.updateMany({ where: { ownerId: guestId }, data: { ownerId: targetId } });
          // Idempotency keys were scoped to the guest account before linking.
          await tx.quizAttempt.updateMany({ where: { ownerId: guestId }, data: { ownerId: targetId, submissionKey: null } });
          await tx.topicProgress.updateMany({ where: { ownerId: guestId }, data: { ownerId: targetId } });
          await tx.revisionItem.updateMany({ where: { ownerId: guestId }, data: { ownerId: targetId } });
          await tx.usageRecord.updateMany({ where: { ownerId: guestId }, data: { ownerId: targetId } });
          await tx.user.deleteMany({ where: { id: guestId, isAnonymous: true } });
        });
      },
    })],
  });
}

let auth: ReturnType<typeof createAuth> | undefined;

export function getAuth() {
  auth ??= createAuth();
  return auth;
}
