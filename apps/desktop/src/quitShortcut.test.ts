import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type NativeQuitHint,
	QUIT_CONFIRMATION,
	QUIT_CONFIRMATION_PREFERENCE,
} from "@thinkrail/contracts";
import type { KeyState } from "./keyState";
import { createDesktopPreferenceAdapter } from "./preferenceAdapter";
import { PreferenceStore } from "./preferenceStore";
import { createQuitShortcut } from "./quitShortcut";

const {
	holdMs: QUIT_HOLD_MS,
	doublePressMs: QUIT_DOUBLE_PRESS_MS,
	pollMs: QUIT_POLL_MS,
} = QUIT_CONFIRMATION;

const Q_KEYCODE = 12;
const AZERTY_Q_KEYCODE = 0;
const W_KEYCODE = 13;

function held(downKeys: number[], cmdDown = true): KeyState {
	return {
		keyDown: downKeys.length > 0,
		downKeys,
		cmdDown,
		mouseAfterKey: false,
		keyAfterModifiers: false,
		sinceKeyDown: 0.05,
	};
}

function keys(
	keyDown: boolean,
	cmdDown: boolean,
	mouseAfterKey = false,
	keyAfterModifiers = false,
): KeyState {
	return { ...held(keyDown ? [Q_KEYCODE] : [], cmdDown), mouseAfterKey, keyAfterModifiers };
}

const up = keys(false, false);
const menuClick = keys(false, false, true);
const keyOnly = keys(true, false);
const both = keys(true, true);

function harness(
	initialKeys: KeyState | null = both,
	hintVisible = true,
	readPreference: (key: string) => string | undefined = () => undefined,
) {
	let time = 0;
	let current = initialKeys;
	let poll: (() => void) | null = null;
	const hints: NativeQuitHint[] = [];
	let quits = 0;
	const shortcut = createQuitShortcut({
		readKeys: () => current,
		readPreference,
		canShowHint: () => hintVisible,
		quit: () => {
			quits += 1;
		},
		onHint: (hint) => hints.push(hint),
		now: () => time,
		every: (callback, ms) => {
			expect(ms).toBe(QUIT_POLL_MS);
			poll = callback;
			return () => {
				poll = null;
			};
		},
	});
	function advance(ms: number) {
		const end = time + ms;
		while (time < end) {
			time = Math.min(end, time + QUIT_POLL_MS);
			poll?.();
		}
	}
	return {
		shortcut,
		hints,
		advance,
		setKeys: (next: KeyState | null) => {
			current = next;
		},
		quits: () => quits,
		polling: () => poll !== null,
	};
}

test("Command-Q honors saved settings across restart, failed re-enable and retry", async () => {
	const root = mkdtempSync(join(tmpdir(), "thinkrail-quit-"));
	const path = join(root, "preferences.json");
	const key = QUIT_CONFIRMATION_PREFERENCE.key;
	function start() {
		const store = new PreferenceStore(path);
		const adapter = createDesktopPreferenceAdapter(store.read("local", "main"), {
			write: () => {
				throw new Error("unexpected one-way write");
			},
			remove: ({ key }) => store.remove("local", "main", key),
			getQuitPreference: async () => store.readItem("local", "main", key) ?? null,
			save: async (payload) => store.write("local", "main", payload.key, payload.value),
		});
		const h = harness(both, true, (name) => store.readItem("local", "main", name));
		return { adapter, ...h };
	}
	try {
		const first = start();
		await first.adapter.setItemConfirmed(key, "false");
		first.shortcut.press();
		expect(first.quits()).toBe(1);

		const restarted = start();
		await restarted.adapter.quitPreferenceReady;
		expect(restarted.adapter.getItem(key)).toBe("false");
		renameSync(path, join(root, "backup"));
		mkdirSync(path);
		expect(await restarted.adapter.setItemConfirmed(key, "true")).toBe(false);
		expect(restarted.adapter.getItem(key)).toBe("false");
		restarted.shortcut.press();
		expect(restarted.quits()).toBe(1);

		rmSync(path, { recursive: true });
		renameSync(join(root, "backup"), path);
		expect(await restarted.adapter.setItemConfirmed(key, "true")).toBe(true);
		expect(restarted.adapter.getItem(key)).toBe("true");
		const restored = start();
		await restored.adapter.quitPreferenceReady;
		expect(restored.adapter.getItem(key)).toBe("true");
		restored.shortcut.press();
		expect(restored.quits()).toBe(0);
		expect(restored.hints).toEqual(["armed"]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("disabling confirmation quits on the first held Command-Q and ignores repeats", () => {
	const h = harness(both, true, () => "false");
	h.shortcut.press();
	expect(h.quits()).toBe(1);
	expect(h.polling()).toBe(false);
	h.shortcut.press();
	expect(h.quits()).toBe(1);
	expect(h.hints).toEqual(["quitting"]);
});

test("a menu click with no keys down quits directly", () => {
	const h = harness(menuClick);
	h.shortcut.press();
	expect(h.hints).toEqual(["quitting"]);
	expect(h.quits()).toBe(1);
	expect(h.polling()).toBe(false);
});

test("a keyboard or VoiceOver menu pick quits directly", () => {
	for (const keyDown of [true, false]) {
		const h = harness(keys(keyDown, false, false, true));
		h.shortcut.press();
		expect(h.hints).toEqual(["quitting"]);
		expect(h.quits()).toBe(1);
	}
});

test("Command still held after its last key-down arms instead of quitting", () => {
	const h = harness(keys(true, true, false, true));
	h.shortcut.press();
	expect(h.hints).toEqual(["armed"]);
	expect(h.quits()).toBe(0);
});

test("falls back to a direct quit when key state is unavailable", () => {
	const h = harness(null);
	h.shortcut.press();
	expect(h.quits()).toBe(1);
});

test("releasing Cmd after the threshold also quits", () => {
	const h = harness();
	h.shortcut.press();
	h.advance(QUIT_HOLD_MS + QUIT_POLL_MS);
	h.setKeys(keyOnly);
	h.advance(QUIT_POLL_MS);
	expect(h.quits()).toBe(1);
});

test("a tap handled after both keys are up arms instead of quitting", () => {
	const h = harness(up);
	h.shortcut.press();
	expect(h.hints).toEqual(["armed"]);
	expect(h.quits()).toBe(0);
	h.advance(QUIT_DOUBLE_PRESS_MS + QUIT_POLL_MS);
	expect(h.hints).toEqual(["armed", "hidden"]);
});

test("a key pressed after Command-Q never completes the hold", () => {
	const h = harness();
	h.shortcut.press();
	h.setKeys(held([Q_KEYCODE, W_KEYCODE]));
	h.advance(QUIT_POLL_MS);
	h.setKeys(held([W_KEYCODE]));
	h.advance(QUIT_HOLD_MS + QUIT_DOUBLE_PRESS_MS + QUIT_POLL_MS * 2);
	h.setKeys(up);
	h.advance(QUIT_POLL_MS);
	expect(h.hints).toEqual(["armed", "hidden"]);
	expect(h.quits()).toBe(0);
});

test("a stray key held after release is reached does not block the quit", () => {
	const h = harness();
	h.shortcut.press();
	h.advance(QUIT_HOLD_MS + QUIT_POLL_MS);
	expect(h.hints).toEqual(["armed", "release"]);
	h.setKeys(held([W_KEYCODE]));
	h.advance(QUIT_POLL_MS);
	expect(h.quits()).toBe(1);
});

test("the hold follows whichever physical key fired the quit", () => {
	const h = harness(held([AZERTY_Q_KEYCODE]));
	h.shortcut.press();
	h.advance(QUIT_HOLD_MS + QUIT_POLL_MS);
	expect(h.hints).toEqual(["armed", "release"]);
	h.setKeys(up);
	h.advance(QUIT_POLL_MS);
	expect(h.quits()).toBe(1);
});

test("a key-repeat press never widens the held keys", () => {
	const h = harness();
	h.shortcut.press();
	h.setKeys(held([Q_KEYCODE, W_KEYCODE]));
	h.shortcut.press();
	h.setKeys(held([W_KEYCODE]));
	h.advance(QUIT_HOLD_MS + QUIT_DOUBLE_PRESS_MS + QUIT_POLL_MS * 2);
	expect(h.hints).toEqual(["armed", "hidden"]);
	expect(h.quits()).toBe(0);
});

test("a second press with a new key confirms the quit", () => {
	const h = harness(held([Q_KEYCODE]));
	h.shortcut.press();
	h.setKeys(up);
	h.advance(QUIT_POLL_MS);
	h.setKeys(held([AZERTY_Q_KEYCODE]));
	h.shortcut.press();
	expect(h.hints).toEqual(["armed", "release"]);
	h.setKeys(up);
	h.advance(QUIT_POLL_MS);
	expect(h.quits()).toBe(1);
});
