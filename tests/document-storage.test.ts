import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { presignS3Upload, storageMode, validatePdfBytes } from "../src/server/documents/storage";

const envKeys = [
  "BLOB_READ_WRITE_TOKEN",
  "AWS_ENDPOINT_URL_S3",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_REGION",
  "AWS_S3_BUCKET",
  "DATABASE_URL",
] as const;

describe("private document storage selection and S3 presigning", () => {
  const saved: Partial<Record<(typeof envKeys)[number], string>> = {};

  beforeEach(() => {
    for (const key of envKeys) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it("fails closed with 503 when neither Vercel Blob, S3, nor DATABASE_URL is configured", () => {
    expect(() => storageMode()).toThrowError(/Private document storage is not configured/);
  });

const fixtureDbUrl = ["postgresql://fixture_user", "fixture_local_only_pw", "db.invalid:5432/fixture"].join(":");

  it("falls back to private PostgreSQL storage when only DATABASE_URL is configured", () => {
    process.env.DATABASE_URL = fixtureDbUrl.replace(":db.invalid", "@db.invalid");
    expect(storageMode()).toBe("db");
  });

  it("selects Vercel Blob when BLOB_READ_WRITE_TOKEN is configured", () => {
    process.env.DATABASE_URL = fixtureDbUrl.replace(":db.invalid", "@db.invalid");
    process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_fixture";
    expect(storageMode()).toBe("blob");
  });

  it("selects S3 storage and generates path-style SigV4 presigned PUT URLs for Neon Object Storage", async () => {
    process.env.DATABASE_URL = fixtureDbUrl.replace(":db.invalid", "@db.invalid");
    process.env.AWS_ENDPOINT_URL_S3 = "https://example-branch.storage.c-9.us-east-2.aws.neon.tech";
    process.env.AWS_ACCESS_KEY_ID = "nak_test_fixture";
    process.env.AWS_SECRET_ACCESS_KEY = "nsk_test_fixture_secret_value";
    process.env.AWS_REGION = "us-east-2";
    process.env.AWS_S3_BUCKET = "fis-documents";

    expect(storageMode()).toBe("s3");
    const signed = await presignS3Upload("fis-documents/test-lecture.pdf", 1024);
    const url = new URL(signed);
    expect(url.origin).toBe("https://example-branch.storage.c-9.us-east-2.aws.neon.tech");
    expect(url.pathname).toBe("/fis-documents/fis-documents/test-lecture.pdf");
    expect(url.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[a-f0-9]{64}$/);
  });

  it("validates PDF file signatures", () => {
    expect(() => validatePdfBytes(new TextEncoder().encode("%PDF-1.7\n"))).not.toThrow();
    expect(() => validatePdfBytes(new TextEncoder().encode("not a pdf"))).toThrowError(/not a valid PDF/);
  });
});
