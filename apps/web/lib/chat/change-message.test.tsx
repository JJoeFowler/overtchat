/**
 * Tests what happens when a person changes one of their messages on the web
 * page: whether the page asks before later messages are lost, and whether the
 * changed words are safe while nothing can be sent.
 */

import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { i18n } from "@overtchat/shared/i18n";
import { MessageBubble } from "@/components/chat/MessageBubble";
import { fakes, reset, show } from "@/lib/testing/fakes";

vi.mock("@/components/ui/button", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/ui/textarea", async () => (await import("@/lib/testing/fakes")).fakeModule());
vi.mock("@/components/chat/MessageActions", async () => (await import("@/lib/testing/fakes")).fakeModule());

afterEach(reset);

/**
 * The server removes everything after a changed message, for good. Only the last
 * message of the person can be changed without a loss, because its own reply is
 * what gets written anew.
 *
 * Catches: a changed message that deletes later ones without a question, a
 * question where nothing would be lost, and new words that are gone after
 * "Cancel".
 */
it.each([
  ["an older message, and the person agrees", false, true],
  ["an older message, and the person cancels", false, false],
  ["the last message", true, false],
])("asks before a changed message removes later ones: %s", async (_name, isLast, agrees) => {
  // Arrange: a message that is open for changes, with new words in it.
  const onEdit = vi.fn();
  const confirm = vi.fn(() => agrees);
  await show(null);
  Object.assign(window, { confirm });
  await show(
    <MessageBubble
      message={{ id: "m", role: "user", parts: [{ type: "text", text: "old words" }] }}
      streaming={false} canAct onEdit={onEdit} isLastUserMessage={isLast} showStats={false} stats={null}
    />,
  );
  const last = (name: string, label?: string) =>
    fakes.drawn.findLast((entry) => entry.name === name && (!label || entry.props.label === label))?.props as
      Record<string, (event?: unknown) => void> | undefined;
  await act(async () => last("MessageActionButton", i18n.t("common.actions.edit"))!.onClick());
  await act(async () => last("Textarea")!.onChange({ target: { value: "new words" } }));

  // Act: send it with Enter.
  await act(async () => last("Textarea")!.onKeyDown({ key: "Enter", preventDefault() {} }));

  // Assert
  expect(confirm).toHaveBeenCalledTimes(isLast ? 0 : 1);
  if (isLast || agrees) {
    expect(onEdit).toHaveBeenCalledExactlyOnceWith("m", "new words", []);
    return;
  }
  expect(onEdit).not.toHaveBeenCalled();
  expect(last("Textarea")).toMatchObject({ value: "new words" });
});

/**
 * A call or a reply can start while a message is open for changes, for example
 * when the person sends another message first. The page then takes `onEdit` away.
 *
 * Catches: a form that closes on Enter at that moment, which loses the new
 * words without a message, and one that can't be sent afterwards.
 */
it("keeps the changed words while nothing can be sent", async () => {
  // Arrange: a message open for changes, and a reply that starts after that.
  const onEdit = vi.fn();
  const draw = (edit?: typeof onEdit) => show(
    <MessageBubble
      message={{ id: "m", role: "user", parts: [{ type: "text", text: "old words" }] }}
      streaming={false} canAct onEdit={edit} isLastUserMessage showStats={false} stats={null}
    />,
  );
  await draw(onEdit);
  const last = (name: string, label?: string) =>
    fakes.drawn.findLast((entry) => entry.name === name && (!label || entry.props.label === label))?.props as
      Record<string, (event?: unknown) => void>;
  const pressEnter = () => act(async () => last("Textarea").onKeyDown({ key: "Enter", preventDefault() {} }));
  await act(async () => last("MessageActionButton", i18n.t("common.actions.edit")).onClick());
  await act(async () => last("Textarea").onChange({ target: { value: "new words" } }));
  await draw(undefined);

  // Act: press Enter now, and once more when the reply is finished.
  await pressEnter();
  const sentTooEarly = onEdit.mock.calls.length;
  await draw(onEdit);
  await pressEnter();

  // Assert: the first press changed nothing, and the second sent the new words.
  expect(sentTooEarly).toBe(0);
  expect(onEdit).toHaveBeenCalledExactlyOnceWith("m", "new words", []);
});
