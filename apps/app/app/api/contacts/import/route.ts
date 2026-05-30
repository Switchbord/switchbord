import { randomUUID } from "node:crypto";
import {
	CONTACT_IMPORTS_DEFAULT_BUCKET,
	CONTACT_IMPORTS_FALLBACK_BUCKET,
	createAdminClient,
	queueOutboxJob,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { uploadFile } from "@repo/storage";
import { NextResponse } from "next/server";
import { requireContactImportAccess } from "@/lib/settings-auth";

// Next.js App Router runtime hint — multipart file upload needs the Node runtime.
export const runtime = "nodejs";

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB
const ALLOWED_MIME = new Set([
	"text/csv",
	"application/csv",
	"application/vnd.ms-excel",
	"text/plain", // browsers sometimes send text/plain for .csv
]);

const errorResponse = (error: unknown) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	captureException(error);
	return NextResponse.json(
		{
			error: "contact_import_failed",
			detail: error instanceof Error ? error.message : "unknown",
		},
		{ status: 500 },
	);
};

const sanitiseFilename = (raw: string): string => {
	const base = raw.split(/[\\/]/).pop() ?? "import.csv";
	const cleaned = base.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(-200);
	return cleaned.length > 0 ? cleaned : "import.csv";
};

/**
 * POST /api/contacts/import
 * Accept a CSV upload, persist the raw file to object storage, record a
 * `contact_import_jobs` row, and queue a `contacts.import.process` outbox job.
 *
 * Returns `{ importId, status }` so the client can poll GET /api/contacts/import/:id
 * for progress.
 */
export const POST = async (request: Request) => {
	try {
		const { workspaceId, userId } = await requireContactImportAccess();

		const form = await request.formData();
		const file = form.get("file");
		if (!file || typeof file === "string") {
			return NextResponse.json(
				{ error: "validation_error", detail: "file field required" },
				{ status: 400 },
			);
		}

		const size = file.size;
		if (size === 0) {
			return NextResponse.json(
				{ error: "validation_error", detail: "file is empty" },
				{ status: 400 },
			);
		}
		if (size > MAX_FILE_SIZE) {
			return NextResponse.json(
				{ error: "file_too_large", detail: `max ${MAX_FILE_SIZE} bytes` },
				{ status: 413 },
			);
		}

		const mime = (file.type || "").toLowerCase();
		const nameLower = (file.name || "").toLowerCase();
		if (!ALLOWED_MIME.has(mime) && !nameLower.endsWith(".csv")) {
			return NextResponse.json(
				{
					error: "unsupported_media_type",
					detail: `expected CSV, got ${mime || "unknown"}`,
				},
				{ status: 415 },
			);
		}

		const buffer = Buffer.from(await file.arrayBuffer());
		const importId = randomUUID();
		const safeFilename = sanitiseFilename(file.name || "import.csv");
		const key = `${workspaceId}/${importId}/${safeFilename}`;

		// Upload — try primary bucket, fall back to workspace-attachments when the
		// deployment hasn't provisioned contact-imports yet.
		let bucket = CONTACT_IMPORTS_DEFAULT_BUCKET;
		try {
			await uploadFile(bucket, key, buffer, "text/csv", {
				metadata: { workspaceId, importId, originalFilename: safeFilename },
			});
		} catch (err) {
			const reason = err instanceof Error ? err.message : String(err);
			// MinIO/S3 can surface bucket-not-found in several ways:
			//   "NoSuchBucket" (AWS XML error code)
			//   "The specified bucket does not exist" (MinIO HTTP message)
			//   "bucket X does not exist" (some SDKs)
			//   "Not Found" (HTTP 404 on some S3-compatible hosts)
			const isBucketMissing =
				/NoSuchBucket|specified bucket does not exist|bucket .* does not exist|not found/i.test(
					reason,
				) ||
				(err instanceof Error &&
					"Code" in err &&
					(err as unknown as { Code: string }).Code === "NoSuchBucket");
			if (isBucketMissing) {
				bucket = CONTACT_IMPORTS_FALLBACK_BUCKET;
				await uploadFile(bucket, key, buffer, "text/csv", {
					metadata: { workspaceId, importId, originalFilename: safeFilename },
				});
			} else {
				throw err;
			}
		}

		// Insert the import-jobs row using the admin client (generated types don't
		// know about contact_import_jobs yet — see packages/database/src/adapters/contact-imports.ts).
		const admin = createAdminClient();
		// biome-ignore lint/suspicious/noExplicitAny: contact_import_jobs pending generated-types refresh
		const insertResult = await (admin as any)
			.from("contact_import_jobs")
			.insert({
				id: importId,
				workspace_id: workspaceId,
				created_by: userId,
				file_bucket: bucket,
				file_key: key,
				original_filename: safeFilename,
				status: "pending",
			})
			.select("id")
			.single();

		if (insertResult.error) {
			captureException(insertResult.error);
			return NextResponse.json(
				{
					error: "contact_import_failed",
					detail: `could not record import: ${insertResult.error.message}`,
				},
				{ status: 500 },
			);
		}

		await queueOutboxJob({
			workspaceId,
			jobType: "contacts.import.process",
			dedupeKey: `contacts.import:${importId}`,
			priority: 20,
			payload: { importId },
		});

		return NextResponse.json({ importId, status: "queued" }, { status: 202 });
	} catch (error) {
		return errorResponse(error);
	}
};
