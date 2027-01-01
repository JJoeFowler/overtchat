import React, { act } from "react";
import { I18nextProvider } from "react-i18next";
import { i18n } from "@overtchat/shared/i18n";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAgentDraft, writeAgentDraft } from "./drafts";
import { expectNote, log, startLog } from "@/testing/notes";

const native = vi.hoisted(() => ({
  server: "https://a.example",
  user: "alice",
  disk: "",
  write: vi.fn(),
  // The files a damaged one was copied to, and which of the disk's actions
  // fails in the current test.
  copies: new Map<string, string>(),
  refuses: "",
}));
vi.mock("expo-file-system", () => ({
  Paths: { document: "/documents" },
  Directory: class {
    create() {}
  },
  File: class {
    constructor(
      _folder: unknown,
      readonly name: string,
    ) {}
    copySync(to: { name: string }) {
      if (native.refuses === "copy") throw new Error("private disk is full");
      native.copies.set(to.name, native.disk);
    }
    get exists() {
      return !!native.disk;
    }
    textSync() {
      return native.disk;
    }
    writeSync(value: string) {
      if (native.refuses === "write") throw new Error("private disk is full");
      native.disk = value;
      native.write(value);
    }
  },
}));
vi.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove() {} }) },
}));
vi.mock("@/lib/api", () => ({ getApiBase: () => native.server }));
vi.mock("@/lib/auth/client", () => ({
  getAuthClient: () => ({
    useSession: () => ({ data: { user: { id: native.user } } }),
  }),
}));

let root: Root;
let current: ReturnType<typeof useAgentDraft>;
function Probe({ id }: { id: string }) {
  current = useAgentDraft(id);
  return <div>{current.draft.message}</div>;
}
beforeEach(() => {
  const { window } = parseHTML(
    '<html><body><div id="root"></div></body></html>',
  );
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", window.document);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(
    window.document.getElementById("root") as unknown as HTMLElement,
  );
  native.server = "https://a.example";
  native.user = "alice";
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("isolates delayed draft moves by their original server and account", async () => {
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <Probe id="new:scope-test" />
      </I18nextProvider>,
    ),
  );
  const old = current;
  native.server = "https://b.example";
  native.user = "bob";
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <Probe key="b" id="created:scope-test" />
      </I18nextProvider>,
    ),
  );
  await act(async () =>
    current.setDraft({ message: "Bob's draft", images: [] }, true),
  );
  await act(async () =>
    old.saveDraftToSession("created:scope-test", {
      message: "Alice's prompt",
      images: [],
    }),
  );
  expect(current.draft.message).toBe("Bob's draft");
  const stored = JSON.parse(native.disk);
  expect(
    stored[JSON.stringify(["https://a.example", "alice", "created:scope-test"])]
      .message,
  ).toBe("Alice's prompt");
  expect(
    stored[JSON.stringify(["https://b.example", "bob", "created:scope-test"])]
      .message,
  ).toBe("Bob's draft");
});

it("keeps newer drafts when an earlier submission finishes, in memory and on disk", async () => {
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <Probe id="new:revision-test" />
      </I18nextProvider>,
    ),
  );
  await act(async () =>
    current.setDraft({ message: "Original", images: [] }, true),
  );
  const submitted = current.draft;
  const old = current;
  await act(async () =>
    current.setDraft({ message: "Newer", images: [] }, true),
  );
  await act(async () =>
    old.setDraft(
      (value) => (value === submitted ? { message: "", images: [] } : value),
      true,
    ),
  );
  expect(current.draft.message).toBe("Newer");
  expect(
    JSON.parse(native.disk)[
      JSON.stringify([native.server, native.user, "new:revision-test"])
    ].message,
  ).toBe("Newer");
  await act(async () =>
    old.saveDraftToSession("created:revision-test", submitted),
  );
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <Probe key="created" id="created:revision-test" />
      </I18nextProvider>,
    ),
  );
  await act(async () =>
    current.setDraft({ message: "Follow-up", images: [] }, true),
  );
  await act(async () =>
    old.saveDraftToSession("created:revision-test", (value) =>
      value === submitted ? { message: "", images: [] } : value,
    ),
  );
  expect(current.draft.message).toBe("Follow-up");
});

it("drops the fork drafts a new fork leaves behind", () => {
  const key = (id: string, user = native.user) =>
    JSON.stringify([native.server, user, id]);
  const fork = (text: string) => ({
    message: "",
    images: [],
    forkContext: { text, launchConfig: {} },
  });
  writeAgentDraft("new:prune-test", native.user, { message: "Kept", images: [] });
  writeAgentDraft("fork:abandoned", native.user, fork("first"));
  writeAgentDraft("fork:sending", native.user, {
    ...fork("second"),
    pending: { fingerprint: "f", command: { type: "abort" } },
  });
  writeAgentDraft("fork:other-account", "bob", fork("third"));
  writeAgentDraft("fork:current", native.user, fork("fourth"));
  const stored = JSON.parse(native.disk);
  expect(stored[key("fork:abandoned")]).toBeUndefined();
  expect(stored[key("fork:current")].forkContext.text).toBe("fourth");
  expect(stored[key("fork:sending")].forkContext.text).toBe("second");
  expect(stored[key("fork:other-account", "bob")].forkContext.text).toBe("third");
  expect(stored[key("new:prune-test")].message).toBe("Kept");
});

/**
 * Starts the app again with a certain draft file on the phone. The file is read
 * only once per start, so each test about a damaged one needs a start of its
 * own.
 *
 * @param disk - What the draft file holds.
 * @returns The function that a chat uses to hand a draft to an agent session.
 */
async function restart(disk: string) {
  vi.resetModules();
  startLog();
  native.disk = disk;
  native.copies.clear();
  native.refuses = "";
  return (await import("./drafts")).writeAgentDraft;
}

/** A new draft, saved after the start. */
const draft = { message: "New", images: [] };

/**
 * A crash while saving can cut the file off. Without a copy, the next save
 * would replace it, and with it every draft of every session, without a word.
 */
it("keeps a damaged file beside the drafts before it is replaced, once", async () => {
  // Arrange: a cut file with something typed in it, and a copy from an earlier
  // accident that must not be lost either.
  const write = await restart('{"private words');
  native.copies.set("drafts-damaged-1.json", "an earlier one");

  // Act: save twice, since only the first save has a damaged file in front of
  // it.
  expect(write("new:damaged", native.user, draft)).toBe(true);
  expect(write("new:damaged", native.user, draft)).toBe(true);

  // Assert: one new copy with the old text, the new draft is on the disk, and
  // the note doesn't quote what was typed.
  expect([...native.copies.values()]).toEqual(["an earlier one", '{"private words']);
  expect(Object.values(JSON.parse(native.disk))).toEqual([draft]);
  expectNote("agents", "could not read the saved drafts", { error: "SyntaxError: " });
  expect(JSON.stringify(log())).not.toContain("private");
});

/**
 * Keeping the damaged file is a favor. If it fails, for example on a full disk,
 * it must not stop somebody from saving what they write now.
 */
it("saves new drafts although the damaged file can't be kept", async () => {
  // Arrange: a damaged file, and a disk that refuses the copy only.
  const write = await restart("{");
  native.refuses = "copy";

  // Act and Assert: the save itself works and says so.
  expect(write("new:damaged", native.user, draft)).toBe(true);

  // Assert: the draft is on the disk, and the failed copy is noted without the
  // disk's message.
  expect(Object.values(JSON.parse(native.disk))).toEqual([draft]);
  expectNote("agents", "could not keep the damaged drafts", { error: "Error: " });
  expect(JSON.stringify(log())).not.toContain("private");
});

/**
 * The counterpart: a normal start must not fill the phone with copies, one for
 * each start.
 */
it("makes no copy of a file it can read", async () => {
  // Arrange: a file that is fine and holds no drafts.
  const write = await restart("{}");

  // Act: save a draft.
  expect(write("new:fine", native.user, draft)).toBe(true);

  // Assert: no copy and no note.
  expect(native.copies.size).toBe(0);
  expect(log()).toEqual([]);
});

/**
 * The screen shows a warning only if it is told. A save that failed in silence
 * would lose the text at the next start.
 */
it("notes drafts that can't be saved, and says so", async () => {
  // Arrange: a good file, and a disk that refuses to write.
  const write = await restart("{}");
  native.refuses = "write";

  // Act and Assert: the answer is `false`, which is what the screen looks at.
  expect(write("new:full", native.user, draft)).toBe(false);

  // Assert: the log knows too, without the disk's message.
  expectNote("agents", "could not save the drafts", { error: "Error: " });
  expect(JSON.stringify(log())).not.toContain("private");
});
