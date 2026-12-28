import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { QUIT_CONFIRMATION_PREFERENCE } from "@thinkrail/contracts";
import {
	createDesktopPreferenceAdapter,
	INITIAL_DESKTOP_PREFERENCES_GLOBAL,
	injectInitialDesktopPreferences,
	MAX_DESKTOP_PREFERENCE_KEY_LENGTH,
	MAX_DESKTOP_PREFERENCE_VALUE_LENGTH,
	readDesktopPreferenceRemove,
	readDesktopPreferenceWrite,
} from "./preferenceAdapter";
import { PreferenceStore } from "./preferenceStore";

const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function preferencePath(): string {
	const root = mkdtempSync(join(tmpdir(), "thinkrail-preferences-"));
	roots.push(root);
	mkdirSync(join(root, "nested"));
	return join(root, "nested", "preferences.json");
}

test("persists preferences independently by backend profile and window", () => {
	const path = preferencePath();
	const preferences = new PreferenceStore(path);
	expect(preferences.read("local", "main")).toEqual({});
	expect(preferences.write("local", "main", "chat-message-order", "newest-first")).toBe(true);
	expect(preferences.write("local", "secondary", "chat-message-order", "oldest-first")).toBe(true);
	expect(preferences.write("remote:one", "main", "density", "compact")).toBe(true);

	const restored = new PreferenceStore(path);
	expect(restored.read("local", "main")).toEqual({
		"chat-message-order": "newest-first",
	});
	expect(restored.read("local", "secondary")).toEqual({
		"chat-message-order": "oldest-first",
	});
	expect(restored.read("remote:one", "main")).toEqual({ density: "compact" });
});

test("persists removals without disturbing sibling preferences", () => {
	const path = preferencePath();
	const preferences = new PreferenceStore(path);
	preferences.write("local", "main", "chat-message-order", "newest-first");
	preferences.write("local", "main", "density", "compact");
	expect(preferences.remove("local", "main", "chat-message-order")).toBe(true);
	expect(preferences.remove("local", "main", "missing")).toBe(true);

	expect(new PreferenceStore(path).read("local", "main")).toEqual({ density: "compact" });
});

test("rejects unbounded or control-bearing keys and values", () => {
	const path = preferencePath();
	const preferences = new PreferenceStore(path);
	expect(
		preferences.write("local", "main", "k".repeat(MAX_DESKTOP_PREFERENCE_KEY_LENGTH + 1), "value"),
	).toBe(false);
	expect(
		preferences.write(
			"local",
			"main",
			"bounded",
			"v".repeat(MAX_DESKTOP_PREFERENCE_VALUE_LENGTH + 1),
		),
	).toBe(false);
	expect(preferences.write("local", "main", "bad\nkey", "value")).toBe(false);
	expect(preferences.write("local", "main", "", "value")).toBe(false);
	expect(existsSync(path)).toBe(false);
});

test("accepts a 256 Ki-character value while retaining the whole-document byte bound", () => {
	const path = preferencePath();
	const preferences = new PreferenceStore(path);
	const value = "v".repeat(MAX_DESKTOP_PREFERENCE_VALUE_LENGTH);
	expect(preferences.write("local", "main", "layout-one", value)).toBe(true);
	expect(preferences.write("local", "main", "layout-two", value)).toBe(true);
	expect(preferences.write("local", "main", "layout-three", value)).toBe(true);
	expect(preferences.write("local", "main", "layout-four", value)).toBe(false);
	expect(preferences.read("local", "main")).toEqual({
		"layout-one": value,
		"layout-two": value,
		"layout-three": value,
	});
});

test("falls back from corrupt, oversized, and unsupported documents", () => {
	const path = preferencePath();
	writeFileSync(path, "not-json");
	expect(new PreferenceStore(path).read("local", "main")).toEqual({});
	writeFileSync(
		path,
		JSON.stringify({
			version: 2,
			preferences: { "local:main": { "chat-message-order": "newest-first" } },
		}),
	);
	expect(new PreferenceStore(path).read("local", "main")).toEqual({});
	writeFileSync(path, "x".repeat(1024 * 1024 + 1));
	expect(new PreferenceStore(path).read("local", "main")).toEqual({});
});

test("idempotent writes preserve the stored document", () => {
	const path = preferencePath();
	const preferences = new PreferenceStore(path);
	preferences.write("local", "main", "chat-message-order", "newest-first");
	const first = readFileSync(path, "utf8");
	preferences.write("local", "main", "chat-message-order", "newest-first");
	expect(readFileSync(path, "utf8")).toBe(first);
});

test("filesystem failures reject a write without changing the in-memory document", () => {
	const root = mkdtempSync(join(tmpdir(), "thinkrail-preferences-blocked-"));
	roots.push(root);
	const blocker = join(root, "blocker");
	writeFileSync(blocker, "not a directory");
	const preferences = new PreferenceStore(join(blocker, "preferences.json"));
	expect(preferences.write("local", "main", "chat-message-order", "newest-first")).toBe(false);
	expect(preferences.read("local", "main")).toEqual({});
});

test("RPC preference payloads are narrowed before handlers read them", () => {
	expect(readDesktopPreferenceWrite({ key: "density", value: "compact" })).toEqual({
		key: "density",
		value: "compact",
	});
	expect(readDesktopPreferenceRemove({ key: "density" })).toEqual({ key: "density" });
	for (const malformed of [null, [], "density", { key: "density" }, { key: 1, value: "compact" }]) {
		expect(readDesktopPreferenceWrite(malformed)).toBeNull();
	}
	for (const malformed of [null, [], "density", { key: 1 }]) {
		expect(readDesktopPreferenceRemove(malformed)).toBeNull();
	}
});

test("preload injection installs initial values before the bundled source", () => {
	const preload = injectInitialDesktopPreferences("globalThis.preloadStarted = true;", {
		"chat-message-order": "newest-first\u2028<next>",
	});
	expect(preload.indexOf(INITIAL_DESKTOP_PREFERENCES_GLOBAL)).toBeGreaterThanOrEqual(0);
	expect(preload.indexOf(INITIAL_DESKTOP_PREFERENCES_GLOBAL)).toBeLessThan(
		preload.indexOf("globalThis.preloadStarted"),
	);
	expect(preload).not.toContain("\u2028");
	expect(preload).not.toContain("<next>");
});

function quitPreload(store: PreferenceStore) {
	const launch = store.read("local", "main");
	const { key } = QUIT_CONFIRMATION_PREFERENCE;
	const persist = async (payload: { key: string; value: string }) =>
		store.write("local", "main", payload.key, payload.value);
	return (
		save = persist,
		getQuitPreference: () => Promise<string | null | false> = async () =>
			store.readItem("local", "main", key) ?? null,
	) =>
		createDesktopPreferenceAdapter(launch, {
			write: ({ key, value }) => store.write("local", "main", key, value),
			remove: ({ key }) => store.remove("local", "main", key),
			getQuitPreference,
			save,
		});
}

test("reloading the webview refreshes quit confirmation from the running desktop", async () => {
	const store = new PreferenceStore(preferencePath());
	const { key, enabled } = QUIT_CONFIRMATION_PREFERENCE;
	store.write("local", "main", key, "false");
	const preload = quitPreload(store);
	const first = preload();
	await first.quitPreferenceReady;
	expect(enabled(first.getItem(key))).toBe(false);
	expect(await first.setItemConfirmed(key, "true")).toBe(true);

	const reloaded = preload();
	expect(enabled(reloaded.getItem(key))).toBe(true);
	await reloaded.quitPreferenceReady;
	expect(reloaded.getItem(key)).toBe("true");
	expect(await reloaded.setItemConfirmed(key, "false")).toBe(true);
	const next = preload();
	await next.quitPreferenceReady;
	expect(enabled(next.getItem(key))).toBe(false);
});

test("a lost save acknowledgement reconciles quit confirmation with main", async () => {
	const store = new PreferenceStore(preferencePath());
	const { key } = QUIT_CONFIRMATION_PREFERENCE;
	let persist = true;
	const preload = quitPreload(store);
	const adapter = preload(async ({ key, value }) => {
		if (persist) store.write("local", "main", key, value);
		throw new Error("RPC timeout");
	});
	expect(await adapter.setItemConfirmed(key, "false")).toBe(true);
	expect(adapter.getItem(key)).toBe("false");
	expect(store.readItem("local", "main", key)).toBe("false");

	persist = false;
	expect(await adapter.setItemConfirmed(key, "true")).toBe(false);
	expect(adapter.getItem(key)).toBe("false");
});

test("an unreadable preference file blocks mutations until the saved document returns", () => {
	const path = preferencePath();
	const { key } = QUIT_CONFIRMATION_PREFERENCE;
	mkdirSync(path);
	const store = new PreferenceStore(path);
	expect(store.available).toBe(false);
	expect(store.write("local", "main", "density", "compact")).toBe(false);
	expect(store.remove("local", "main", key)).toBe(false);

	rmSync(path, { recursive: true });
	expect(new PreferenceStore(path).write("local", "main", key, "false")).toBe(true);
	expect(store.write("local", "main", "density", "compact")).toBe(true);
	expect(store.available).toBe(true);
	expect(new PreferenceStore(path).readItem("local", "main", key)).toBe("false");
});

test("quit readiness waits through failed reads before trusting a saved opt-out", async () => {
	const store = new PreferenceStore(preferencePath());
	const { key } = QUIT_CONFIRMATION_PREFERENCE;
	store.write("local", "main", key, "false");
	let reads = 0;
	const adapter = quitPreload(store)(undefined, async () => {
		reads += 1;
		if (reads === 1) throw new Error("RPC timeout");
		if (reads === 2) return false as const;
		return store.readItem("local", "main", key) ?? null;
	});
	expect(adapter.getItem(key)).toBeNull();
	await adapter.quitPreferenceReady;
	expect(reads).toBe(3);
	expect(adapter.getItem(key)).toBe("false");
});

test("a lost acknowledgement and failed readback keep the save pending until recovery", async () => {
	const store = new PreferenceStore(preferencePath());
	const { key } = QUIT_CONFIRMATION_PREFERENCE;
	store.write("local", "main", key, "false");
	let reads = 0;
	const adapter = quitPreload(store)(
		async ({ key, value }) => {
			store.write("local", "main", key, value);
			throw new Error("lost acknowledgement");
		},
		async () => {
			reads += 1;
			if (reads === 2) throw new Error("RPC timeout");
			return store.readItem("local", "main", key) ?? null;
		},
	);
	await adapter.quitPreferenceReady;
	expect(adapter.getItem(key)).toBe("false");
	expect(await adapter.setItemConfirmed(key, "true")).toBe(true);
	expect(reads).toBe(3);
	expect(adapter.getItem(key)).toBe("true");
});
