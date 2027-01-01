/**
 * Tests that the web page notes its own failures: a page that can't be shown, a
 * button that fails, and data that doesn't load or save. The person sees these
 * for a moment. Without a note nobody could look into them later.
 */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppError } from "@/components/AppError";
import { collectNotes } from "@/lib/diagnostics/collect-notes";
import { queryClient } from "@/lib/queryClient";

vi.mock("@/components/auth/AuthFrame", () => ({ AuthFrame: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onClick }: React.ComponentProps<"button">) => <button onClick={onClick}>{children}</button>,
}));

const notes = collectNotes();
// A page without a browser, with a new one for each test.
let root: Root;
let page: Document;

beforeEach(() => {
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", window.document);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  page = window.document as unknown as Document;
  root = createRoot(page.getElementById("root")!);
});
afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  vi.unstubAllGlobals();
});

/**
 * The error page can be drawn several times for one error. A note for each
 * drawing would make it look like many errors.
 */
it("notes the error a broken page shows, once", async () => {
  // Arrange: an error like those that a mistake in the code causes.
  const error = new TypeError("x is undefined");
  // Act: draw the page twice with the same error.
  await act(async () => root.render(<AppError error={error} />));
  await act(async () => root.render(<AppError error={error} />));
  // Assert: the person still sees the error, and the log has it once.
  expect(page.body.textContent).toContain("x is undefined");
  expect(notes).toMatchObject([
    { area: "page", what: "the app could not be shown", details: { error: "TypeError: x is undefined" } },
  ]);
});

/**
 * The address of somebody's own server is private, and an error message can
 * repeat it. The note must say that the button failed without that message.
 */
it("notes a button that failed, and still tells the person", async () => {
  // Arrange: a desktop app that fails with the address in its message.
  Object.assign(window, { overtchatDesktop: { changeServer: async () => { throw new Error("my-server.example"); } } });
  await act(async () => root.render(<AppError error={null} />));
  // Act: press the last button, which changes the server.
  await act(async () => [...page.querySelectorAll("button")].at(-1)!.click());
  // Assert: the page says that it failed, and the note keeps the kind of the
  // error without the address.
  expect(page.querySelector('[role="alert"]')?.textContent).toBeTruthy();
  expect(notes.at(-1)).toMatchObject({ area: "desktop", what: "changing the server failed", details: { error: "Error" } });
  expect(JSON.stringify(notes)).not.toContain("my-server");
});

/**
 * What the page loads and saves through `queryClient` is noted there when it
 * fails. Of the key only its first part may be noted, because the rest can hold
 * something private.
 */
it("notes data that did not load and a change that was not saved", async () => {
  // Act: load data and save a change, and let both fail.
  const load = queryClient.fetchQuery({
    queryKey: ["chats", "private title"], retry: false, queryFn: async () => { throw new Error("HTTP 500"); },
  });
  await expect(load).rejects.toThrow("HTTP 500");
  const save = queryClient.getMutationCache()
    .build(queryClient, { mutationFn: async () => { throw new Error("private words"); } }).execute(undefined);
  await expect(save).rejects.toThrow("private words");
  // Assert: one note for each. The status of a request may be kept, other
  // messages may not.
  expect(notes).toMatchObject([
    { area: "requests", what: "loading data failed", details: { data: "chats", error: "Error: HTTP 500" } },
    { area: "requests", what: "saving a change failed", details: { error: "Error" } },
  ]);
  expect(JSON.stringify(notes)).not.toContain("private");
});
