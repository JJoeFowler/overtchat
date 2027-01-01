import { afterEach, expect, it, vi } from "vitest";
import { collectNotes, expectNote } from "@/lib/diagnostics/collect-notes";
import { keepDraft } from "./keep-draft";

const notes = collectNotes();
afterEach(() => vi.unstubAllGlobals());

/**
 * The caller has to know whether the next page will find the text, so that it
 * can say so or go on without it. Catches: letting the storage's error out, and
 * a note that carries the text.
 */
it("says when the browser has no room for a text, and notes how long it was", () => {
  const setItem = vi.fn();
  vi.stubGlobal("window", { sessionStorage: { setItem } });
  expect(keepDraft("key", "private words")).toBe(true);
  expect(setItem).toHaveBeenCalledExactlyOnceWith("key", "private words");
  expect(notes).toEqual([]);

  setItem.mockImplementation(() => {
    throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
  });
  expect(keepDraft("key", "private words")).toBe(false);
  expectNote(notes, "storage", "keeping a text for the next page failed", { length: 13 });
  expect(JSON.stringify(notes)).not.toContain("private words");
});
