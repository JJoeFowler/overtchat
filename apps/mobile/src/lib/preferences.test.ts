/**
 * Tests of what the app does when the phone can't store a preference. Secure
 * storage can fail, for example when its key was lost, and if that error came
 * through, a tap on a setting could end the app. All preference modules make
 * the same promise, so the same checks run over each of them, through the hook
 * that a component uses and the function that a settings page calls.
 */

import { beforeEach, expect, it, vi } from "vitest";
import { expectNote, log, startLog } from "@/testing/notes";

// The phone's secure storage, whose three calls each test makes fail as it
// needs.
const store = vi.hoisted(() => ({
  getItem: vi.fn(),
  setItem: vi.fn(),
  deleteItemAsync: vi.fn(),
}));
vi.mock("expo-secure-store", () => store);
vi.mock("expo-localization", () => ({ getLocales: () => [{ languageTag: "en-US" }] }));
/**
 * Stands for a component that must be drawn again when the preference changes.
 */
const listener = vi.hoisted(() => vi.fn());
// Reads a preference as a component would, and listens for its changes, without
// needing to draw anything.
vi.mock("react", () => ({
  useSyncExternalStore: (subscribe: (listener: () => void) => void, read: () => unknown) => {
    subscribe(listener);
    return read();
  },
}));

/**
 * One preference in the same form for all modules: the key it is saved under,
 * how a component reads it, and how a settings page changes it.
 */
type Preference = { key: string; read(): unknown; set(value: unknown): void };

/**
 * Puts the parts of a `Preference` together. The type of the value is given up
 * here, because the tables below hold values of all kinds.
 *
 * @param key - The key it is saved under.
 * @param read - The module's hook, or a part of what it returns.
 * @param set - The module's function that changes it.
 */
const preference = (key: string, read: () => unknown, set: (value: never) => void): Preference => ({
  key,
  read,
  set: set as (value: unknown) => void,
});

// Storage starts empty and refuses every change. The modules read it while they
// load, so each test loads them anew.
beforeEach(() => {
  vi.resetModules();
  startLog();
  listener.mockReset();
  store.getItem.mockReset().mockReturnValue(null);
  store.setItem.mockReset().mockImplementation(() => {
    throw new Error("Could not encrypt the value");
  });
  store.deleteItemAsync.mockReset().mockRejectedValue(new Error("Could not delete the value"));
});

/**
 * Every preference module, loaded only when a test asks for it, after that test
 * has decided how storage behaves.
 */
const modules = {
  theme: async () => {
    const { useThemePref, setThemePref } = await import("./appearance");
    return preference("overtchat.themePref", useThemePref, setThemePref);
  },
  font: async () => {
    const { useFontPref, setFontPref } = await import("./fontPref");
    return preference("overtchat.fontPref", useFontPref, setFontPref);
  },
  language: async () => {
    const { useLanguagePref, setLanguagePref } = await import("./languagePref");
    return preference("overtchat.languagePref", useLanguagePref, setLanguagePref);
  },
  accent: async () => {
    const { useAccentPref, setAccentPref } = await import("./accentPref");
    return preference("overtchat.accentPref", useAccentPref, setAccentPref);
  },
  sidebar: async () => {
    const { useTabletSidebarPinned, setTabletSidebarPinned } = await import("./sidebarPref");
    return preference("overtchat.tabletSidebarPinned", useTabletSidebarPinned, setTabletSidebarPinned);
  },
  search: async () => {
    const { useWebSearchEnabled, setWebSearchEnabled } = await import("./toolPreferences");
    return preference("overtchat_web_search_enabled", useWebSearchEnabled, setWebSearchEnabled);
  },
  cards: async () => {
    const { useOpenUIEnabled, setOpenUIEnabled } = await import("./toolPreferences");
    return preference("overtchat_openui_enabled", useOpenUIEnabled, setOpenUIEnabled);
  },
  meter: async () => {
    const { useChatPreferences, setChatPreferences } = await import("./chatPreferences");
    return preference(
      "overtchat.chatDisplay",
      () => useChatPreferences().contextMeter,
      (contextMeter) => setChatPreferences({ contextMeter }),
    );
  },
  reasoning: async () => {
    const { useReasoningLevels, setReasoningLevel } = await import("./reasoningPreferences");
    return preference(
      "overtchat.reasoningLevels",
      () => useReasoningLevels().model,
      (level) => setReasoningLevel("model", level),
    );
  },
};

// Every preference with a value that isn't its default. If one module threw, or
// went back to the old value, tapping that setting would end the app or seem to
// do nothing.
it.each<[keyof typeof modules, unknown]>([
  ["theme", "dark"],
  ["font", "inter"],
  ["language", "de"],
  ["accent", "blue"],
  ["sidebar", false],
  ["search", false],
  ["cards", true],
  ["meter", false],
  ["reasoning", "high"],
])("keeps the chosen %s until the app closes when it can't be saved", async (name, value) => {
  // Arrange: a phone where nothing was saved, and a value that differs from the
  // current one, so that a change is seen.
  const { key, read, set } = await modules[name]();
  expect(read()).not.toBe(value);

  // Act and Assert: choosing it doesn't throw, although storage refuses.
  expect(() => set(value)).not.toThrow();

  // Assert: the choice counts and the screen is told once. The one note names
  // the key, which rules out that a module swallows the error silently.
  expect(read()).toBe(value);
  expect(listener).toHaveBeenCalledTimes(1);
  expectNote("settings", "could not save a preference", { key, error: "Error: Could not encrypt the value" });
  expect(log()).toHaveLength(1);
});

// The modules that store their default by removing the saved value, which is
// another call and can fail by itself. Its error arrives later, as a promise,
// where a missing catch would show only as an error nobody caught.
it.each<[keyof typeof modules, unknown, unknown]>([
  ["theme", "dark", "system"],
  ["font", "inter", "plus-jakarta"],
  ["language", "de", "system"],
  ["search", false, true],
  ["cards", true, false],
])("goes back to the default %s when the saved one can't be cleared", async (name, value, fallback) => {
  // Arrange: storage that accepts a value but can't remove one, and a choice
  // that isn't the default.
  const { read, set } = await modules[name]();
  store.setItem.mockReset();
  set(value);

  // Act: go back to the default.
  set(fallback);

  // Assert: the default counts at once, and the failure is noted once the
  // promise has had its turn.
  expect(read()).toBe(fallback);
  await Promise.resolve();
  expectNote("settings", "could not clear a saved preference", { error: "Error: Could not delete the value" });
});

// Reading happens while the app loads, so an error there leaves a blank screen.
// One module for each way of reading: the shared function, and the two modules
// that read by themselves.
it.each<[keyof typeof modules, string]>([
  ["theme", "could not read a saved preference"],
  ["meter", "could not read the chat preferences"],
  ["sidebar", "could not read whether the sidebar is pinned"],
])("starts with the default %s when nothing can be read", async (name, what) => {
  // Arrange: the default, learned from a phone where nothing was saved, and
  // then a store that can't be read at all.
  const usual = (await modules[name]()).read();
  vi.resetModules();
  store.getItem.mockImplementation(() => {
    throw new Error("Could not decrypt the value");
  });

  // Act and Assert: loading the module doesn't throw, it gives the default, and
  // the log says which setting it was about.
  expect((await modules[name]()).read()).toBe(usual);
  expectNote("settings", what, { error: "Error: Could not decrypt the value" });
});

/**
 * Storage can work and still give back half a text. That is a different failure
 * from the ones above, inside the module's own parsing.
 */
it("starts without reasoning levels when the saved ones are damaged", async () => {
  // Arrange: a text that was cut off.
  store.getItem.mockReturnValue("{");

  // Act and Assert: loading gives no level for the model, and the note says
  // that the text was damaged and not that reading failed.
  expect((await modules.reasoning()).read()).toBeUndefined();
  expectNote("settings", "the saved reasoning levels are damaged", { error: expect.stringMatching(/^SyntaxError/) });
});
