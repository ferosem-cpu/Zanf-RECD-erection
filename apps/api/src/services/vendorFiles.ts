/**
 * Files of the vendor portal (RFQ documents, quote attachments, job and status photos). Bytes go to the private
 * "portal-uploads" bucket under vendor/; the type comes from the file signature, never from the name or header.
 */
import crypto from "node:crypto";
import express, { type ErrorRequestHandler, type Request, type Response } from "express";
import { VENDOR_FILE_KIND } from "@recd/shared";
import { detectFileType, MAX_UPLOAD_BYTES } from "../lib/portalFiles";
import { StorageUnavailableError } from "../lib/portalStorage";
import { asOptionalString } from "../lib/params";

export interface VendorStorage {
  put(path: string, bytes: Buffer, contentType: string): Promise<void>;
  get(path: string): Promise<Buffer>;
  remove(paths: string[]): Promise<void>;
}

const PHOTO_KINDS: string[] = [VENDOR_FILE_KIND.JOB_PHOTO, VENDOR_FILE_KIND.STATUS_PHOTO];
export const MAX_FILES_PER_TARGET = 40;

/** Raw request body (the file itself), capped at 4 MB. */
export const rawFileBody = express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES });

/** Turns the raw parser's "too large" into a 413 instead of the app's generic 500. */
export const fileTooLarge: ErrorRequestHandler = (err, _req, res, next) => {
  if (err?.type === "entity.too.large") return void res.status(413).json({ error: "File is larger than 4 MB" });
  next(err);
};

export const safeFileName = (name: string | null | undefined) => (name ?? "").replace(/[^\w.\- ]/g, "_").slice(0, 120) || "file";

export interface NewVendorFile {
  vendorId: string | null;
  kind: string;
  userId: string;
  rfqId?: string | null;
  quoteId?: string | null;
  workOrderId?: string | null;
}

/** Stores the uploaded body and its row. Sends the error response and returns null when it cannot. */
export async function storeVendorFile(
  deps: { db: any; storage: VendorStorage; now: () => Date },
  req: Request,
  res: Response,
  file: NewVendorFile,
): Promise<any | null> {
  const refuse = (status: number, error: string) => { res.status(status).json({ error }); return null; };
  const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!body.length) return refuse(400, "No file");
  const type = detectFileType(body);
  if (!type) return refuse(415, "Unsupported file type (photos or PDF only)");
  if (!type.image && PHOTO_KINDS.includes(file.kind)) return refuse(415, "Please upload a photo");

  const { userId, ...links } = file;
  const target = links.workOrderId ? { workOrderId: links.workOrderId } : { rfqId: links.rfqId ?? null };
  if ((await deps.db.vendorFile.count({ where: { vendorId: links.vendorId, ...target } })) >= MAX_FILES_PER_TARGET) {
    return refuse(429, "Too many files already");
  }

  const storagePath = `vendor/${links.vendorId ?? "staff"}/${deps.now().getUTCFullYear()}/${crypto.randomUUID()}.${type.ext}`;
  try {
    await deps.storage.put(storagePath, body, type.mime);
  } catch (err) {
    if (err instanceof StorageUnavailableError) return refuse(503, "File upload is temporarily unavailable. Please try again later.");
    throw err;
  }
  try {
    return await deps.db.vendorFile.create({
      data: {
        ...links,
        fileName: safeFileName(asOptionalString(req.query.fileName)),
        mimeType: type.mime,
        sizeBytes: body.length,
        sha256: crypto.createHash("sha256").update(body).digest("hex"),
        storagePath,
        uploadedByUserId: userId,
      },
    });
  } catch (err) {
    await deps.storage.remove([storagePath]);
    throw err;
  }
}

export const fileView = (f: any) => ({ id: f.id, kind: f.kind, fileName: f.fileName, mimeType: f.mimeType, sizeBytes: f.sizeBytes, createdAt: f.createdAt });

/** Streams a stored file the caller has already been allowed to see. */
export async function sendVendorFile(storage: VendorStorage, res: Response, file: { storagePath: string; mimeType: string; fileName: string }) {
  let bytes: Buffer;
  try {
    bytes = await storage.get(file.storagePath);
  } catch (err) {
    if (err instanceof StorageUnavailableError) return void res.status(503).json({ error: "File storage is temporarily unavailable" });
    throw err;
  }
  res.setHeader("Content-Type", file.mimeType);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Disposition", `inline; filename="${safeFileName(file.fileName)}"`);
  res.send(bytes);
}
