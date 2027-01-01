/** Tests what the page forgets and starts anew when somebody signs in or out. */

import { afterEach, expect, it, vi } from "vitest";
import { called, fakes, reset, show } from "@/lib/testing/fakes";
import { useResetAuthState } from "./auth";

vi.mock("@tanstack/react-query", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@tanstack/react-router", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/auth/client", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/lib/diagnostics/browser", async () => (await import("@/lib/testing/fakes")).fakeModule());

afterEach(reset);

/**
 * All ways to sign in or out go through this function. The server refuses the
 * page's notes while nobody is signed in. Catches: a page that sends no notes
 * after a sign-in, until it is loaded again.
 */
it("lets the page send notes again", async () => {
  // Arrange
  fakes.answers = { useQueryClient: { clear() {} }, useRouter: { clearCache() {} } };
  let resetAuthState!: () => void;
  function Probe() {
    resetAuthState = useResetAuthState();
    return null;
  }
  await show(<Probe />);
  expect(called("resumeBrowserNotes")).toHaveLength(0);

  // Act
  resetAuthState();

  // Assert
  expect(called("resumeBrowserNotes")).toHaveLength(1);
});
