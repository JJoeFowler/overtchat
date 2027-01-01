/**
 * Stands in for the device and for the app's own modules, in tests that only
 * ask what a screen does when something fails. Components keep their props, so
 * a test can call a handler directly, and mutations fail unless told otherwise.
 *
 * A module is replaced as a whole with `fakeModule`, which makes up whatever is
 * asked of it. That keeps a test about one failure from describing dozens of
 * modules, but it also means that these tests say nothing about how a screen
 * looks or works when all is well.
 */

import React, { act, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { parseHTML } from "linkedom";
import { vi } from "vitest";
import { i18n } from "@overtchat/shared/i18n";

/**
 * What a component was given. The types are lost on the way through the fakes.
 */
type Props = Record<string, unknown> & { children?: unknown };

/** One drawing of one component. */
type Drawn = { name: string; props: Props };

/**
 * The error that everything here fails with. Its message stands for something
 * private, so a note that contains "private words" has leaked, and its type and
 * code are unusual enough that a note with them can only come from it.
 */
export const failure = Object.assign(new RangeError("private words"), { code: "E_TEST" });

/**
 * Fails the way an asynchronous call to the device or the server does.
 *
 * @throws `failure`, always.
 */
export const fail = async () => {
  throw failure;
};

/** What the tests set and read. `reset` empties it. */
export const fakes = {
  /** Every drawing of every fake component, oldest first. */
  drawn: [] as Drawn[],
  /**
   * What a hook or function answers, by name, for this test. A function is
   * called with the arguments; anything else is the answer itself.
   */
  answers: {} as Record<string, unknown>,
  /** Every call of a function that isn't in `standard`, oldest first. */
  calls: [] as { name: string; args: unknown[] }[],
};

/**
 * The components made so far, by name. The same name must give the same
 * component, or React would take every drawing for a new one and forget the
 * state below it.
 */
const components = new Map<string, unknown>();

/**
 * Makes a component that draws only what is inside it, and remembers its props
 * each time.
 *
 * Children are drawn as they are, or called as `Pressable` does with a state. A
 * list draws its header and its items, or what it shows when it is empty, since
 * handlers are often down there. Asking the component for a part with a capital
 * letter, as in `Drawer.Screen`, gives another fake component with that whole
 * name; anything else is read from the function itself, because React does that
 * too.
 *
 * @param name - The name that `props` finds it by.
 * @returns The component, the same one for the same name.
 */
function component(name: string): unknown {
  let made = components.get(name);
  if (!made) {
    // Remembers the drawing first, so that it is there even if a child fails.
    const Fake = (props: Props) => {
      fakes.drawn.push({ name, props });
      const { children, ListHeaderComponent, ListEmptyComponent, data, renderItem } = props;
      const inner = typeof children === "function" ? children({ pressed: false }) : children;
      return (
        <>
          {ListHeaderComponent as ReactNode}
          {inner as ReactNode}
          {Array.isArray(data) && typeof renderItem === "function"
            ? data.map((item, index) => (
                <React.Fragment key={index}>{renderItem({ item, index })}</React.Fragment>
              ))
            : null}
          {Array.isArray(data) && data.length === 0 ? (ListEmptyComponent as ReactNode) : null}
        </>
      );
    };
    made = new Proxy(Fake, {
      get: (target, key, receiver) =>
        typeof key === "string" && /^[A-Z]/.test(key)
          ? component(`${name}.${key}`)
          : Reflect.get(target, key, receiver),
    });
    components.set(name, made);
  }
  return made;
}

/**
 * A query or mutation: nothing loaded yet, and every change fails, through the
 * callback as well as through the promise.
 *
 * @param more - Fields to replace, such as `data` for a query that has loaded.
 */
export function failing(more: object = {}) {
  return {
    data: undefined,
    error: null,
    isPending: false,
    isFetching: false,
    refetch: async () => {},
    mutate: (_: unknown, options?: { onError?: (error: unknown) => void }) =>
      options?.onError?.(failure),
    mutateAsync: fail,
    ...more,
  };
}

/**
 * What components need in order to be drawn at all, such as colors and sizes.
 * Tests can replace them through `fakes.answers`, but don't have to know them.
 */
const standard: Record<string, unknown> = {
  useTheme: () => ({ colors: {}, radii: {}, fonts: {}, scheme: "light" }),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  useWindowDimensions: () => ({ width: 400, height: 800 }),
  useHeaderHeight: () => 0,
  useKeyboardState: () => 0,
  useIsFocused: () => true,
  useFocusEffect: () => {},
  useNavigation: () => ({ setParams() {}, setOptions() {}, addListener: () => () => {} }),
  useMeasuredPopoverAnchor: () => ({ anchorRef: { current: null }, visible: true, open() {}, close() {} }),
  useFormatLocale: () => "en",
  useStableEvent: (handler: unknown) => handler,
  useServerUrl: () => "https://chat.example",
  getServerUrl: () => "https://chat.example",
  getApiBase: () => "https://chat.example",
  useAuthCookie: () => "session=test",
  I18nProvider: ({ children }: { children: ReactNode }) => children,
};

/**
 * Makes up one member of a fake module from its name alone. In this order:
 *
 * 1. A name in `standard` gives that function, unless the test has an answer
 *    for it.
 * 2. A capital letter means a component.
 * 3. Anything else is a function that remembers its calls. It gives the test's
 *    answer, or `failing()` for a hook, or nothing.
 *
 * The answer is looked up when the function is called, not when it is made,
 * because the modules are loaded once and the answers change with each test.
 *
 * @param name - What the code under test imports.
 */
function member(name: string): unknown {
  if (name in standard && name !== "I18nProvider") {
    return (...args: unknown[]) =>
      (name in fakes.answers ? (fakes.answers[name] as (...args: unknown[]) => unknown) : (standard[name] as (...args: unknown[]) => unknown))(...args);
  }
  if (name in standard) return standard[name];
  if (/^[A-Z]/.test(name)) return component(name);
  return (...args: unknown[]) => {
    fakes.calls.push({ name, args });
    if (name in fakes.answers) {
      const answer = fakes.answers[name];
      return typeof answer === "function" ? answer(...args) : answer;
    }
    return name.startsWith("use") ? failing() : undefined;
  };
}

/**
 * A module that has whatever is asked of it, except what is given here. What it
 * makes up stays the same for the rest of the test file, as with a real module.
 *
 * It claims to have every name but "then". With that one it would look like a
 * promise, and the `await` in the import would wait for it forever.
 *
 * @param given - Real or special members, by name.
 * @returns The module, for `vi.mock`.
 */
export function fakeModule(given: Record<string, unknown> = {}): Record<string, unknown> {
  const made = new Map<string | symbol, unknown>(Object.entries(given));
  return new Proxy({} as Record<string, unknown>, {
    has: (_, key) => key !== "then",
    get: (_, key) => {
      if (typeof key !== "string" || key === "then" || key === "__esModule") return undefined;
      if (!made.has(key)) made.set(key, key === "default" ? component("Default") : member(key));
      return made.get(key);
    },
  });
}

/**
 * React Native as a fake module. The parts named here are those that components
 * use without a hook. Opening links and sharing fail; `Alert.alert` only
 * remembers what it was given.
 *
 * @param given - Parts to replace, such as `Platform` for an iPhone.
 */
export const reactNative = (given: Record<string, unknown> = {}) =>
  fakeModule({
    StyleSheet: { create: (value: unknown) => value, hairlineWidth: 1, absoluteFill: {} },
    Platform: { OS: "android", select: (options: { default?: unknown }) => options.default },
    Animated: {
      Value: class {
        setValue() {}
      },
      View: component("View"),
      ...Object.fromEntries(["timing", "sequence", "loop"].map((name) => [name, () => ({ start() {}, stop() {} })])),
    },
    AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
    Keyboard: { dismiss() {}, addListener: () => ({ remove() {} }) },
    Linking: { openURL: vi.fn(fail), openSettings: vi.fn(fail) },
    Share: { share: vi.fn(fail) },
    Alert: { alert: vi.fn() },
    AccessibilityInfo: {
      isScreenReaderEnabled: vi.fn(async () => false),
      addEventListener: () => ({ remove() {} }),
    },
    ...given,
  });

/** Where React draws, while something is drawn. */
let root: Root | undefined;

/** The element it draws into, which holds the text. */
let container: HTMLElement;

/**
 * Draws a screen, or draws something else in its place, and waits until its
 * effects have run. Drawing the same component again gives it new props but
 * keeps its state, and `null` takes everything away.
 *
 * @param node - What to draw.
 */
export async function show(node: ReactNode): Promise<void> {
  if (!root) prepare();
  await act(async () => root!.render(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>));
}

/**
 * Sets up a page for React to draw on, made by linkedom because these tests
 * don't run in a browser. React looks for `window` and `document` globally.
 * `IS_REACT_ACT_ENVIRONMENT` tells it that `act` is used, without which it
 * would warn at every change.
 */
function prepare(): void {
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
  for (const [key, value] of Object.entries({
    window,
    document: window.document,
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) vi.stubGlobal(key, value);
  container = window.document.getElementById("root") as unknown as HTMLElement;
  root = createRoot(container);
}

/**
 * Takes the screen away and forgets everything about the test. Call it after
 * each one. Unmounting comes first, because clean-up code may still use the
 * page and the answers.
 */
export async function reset(): Promise<void> {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  fakes.drawn = [];
  fakes.answers = {};
  fakes.calls = [];
  vi.unstubAllGlobals();
}

/** All text on the screen, for checking what the person is told. */
export const shownText = () => container.textContent ?? "";

/**
 * Finds the text inside what a component was given as children, without drawing
 * it.
 *
 * @param node - Children of any kind.
 * @returns The text, joined without spaces. Empty for components that make
 *   their own text.
 */
function textIn(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textIn).join("");
  return React.isValidElement(node) ? textIn((node as ReactElement<Props>).props.children) : "";
}

/** A label, title or text to find a component by, or a check on it. */
type Label = string | ((shown: string) => boolean);

/**
 * The props a component was last drawn with, so that a test can call its
 * handlers. The last drawing counts, because an older one holds handlers with
 * an older state.
 *
 * @param name - The component's name.
 * @param label - Which one, if there are several. It is compared with the
 *   accessibility label, the label, the title and the text inside.
 * @throws If there was none. The error lists what was drawn, as the usual
 *   reason is a label that changed.
 */
export function props(name: string, label?: Label): Record<string, (...args: never[]) => unknown> {
  // A text has to be equal as a whole; a function decides for itself.
  const matches = (shown: unknown) =>
    typeof shown === "string" && (typeof label === "function" ? label(shown) : shown === label);
  // Everything by which a person, or a screen reader, would recognize it.
  const labels = ({ accessibilityLabel, label, title, children }: Props) => [accessibilityLabel, label, title, textIn(children)];
  const found = fakes.drawn.findLast(
    (entry) => entry.name === name && (label === undefined || labels(entry.props).some(matches)),
  );
  if (!found) {
    const known = fakes.drawn.map((entry) => `${entry.name} ${labels(entry.props).find(Boolean)}`);
    throw new Error(`${name} ${label ?? ""} was not drawn, only:\n${[...new Set(known)].join("\n")}`);
  }
  return found.props as never;
}

/**
 * Calls a handler the way the device would, and waits for what follows. The few
 * milliseconds are for promises that the handler starts but doesn't return.
 *
 * @param name - The component's name.
 * @param handler - The prop to call, such as "onSubmit".
 * @param args - What the handler is given.
 * @param label - Which component, as for `props`.
 */
export async function use(name: string, handler: string, args: unknown[] = [], label?: Label): Promise<void> {
  await act(async () => {
    props(name, label)[handler](...(args as never[]));
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
}

/**
 * Taps something, found by its label.
 *
 * @param label - As for `props`.
 * @param name - The component, if it isn't a plain `Pressable`.
 */
export const press = (label: Label, name = "Pressable") => use(name, "onPress", [], label);

/**
 * How a made-up function was called.
 *
 * @param name - The function's name, whichever module it was in.
 * @returns The arguments of each call, oldest first.
 */
export const called = (name: string) => fakes.calls.filter((call) => call.name === name).map((call) => call.args);

/**
 * The navigation library as a fake module. Its router must be one object that
 * can be called from outside of a component, so it is given and not made up.
 */
export const router = () =>
  fakeModule({ router: { push: vi.fn(), navigate: vi.fn(), replace: vi.fn(), back: vi.fn(), setParams: vi.fn(), canGoBack: () => false } });

/**
 * The error reporter as a fake module. `wrap` has to give the component back,
 * or the app's root would draw nothing.
 */
export const sentry = () =>
  fakeModule({
    captureException: vi.fn(),
    reactNavigationIntegration: () => ({ registerNavigationContainer() {} }),
    wrap: (value: unknown) => value,
  });

/**
 * The real module, except for functions a test gives an answer for. For modules
 * with much logic that a screen depends on, where making everything up would
 * leave nothing to draw. Components and classes, which start with a capital
 * letter, always stay real.
 *
 * @param real - The real module.
 * @returns The module, for `vi.mock`. Whether there is an answer is asked at
 *   each call, so it can change within a test file.
 */
export function partly(real: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(real).map(([name, value]) => [
      name,
      typeof value !== "function" || /^[A-Z]/.test(name)
        ? value
        : (...args: unknown[]) => {
            const answer = fakes.answers[name];
            if (answer === undefined) return value(...args);
            return typeof answer === "function" ? answer(...args) : answer;
          },
    ]),
  );
}
