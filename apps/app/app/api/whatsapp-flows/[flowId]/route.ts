import {
	getWhatsappFlowById,
	type UpsertWhatsappFlowInput,
	upsertWhatsappFlow,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { requireSettingsAccess } from "@/lib/settings-auth";

type Params = {
	readonly params: Promise<{ readonly flowId: string }>;
};

type PatchFlowPayload = {
	readonly name?: unknown;
	readonly slug?: unknown;
	readonly categories?: unknown;
	readonly flowJson?: unknown;
	readonly flowJsonVersion?: unknown;
	readonly dataApiVersion?: unknown;
	readonly channelId?: unknown;
	readonly metaFlowId?: unknown;
	readonly metaStatus?: unknown;
	readonly localStatus?: unknown;
	readonly previewUrl?: unknown;
	readonly endpointUri?: unknown;
};

const authError = (error: unknown) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	return null;
};

const parseJsonBody = async <T>(request: Request): Promise<T | null> => {
	try {
		return (await request.json()) as T;
	} catch {
		return null;
	}
};

const normalizeSlug = (value: string) =>
	value
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9_]+/g, "_")
		.replace(/^_+|_+$/g, "")
		.slice(0, 128);

const optionalString = (
	value: unknown,
	fallback: string | null,
): string | null => {
	if (value === undefined) return fallback;
	if (value === null) return null;
	return typeof value === "string" ? value : fallback;
};

export const GET = async (_request: Request, { params }: Params) => {
	try {
		const session = await requireSettingsAccess();
		const { flowId } = await params;
		const flow = await getWhatsappFlowById(session.workspaceId, flowId);
		if (!flow) {
			return NextResponse.json({ error: "not_found" }, { status: 404 });
		}
		return NextResponse.json({ flow });
	} catch (error) {
		const handled = authError(error);
		if (handled) return handled;
		captureException(error);
		return NextResponse.json({ error: "internal_error" }, { status: 500 });
	}
};

export const PATCH = async (request: Request, { params }: Params) => {
	try {
		const session = await requireSettingsAccess();
		const { flowId } = await params;
		const body = await parseJsonBody<PatchFlowPayload>(request);
		if (!body) {
			return NextResponse.json({ error: "invalid_json" }, { status: 400 });
		}
		const existing = await getWhatsappFlowById(session.workspaceId, flowId);
		if (!existing) {
			return NextResponse.json({ error: "not_found" }, { status: 404 });
		}
		if (existing.localStatus !== "draft" && body.flowJson !== undefined) {
			return NextResponse.json(
				{
					error: "conflict",
					message:
						"Only draft flows can be edited in-place. Clone published flows before changing Flow JSON.",
				},
				{ status: 409 },
			);
		}
		const slug =
			typeof body.slug === "string" && body.slug.trim()
				? normalizeSlug(body.slug)
				: existing.slug;
		if (!/^[a-z][a-z0-9_]{0,127}$/.test(slug)) {
			return NextResponse.json(
				{
					error: "invalid_payload",
					message:
						"slug must start with a letter and contain only lowercase letters, digits, or underscores",
				},
				{ status: 400 },
			);
		}
		const categories = Array.isArray(body.categories)
			? body.categories.filter(
					(entry): entry is string => typeof entry === "string",
				)
			: [...existing.categories];
		const input: UpsertWhatsappFlowInput = {
			workspaceId: session.workspaceId,
			flowId,
			name:
				typeof body.name === "string" && body.name.trim()
					? body.name.trim()
					: existing.name,
			slug,
			categories: categories.length > 0 ? categories : ["OTHER"],
			flowJson: body.flowJson === undefined ? existing.flowJson : body.flowJson,
			flowJsonVersion:
				typeof body.flowJsonVersion === "string"
					? body.flowJsonVersion
					: existing.flowJsonVersion,
			dataApiVersion: optionalString(
				body.dataApiVersion,
				existing.dataApiVersion,
			),
			channelId: optionalString(body.channelId, existing.channelId),
			metaFlowId: optionalString(body.metaFlowId, existing.metaFlowId),
			metaStatus: optionalString(body.metaStatus, existing.metaStatus),
			localStatus: optionalString(body.localStatus, existing.localStatus),
			previewUrl: optionalString(body.previewUrl, existing.previewUrl),
			endpointUri: optionalString(body.endpointUri, existing.endpointUri),
			createdBy: existing.createdBy,
		};
		const flow = await upsertWhatsappFlow(input);
		return NextResponse.json({ flow });
	} catch (error) {
		const handled = authError(error);
		if (handled) return handled;
		const message = error instanceof Error ? error.message : "internal_error";
		return NextResponse.json(
			{ error: "update_failed", message },
			{ status: 400 },
		);
	}
};
