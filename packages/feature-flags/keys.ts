export interface FeatureFlagKeys extends Record<string, unknown> {
	readonly FLAGS_SECRET?: string;
}

export const keys = (): FeatureFlagKeys => ({
	FLAGS_SECRET: process.env.FLAGS_SECRET,
});
