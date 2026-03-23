import type { Json } from "@repo/database/types";

export const toJson = (value: unknown): Json =>
	JSON.parse(JSON.stringify(value)) as Json;
