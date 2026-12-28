import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";
import { DEFAULT_PROJECTS_FOLDER, type Project, type Workspace } from "@thinkrail/contracts";
import {
	activeWorktreeRow,
	expandActivityStep,
	openAppFresh,
	openWorkspaceChat,
	settingsDialog,
} from "./fixtures/app";
import { git, gitText } from "./fixtures/git";
import { E2E_DATA_DIR } from "./fixtures/paths";
import { readSession, toolCalls } from "./fixtures/skillCompaction";
import { E2eWire } from "./fixtures/wire";

function persistedWorkspaces(): Workspace[] {
	return JSON.parse(readFileSync(join(E2E_DATA_DIR, "workspaces.json"), "utf8")) as Workspace[];
}

function recordedStarts(workspace: Workspace) {
	return readSession(workspace.worktreePath)
		.flatMap(toolCalls)
		.filter((call) => call.name === "start_workspace");
}

test("three parallel assignments use their own worktrees despite inherited isolation wording", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(360_000);
	const spawner = await openWorkspaceChat(page);
	const before = new Set(persistedWorkspaces().map((workspace) => workspace.id));
	const children = () => persistedWorkspaces().filter((workspace) => !before.has(workspace.id));
	const tasks = [
		{ kickoff: "Implement task A in an independent workspace.", cue: "independent workspace" },
		{ kickoff: "在独立 workspace 中实现任务 B。", cue: "在独立 workspace 中实现" },
		{ kickoff: "Implement task C in a parallel workspace.", cue: "parallel workspace" },
	].map((task, index) => ({ ...task, marker: `marker-${index}` }));
	await page
		.getByTestId("chat-input")
		.fill(
			"Start three independent workspaces in parallel from the same committed default branch. " +
				"Call start_workspace three times in one response, passing these exact prompts, one per workspace. Then stop.\n" +
				tasks
					.map(({ kickoff, marker }) => `${kickoff} Write only the line ${marker} to RESULT.md.`)
					.join("\n"),
		);
	await page.getByTestId("chat-send").click();
	const done = page.locator('[data-testid="turn-divider-status"][data-outcome="done"]');
	const cards = page.getByTestId("tool-start-workspace");
	await expect(cards).toHaveCount(3, { timeout: 150_000 });
	await expect(done).toHaveCount(1, { timeout: 150_000 });
	expect(children()).toHaveLength(3);
	const parent = page.locator(`[data-focus-row="${spawner.id}"]`);
	const visited = new Set<string>();
	for (const { marker, cue } of tasks) {
		const card = cards.filter({ hasText: marker });
		await expect(card).toContainText(cue);
		await card.getByTestId("start-workspace-open").click();
		await expect(activeWorktreeRow(page)).not.toHaveAttribute("data-focus-row", spawner.id);
		await expect(done).toHaveCount(1, { timeout: 150_000 });
		const id = await activeWorktreeRow(page).getAttribute("data-focus-row");
		const child = children().find((workspace) => workspace.id === id);
		if (!child) throw new Error(`Missing assigned workspace ${id}`);
		visited.add(child.id);
		expect(recordedStarts(child)).toHaveLength(0);
		expect(readFileSync(join(child.worktreePath, "RESULT.md"), "utf8").trim()).toBe(marker);
		await parent.getByRole("treeitem").click();
		await expect(cards).toHaveCount(3);
	}
	expect(recordedStarts(spawner)).toHaveLength(3);
	expect(visited.size).toBe(3);
	expect(children()).toHaveLength(3);
	expect(existsSync(join(spawner.worktreePath, "RESULT.md"))).toBe(false);
});

test("a side workspace reports status and can delegate a distinct follow-up", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(480_000);
	const spawner = await openWorkspaceChat(page);
	const before = new Set(persistedWorkspaces().map((workspace) => workspace.id));

	await page
		.getByTestId("chat-input")
		.fill(
			"Do this in a side workspace, not here. Pass this exact prompt to its chat: " +
				'"在独立 workspace 中实现任务 A。Create a file SIDE.md whose only content is the line `side marker`." ' +
				"After starting it, check that workspace's status once and tell me its chat state.",
		);
	await page.getByTestId("chat-send").click();

	const card = page.locator('[data-testid="tool-card"][data-tool="start_workspace"]').first();
	await expect(card).toHaveAttribute("data-status", "done", { timeout: 120_000 });
	await expect(card.getByTestId("tool-start-workspace")).toContainText("SIDE.md");
	await expect(card.getByTestId("tool-start-workspace")).toContainText("在独立 workspace 中实现");

	await expect
		.poll(() => persistedWorkspaces().filter((workspace) => !before.has(workspace.id)).length, {
			timeout: 20_000,
		})
		.toBe(1);
	const child = persistedWorkspaces().find((workspace) => !before.has(workspace.id));
	if (!child) throw new Error("start_workspace persisted no new workspace");
	expect(child.projectId).toBe(spawner.projectId);
	expect(child.worktreePath).not.toBe(spawner.worktreePath);

	await expect(page.getByTestId("turn-divider-status").last()).toHaveAttribute(
		"data-outcome",
		"done",
		{ timeout: 150_000 },
	);
	const status = await expandActivityStep(page, "workspace_status");
	await expect(status).toContainText(child.id);

	await expect
		.poll(() => existsSync(join(child.worktreePath, "SIDE.md")), { timeout: 150_000 })
		.toBe(true);
	expect(readFileSync(join(child.worktreePath, "SIDE.md"), "utf8")).toContain("side marker");
	expect(existsSync(join(spawner.worktreePath, "SIDE.md"))).toBe(false);

	await card.getByTestId("start-workspace-open").click();
	await expect(activeWorktreeRow(page)).toHaveAttribute("data-focus-row", child.id);
	await expect(page.locator('[data-testid="editor-tab"][data-kind="chat"]')).toHaveCount(1);
	await expect(page.getByTestId("turn-divider-status").last()).toHaveAttribute(
		"data-outcome",
		"done",
		{ timeout: 150_000 },
	);
	expect(recordedStarts(child)).toHaveLength(0);
	expect(persistedWorkspaces().filter((workspace) => !before.has(workspace.id))).toHaveLength(1);

	await page
		.getByTestId("chat-input")
		.fill(
			"Start a new workspace for a distinct documentation task. Have its chat write the line " +
				"'reference marker' to REFERENCE.md. Leave SIDE.md here unchanged.",
		);
	await page.getByTestId("chat-send").click();
	await expect(card).toHaveAttribute("data-status", "done", { timeout: 120_000 });
	await expect(
		page.locator('[data-testid="turn-divider-status"][data-outcome="done"]'),
	).toHaveCount(2, { timeout: 120_000 });
	expect(recordedStarts(child)).toHaveLength(1);
	const nested = persistedWorkspaces().find(
		(workspace) => !before.has(workspace.id) && workspace.id !== child.id,
	);
	if (!nested) throw new Error("Missing nested documentation workspace");
	await card.getByTestId("start-workspace-open").click();
	await expect(activeWorktreeRow(page)).toHaveAttribute("data-focus-row", nested.id);
	await expect(page.getByTestId("turn-divider-status").last()).toHaveAttribute(
		"data-outcome",
		"done",
		{ timeout: 150_000 },
	);
	expect(readFileSync(join(nested.worktreePath, "REFERENCE.md"), "utf8")).toContain(
		"reference marker",
	);
	expect(recordedStarts(nested)).toHaveLength(0);
	expect(existsSync(join(child.worktreePath, "REFERENCE.md"))).toBe(false);
	expect(persistedWorkspaces().filter((workspace) => !before.has(workspace.id))).toHaveLength(2);
});

function persistedProjects(): Project[] {
	const path = join(E2E_DATA_DIR, "projects.json");
	return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Project[]) : [];
}

async function setProjectsFolder(url: string, projectsFolder: string): Promise<void> {
	const wire = await E2eWire.connect(Number(new URL(url).port));
	try {
		await wire.request("settings.update", { config: { projectsFolder } });
	} finally {
		wire.close();
	}
}

test.afterEach(async ({ baseURL }) => {
	if (baseURL) await setProjectsFolder(baseURL, DEFAULT_PROJECTS_FOLDER);
});

function seedUpstream(): string {
	const root = join(E2E_DATA_DIR, "open-project-upstream");
	rmSync(root, { recursive: true, force: true });
	const work = join(root, "work");
	mkdirSync(work, { recursive: true });
	git(work, "init", "-b", "main");
	git(work, "config", "user.email", "e2e@thinkrail.test");
	git(work, "config", "user.name", "ThinkRail E2E");
	git(work, "config", "commit.gpgsign", "false");
	writeFileSync(join(work, "README.md"), "# widget\n");
	git(work, "add", "-A");
	git(work, "commit", "-m", "seed");
	git(root, "clone", "--quiet", "--bare", work, "widget.git");
	return join(root, "widget.git");
}

test("a chat without a project clones a repository after approval and starts a workspace in it", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(300_000);
	await openAppFresh(page);
	const upstream = seedUpstream();
	const folder = join(E2E_DATA_DIR, "open-project-clones");
	rmSync(folder, { recursive: true, force: true });
	await setProjectsFolder(page.url(), folder);
	await page.getByTestId("welcome-action").filter({ hasText: "Chat without a project" }).click();
	await expect(page.getByTestId("scope-context")).toHaveAttribute("data-context", "chat");

	const url = pathToFileURL(upstream).href;
	await page
		.getByTestId("chat-input")
		.fill(
			`I picked this repository: ${url} (a remote to clone, not a folder to open). Add it as a ThinkRail project, then start a workspace in it ` +
				"whose task is: create a file NOTE.md whose only content is the line `opened marker`. " +
				"Do nothing else.",
		);
	await page.getByTestId("chat-send").click();

	const card = page.locator('[data-testid="tool-card"][data-tool="open_project"]').first();
	const prompt = page.getByTestId("ext-ui-prompt");
	await expect(prompt).toContainText(`into ${join(folder, "widget")}`, { timeout: 120_000 });
	await expect(prompt).toContainText("default projects folder");
	expect(existsSync(join(folder, "widget"))).toBe(false);
	await prompt.getByTestId("ext-ui-option").filter({ hasText: "Clone" }).click();

	await expect(card).toHaveAttribute("data-status", "done", { timeout: 120_000 });
	await expect(card.getByTestId("open-project-name")).toHaveText("widget");
	await expect(card.getByTestId("open-project-change-folder")).toBeVisible();
	const clone = join(folder, "widget");
	expect(gitText(clone, "remote", "get-url", "origin").trim()).toBe(url);
	const project = persistedProjects().find(
		(candidate) => realpathSync(candidate.path) === realpathSync(clone),
	);
	if (!project) throw new Error("open_project persisted no project for the clone");
	expect(project.piResourceTrust).toBe("untrusted");

	const started = page.locator('[data-testid="tool-card"][data-tool="start_workspace"]').first();
	await expect(started).toHaveAttribute("data-status", "done", { timeout: 120_000 });
	await expect
		.poll(() => persistedWorkspaces().some((workspace) => workspace.projectId === project.id), {
			timeout: 20_000,
		})
		.toBe(true);
	const child = persistedWorkspaces().find((workspace) => workspace.projectId === project.id);
	if (!child) throw new Error("start_workspace made no workspace in the cloned project");
	await expect
		.poll(() => existsSync(join(child.worktreePath, "NOTE.md")), { timeout: 150_000 })
		.toBe(true);
	expect(readFileSync(join(child.worktreePath, "NOTE.md"), "utf8")).toContain("opened marker");

	await card.getByTestId("open-project-change-folder").click();
	await expect(settingsDialog(page).getByTestId("projects-folder-input")).toHaveValue(folder);
});
