import { QUIT_CONFIRMATION_PREFERENCE } from "@thinkrail/contracts";
import { prependPreloadGlobal } from "./preloadGlobals";

export const INITIAL_DESKTOP_PREFERENCES_GLOBAL = "__THINKRAIL_INITIAL_DESKTOP_PREFERENCES__";
export const STABLE_PREFERENCES_GLOBAL = "__THINKRAIL_STABLE_PREFERENCES__";
export const MAX_DESKTOP_PREFERENCE_KEY_LENGTH = 128;
export const MAX_DESKTOP_PREFERENCE_VALUE_LENGTH = 256 * 1024;
export const MAX_DESKTOP_PREFERENCE_SCOPE_ID_LENGTH = 128;

function hasControlCharacter(value: string): boolean {
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code <= 31 || code === 127) return true;
	}
	return false;
}

export function isDesktopPreferenceKey(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value.length > 0 &&
		value.length <= MAX_DESKTOP_PREFERENCE_KEY_LENGTH &&
		!hasControlCharacter(value)
	);
}

export function isDesktopPreferenceValue(value: unknown): value is string {
	return typeof value === "string" && value.length <= MAX_DESKTOP_PREFERENCE_VALUE_LENGTH;
}

export function isDesktopPreferenceScopeId(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value.length > 0 &&
		value.length <= MAX_DESKTOP_PREFERENCE_SCOPE_ID_LENGTH &&
		!hasControlCharacter(value)
	);
}

export function readDesktopPreferenceWrite(
	payload: unknown,
): { key: string; value: string } | null {
	if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
	const key = Reflect.get(payload, "key");
	const value = Reflect.get(payload, "value");
	return isDesktopPreferenceKey(key) && isDesktopPreferenceValue(value) ? { key, value } : null;
}

export function readDesktopPreferenceRemove(payload: unknown): { key: string } | null {
	if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
	const key = Reflect.get(payload, "key");
	return isDesktopPreferenceKey(key) ? { key } : null;
}

export function injectInitialDesktopPreferences(
	preloadSource: string,
	values: Readonly<Record<string, string>>,
): string {
	return prependPreloadGlobal(preloadSource, INITIAL_DESKTOP_PREFERENCES_GLOBAL, values);
}

export function createDesktopPreferenceAdapter(
	injectedPreferences: unknown,
	transport: {
		write(payload: { key: string; value: string }): void;
		remove(payload: { key: string }): void;
		getQuitPreference(): Promise<string | null | false>;
		save(payload: { key: string; value: string }): Promise<boolean>;
	},
) {
	const preferences = new Map<string, string>();
	if (typeof injectedPreferences === "object" && injectedPreferences !== null) {
		for (const key of Object.keys(injectedPreferences)) {
			const value = Reflect.get(injectedPreferences, key);
			if (isDesktopPreferenceKey(key) && isDesktopPreferenceValue(value)) {
				preferences.set(key, value);
			}
		}
	}
	const quitKey = QUIT_CONFIRMATION_PREFERENCE.key;
	async function refreshQuitPreference() {
		preferences.delete(quitKey);
		let delay = 250;
		for (;;) {
			try {
				const value = await transport.getQuitPreference();
				if (value === null) return;
				if (isDesktopPreferenceValue(value)) {
					preferences.set(quitKey, value);
					return;
				}
			} catch {
				// A lost reply leaves the preference unknown.
			}
			await new Promise<void>((resolve) => setTimeout(resolve, delay));
			delay = Math.min(delay * 2, 5000);
		}
	}
	const quitPreferenceReady = refreshQuitPreference();
	return Object.freeze({
		quitPreferenceReady,
		getItem: (key: string) => (isDesktopPreferenceKey(key) ? (preferences.get(key) ?? null) : null),
		setItem: (key: string, value: string) => {
			if (!isDesktopPreferenceKey(key) || !isDesktopPreferenceValue(value)) return;
			preferences.set(key, value);
			transport.write({ key, value });
		},
		setItemConfirmed: async (key: string, value: string) => {
			if (!isDesktopPreferenceKey(key) || !isDesktopPreferenceValue(value)) return false;
			if (key === quitKey) await quitPreferenceReady;
			try {
				if (!(await transport.save({ key, value }))) return false;
			} catch {
				if (key !== quitKey) return false;
				await refreshQuitPreference();
				return preferences.get(key) === value;
			}
			preferences.set(key, value);
			return true;
		},
		removeItem: (key: string) => {
			if (!isDesktopPreferenceKey(key)) return;
			preferences.delete(key);
			transport.remove({ key });
		},
	});
}
