import { cleanup, render, screen } from "@testing-library/react";
import { useTimeZone } from "next-intl";
import { afterEach, describe, expect, it } from "vitest";
import { timeZone } from "@/i18n/routing";
import { I18nProvider } from "./i18n-provider";

const ShowTimeZone = () => <span>{useTimeZone() ?? "none"}</span>;

describe("I18nProvider", () => {
	afterEach(cleanup);

	it("gives client components the app time zone, so next-intl has no environment fallback", () => {
		render(
			<I18nProvider locale="en" messages={{}}>
				<ShowTimeZone />
			</I18nProvider>,
		);
		expect(timeZone).toBe("UTC");
		expect(screen.getByText("UTC")).toBeDefined();
	});
});
