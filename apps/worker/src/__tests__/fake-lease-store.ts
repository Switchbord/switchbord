import { randomUUID } from "node:crypto";

/**
 * In-memory stand-in for the fenced outbox lease RPCs
 * (supabase/migrations/20261116120001_outbox_fenced_leases.sql). It applies the
 * same rules as the SQL: claims bump attempt_count and mint a token,
 * complete/fail/heartbeat need the matching token while the row is running,
 * rate limits refund the attempt and bump the rate-limit counter.
 */
export type FakeJobStatus =
	| "pending"
	| "running"
	| "completed"
	| "rate_limited"
	| "dead_letter"
	| "cancelled";

export type FakeJob = {
	id: string;
	workspaceId: string;
	jobType: string;
	status: FakeJobStatus;
	priority: number;
	attemptCount: number;
	maxAttempts: number;
	rateLimitCount: number;
	leaseToken: string | null;
	leaseExpiresAt: string | null;
	retryDeadlineAt: string | null;
	retryAt: string | null;
	lastError: string | null;
	payload: unknown;
	createdAt: string;
	scheduledAt: string;
	startedAt: string | null;
	completions: number;
};

type ClaimInput = {
	readonly includeJobTypes?: readonly string[];
	readonly excludeJobTypes?: readonly string[];
	readonly leaseSeconds: number;
};

type FailInput = {
	readonly jobId: string;
	readonly leaseToken: string;
	readonly outcome: "retry" | "rate_limited" | "dead_letter";
	readonly errorMessage: string;
	readonly retryAt?: string;
	readonly retryDeadlineAt?: string;
};

export const createFakeLeaseStore = (
	options: { readonly ignoreSchedule?: boolean } = {},
) => {
	const jobs: FakeJob[] = [];
	const claimLog: Array<{
		readonly at: number;
		readonly jobId: string | null;
	}> = [];
	let heartbeatCalls = 0;
	let fencedWrites = 0;

	const toOutboxJob = (job: FakeJob) => ({
		id: job.id,
		workspaceId: job.workspaceId,
		jobType: job.jobType,
		status: job.status,
		priority: job.priority,
		createdAt: job.createdAt,
		scheduledAt: job.scheduledAt,
		startedAt: job.startedAt ?? undefined,
		attemptCount: job.attemptCount,
		maxAttempts: job.maxAttempts,
		lastError: job.lastError ?? undefined,
		payloadSummary: "No payload",
		payload: job.payload,
	});

	const holds = (jobId: string, leaseToken: string) => {
		const job = jobs.find((candidate) => candidate.id === jobId);
		if (!job || job.status !== "running" || job.leaseToken !== leaseToken) {
			fencedWrites += 1;
			return null;
		}
		return job;
	};

	const lease = (job: FakeJob, leaseSeconds: number) => {
		const now = Date.now();
		job.status = "running";
		job.attemptCount += 1;
		job.startedAt = new Date(now).toISOString();
		job.leaseToken = randomUUID();
		job.leaseExpiresAt = new Date(now + leaseSeconds * 1000).toISOString();
	};

	return {
		jobs,
		claimLog,
		get claimCalls() {
			return claimLog.length;
		},
		get heartbeatCalls() {
			return heartbeatCalls;
		},
		get fencedWrites() {
			return fencedWrites;
		},
		enqueue(overrides: Partial<FakeJob> = {}): FakeJob {
			const nowIso = new Date().toISOString();
			const job: FakeJob = {
				id: randomUUID(),
				workspaceId: "workspace-1",
				jobType: "template.sync",
				status: "pending",
				priority: 100,
				attemptCount: 0,
				maxAttempts: 10,
				rateLimitCount: 0,
				leaseToken: null,
				leaseExpiresAt: null,
				retryDeadlineAt: null,
				retryAt: null,
				lastError: null,
				payload: {},
				createdAt: nowIso,
				scheduledAt: nowIso,
				startedAt: null,
				completions: 0,
				...overrides,
			};
			jobs.push(job);
			return job;
		},
		claim(input: ClaimInput) {
			const now = Date.now();
			const job = jobs.find((candidate) => {
				const eligible =
					candidate.status === "pending" ||
					(candidate.status === "rate_limited" &&
						(options.ignoreSchedule ||
							candidate.retryAt === null ||
							Date.parse(candidate.retryAt) <= now));
				if (!eligible) return false;
				if (input.includeJobTypes && input.includeJobTypes.length > 0) {
					return input.includeJobTypes.includes(candidate.jobType);
				}
				if (input.excludeJobTypes && input.excludeJobTypes.length > 0) {
					return !input.excludeJobTypes.includes(candidate.jobType);
				}
				return true;
			});
			claimLog.push({ at: now, jobId: job?.id ?? null });
			if (!job) return null;
			lease(job, input.leaseSeconds);
			return {
				job: toOutboxJob(job),
				leaseToken: job.leaseToken as string,
				leaseExpiresAt: job.leaseExpiresAt as string,
				rateLimitCount: job.rateLimitCount,
				retryDeadlineAt: job.retryDeadlineAt ?? undefined,
			};
		},
		complete(input: { readonly jobId: string; readonly leaseToken: string }) {
			const job = holds(input.jobId, input.leaseToken);
			if (!job) return null;
			job.status = "completed";
			job.leaseToken = null;
			job.leaseExpiresAt = null;
			job.lastError = null;
			job.completions += 1;
			return toOutboxJob(job);
		},
		fail(input: FailInput) {
			const job = holds(input.jobId, input.leaseToken);
			if (!job) return null;
			job.lastError = input.errorMessage;
			job.leaseToken = null;
			job.leaseExpiresAt = null;
			if (input.outcome === "dead_letter") {
				job.status = "dead_letter";
				return toOutboxJob(job);
			}
			job.retryDeadlineAt ??= input.retryDeadlineAt ?? null;
			if (input.outcome === "rate_limited") {
				job.status = "rate_limited";
				job.retryAt = input.retryAt ?? null;
				job.attemptCount = Math.max(job.attemptCount - 1, 0);
				job.rateLimitCount += 1;
				return toOutboxJob(job);
			}
			job.status = "pending";
			job.scheduledAt = input.retryAt ?? job.scheduledAt;
			return toOutboxJob(job);
		},
		heartbeat(input: {
			readonly jobId: string;
			readonly leaseToken: string;
			readonly leaseSeconds: number;
		}) {
			heartbeatCalls += 1;
			const job = holds(input.jobId, input.leaseToken);
			if (!job) return null;
			job.leaseExpiresAt = new Date(
				Date.now() + input.leaseSeconds * 1000,
			).toISOString();
			return job.leaseExpiresAt;
		},
		/** Lease expired, the sweeper released it and another worker re-claimed it. */
		expireAndReclaim(jobId: string, leaseSeconds = 120): string {
			const job = jobs.find((candidate) => candidate.id === jobId);
			if (!job) throw new Error(`unknown fake job ${jobId}`);
			lease(job, leaseSeconds);
			return job.leaseToken as string;
		},
		byId(jobId: string): FakeJob {
			const job = jobs.find((candidate) => candidate.id === jobId);
			if (!job) throw new Error(`unknown fake job ${jobId}`);
			return job;
		},
		count(status: FakeJobStatus): number {
			return jobs.filter((job) => job.status === status).length;
		},
	};
};

export type FakeLeaseStore = ReturnType<typeof createFakeLeaseStore>;
