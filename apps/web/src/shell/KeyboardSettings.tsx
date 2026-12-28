import { QUIT_CONFIRMATION_PREFERENCE } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { Switch } from "@thinkrail/ui/switch";
import { useEffect, useState } from "react";
import { create } from "zustand";
import { useWebExtensions } from "../extensions";
import { useClientPreferenceReset } from "../panels/settingDefaults";
import { quitShortcutPreferences, SETTING, settingProps } from "../panels/settingsCatalog";
import type { SettingsSearchEntry } from "../panels/settingsSearch";
import { SettingsGroup, SettingsPage, SettingsRow } from "../settingsKit";
import { toast, useAppStore } from "../store";
import { areaTitle, KeybindingEditor } from "./KeybindingEditor";
import { keybindingAreas, shortcutSearchEntries } from "./keybindingAreas";
import { entryTitle, useKeybindingLabel, useKeybindingList } from "./keybindingState";

export function useShortcutSearchEntries(desktop: boolean): SettingsSearchEntry[] {
	const t = useT();
	const list = useKeybindingList(desktop);
	return shortcutSearchEntries(
		keybindingAreas(
			list,
			useWebExtensions().map(({ name }) => name),
		),
		{
			title: (entry) => entryTitle(t, entry),
			area: (area) => areaTitle(t, area),
			unbound: t("settings.keyboard.editor.unbound"),
		},
	);
}

const useQuitPreferenceSave = create<boolean>(() => false);

export function KeyboardSettings() {
	const t = useT();
	const preferences = quitShortcutPreferences();
	const ready = preferences?.quitPreferenceReady;
	const [loaded, setLoaded] = useState(!ready);
	useEffect(() => {
		void ready?.then(() => setLoaded(true));
	}, [ready]);
	const saving = useQuitPreferenceSave();
	const confirmQuit = useQuitPreferenceSave(() =>
		QUIT_CONFIRMATION_PREFERENCE.enabled(preferences?.getItem(QUIT_CONFIRMATION_PREFERENCE.key)),
	);
	async function changeConfirmQuit(enabled: boolean) {
		if (!preferences?.setItemConfirmed || useQuitPreferenceSave.getState()) return;
		useQuitPreferenceSave.setState(true);
		const saved = await preferences
			.setItemConfirmed(QUIT_CONFIRMATION_PREFERENCE.key, String(enabled))
			.catch(() => false);
		useQuitPreferenceSave.setState(false);
		if (!saved) toast.error(t("settings.keyboard.confirmBeforeQuittingFailed"));
	}
	const openShortcut = useKeybindingLabel("search.open");
	const doubleShift = useAppStore((state) => state.doubleShiftSearch);
	const doubleShiftReset = useClientPreferenceReset("doubleShiftSearch");
	return (
		<SettingsPage
			testId="settings-keyboard"
			title={t("settings.nav.keyboard")}
			description={
				openShortcut
					? t("settings.keyboard.intro", { shortcut: openShortcut })
					: t("settings.keyboard.introUnbound")
			}
		>
			<SettingsGroup key="search" title={t("settings.keyboard.search")} scope="device">
				<SettingsRow
					{...settingProps(t, SETTING.doubleShift)}
					control={
						<Switch
							checked={doubleShift}
							label={t("settings.keyboard.doubleShift")}
							testId="settings-double-shift"
							tabIndex={0}
							onCheckedChange={(checked) => useAppStore.getState().setDoubleShiftSearch(checked)}
						/>
					}
					reset={doubleShiftReset}
				/>
			</SettingsGroup>
			{preferences && (
				<SettingsGroup key="quit" title={t("settings.keyboard.quit")} scope="device">
					<SettingsRow
						{...settingProps(t, SETTING.confirmBeforeQuitting)}
						control={
							!loaded || saving ? (
								<span role="status">{t("common.loading")}</span>
							) : (
								<Switch
									checked={confirmQuit}
									label={t(SETTING.confirmBeforeQuitting.label)}
									testId="settings-confirm-before-quitting"
									tabIndex={0}
									onCheckedChange={changeConfirmQuit}
								/>
							)
						}
						reset={{
							changed: loaded && !saving && !confirmQuit,
							disabled: saving,
							onReset: () => changeConfirmQuit(true),
						}}
					/>
				</SettingsGroup>
			)}
			<SettingsGroup
				key="shortcuts"
				title={t("settings.keyboard.shortcuts")}
				description={t("settings.keyboard.editor.intro")}
			>
				<KeybindingEditor />
			</SettingsGroup>
		</SettingsPage>
	);
}
