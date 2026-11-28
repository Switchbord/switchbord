export type JobPayload = Record<string, unknown>;

export interface Job<T extends JobPayload = JobPayload> {
	id: string;
	payload: T;
	createdAt: number;
	attempts: number;
}

export interface QueueStats {
	pending: number;
	running: number;
	failed: number;
	processed: number;
}

export class JobQueue<T extends JobPayload = JobPayload> {
	private readonly queue: Job<T>[] = [];
	private running = 0;
	private failed = 0;
	private processed = 0;

	enqueue(payload: T): Job<T> {
		const job: Job<T> = {
			// Web Crypto, not `node:crypto`: client components import the
			// `@repo/domain` barrel, and `node:crypto` made Turbopack bundle
			// crypto-browserify (~320 KB) into them. Node 19+ has it (engines >= 20).
			id: globalThis.crypto.randomUUID(),
			payload,
			createdAt: Date.now(),
			attempts: 0,
		};
		this.queue.push(job);
		return job;
	}

	dequeue(): Job<T> | undefined {
		const job = this.queue.shift();
		if (job) {
			this.running += 1;
			job.attempts += 1;
		}
		return job;
	}

	markProcessed(_job: Job<T>): void {
		this.running = Math.max(0, this.running - 1);
		this.processed += 1;
	}

	markFailed(job: Job<T>): void {
		this.running = Math.max(0, this.running - 1);
		this.failed += 1;
		this.queue.push(job);
	}

	stats(): QueueStats {
		return {
			pending: this.queue.length,
			running: this.running,
			failed: this.failed,
			processed: this.processed,
		};
	}
}
