import { describe, expect, it } from "vitest";
import {
	DEFAULT_MEMBER_ROUTE,
	hasWorkspaceFeatureAccess,
	isContactCenterRole,
	requireFeatureRole,
} from "./workspace-role-access";

describe("workspace role feature access", () => {
	it("treats user and member as contact-center workers", () => {
		expect(isContactCenterRole("user")).toBe(true);
		expect(isContactCenterRole("member")).toBe(true);
		expect(isContactCenterRole("admin")).toBe(false);
		expect(DEFAULT_MEMBER_ROUTE).toBe("/inbox");
	});

	it("allows contact-center workers to manage routine contact work", () => {
		for (const role of ["user", "member"] as const) {
			expect(hasWorkspaceFeatureAccess(role, "contactManagement")).toBe(true);
			expect(hasWorkspaceFeatureAccess(role, "contactImport")).toBe(true);
			expect(hasWorkspaceFeatureAccess(role, "contactDeletion")).toBe(false);
			expect(hasWorkspaceFeatureAccess(role, "contactBulkDestructive")).toBe(
				false,
			);
		}
	});

	it("keeps sensitive settings away from contact-center workers", () => {
		for (const role of ["user", "member"] as const) {
			expect(hasWorkspaceFeatureAccess(role, "channelConfig")).toBe(false);
			expect(hasWorkspaceFeatureAccess(role, "templateManagement")).toBe(false);
			expect(hasWorkspaceFeatureAccess(role, "campaignLaunch")).toBe(false);
			expect(hasWorkspaceFeatureAccess(role, "apiKeys")).toBe(false);
			expect(hasWorkspaceFeatureAccess(role, "aiProviderConfig")).toBe(false);
			expect(hasWorkspaceFeatureAccess(role, "customerData")).toBe(false);
			expect(hasWorkspaceFeatureAccess(role, "accessManagement")).toBe(false);
		}
	});

	it("allows admins and owners to manage sensitive workspace features", () => {
		for (const role of ["owner", "admin"] as const) {
			expect(hasWorkspaceFeatureAccess(role, "channelConfig")).toBe(true);
			expect(hasWorkspaceFeatureAccess(role, "templateManagement")).toBe(true);
			expect(hasWorkspaceFeatureAccess(role, "campaignLaunch")).toBe(true);
			expect(hasWorkspaceFeatureAccess(role, "apiKeys")).toBe(true);
			expect(hasWorkspaceFeatureAccess(role, "aiProviderConfig")).toBe(true);
			expect(hasWorkspaceFeatureAccess(role, "customerData")).toBe(true);
		}
	});

	it("allows only owner and billing roles into billing", () => {
		expect(hasWorkspaceFeatureAccess("owner", "billing")).toBe(true);
		expect(hasWorkspaceFeatureAccess("billing", "billing")).toBe(true);
		expect(hasWorkspaceFeatureAccess("admin", "billing")).toBe(false);
		expect(hasWorkspaceFeatureAccess("user", "billing")).toBe(false);
	});

	it("throws forbidden when a role lacks a required feature", () => {
		expect(() => requireFeatureRole("user", "apiKeys")).toThrow("forbidden");
		expect(() => requireFeatureRole("admin", "apiKeys")).not.toThrow();
	});
});
