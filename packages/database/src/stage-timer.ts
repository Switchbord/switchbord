/**
 * BORD-1093 (MSG-24): lap timer for per-stage timing logs. Stage names are
 * fixed identifiers; never put payload contents in them.
 */
export interface StageTimer {
	/** Attribute the time since the previous lap to `stage` (summed). */
	lap(stage: string): void;
	/** Name of the last completed stage, for failure attribution. */
	readonly lastStage: string | null;
	snapshot(): {
		readonly totalMs: number;
		readonly stages: Readonly<Record<string, number>>;
	};
}

const round = (value: number) => Math.round(value * 10) / 10;

export const createStageTimer = (
	now: () => number = () => performance.now(),
): StageTimer => {
	const startedAt = now();
	let lastLapAt = startedAt;
	let lastStage: string | null = null;
	const stages: Record<string, number> = {};
	return {
		lap(stage) {
			const at = now();
			stages[stage] = (stages[stage] ?? 0) + (at - lastLapAt);
			lastLapAt = at;
			lastStage = stage;
		},
		get lastStage() {
			return lastStage;
		},
		snapshot() {
			return {
				totalMs: round(now() - startedAt),
				stages: Object.fromEntries(
					Object.entries(stages).map(([stage, ms]) => [stage, round(ms)]),
				),
			};
		},
	};
};
