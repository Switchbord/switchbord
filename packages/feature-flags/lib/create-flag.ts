import { flag } from "flags/next";

const envKeyFor = (key: string) =>
	`FLAG_${key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase()}`;

export const createFlag = (key: string) =>
	flag({
		key,
		defaultValue: true,
		async decide() {
			const override = process.env[envKeyFor(key)];

			if (override === "false") {
				return false;
			}

			if (override === "true") {
				return true;
			}

			return true;
		},
	});
