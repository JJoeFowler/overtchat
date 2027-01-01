import { Directory, File, Paths } from "expo-file-system";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { AppState } from "react-native";
import type {
  AgentForkContext,
  AgentPromptImage,
  AgentSessionCommand,
} from "@overtchat/agent-bridge";
import { getApiBase } from "@/lib/api";
import { getAuthClient } from "@/lib/auth/client";
import { noteErrorKind } from "@/lib/noteFailures";

export type DraftImage = AgentPromptImage & { size: number; uri: string };
export type AgentDraft = {
  message: string;
  images: DraftImage[];
  forkContext?: AgentForkContext;
  pending?: { fingerprint: string; command: AgentSessionCommand };
};
const empty: AgentDraft = { message: "", images: [] };
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const directory = new Directory(Paths.document, "agent-drafts");
const file = new File(directory, "drafts.json");
let drafts: Record<string, AgentDraft> | undefined;

/** The file could not be read, and still holds what was in it. */
let damaged = false;

/**
 * Gives the drafts of all agent sessions, read from the file the first time and
 * from memory after that. Every use goes through here, so the file is read once
 * per start of the app, and all screens share one object.
 *
 * A file that can't be read counts as empty, so the person can go on writing.
 * It is noted without its text, and marked as damaged, because the next save
 * would otherwise destroy the only copy of what somebody typed.
 *
 * @returns The drafts by key: the server, the account and the session as one
 *   JSON text. The caller may change the object itself.
 */
function read() {
  if (!drafts) {
    try {
      drafts = file.exists ? JSON.parse(file.textSync()) : {};
    } catch (error) {
      noteErrorKind("agents", "could not read the saved drafts", error);
      drafts = {};
      damaged = true;
    }
  }
  return drafts!;
}

/**
 * Copies a damaged draft file to a name of its own, with the time in it, before
 * the next save replaces it. It does so once; the file is readable again after
 * that save. If the copy can't be made, that is noted and the save goes on: new
 * drafts are worth more than an unreadable old file.
 */
function keepDamagedFile() {
  if (!damaged) return;
  damaged = false;
  try {
    file.copySync(new File(directory, `drafts-damaged-${Date.now()}.json`));
  } catch (error) {
    noteErrorKind("agents", "could not keep the damaged drafts", error);
  }
}

/**
 * Writes all drafts to the file. The text is made first, so that an error there
 * leaves the old file as it was. Then the folder is created if needed, a
 * damaged file is put aside, and the drafts are written.
 *
 * @returns Whether it worked. `false` when the phone's storage refused, which
 *   is noted without the message, as that can name a file; the screen then says
 *   that the draft isn't saved. In memory it is still there.
 */
function persist(): boolean {
  try {
    const text = JSON.stringify(read());
    directory.create({ intermediates: true, idempotent: true });
    keepDamagedFile();
    file.writeSync(text);
    return true;
  } catch (error) {
    noteErrorKind("agents", "could not save the drafts", error);
    return false;
  }
}

/**
 * A fork's draft is reachable only from the screen its fork opened, so starting
 * another fork drops the ones left behind for the same server and account. A
 * draft whose send is still in flight stays.
 */
function dropOtherForkDrafts(key: string) {
  const [server, userId, id] = JSON.parse(key) as [string, unknown, string];
  if (!id.startsWith("fork:")) return;
  const all = read();
  for (const other of Object.keys(all)) {
    if (other === key || all[other]!.pending) continue;
    const [otherServer, otherUserId, otherId] = JSON.parse(other) as [
      string,
      unknown,
      unknown,
    ];
    if (
      otherServer === server &&
      otherUserId === userId &&
      typeof otherId === "string" &&
      otherId.startsWith("fork:")
    )
      delete all[other];
  }
}

/**
 * Stores a draft for a screen that is about to open. The chat screen uses this
 * to pass a handoff's context to the new agent session before navigating.
 */
export function writeAgentDraft(
  id: string,
  userId: string | null | undefined,
  next: AgentDraft,
): boolean {
  const key = JSON.stringify([getApiBase(), userId, id]);
  read()[key] = next;
  dropOtherForkDrafts(key);
  listeners.forEach((listener) => listener());
  return persist();
}

export function useAgentDraft(id: string) {
  const { t } = useTranslation();
  const session = getAuthClient().useSession();
  const server = getApiBase();
  const key = JSON.stringify([server, session.data?.user.id, id]);
  const draft = useSyncExternalStore(
    subscribe,
    () => read()[key] ?? empty,
    () => empty,
  );
  const [hasStorageError, setHasStorageError] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function flush() {
    clearTimeout(timer.current);
    setHasStorageError(!persist());
  }
  function setDraft(
    next: AgentDraft | ((draft: AgentDraft) => AgentDraft),
    immediate = false,
  ) {
    const value =
      typeof next === "function" ? next(read()[key] ?? empty) : next;
    if (
      !value.message &&
      !value.images.length &&
      !value.pending &&
      !value.forkContext
    )
      delete read()[key];
    else read()[key] = value;
    listeners.forEach((listener) => listener());
    clearTimeout(timer.current);
    if (immediate) flush();
    else timer.current = setTimeout(flush, 300);
  }
  useEffect(() => {
    const listener = AppState.addEventListener("change", (state) => {
      if (state !== "active") flush();
    });
    return () => {
      listener.remove();
      flush();
    };
    // Drafts are scoped to both the selected server and the signed-in user.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  function saveDraftToSession(
    sessionId: string,
    next: AgentDraft | ((draft: AgentDraft) => AgentDraft),
  ) {
    const targetKey = JSON.stringify([
      server,
      session.data?.user.id,
      sessionId,
    ]);
    const value =
      typeof next === "function" ? next(read()[targetKey] ?? empty) : next;
    if (
      !value.message &&
      !value.images.length &&
      !value.pending &&
      !value.forkContext
    )
      delete read()[targetKey];
    else {
      read()[targetKey] = value;
      dropOtherForkDrafts(targetKey);
    }
    listeners.forEach((listener) => listener());
    flush();
  }
  const storageError = hasStorageError
    ? t("agents.mobile.errors.draftSaveFailed")
    : undefined;
  return { draft, setDraft, storageError, saveDraftToSession };
}
