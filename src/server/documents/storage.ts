import { randomUUID } from "node:crypto";
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { del, get, head, put } from "@vercel/blob";
import { database } from "../db/client";
import { lockOwner } from "../db/ownership";
import type { Actor } from "../auth/session";
import { WorkspaceError } from "../workspace/errors";
import { actionIdentity, beginStudyAction } from "../ai/usage";

export const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;
export const MAX_SERVER_UPLOAD_BYTES = 4 * 1024 * 1024;
const PDF = "application/pdf";
const PDF_SIGNATURE = Buffer.from("%PDF-");
export const documentFields = {
  id: true, title: true, sizeBytes: true, pageCount: true, status: true, error: true, learningOutline: true, updatedAt: true,
  job: { select: { state: true, processedChunks: true, totalChunks: true, createdAt: true, updatedAt: true } },
} as const;

export type StorageBackend = "blob" | "s3" | "db";

export function blobOptions() {
  const token = process.env.BLOB_READ_WRITE_TOKEN?.trim();
  if (!token) throw new WorkspaceError(503, "Private document storage is not configured.");
  return { token };
}

function s3Config() {
  const endpoint = process.env.AWS_ENDPOINT_URL_S3?.trim();
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY?.trim();
  if (!endpoint || !accessKeyId || !secretAccessKey) return null;
  const region = process.env.AWS_REGION?.trim() || "us-east-2";
  const bucket = process.env.AWS_S3_BUCKET?.trim() || process.env.NEON_STORAGE_BUCKET?.trim() || "fis-documents";
  return { endpoint, region, bucket, credentials: { accessKeyId, secretAccessKey } };
}

let cachedS3: { key: string; client: S3Client } | undefined;

function s3Client() {
  const config = s3Config();
  if (!config) throw new WorkspaceError(503, "Private document storage is not configured.");
  const cacheKey = `${config.endpoint}|${config.region}|${config.credentials.accessKeyId}`;
  if (!cachedS3 || cachedS3.key !== cacheKey) {
    cachedS3 = {
      key: cacheKey,
      client: new S3Client({
        endpoint: config.endpoint,
        region: config.region,
        credentials: config.credentials,
        forcePathStyle: true,
      }),
    };
  }
  return { client: cachedS3.client, bucket: config.bucket };
}

export function storageMode(): StorageBackend {
  if (process.env.BLOB_READ_WRITE_TOKEN?.trim()) return "blob";
  if (s3Config()) return "s3";
  if (process.env.DATABASE_URL?.trim()) return "db";
  throw new WorkspaceError(503, "Private document storage is not configured.");
}

export async function enforcePresignBudget(actor: Actor) {
  const now = new Date();
  const dayStart = Math.floor(now.getTime() / 86_400_000) * 86_400_000;
  const expires = new Date(dayStart + 86_400_000);
  const limit = actor.isAnonymous ? 5 : 30;
  const key = `upload-presign:actor:${actor.id}:day:${dayStart}`;
  const updated = await database().$executeRaw`
    INSERT INTO "UsageBucket" ("key", "count", "expiresAt") VALUES (${key}, 1, ${expires})
    ON CONFLICT ("key") DO UPDATE SET "count" = "UsageBucket"."count" + 1 WHERE "UsageBucket"."count" < ${limit}
  `;
  if (!updated) {
    const retryAfter = Math.max(1, Math.ceil((expires.getTime() - now.getTime()) / 1000));
    throw new WorkspaceError(429, "The daily direct-upload limit has been reached.", retryAfter, "workspace_daily");
  }
}

export async function presignS3Upload(pathname: string, sizeBytes: number) {
  const { client, bucket } = s3Client();
  return getSignedUrl(
    client,
    new PutObjectCommand({ Bucket: bucket, Key: pathname, ContentType: PDF, ContentLength: sizeBytes }),
    { expiresIn: 120 },
  );
}

async function putStoredPdf(pathname: string, file: File) {
  const mode = storageMode();
  if (mode === "blob") {
    await put(pathname, file, {
      access: "private", addRandomSuffix: false, allowOverwrite: false, contentType: PDF, ...blobOptions(),
    });
    return;
  }
  const bytes = Buffer.from(await file.arrayBuffer());
  if (mode === "db") {
    await database().documentBlob.create({
      data: { pathname, bytes: new Uint8Array(bytes), sizeBytes: bytes.byteLength, contentType: PDF },
    });
    return;
  }
  const { client, bucket } = s3Client();
  await client.send(new PutObjectCommand({
    Bucket: bucket,
    Key: pathname,
    Body: bytes,
    ContentType: PDF,
    ContentLength: file.size,
    IfNoneMatch: "*",
  }));
}

export async function appendDatabasePdfChunk(ownerId: string, id: string, offset: number, chunk: Uint8Array) {
  if (!chunk.byteLength || chunk.byteLength > MAX_SERVER_UPLOAD_BYTES) {
    throw new WorkspaceError(400, "Invalid PDF upload chunk size.");
  }
  if (offset === 0) validatePdfBytes(chunk);
  const doc = await ownedDocument(ownerId, id);
  if (doc.status !== "UPLOADING" || Date.now() - doc.createdAt.getTime() > 60 * 60_000) {
    throw new WorkspaceError(403, "This upload reservation has expired or is unavailable.");
  }
  if (offset < 0 || offset + chunk.byteLength > doc.sizeBytes) {
    throw new WorkspaceError(422, "Uploaded PDF chunk exceeds the reserved file size.");
  }
  if (offset === 0) {
    const payload = new Uint8Array(chunk.byteLength);
    payload.set(chunk);
    await database().documentBlob.upsert({
      where: { pathname: doc.pathname },
      create: { pathname: doc.pathname, bytes: payload, sizeBytes: payload.byteLength, contentType: PDF },
      update: { bytes: payload, sizeBytes: payload.byteLength, contentType: PDF },
    });
    return;
  }
  const payload = Buffer.from(chunk);
  const updated = await database().$executeRaw`
    UPDATE "DocumentBlob"
    SET "bytes" = "bytes" || ${payload}, "sizeBytes" = "sizeBytes" + ${payload.byteLength}
    WHERE "pathname" = ${doc.pathname} AND "sizeBytes" = ${offset}
  `;
  if (!updated) throw new WorkspaceError(409, "Upload chunk offset did not match stored progress. Retry the upload.");
}

async function headStoredPdf(pathname: string) {
  const mode = storageMode();
  if (mode === "blob") {
    return head(pathname, blobOptions());
  }
  if (mode === "db") {
    const row = await database().documentBlob.findUnique({
      where: { pathname },
      select: { sizeBytes: true, contentType: true },
    });
    if (!row) throw new Error("Missing database PDF blob.");
    return { size: row.sizeBytes, contentType: row.contentType };
  }
  const { client, bucket } = s3Client();
  const result = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: pathname }));
  return { size: result.ContentLength ?? 0, contentType: result.ContentType ?? "" };
}

export async function deleteStoredPdf(pathname: string) {
  const mode = storageMode();
  if (mode === "blob") {
    await del(pathname, blobOptions());
    return;
  }
  if (mode === "db") {
    await database().documentBlob.deleteMany({ where: { pathname } });
    return;
  }
  const { client, bucket } = s3Client();
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: pathname }));
}

export function validatePdfBytes(bytes: Uint8Array) {
  if (!Buffer.from(bytes.subarray(0, PDF_SIGNATURE.length)).equals(PDF_SIGNATURE)) {
    throw new WorkspaceError(422, "This upload is not a valid PDF file.");
  }
}

export async function ownedDocument(ownerId: string, id: string) {
  const item = await database().document.findFirst({ where: { id, course: { ownerId, deletionPending: false } } });
  if (!item) throw new WorkspaceError(404, "That document is unavailable.");
  return item;
}

export async function reserveDocument(actor: Actor, courseId: string, name: string, sizeBytes: number, request?: Request) {
  const uploadMode = storageMode();
  if (!/\.pdf$/i.test(name) || sizeBytes > MAX_DOCUMENT_BYTES || sizeBytes < PDF_SIGNATURE.length) {
    throw new WorkspaceError(400, "Choose a PDF between 5 bytes and 20 MB.");
  }
  const pathname = `fis-documents/${randomUUID()}.pdf`;
  const title = name.replace(/[\u0000-\u001f\u007f]/g, "").replace(/[\\/]/g, "-").slice(0, 150);
  return database().$transaction(async (tx) => {
    await lockOwner(tx, actor.id);
    const course = await tx.course.findFirst({ where: { id: courseId, ownerId: actor.id, deletionPending: false }, select: { id: true } });
    if (!course) throw new WorkspaceError(404, "That course is unavailable.");
    const state = await beginStudyAction(tx, actor, "upload", actionIdentity(request, { courseId, name, sizeBytes }));
    if (state.replay) {
      const document = await tx.document.findFirst({ where: { id: state.record.resultRef!, courseId, status: { not: "DELETING" } }, select: { ...documentFields, pathname: true } });
      if (!document) throw new WorkspaceError(404, "That upload reservation is no longer available.");
      const { pathname: reservedPath, ...fields } = document;
      return { document: fields, pathname: reservedPath, uploadMode };
    }
    const used = await tx.document.aggregate({
      where: { course: { ownerId: actor.id } },
      _count: true,
      _sum: { sizeBytes: true },
    });
    const totalBytes = actor.isAnonymous ? 40 * 1024 * 1024 : 200 * 1024 * 1024;
    if (used._count >= (actor.isAnonymous ? 5 : 30) || (used._sum.sizeBytes ?? 0) + sizeBytes > totalBytes) {
      throw new WorkspaceError(429, "Your private file quota is full. Delete material before uploading another PDF.");
    }
    const document = await tx.document.create({ data: { courseId, pathname, title, sizeBytes }, select: documentFields });
    await tx.aiAction.update({ where: { id: state.action.id }, data: { resultRef: document.id } });
    return { document, pathname, uploadMode };
  });
}

export async function readPrivatePdf(pathname: string, abortSignal?: AbortSignal) {
  const mode = storageMode();
  if (mode === "blob") {
    const result = await get(pathname, { access: "private", abortSignal, ...blobOptions() });
    if (!result || result.statusCode !== 200 || !result.stream) {
      throw new WorkspaceError(404, "The private PDF is unavailable.");
    }
    return result.stream;
  }
  if (mode === "db") {
    abortSignal?.throwIfAborted();
    const row = await database().documentBlob.findUnique({ where: { pathname }, select: { bytes: true } });
    if (!row?.bytes) throw new WorkspaceError(404, "The private PDF is unavailable.");
    const data = new Uint8Array(row.bytes);
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(data);
        controller.close();
      },
    });
  }
  const { client, bucket } = s3Client();
  const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: pathname }), { abortSignal }).catch(() => null);
  if (!result?.Body) throw new WorkspaceError(404, "The private PDF is unavailable.");
  return result.Body.transformToWebStream() as ReadableStream<Uint8Array>;
}

async function validateBlobSignature(pathname: string) {
  const stream = await readPrivatePdf(pathname);
  const reader = stream.getReader();
  const signature = new Uint8Array(PDF_SIGNATURE.length);
  let size = 0;
  try {
    while (size < signature.length) {
      const result = await reader.read();
      if (result.done) break;
      const bytes = result.value.subarray(0, signature.length - size);
      signature.set(bytes, size);
      size += bytes.length;
    }
    validatePdfBytes(signature.subarray(0, size));
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function finalizeDocument(ownerId: string, id: string) {
  const doc = await ownedDocument(ownerId, id);
  if (doc.status === "DELETING") throw new WorkspaceError(409, "This document is being deleted.");
  if (doc.status === "UPLOADING") {
    const metadata = await headStoredPdf(doc.pathname).catch(() => {
      throw new WorkspaceError(409, "The file has not reached private storage. Upload it before continuing.");
    });
    if (metadata.size !== doc.sizeBytes || metadata.contentType !== PDF) {
      throw new WorkspaceError(422, "The uploaded file does not match the PDF reservation. Remove it and try again.");
    }
    await validateBlobSignature(doc.pathname);
    await database().$transaction(async (tx) => {
      await lockOwner(tx, ownerId);
      const changed = await tx.document.updateMany({
        where: { id, status: "UPLOADING", course: { ownerId, deletionPending: false } }, data: { status: "PENDING", error: null },
      });
      if (changed.count) {
        await tx.documentProcessingJob.create({ data: { documentId: id } });
        await tx.aiAction.updateMany({ where: { ownerId, kind: "upload", resultRef: id, status: "running" },
          data: { status: "completed", completedAt: new Date(), lease: null, leaseUntil: null } });
      }
    });
  }
  const document = await database().document.findFirst({ where: { id, course: { ownerId, deletionPending: false } }, select: documentFields });
  if (!document || document.status === "DELETING") throw new WorkspaceError(404, "That document is unavailable.");
  return document;
}

export async function uploadDocument(actor: Actor, courseId: string, file: File, uploadId?: string) {
  if (file.size > MAX_SERVER_UPLOAD_BYTES) throw new WorkspaceError(413, "Use the direct upload route for PDFs larger than 4 MB.");
  if (file.type !== PDF) throw new WorkspaceError(400, "Choose a PDF file.");
  validatePdfBytes(new Uint8Array(await file.slice(0, PDF_SIGNATURE.length).arrayBuffer()));
  const reserved = uploadId && await ownedDocument(actor.id, uploadId);
  if (reserved && (reserved.courseId !== courseId || reserved.sizeBytes !== file.size)) {
    throw new WorkspaceError(422, "The selected PDF does not match this upload reservation.");
  }
  const reservation = reserved ? { document: reserved, pathname: reserved.pathname }
    : await reserveDocument(actor, courseId, file.name, file.size);
  if (reservation.document.status !== "UPLOADING") return finalizeDocument(actor.id, reservation.document.id);
  try {
    await putStoredPdf(reservation.pathname, file);
    return await finalizeDocument(actor.id, reservation.document.id);
  } catch (error) {
    if (reserved) {
      // A disconnected response or concurrent retry may have stored the same reserved file.
      try { return await finalizeDocument(actor.id, reserved.id); }
      catch {
        const saved = await database().document.findFirst({ where: { id: reserved.id, course: { ownerId: actor.id } }, select: { status: true } });
        if (!saved || saved.status === "DELETING") await deleteStoredPdf(reserved.pathname);
        throw error;
      }
    }
    try {
      const retained = await database().document.findUnique({ where: { id: reservation.document.id }, select: { id: true } });
      if (retained) await removeDocument(actor.id, reservation.document.id);
      else await deleteStoredPdf(reservation.pathname);
    } catch {
      // Keep the ownership record so a later deletion can retry cleanup.
    }
    throw error;
  }
}

export async function discardDocumentUpload(ownerId: string, id: string) {
  const doc = await database().$transaction(async (tx) => {
    await lockOwner(tx, ownerId);
    const record = await tx.document.findFirst({ where: { id, course: { ownerId, deletionPending: false } }, select: { pathname: true, status: true } });
    if (!record) throw new WorkspaceError(404, "That document is unavailable.");
    if (record.status !== "UPLOADING" && record.status !== "DELETING") {
      throw new WorkspaceError(409, "This upload is already saved in your course.");
    }
    await tx.document.update({ where: { id }, data: { status: "DELETING" } });
    await tx.aiAction.updateMany({ where: { ownerId, kind: "upload", resultRef: id, status: "running" }, data: { status: "failed", lease: null, leaseUntil: null } });
    return record;
  });
  await deleteStoredPdf(doc.pathname);
  await database().document.deleteMany({ where: { id, status: "DELETING", course: { ownerId } } });
}

export async function removeDocument(ownerId: string, id: string) {
  const doc = await database().$transaction(async (tx) => {
    await lockOwner(tx, ownerId, true);
    const record = await tx.document.findFirst({ where: { id, course: { ownerId } }, select: { pathname: true } });
    if (!record) throw new WorkspaceError(404, "That document is unavailable.");
    await tx.document.update({ where: { id }, data: { status: "DELETING" } });
    await tx.aiAction.updateMany({ where: { ownerId, kind: "upload", resultRef: id, status: "running" }, data: { status: "failed", lease: null, leaseUntil: null } });
    return record;
  });
  await deleteStoredPdf(doc.pathname);
  await database().document.deleteMany({ where: { id, course: { ownerId } } });
}

export async function removeCourseFiles(ownerId: string, courseId?: string) {
  const documents = await database().document.findMany({
    where: { course: { ownerId, ...(courseId ? { id: courseId } : {}) } }, select: { id: true },
  });
  for (const { id } of documents) await removeDocument(ownerId, id);
}
