import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@overtchat/shared/i18n";
import { AccountMenu } from "@/components/AccountMenu";
import { ConnectionsPanel } from "@/components/settings/connections/ConnectionsPanel";
import { UsersPanel } from "@/components/settings/users/UsersPanel";
import { collectNotes, expectNote } from "@/lib/diagnostics/collect-notes";
import { called, fakes, reset, show, shownText, use } from "@/lib/testing/fakes";

// Buttons that ask the server or the browser for something, with both standing
// in. Each test causes the failure, then reads the log and the page.
const { auth } = vi.hoisted(() => ({ auth: { signOut: vi.fn(), removeUser: vi.fn() } }));
vi.mock("@base-ui/react/dialog", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@base-ui/react/menu", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@base-ui/react/popover", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@base-ui/react/alert-dialog", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@tanstack/react-router", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@tanstack/react-query", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/ui/button", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/ui/select", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/ui/toast", async () => {
  const { fakeModule } = await import("@/lib/testing/fakes");
  return { toast: fakeModule() };
});
vi.mock("@/components/ProfileAvatar", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/MobileAppDialog", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/DesktopUpdateAction", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/UpdateActionTooltip", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/sidebar-context", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/I18nProvider", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/settings/SettingsRows", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/settings/users/AddUserDialog", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/settings/users/ResetPasswordDialog", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/settings/users/ResetTwoFactorDialog", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/settings/connections/AddAgentWorkspaceDialog", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/agents/AgentWorktreeRemovalDetails", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/users", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/auth", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/appUpdate", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/agentConnections", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/queries/agentWorkspaces", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/useDesktopUpdate", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/auth/client", () => ({
  authClient: {
    signOut: auth.signOut,
    admin: { removeUser: auth.removeUser },
    useSession: () => ({ data: { user: { id: "me", role: "admin", name: "A", email: "person@example.test" } } }),
  },
}));

const notes = collectNotes();
beforeEach(() => vi.clearAllMocks());
afterEach(reset);

/** What a server says no with, and what a lost connection looks like. */
const refused = async () => ({ error: { status: 500, message: "private words" } });
const lost = async () => {
  throw new TypeError("Failed to fetch");
};

/**
 * A refusal comes as an answer and a lost connection as an error. Catches:
 * looking at only one of the two, and a note with the server's words.
 */
it.each([
  ["refused", refused, "signing out was refused", { status: 500 }],
  ["lost", lost, "signing out failed", { error: "TypeError: Failed to fetch" }],
])("notes and shows a sign-out that failed: %s", async (_how, answer, what, details) => {
  auth.signOut.mockImplementation(answer);
  fakes.answers = { useNavigate: () => async () => {}, useResetAuthState: () => () => {}, useServerVersion: {}, useAppUpdate: {} };
  await show(<AccountMenu />);
  await use("Menu.Item", "onClick", i18n.t("app.accountMenu.logOut"));
  expectNote(notes, "auth", what, details);
  expect(notes).toHaveLength(1);
  expect(JSON.stringify(notes)).not.toContain("private words");
  expect(called("error")).toHaveLength(1);
});

/**
 * While it deletes, the window's buttons are switched off. Catches: handling
 * only the server's refusal, so that a lost connection leaves the window on
 * "deleting" for good.
 */
it.each([
  ["refused", refused, "deleting a user was refused", { status: 500 }],
  ["lost", lost, "deleting a user failed", { error: "TypeError: Failed to fetch" }],
])("notes a user who could not be deleted, and lets go of the window: %s", async (_how, answer, what, details) => {
  // Arrange: the window that asks is open.
  auth.removeUser.mockImplementation(answer);
  fakes.answers = {
    useUsers: { data: [{ id: "other", email: "other@example.test", role: "user", createdAt: new Date(0) }] },
    useQuery: {}, useFormatLocale: "en", useInvalidateUsers: () => () => {},
  };
  await show(<UsersPanel currentUserId="me" />);
  const inRow = fakes.drawn.findLast((entry) => entry.props["aria-label"] === i18n.t("common.actions.delete"))!;
  await act(async () => (inRow.props.onClick as () => void)());

  // Act
  await use("Button", "onClick", i18n.t("common.actions.delete"));

  // Assert
  expectNote(notes, "users", what, details);
  expect(JSON.stringify(notes)).not.toMatch(/example\.test|private words/);
  expect(shownText()).not.toContain(i18n.t("common.states.deleting"));
});

describe("connections", () => {
  /** Catches: a tick, or silence, when the browser refuses to copy. */
  it("notes and shows a command that could not be copied, without the command", async () => {
    vi.stubGlobal("navigator", { clipboard: { writeText: async () => {
      throw new DOMException("Write permission denied.", "NotAllowedError");
    } } });
    fakes.answers = {
      useHostConnectors: { data: [{ id: "c", name: "Desk", online: true, upgrade: { command: "secret-command" } }] },
      useQueryClient: { invalidateQueries: async () => {} }, useNavigate: () => () => {},
    };
    await show(<ConnectionsPanel />);
    const copy = i18n.t("connections.host.copyUpgradeCommand");
    await use("Button", "onClick", copy);
    expectNote(notes, "agents", "copying a command failed", { error: "NotAllowedError: Write permission denied." });
    expect(JSON.stringify(notes)).not.toContain("secret-command");
    expect(called("error")).toHaveLength(1);
  });
});
