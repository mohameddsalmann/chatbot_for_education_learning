import { describe, expect, it } from "vitest";
import { authBaseURL, authTrustedOrigins } from "../src/server/auth/config";

const env = (values: Record<string, string>) => values as unknown as NodeJS.ProcessEnv;

describe("Better Auth origin resolution", () => {
  it("prefers the explicit canonical URL", () => {
    expect(authBaseURL(env({ BETTER_AUTH_URL: "https://fis.example.com/", VERCEL_URL: "fis-abc.vercel.app" }))).toBe("https://fis.example.com");
  });

  it("uses the Vercel production domain instead of the per-deployment URL in production", () => {
    const vercel = env({ NODE_ENV: "production", VERCEL: "1", VERCEL_ENV: "production",
      VERCEL_PROJECT_PRODUCTION_URL: "fis-learning.vercel.app", VERCEL_URL: "fis-learning-a1b2c3.vercel.app" });
    expect(authBaseURL(vercel)).toBe("https://fis-learning.vercel.app");
    expect(authTrustedOrigins(vercel)).toEqual(expect.arrayContaining([
      "https://fis-learning.vercel.app", "https://fis-learning-a1b2c3.vercel.app",
    ]));
    expect(authTrustedOrigins(vercel).some((value) => value.includes("localhost"))).toBe(false);
  });

  it("trusts preview branch and deployment URLs on Vercel previews", () => {
    const preview = env({ NODE_ENV: "production", VERCEL: "1", VERCEL_ENV: "preview",
      VERCEL_BRANCH_URL: "fis-git-feature.vercel.app", VERCEL_URL: "fis-xyz.vercel.app" });
    expect(authBaseURL(preview)).toBe("https://fis-git-feature.vercel.app");
    expect(authTrustedOrigins(preview)).toEqual(expect.arrayContaining(["https://fis-git-feature.vercel.app", "https://fis-xyz.vercel.app"]));
  });

  it("accepts local development ports when no hosted URL exists", () => {
    const local = env({ NODE_ENV: "development", PORT: "3000" });
    expect(authBaseURL(local)).toBe("http://localhost:3000");
    expect(authTrustedOrigins(local)).toEqual(expect.arrayContaining(["http://localhost:3000", "http://127.0.0.1:3100"]));
  });
});
