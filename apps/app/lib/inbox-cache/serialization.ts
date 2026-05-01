import type { JsonValue, SerializableRecord } from "./types";

export const toSerializableRecord = (value: unknown): SerializableRecord => {
	const serialized = toJsonValue(value);
	if (
		serialized &&
		typeof serialized === "object" &&
		!Array.isArray(serialized)
	) {
		return serialized as SerializableRecord;
	}
	return {};
};

export const toJsonValue = (value: unknown): JsonValue | undefined => {
	if (value === null || typeof value === "boolean") {
		return value;
	}
	if (typeof value === "string") {
		return isInlineDataUrl(value) ? undefined : value;
	}
	if (typeof value === "number") {
		return Number.isFinite(value) ? value : undefined;
	}
	if (
		value === undefined ||
		typeof value === "function" ||
		typeof value === "symbol"
	) {
		return undefined;
	}
	if (isBinaryLike(value)) {
		return undefined;
	}
	if (Array.isArray(value)) {
		return value
			.map((item) => toJsonValue(item))
			.filter((item): item is JsonValue => item !== undefined);
	}
	if (typeof value === "object") {
		const record: Record<string, JsonValue> = {};
		for (const [key, item] of Object.entries(value)) {
			const jsonValue = toJsonValue(item);
			if (jsonValue !== undefined) {
				record[key] = jsonValue;
			}
		}
		return record;
	}
	return undefined;
};

export const isInlineDataUrl = (value: string) =>
	/^\s*(?:data|blob):/i.test(value);

const isBinaryLike = (value: unknown) => {
	if (typeof Blob !== "undefined" && value instanceof Blob) {
		return true;
	}
	if (typeof File !== "undefined" && value instanceof File) {
		return true;
	}
	if (typeof ArrayBuffer !== "undefined") {
		if (value instanceof ArrayBuffer) {
			return true;
		}
		if (ArrayBuffer.isView(value)) {
			return true;
		}
	}
	if (
		typeof ReadableStream !== "undefined" &&
		value instanceof ReadableStream
	) {
		return true;
	}
	return false;
};
