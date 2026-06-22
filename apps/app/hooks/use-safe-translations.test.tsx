import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it } from "vitest";
import en from "../messages/en.json";
import { useSafeTranslations } from "./use-safe-translations";

const Probe = () => {
	const { t, intlReady } = useSafeTranslations("sidebar");
	return (
		<div>
			<span data-testid="label">{t("inbox")}</span>
			<span data-testid="ready">{String(intlReady)}</span>
		</div>
	);
};

afterEach(cleanup);

describe("useSafeTranslations (BORD-462)", () => {
	it("renders humanized fallback without a provider instead of throwing", () => {
		expect(() => render(<Probe />)).not.toThrow();
		expect(screen.getByTestId("label").textContent).toBe("inbox");
		expect(screen.getByTestId("ready").textContent).toBe("false");
	});

	it("humanizes camelCase last segments in fallback mode", () => {
		const Camel = () => {
			const { t } = useSafeTranslations();
			return <span data-testid="camel">{t("sidebar.mobileNavigation")}</span>;
		};
		render(<Camel />);
		expect(screen.getByTestId("camel").textContent).toBe("mobile navigation");
	});

	it("returns real translations when NextIntlClientProvider is present", () => {
		render(
			<NextIntlClientProvider locale="en" messages={en}>
				<Probe />
			</NextIntlClientProvider>,
		);
		expect(screen.getByTestId("label").textContent).toBe(en.sidebar.inbox);
		expect(screen.getByTestId("ready").textContent).toBe("true");
	});
});
