import { describe, expect, it } from "vitest";
import { buildContactContextRows } from "./contact-context-rows";
import type { ContactFieldDefinition } from "./custom-contact-fields";

const definition = ({
	name,
	...overrides
}: Partial<ContactFieldDefinition> & {
	name: string;
}): ContactFieldDefinition => {
	const base: ContactFieldDefinition = {
		id: `field-${name}`,
		workspace_id: "workspace-1",
		name,
		field_type: "text",
		options: {},
		is_required: false,
		sort_order: 0,
		created_at: "2026-07-02T00:00:00.000Z",
	};
	return { ...base, ...overrides };
};

describe("buildContactContextRows", () => {
	it("builds ordered display rows from defined populated custom fields", () => {
		const rows = buildContactContextRows({
			definitions: [
				definition({ name: "Regione", sort_order: 20 }),
				definition({
					name: "N. prenotazioni",
					field_type: "number",
					sort_order: 10,
				}),
				definition({ name: "Compleanno", field_type: "date", sort_order: 30 }),
			],
			customFields: {
				Regione: "Lombardia",
				"N. prenotazioni": 3,
				Compleanno: "1980-04-30",
				Unknown: "do not render",
			},
		});

		expect(rows).toEqual([
			{
				id: "field-N. prenotazioni",
				key: "N. prenotazioni",
				label: "N. prenotazioni",
				value: "3",
				fieldType: "number",
				source: "custom_field",
				sortOrder: 10,
			},
			{
				id: "field-Regione",
				key: "Regione",
				label: "Regione",
				value: "Lombardia",
				fieldType: "text",
				source: "custom_field",
				sortOrder: 20,
			},
			{
				id: "field-Compleanno",
				key: "Compleanno",
				label: "Compleanno",
				value: "1980-04-30",
				fieldType: "date",
				source: "custom_field",
				sortOrder: 30,
			},
		]);
	});

	it("drops empty, unknown, invalid and non-displayable values", () => {
		const rows = buildContactContextRows({
			definitions: [
				definition({ name: "Empty" }),
				definition({ name: "Bad date", field_type: "date" }),
				definition({ name: "Bad number", field_type: "number" }),
				definition({ name: "Safe" }),
			],
			customFields: {
				Empty: "   ",
				"Bad date": "30/04/1980",
				"Bad number": "not-a-number",
				Safe: "  val\tue  ",
				RawOnly: "not defined",
			},
		});

		expect(rows).toHaveLength(1);
		expect(rows[0]?.label).toBe("Safe");
		expect(rows[0]?.value).toBe("val ue");
	});

	it("clamps labels and values and caps the row count", () => {
		const definitions = Array.from({ length: 45 }, (_, index) =>
			definition({ name: `Field ${index}`, sort_order: index }),
		);
		const customFields = Object.fromEntries(
			definitions.map((field) => [field.name, "x".repeat(300)]),
		);
		const rows = buildContactContextRows({ definitions, customFields });

		expect(rows).toHaveLength(40);
		expect(rows[0]?.value).toHaveLength(240);
	});
});
