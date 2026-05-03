"use client";

import {
	Avatar,
	AvatarFallback,
} from "@repo/design-system/components/ui/avatar";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@repo/design-system/components/ui/dropdown-menu";
import { useSidebar } from "@repo/design-system/components/ui/sidebar";
import { initials } from "@repo/design-system/lib/format-time";
import { CheckIcon, ChevronsUpDown, PlusIcon } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useTransition } from "react";
import type { WorkspaceInfo } from "@/lib/workspace-context";

// ─── Role label helper ───

const useWorkspaceRoleLabel = (role: string) => {
	const t = useTranslations();
	switch (role) {
		case "owner":
			return t("sidebar.owner");
		case "admin":
			return t("sidebar.admin");
		case "billing":
			return t("sidebar.billingRole");
		case "user":
			return t("sidebar.user");
		case "member":
			return t("sidebar.member");
		default:
			return role.charAt(0).toUpperCase() + role.slice(1);
	}
};

// ─── Role badge ───

function RoleBadge({ role }: { readonly role: string }) {
	const label = useWorkspaceRoleLabel(role);
	const colors: Record<string, string> = {
		owner:
			"bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300",
		admin: "bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300",
		billing:
			"bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300",
		user: "bg-gray-100 text-gray-800 dark:bg-gray-900/30 dark:text-gray-300",
		member: "bg-gray-100 text-gray-800 dark:bg-gray-900/30 dark:text-gray-300",
	};
	return (
		<span
			className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium leading-none ${colors[role] ?? colors.user}`}
		>
			{label}
		</span>
	);
}

// ─── WorkspaceSwitcher component ───

export function WorkspaceSwitcher({
	currentWorkspace,
	workspaces,
	onSwitch,
}: {
	readonly currentWorkspace: WorkspaceInfo;
	readonly workspaces: readonly WorkspaceInfo[];
	readonly onSwitch?: (workspaceId: string) => void;
}) {
	const { state } = useSidebar();
	const router = useRouter();
	const [isSwitchingWorkspace, startSwitchTransition] = useTransition();
	const t = useTranslations();
	const roleLabel = useWorkspaceRoleLabel(currentWorkspace.role);

	if (state === "collapsed") {
		return null;
	}

	const handleSwitch = (workspaceId: string) => {
		if (workspaceId === currentWorkspace.id || isSwitchingWorkspace) {
			return;
		}

		if (onSwitch) {
			onSwitch(workspaceId);
			return;
		}

		startSwitchTransition(() => {
			void fetch("/api/workspaces/switch", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ workspaceId }),
			})
				.then(async (response) => {
					if (!response.ok) {
						const body = (await response.json().catch(() => null)) as {
							error?: string;
						} | null;
						throw new Error(body?.error ?? "workspace_switch_failed");
					}
					router.push("/inbox");
					router.refresh();
				})
				.catch((error) => {
					console.error(
						"[workspace-switcher] Failed to switch workspace",
						error,
					);
				});
		});
	};

	// Single workspace — just show a link to settings
	if (workspaces.length <= 1) {
		return (
			<Link
				href="/settings/general"
				className="group flex flex-col rounded-md border border-border/60 px-3 py-2 transition-colors hover:bg-sidebar-accent/60"
			>
				<div className="flex items-center gap-2">
					{currentWorkspace.logoUrl ? (
						// biome-ignore lint/performance/noImgElement: intentional <img> usage
						<img
							src={currentWorkspace.logoUrl}
							alt=""
							className="size-6 shrink-0 rounded-md object-cover"
						/>
					) : (
						<Avatar className="size-6 shrink-0">
							<AvatarFallback className="text-[11px]">
								{initials(currentWorkspace.name)}
							</AvatarFallback>
						</Avatar>
					)}
					<span className="truncate text-sm font-medium text-sidebar-foreground">
						{currentWorkspace.name}
					</span>
				</div>
				<span className="mt-0.5 text-[11px] text-sidebar-foreground/60">
					{roleLabel}
				</span>
			</Link>
		);
	}

	// Multiple workspaces — dropdown
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<button
					type="button"
					className="flex w-full items-center justify-between rounded-md border border-border/60 px-3 py-2 text-left transition-colors hover:bg-sidebar-accent/60"
					disabled={isSwitchingWorkspace}
				>
					<span className="min-w-0">
						<div className="flex items-center gap-2">
							{currentWorkspace.logoUrl ? (
								// biome-ignore lint/performance/noImgElement: intentional <img> usage
								<img
									src={currentWorkspace.logoUrl}
									alt=""
									className="size-6 shrink-0 rounded-md object-cover"
								/>
							) : (
								<Avatar className="size-6 shrink-0">
									<AvatarFallback className="text-[11px]">
										{initials(currentWorkspace.name)}
									</AvatarFallback>
								</Avatar>
							)}
							<span className="block truncate text-sm font-medium text-sidebar-foreground">
								{currentWorkspace.name}
							</span>
						</div>
						<span className="block text-[11px] text-sidebar-foreground/60">
							{isSwitchingWorkspace ? t("sidebar.switching") : roleLabel}
						</span>
					</span>
					<ChevronsUpDown className="size-4 text-sidebar-foreground/60" />
				</button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="start" className="w-72">
				<DropdownMenuLabel>{t("sidebar.switchWorkspace")}</DropdownMenuLabel>
				<DropdownMenuGroup>
					{workspaces.map((ws) => {
						const isActive = ws.id === currentWorkspace.id;
						return (
							<DropdownMenuItem
								key={ws.id}
								onSelect={(event) => {
									event.preventDefault();
									handleSwitch(ws.id);
								}}
							>
								<div className="flex min-w-0 flex-1 items-center gap-2">
									{ws.logoUrl ? (
										// biome-ignore lint/performance/noImgElement: intentional <img> usage
										<img
											src={ws.logoUrl}
											alt=""
											className="size-6 shrink-0 rounded-md object-cover"
										/>
									) : (
										<Avatar className="size-6 shrink-0">
											<AvatarFallback className="text-[11px]">
												{initials(ws.name)}
											</AvatarFallback>
										</Avatar>
									)}
									<div className="min-w-0">
										<p className="truncate text-sm font-medium">{ws.name}</p>
										<p className="truncate text-xs text-muted-foreground">
											<RoleBadge role={ws.role} />
										</p>
									</div>
								</div>
								{isActive ? <CheckIcon className="ml-2 size-4" /> : null}
							</DropdownMenuItem>
						);
					})}
				</DropdownMenuGroup>
				<DropdownMenuSeparator />
				<DropdownMenuItem asChild>
					<Link href="/create-workspace">
						<PlusIcon className="mr-2 size-4" />
						{t("sidebar.createWorkspace")}
					</Link>
				</DropdownMenuItem>
				<DropdownMenuItem asChild>
					<Link href={"/settings/workspaces" as Route}>
						{t("sidebar.manageWorkspaces")}
					</Link>
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
