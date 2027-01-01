import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { i18n } from "@overtchat/shared/i18n";
import { parseHTML } from "linkedom";
import { vi } from "vitest";

/**
 * Stands in for a component's surroundings, in tests that ask what it does when
 * something fails. The phone app has the same helpers in `src/testing`.
 *
 * Whatever a component draws or calls comes from `fakeModule`: a name with a
 * capital letter is an element that keeps its props and draws its children, so
 * a test can call a handler directly. Any other name is a function that answers
 * what `fakes.answers` has for it. Without an answer, a hook gives an empty
 * object and any other function nothing.
 */

/** What a faked element was drawn with. */
type Props = Record<string, unknown> & { children?: unknown };

/** What the current test has seen, and what it wants its fakes to answer. `reset` empties it. */
export const fakes = {
  /** Everything drawn since the last `reset`, oldest first. */
  drawn: [] as { name: string; props: Props }[],
  /** What a hook or function answers, by name: a value, or a function to call. */
  answers: {} as Record<string, unknown>,
  /** Every call of a faked function or hook since the last `reset`, oldest first. */
  calls: [] as { name: string; args: unknown[] }[],
};

/** The faked elements by name. They stay for the whole file. */
const components = new Map<string, unknown>();

/**
 * An element by that name, the same one every time, so that React doesn't take
 * it for another one and draw it anew. It also draws what `render` holds, and
 * leaves out children that are a function.
 */
function component(name: string): unknown {
  let made = components.get(name);
  if (!made) {
    const Fake = (props: Props) => {
      fakes.drawn.push({ name, props });
      const { children, render } = props;
      return (
        <>
          {React.isValidElement(render) ? render : null}
          {(typeof children === "function" ? null : children) as ReactNode}
        </>
      );
    };
    // `Menu.Item` and the like are elements too.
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
 * What a faked module has under a name: an element for a name like `Dialog`, and
 * a function that keeps its calls for any other. The answer is looked up when the
 * function is called, so a test can set it after the import.
 */
function member(name: string): unknown {
  if (/^[A-Z][a-z]/.test(name)) return component(name);
  return (...args: unknown[]) => {
    fakes.calls.push({ name, args });
    const answer = fakes.answers[name];
    if (name in fakes.answers) return typeof answer === "function" ? answer(...args) : answer;
    return name.startsWith("use") ? {} : undefined;
  };
}

/**
 * Makes a module for `vi.mock` that has whatever is asked of it.
 *
 * It has no `then`, because an import would otherwise take it for a promise and
 * wait for ever.
 *
 * @param given - Real parts, which are used in place of fakes.
 */
export function fakeModule(given: Record<string, unknown> = {}): Record<string, unknown> {
  const made = new Map<string, unknown>(Object.entries(given));
  return new Proxy({} as Record<string, unknown>, {
    has: (_, key) => key !== "then",
    get: (_, key) => {
      if (typeof key !== "string" || key === "then" || key === "__esModule") return undefined;
      if (!made.has(key)) made.set(key, member(key));
      return made.get(key);
    },
  });
}

let root: Root | undefined;
let container: HTMLElement;

/**
 * Draws a component on an empty page, or draws something else in its place. The
 * page is made at the first call after a `reset`.
 */
export async function show(node: ReactNode): Promise<void> {
  if (!root) {
    const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
    vi.stubGlobal("window", window);
    vi.stubGlobal("document", window.document);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = window.document.getElementById("root") as unknown as HTMLElement;
    root = createRoot(container);
  }
  await act(async () => root!.render(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>));
}

/**
 * Removes the page and forgets what was drawn, called and answered. It also takes
 * back every global that a test has replaced. Call it after each test.
 */
export async function reset(): Promise<void> {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  fakes.drawn = [];
  fakes.answers = {};
  fakes.calls = [];
  vi.unstubAllGlobals();
}

/** All text on the page. Needs a page that `show` has made. */
export const shownText = () => container.textContent ?? "";

/** The arguments of each call of a faked function. */
export const called = (name: string) =>
  fakes.calls.filter((call) => call.name === name).map((call) => call.args);

/** The words inside an element, without drawing it. */
function textIn(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textIn).join("");
  return React.isValidElement(node) ? textIn((node as React.ReactElement<Props>).props.children) : "";
}

/**
 * Calls a handler the way the browser would, and waits 5 milliseconds for what
 * follows. It takes the element that was drawn last, so its handler is the
 * current one.
 *
 * @param name - The element, such as `Button` or `Menu.Item`.
 * @param handler - The prop with the handler, such as `onClick`.
 * @param label - The element's `aria-label` or its text, when there are several.
 * @param args - What the handler gets.
 * @throws {Error} When no such element was drawn. The message lists what was.
 */
export async function use(name: string, handler: string, label?: string, args: unknown[] = []): Promise<void> {
  const found = fakes.drawn.findLast((entry) => entry.name === name && typeof entry.props[handler] === "function" &&
    (label === undefined || [entry.props["aria-label"], textIn(entry.props.children)].includes(label)));
  if (!found) {
    const known = fakes.drawn.map((entry) => `${entry.name} ${entry.props["aria-label"] ?? textIn(entry.props.children)}`);
    throw new Error(`${name} ${label ?? ""} was not drawn, only:\n${[...new Set(known)].join("\n")}`);
  }
  await act(async () => {
    (found.props[handler] as (...args: unknown[]) => unknown)(...args);
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
}
