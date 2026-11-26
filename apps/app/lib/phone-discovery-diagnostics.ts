// Shared at the Graph → route and route → picker boundaries. No coercion or
// pass-through: unexpected fields (including messages and URLs) are discarded.
const integer = (value: unknown, min: number, max: number) =>
	typeof value === "number" &&
	Number.isInteger(value) &&
	value >= min &&
	value <= max
		? value
		: undefined;

export const phoneDiscoveryDiagnostics = (value: unknown) => {
	const fields =
		value && typeof value === "object" && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: {};
	return {
		httpStatus: integer(fields.httpStatus, 100, 599),
		metaCode: integer(fields.metaCode, 1, 9_999_999),
		metaSubcode: integer(fields.metaSubcode, 1, 9_999_999),
	};
};
