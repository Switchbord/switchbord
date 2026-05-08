import type { InboxCacheScope, InboxCacheStore } from "./types";

const UUID_LIKE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface CachedOperatorInfo {
	readonly id: string;
	readonly name: string;
	readonly email: string;
	readonly avatar: string | null;
	readonly role: string;
	readonly openConversationCount: number;
	readonly cachedAt: string;
}

export interface UpsertCachedOperatorsInput extends InboxCacheScope {
	readonly store: InboxCacheStore;
	readonly operators: readonly Omit<CachedOperatorInfo, "cachedAt">[];
	readonly now?: string;
}

export interface GetCachedOperatorsInput extends InboxCacheScope {
	readonly store: InboxCacheStore;
}

export interface ClearCachedOperatorsInput extends InboxCacheScope {
	readonly store: InboxCacheStore;
}

export const upsertCachedOperators = async ({
	store,
	workspaceId,
	cacheOwnerId,
	operators,
	now = new Date().toISOString(),
}: UpsertCachedOperatorsInput): Promise<void> => {
	if (operators.length === 0) return;
	await store.upsertOperators(
		operators.map((operator) =>
			operatorRecord({ workspaceId, cacheOwnerId }, operator, now),
		),
	);
};

export const replaceCachedOperators = async ({
	store,
	workspaceId,
	cacheOwnerId,
	operators,
	now = new Date().toISOString(),
}: UpsertCachedOperatorsInput): Promise<void> => {
	await store.replaceOperators(
		{ workspaceId, cacheOwnerId },
		operators.map((operator) =>
			operatorRecord({ workspaceId, cacheOwnerId }, operator, now),
		),
	);
};

export const clearCachedOperators = async ({
	store,
	workspaceId,
	cacheOwnerId,
}: ClearCachedOperatorsInput): Promise<void> => {
	await store.replaceOperators({ workspaceId, cacheOwnerId }, []);
};

export const getCachedOperators = async ({
	store,
	workspaceId,
	cacheOwnerId,
}: GetCachedOperatorsInput): Promise<CachedOperatorInfo[]> => {
	const rows = await store.getOperators({ workspaceId, cacheOwnerId });
	return rows
		.map((row) => ({
			...sanitizeOperatorInfo({
				id: row.operatorId,
				name: row.name,
				email: row.email,
				avatar: row.avatar,
				role: row.role,
				openConversationCount: row.openConversationCount,
			}),
			cachedAt: row.cachedAt,
		}))
		.sort((left, right) => left.name.localeCompare(right.name));
};

export const sanitizeOperatorInfo = (
	operator: Omit<CachedOperatorInfo, "cachedAt">,
): Omit<CachedOperatorInfo, "cachedAt"> => ({
	id: operator.id,
	...sanitizeOperator(operator),
});

const operatorRecord = (
	scope: InboxCacheScope,
	operator: Omit<CachedOperatorInfo, "cachedAt">,
	cachedAt: string,
) => {
	const sanitized = sanitizeOperator(operator);
	return {
		key: operatorCacheKey(scope, operator.id),
		scopeKey: operatorScopeKey(scope),
		workspaceId: scope.workspaceId,
		cacheOwnerId: scope.cacheOwnerId,
		operatorId: operator.id,
		...sanitized,
		cachedAt,
	};
};

const sanitizeOperator = (
	operator: Omit<CachedOperatorInfo, "cachedAt">,
): Omit<CachedOperatorInfo, "id" | "cachedAt"> => {
	const trimmedName = operator.name.trim();
	const trimmedEmail = operator.email.trim();
	const name =
		trimmedName && !UUID_LIKE.test(trimmedName) ? trimmedName : "Operator";
	const email =
		trimmedEmail && !UUID_LIKE.test(trimmedEmail) ? trimmedEmail : "";
	return {
		name,
		email,
		avatar: operator.avatar ?? null,
		role: operator.role || "user",
		openConversationCount: Number.isFinite(operator.openConversationCount)
			? operator.openConversationCount
			: 0,
	};
};

const operatorScopeKey = ({ workspaceId, cacheOwnerId }: InboxCacheScope) =>
	`${workspaceId}\u001f${cacheOwnerId}`;

const operatorCacheKey = (scope: InboxCacheScope, operatorId: string) =>
	`${operatorScopeKey(scope)}\u001foperator\u001f${operatorId}`;
