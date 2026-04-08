import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { parse } from "yaml";

const LINEAR_API_URL = "https://api.linear.app/graphql";
const PROJECT_DOCUMENT_TITLE = "Overview";

const args = new Set(process.argv.slice(2));
const apply = args.has("--apply");
const seedProjectUpdates = args.has("--seed-project-updates");
const cwd = process.cwd();

const readEnvFile = (filepath) => {
	const fullPath = path.join(cwd, filepath);
	if (!fs.existsSync(fullPath)) {
		return {};
	}

	return Object.fromEntries(
		fs
			.readFileSync(fullPath, "utf8")
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter((line) => line && !line.startsWith("#") && line.includes("="))
			.map((line) => {
				const index = line.indexOf("=");
				return [line.slice(0, index), line.slice(index + 1)];
			}),
	);
};

const env = {
	...readEnvFile(".env.local"),
	...process.env,
};

if (!env.LINEAR_KEY) {
	throw new Error("LINEAR_KEY was not found in .env.local or the environment.");
}

const backlog = parse(
	fs.readFileSync(path.join(cwd, "planning/linear/BACKLOG.yaml"), "utf8"),
);

const graphql = async (query, variables = {}) => {
	const response = await fetch(LINEAR_API_URL, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: env.LINEAR_KEY,
		},
		body: JSON.stringify({ query, variables }),
	});
	const payload = await response.json();

	if (!response.ok || payload.errors?.length) {
		throw new Error(
			`Linear API error: ${JSON.stringify(payload.errors ?? payload, null, 2)}`,
		);
	}

	return payload.data;
};

const titleCase = (value) =>
	value
		.split(/[-_\s]+/)
		.filter(Boolean)
		.map((part) => part[0].toUpperCase() + part.slice(1))
		.join(" ");

const slugify = (value) =>
	value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");

const buildLabelPlan = (labels) => [
	...labels.type.map((name) => ({
		key: `type:${name}`,
		name: titleCase(name),
		description: "Type label imported from planning/linear/BACKLOG.yaml.",
	})),
	...labels.track.map((name) => ({
		key: `track:${name}`,
		name: `track:${name}`,
		description: "Track label imported from planning/linear/BACKLOG.yaml.",
	})),
	...labels.surface.map((name) => ({
		key: `surface:${name}`,
		name: `surface:${name}`,
		description: "Surface label imported from planning/linear/BACKLOG.yaml.",
	})),
	...labels.risk.map((name) => ({
		key: `risk:${name}`,
		name: `risk:${name}`,
		description: "Risk label imported from planning/linear/BACKLOG.yaml.",
	})),
];

const inferTypeLabel = ({ initiativeName, issueTitle }) => {
	if (/^evaluate\b/i.test(issueTitle)) {
		return "Spike";
	}

	if (initiativeName === "Operations, security, and OSS readiness") {
		return "Hardening";
	}

	if (initiativeName === "Compatibility and migration") {
		return "Migration";
	}

	if (/\bdocs?\b|runbook|release notes/i.test(issueTitle)) {
		return "Docs";
	}

	return "Feature";
};

const inferSurfaceLabels = (issueTitle) => {
	const labels = [];
	const lower = issueTitle.toLowerCase();

	if (/\bapi\b|compatibility|endpoint|webhook/.test(lower)) {
		labels.push("surface:api");
	}
	if (/\bworker\b|dispatch|queue/.test(lower)) {
		labels.push("surface:worker");
	}
	if (/control-plane/.test(lower)) {
		labels.push("surface:control-plane");
	}
	if (/supabase|schema|database|migration/.test(lower)) {
		labels.push("surface:supabase");
	}
	if (/inbox|contact|view|side-panel|operator/.test(lower)) {
		labels.push("surface:app");
	}
	if (/design-system|component|storybook/.test(lower)) {
		labels.push("surface:design-system");
	}
	if (/\bdocs?\b|runbook|readme/.test(lower)) {
		labels.push("surface:docs");
	}

	return labels;
};

const inferTrackLabel = (initiativeName) => {
	if (/control plane/i.test(initiativeName)) {
		return "track:control-plane";
	}
	if (/inbox/i.test(initiativeName)) {
		return "track:inbox";
	}
	if (/compatibility|migration/i.test(initiativeName)) {
		return "track:compatibility";
	}
	if (/customization|audience/i.test(initiativeName)) {
		return "track:customization";
	}
	if (/journeys|builder|automation/i.test(initiativeName)) {
		return "track:builder";
	}
	if (/operations|security|oss/i.test(initiativeName)) {
		return "track:ops";
	}
	return "track:ops";
};

const renderProjectContent = ({ initiative, project }) =>
	[
		`# ${project.name}`,
		"",
		"## Outcome",
		"",
		project.outcome,
		"",
		"## Initiative",
		"",
		initiative.name,
		"",
		"## Goal",
		"",
		initiative.goal,
		"",
		...(project.milestones?.length
			? [
					"## Milestones",
					"",
					...project.milestones.map((entry) => `- ${entry}`),
					"",
				]
			: []),
		"## Seed issues",
		"",
		...(project.issues ?? []).map((entry) => `- ${entry}`),
		"",
		"## Source",
		"",
		"- `planning/linear/BACKLOG.yaml`",
		"- `planning/linear/PROJECT_BRIEF.md`",
		"- `docs/internal-whatsapp-platform-prd.md`",
	].join("\n");

const renderProjectDocument = ({ initiative, project }) =>
	[
		"# Overview",
		"",
		`This document is the Linear execution brief for **${project.name}**.`,
		"Detailed architecture, API contracts, and migration mechanics stay in the repository.",
		"",
		"## Outcome",
		"",
		project.outcome,
		"",
		"## Initiative context",
		"",
		`- Initiative: ${initiative.name}`,
		`- Goal: ${initiative.goal}`,
		"",
		...(project.milestones?.length
			? [
					"## Milestones",
					"",
					...project.milestones.map((entry) => `- ${entry}`),
					"",
				]
			: []),
		...(project.issues?.length
			? [
					"## Initial issue slices",
					"",
					...project.issues.map((entry) => `- ${entry}`),
					"",
				]
			: []),
		"## Working rules",
		"",
		"- Keep execution slices small enough to map cleanly to reviewable PRs.",
		"- Keep docs, tests, and rollout notes in sync with contract changes.",
		"- Update `planning/linear/*` when strategy changes so Linear and the repo do not drift.",
		"",
		"## Source material",
		"",
		"- `planning/linear/BACKLOG.yaml`",
		"- `planning/linear/PROJECT_BRIEF.md`",
		"- `planning/linear/ISSUE_TEMPLATES.md`",
		"- `docs/internal-whatsapp-platform-prd.md`",
	].join("\n");

const renderProjectUpdate = ({ initiative, project }) =>
	[
		"## Status",
		"",
		"On track.",
		"",
		"## What changed",
		"",
		`- The initial Linear project structure for **${project.name}** was synced from the repository planning pack.`,
		"- Milestones and seed issues exist in Linear and are ready for refinement.",
		"",
		"## What is next",
		"",
		...((project.issues ?? []).slice(0, 3).map((entry) => `- ${entry}`) || [
			"- Refine the next smallest implementation slice.",
		]),
		"",
		"## Risks and blockers",
		"",
		`- Main risk area: keeping ${initiative.name.toLowerCase()} aligned with the repository source docs.`,
		"",
		"## Links",
		"",
		"- `planning/linear/BACKLOG.yaml`",
		"- `planning/linear/PROJECT_BRIEF.md`",
		"- `planning/linear/ISSUE_TEMPLATES.md`",
	].join("\n");

const renderIssueDescription = ({
	initiative,
	project,
	issueTitle,
	typeLabel,
	trackLabel,
}) =>
	[
		"## Summary",
		"",
		issueTitle,
		"",
		"## Why",
		"",
		`- This issue advances **${project.name}** under **${initiative.name}**.`,
		`- Project outcome: ${project.outcome}`,
		`- Initiative goal: ${initiative.goal}`,
		"",
		"## Scope",
		"",
		"- Implement the smallest complete slice that materially advances the outcome.",
		"- Keep docs, tests, and rollout notes in sync with any contract changes.",
		"",
		"## Labels",
		"",
		`- ${typeLabel}`,
		`- ${trackLabel}`,
		"",
		"## Source",
		"",
		"- `planning/linear/BACKLOG.yaml`",
		"- `planning/linear/ISSUE_TEMPLATES.md`",
		"- `planning/linear/PROJECT_BRIEF.md`",
	].join("\n");

const fetchViewerAndTeams = async () =>
	graphql(`
		query ViewerAndTeams {
			viewer { id name email }
			teams {
				nodes {
					id
					key
					name
					states { nodes { id name type } }
				}
			}
		}
	`);

const fetchLabels = async () =>
	graphql(`
		query Labels {
			issueLabels(first: 100) { nodes { id name } }
		}
	`);

const fetchInitiatives = async () =>
	graphql(`
		query Initiatives {
			initiatives(first: 50) {
				nodes {
					id
					name
					projects(first: 50) { nodes { id name } }
				}
			}
		}
	`);

const fetchProjects = async () =>
	graphql(`
		query Projects {
			projects(first: 50) {
				nodes {
					id
					name
					documents(first: 10) { nodes { id title } }
					projectUpdates(first: 5) { nodes { id health } }
					projectMilestones(first: 20) { nodes { id name } }
				}
			}
		}
	`);

const fetchTeamIssues = async (teamId) =>
	graphql(
		`
			query TeamIssues($teamId: String!) {
				team(id: $teamId) {
					id
					issues(first: 250) {
						nodes {
							id
							title
							project { id name }
						}
					}
				}
			}
		`,
		{ teamId },
	);

const mutate = async ({ label, query, variables, dryRunMessage }) => {
	if (!apply) {
		console.log(`[dry-run] ${dryRunMessage}`);
		return null;
	}

	const data = await graphql(query, variables);
	console.log(`[apply] ${label}`);
	return data;
};

const main = async () => {
	const viewerAndTeams = await fetchViewerAndTeams();
	const preferredTeamKey =
		typeof backlog?.workspace?.team === "string" &&
		backlog.workspace.team.length > 0
			? backlog.workspace.team
			: "BORD";
	const team =
		viewerAndTeams.teams.nodes.find(
			(entry) => entry.key === preferredTeamKey,
		) ?? viewerAndTeams.teams.nodes[0];

	if (!team) {
		throw new Error("No Linear team was found for the authenticated user.");
	}

	const backlogState =
		team.states.nodes.find((state) => state.type === "backlog") ??
		team.states.nodes.find((state) => state.name === "Backlog");

	if (!backlogState) {
		throw new Error("No backlog state exists on the selected Linear team.");
	}

	console.log(
		`${apply ? "Applying" : "Previewing"} Linear sync for ${team.name} (${team.key})`,
	);
	console.log(
		`Viewer: ${viewerAndTeams.viewer.name} <${viewerAndTeams.viewer.email}>`,
	);
	console.log(`Backlog state: ${backlogState.name}`);
	console.log(
		`Project updates: ${seedProjectUpdates ? "seed one initial update when missing" : "leave manual unless --seed-project-updates is passed"}`,
	);

	const [labelsData, initiativesData, projectsData, teamIssuesData] =
		await Promise.all([
			fetchLabels(),
			fetchInitiatives(),
			fetchProjects(),
			fetchTeamIssues(team.id),
		]);

	const existingLabels = new Map(
		labelsData.issueLabels.nodes.map((entry) => [
			entry.name.toLowerCase(),
			entry,
		]),
	);
	const existingInitiatives = new Map(
		initiativesData.initiatives.nodes.map((entry) => [entry.name, entry]),
	);
	const existingProjects = new Map(
		projectsData.projects.nodes.map((entry) => [entry.name, entry]),
	);
	const existingIssues = new Map(
		teamIssuesData.team.issues.nodes.map((entry) => [
			`${entry.project?.name ?? "none"}::${entry.title}`,
			entry,
		]),
	);
	const labelIds = new Map();

	for (const label of buildLabelPlan(backlog.labels)) {
		const existing = existingLabels.get(label.name.toLowerCase());

		if (existing) {
			labelIds.set(label.key, existing.id);
			console.log(`[exists] label ${label.name}`);
			continue;
		}

		const created = await mutate({
			label: `label ${label.name}`,
			dryRunMessage: `create label ${label.name}`,
			query: `
				mutation IssueLabelCreate($input: IssueLabelCreateInput!) {
					issueLabelCreate(input: $input) {
						success
						issueLabel { id name }
					}
				}
			`,
			variables: {
				input: {
					name: label.name,
					description: label.description,
					teamId: team.id,
				},
			},
		});

		if (created?.issueLabelCreate?.issueLabel) {
			labelIds.set(label.key, created.issueLabelCreate.issueLabel.id);
		}
	}

	for (const label of labelsData.issueLabels.nodes) {
		labelIds.set(label.name, label.id);
		labelIds.set(`type:${label.name.toLowerCase()}`, label.id);
	}

	for (const initiative of backlog.initiatives) {
		let initiativeRecord = existingInitiatives.get(initiative.name);

		if (!initiativeRecord) {
			const created = await mutate({
				label: `initiative ${initiative.name}`,
				dryRunMessage: `create initiative ${initiative.name}`,
				query: `
					mutation InitiativeCreate($input: InitiativeCreateInput!) {
						initiativeCreate(input: $input) {
							success
							initiative {
								id
								name
								projects { nodes { id name } }
							}
						}
					}
				`,
				variables: {
					input: {
						name: initiative.name,
						description: initiative.goal,
						content: [
							`# ${initiative.name}`,
							"",
							"## Goal",
							"",
							initiative.goal,
							"",
							"## Source",
							"",
							"- `planning/linear/BACKLOG.yaml`",
							"- `planning/linear/PROJECT_BRIEF.md`",
							"- `docs/internal-whatsapp-platform-prd.md`",
						].join("\n"),
					},
				},
			});

			initiativeRecord = created?.initiativeCreate?.initiative ?? {
				id: `dry-run:${slugify(initiative.name)}`,
				name: initiative.name,
				projects: { nodes: [] },
			};
			existingInitiatives.set(initiative.name, initiativeRecord);
		} else {
			console.log(`[exists] initiative ${initiative.name}`);
		}

		for (const project of initiative.projects) {
			let projectRecord = existingProjects.get(project.name);

			if (!projectRecord) {
				const created = await mutate({
					label: `project ${project.name}`,
					dryRunMessage: `create project ${project.name}`,
					query: `
						mutation ProjectCreate($input: ProjectCreateInput!) {
							projectCreate(input: $input) {
								success
								project {
									id
									name
									projectMilestones { nodes { id name } }
								}
							}
						}
					`,
					variables: {
						input: {
							name: project.name,
							description: project.outcome,
							content: renderProjectContent({ initiative, project }),
							teamIds: [team.id],
						},
					},
				});

				projectRecord = created?.projectCreate?.project ?? {
					id: `dry-run:${slugify(project.name)}`,
					name: project.name,
					documents: { nodes: [] },
					projectUpdates: { nodes: [] },
					projectMilestones: { nodes: [] },
				};
				existingProjects.set(project.name, projectRecord);
			} else {
				console.log(`[exists] project ${project.name}`);
			}

			const linkedProjectNames = new Set(
				(initiativeRecord.projects?.nodes ?? []).map((entry) => entry.name),
			);

			if (!linkedProjectNames.has(project.name)) {
				await mutate({
					label: `initiative relation ${initiative.name} -> ${project.name}`,
					dryRunMessage: `link project ${project.name} to initiative ${initiative.name}`,
					query: `
						mutation InitiativeToProjectCreate($input: InitiativeToProjectCreateInput!) {
							initiativeToProjectCreate(input: $input) {
								success
							}
						}
					`,
					variables: {
						input: {
							initiativeId: initiativeRecord.id,
							projectId: projectRecord.id,
						},
					},
				});
			} else {
				console.log(
					`[exists] initiative relation ${initiative.name} -> ${project.name}`,
				);
			}

			const existingMilestones = new Set(
				(projectRecord.projectMilestones?.nodes ?? []).map(
					(entry) => entry.name,
				),
			);

			for (const milestone of project.milestones ?? []) {
				if (existingMilestones.has(milestone)) {
					console.log(`[exists] milestone ${project.name} / ${milestone}`);
					continue;
				}

				await mutate({
					label: `milestone ${project.name} / ${milestone}`,
					dryRunMessage: `create milestone ${project.name} / ${milestone}`,
					query: `
						mutation ProjectMilestoneCreate($input: ProjectMilestoneCreateInput!) {
							projectMilestoneCreate(input: $input) {
								success
								projectMilestone { id name }
							}
						}
					`,
					variables: {
						input: {
							name: milestone,
							projectId: projectRecord.id,
						},
					},
				});
			}

			const existingDocuments = new Set(
				(projectRecord.documents?.nodes ?? []).map((entry) =>
					entry.title.trim().toLowerCase(),
				),
			);

			if (!existingDocuments.has(PROJECT_DOCUMENT_TITLE.toLowerCase())) {
				const created = await mutate({
					label: `document ${project.name} / ${PROJECT_DOCUMENT_TITLE}`,
					dryRunMessage: `create document ${project.name} / ${PROJECT_DOCUMENT_TITLE}`,
					query: `
						mutation DocumentCreate($input: DocumentCreateInput!) {
							documentCreate(input: $input) {
								success
								document { id title }
							}
						}
					`,
					variables: {
						input: {
							title: PROJECT_DOCUMENT_TITLE,
							projectId: projectRecord.id,
							content: renderProjectDocument({ initiative, project }),
						},
					},
				});

				if (created?.documentCreate?.document) {
					projectRecord.documents = {
						nodes: [
							...(projectRecord.documents?.nodes ?? []),
							created.documentCreate.document,
						],
					};
				}
			} else {
				console.log(
					`[exists] document ${project.name} / ${PROJECT_DOCUMENT_TITLE}`,
				);
			}

			if (seedProjectUpdates) {
				const existingUpdates = projectRecord.projectUpdates?.nodes ?? [];

				if (existingUpdates.length === 0) {
					const created = await mutate({
						label: `project update ${project.name}`,
						dryRunMessage: `create project update ${project.name}`,
						query: `
							mutation ProjectUpdateCreate($input: ProjectUpdateCreateInput!) {
								projectUpdateCreate(input: $input) {
									success
									projectUpdate { id health }
								}
							}
						`,
						variables: {
							input: {
								projectId: projectRecord.id,
								health: "onTrack",
								body: renderProjectUpdate({ initiative, project }),
							},
						},
					});

					if (created?.projectUpdateCreate?.projectUpdate) {
						projectRecord.projectUpdates = {
							nodes: [
								...(projectRecord.projectUpdates?.nodes ?? []),
								created.projectUpdateCreate.projectUpdate,
							],
						};
					}
				} else {
					console.log(`[exists] project update ${project.name}`);
				}
			}

			for (const issueTitle of project.issues ?? []) {
				const issueKey = `${project.name}::${issueTitle}`;

				if (existingIssues.has(issueKey)) {
					console.log(`[exists] issue ${issueKey}`);
					continue;
				}

				const typeLabel = inferTypeLabel({
					initiativeName: initiative.name,
					issueTitle,
				});
				const trackLabel = inferTrackLabel(initiative.name);
				const issueLabelIds = [
					...new Set(
						[
							labelIds.get(typeLabel),
							labelIds.get(`type:${typeLabel.toLowerCase()}`),
							labelIds.get(trackLabel),
							...inferSurfaceLabels(issueTitle)
								.map((label) => labelIds.get(label))
								.filter(Boolean),
						].filter(Boolean),
					),
				];

				await mutate({
					label: `issue ${issueKey}`,
					dryRunMessage: `create issue ${issueKey}`,
					query: `
						mutation IssueCreate($input: IssueCreateInput!) {
							issueCreate(input: $input) {
								success
								issue { id title }
							}
						}
					`,
					variables: {
						input: {
							title: issueTitle,
							description: renderIssueDescription({
								initiative,
								project,
								issueTitle,
								typeLabel,
								trackLabel,
							}),
							teamId: team.id,
							projectId: projectRecord.id,
							stateId: backlogState.id,
							labelIds: issueLabelIds,
						},
					},
				});
			}
		}
	}

	console.log(
		apply
			? "Linear sync completed."
			: "Dry run completed. Re-run with --apply to create the Linear objects.",
	);
};

main().catch((error) => {
	console.error(error.message);
	process.exitCode = 1;
});
