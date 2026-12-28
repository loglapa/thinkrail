import {
	createQuitConfirmation,
	QUIT_CONFIRMATION_PREFERENCE,
	type QuitConfirmationDependencies,
} from "@thinkrail/contracts";
import type { KeyState } from "./keyState";

export interface QuitShortcutDependencies extends Omit<QuitConfirmationDependencies, "readHeld"> {
	readPreference(key: string): string | undefined;
	readKeys(): KeyState | null;
}

export function createQuitShortcut({
	readKeys,
	readPreference,
	...dependencies
}: QuitShortcutDependencies) {
	let pressKeys: number[] = [];

	function chordHeld(keys: KeyState) {
		return keys.cmdDown && pressKeys.some((keycode) => keys.downKeys.includes(keycode));
	}

	const confirmation = createQuitConfirmation({
		...dependencies,
		readHeld: () => {
			const keys = readKeys();
			return keys ? chordHeld(keys) : null;
		},
	});

	function snapshot(keys: KeyState) {
		const stillDown = pressKeys.filter((keycode) => keys.downKeys.includes(keycode));
		pressKeys = stillDown.length > 0 ? stillDown : keys.downKeys;
	}

	function menuPick(keys: KeyState) {
		if (keys.cmdDown) return false;
		return keys.mouseAfterKey ? !keys.keyDown : keys.keyAfterModifiers;
	}

	function press() {
		const confirm = QUIT_CONFIRMATION_PREFERENCE.enabled(
			readPreference(QUIT_CONFIRMATION_PREFERENCE.key),
		);
		const keys = confirm ? readKeys() : null;
		if (!keys || menuPick(keys)) {
			confirmation.quitNow();
			return;
		}
		snapshot(keys);
		confirmation.press(chordHeld(keys));
	}

	return { press };
}
