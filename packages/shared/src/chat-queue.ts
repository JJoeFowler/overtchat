import { noteErrorKind } from "./note-error-kind";
import { i18n } from "./i18n/i18n";
import type { FileUIPart } from "ai";

export interface QueuedChatMessage {
  id: string;
  text: string;
  files: FileUIPart[];
  body: Record<string, unknown>;
}

interface QueueSnapshot {
  messages: QueuedChatMessage[];
  /**
   * An idle submission the transcript shows ahead of its send. While it is
   * still first in `messages` its status check is running. Once admitted it
   * stays here until the reply ends, which covers the moment before the chat
   * reports the message itself.
   */
  preview: QueuedChatMessage | null;
  paused: boolean;
  sendingId: string | null;
  editingId: string | null;
  error: string | null;
}

export interface ChatQueueTransport {
  /** False means the preceding server turn failed or was stopped. */
  prepare: (
    signal: AbortSignal,
    explicit: boolean,
    onWaiting: () => void,
  ) => Promise<boolean | void>;
  cancel: (signal: AbortSignal) => Promise<void>;
  send: (message: QueuedChatMessage) => Promise<void>;
}

type Operation = {
  phase: "preparing" | "sending" | "cancelling";
  controller: AbortController;
};

/** Pending drafts outlive views; operations belong exclusively to one mount. */
export class ChatMessageQueue {
  private state: QueueSnapshot = {
    messages: [],
    preview: null,
    paused: false,
    sendingId: null,
    editingId: null,
    error: null,
  };
  private listeners = new Set<() => void>();
  private transport: ChatQueueTransport | null = null;
  private owner: object | null = null;
  private operation: Operation | null = null;
  private busy = true;
  private immediateId: string | null = null;

  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private update(patch: Partial<QueueSnapshot>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener());
  }

  private invalidateOperation() {
    const previous = this.operation;
    this.operation = null;
    previous?.controller.abort();
    this.update({ sendingId: null, preview: null });
  }

  attach(transport: ChatQueueTransport) {
    this.invalidateOperation();
    const owner = {};
    this.owner = owner;
    this.transport = transport;
    this.busy = true; // The new owner must reconcile its own status.
    return () => {
      if (this.owner !== owner) return;
      this.owner = null;
      this.transport = null;
      this.invalidateOperation();
    };
  }

  setBusy(busy: boolean) {
    this.busy = busy;
    // The reply has ended, so the chat holds the admitted message itself.
    const preview = this.state.preview;
    if (!busy && preview && this.state.messages[0]?.id !== preview.id)
      this.update({ preview: null });
    this.drain();
  }

  enqueue(message: QueuedChatMessage) {
    if (!this.busy && !this.operation && !this.state.messages.length) {
      this.immediateId = message.id;
      this.update({ paused: false, error: null, preview: message });
    }
    this.update({ messages: [...this.state.messages, message] });
    this.drain();
  }

  pause() {
    this.update({ paused: true });
    this.immediateId = null;
    // A newer Stop wins over every older async completion, including Send now.
    this.invalidateOperation();
  }

  clear() {
    this.pause();
    this.update({ messages: [], editingId: null, error: null });
  }

  remove(id: string) {
    if (id === this.state.sendingId) return;
    // Only the first message is being prepared; its check outlives the others.
    if (
      this.operation?.phase === "preparing" &&
      this.state.messages[0]?.id === id
    )
      this.invalidateOperation();
    const messages = this.state.messages.filter((message) => message.id !== id);
    this.update({
      messages,
      error: messages.length ? this.state.error : null,
      editingId: this.state.editingId === id ? null : this.state.editingId,
    });
    this.drain();
  }

  edit(id: string | null) {
    if (id && id === this.state.sendingId) return;
    if (this.operation?.phase === "preparing") this.invalidateOperation();
    this.update({ editingId: id });
    this.drain();
  }

  save(id: string, text: string) {
    const message = this.state.messages.find((item) => item.id === id);
    if (!message || (!text.trim() && !message.files.length)) return;
    this.update({
      messages: this.state.messages.map((item) =>
        item.id === id ? { ...item, text: text.trim() } : item,
      ),
      editingId: null,
    });
    this.drain();
  }

  /**
   * Sends one of the waiting messages at once, in place of the reply that is
   * being written.
   *
   * First it lets the transport stop the reply, and waits until that is done.
   * Then the message moves to the front, the queue goes on even if it was
   * paused, and `drain` sends it like any other. The queue counts as free right
   * away, without waiting for the chat to say so, because the transport only
   * returns once nothing runs any more.
   *
   * Whatever the queue was doing before is given up, except for another "Send
   * now" whose reply is still being stopped: a second press must not stop
   * twice. Each step checks that this operation is still the current one, as
   * somebody can press Stop or leave the chat while the server is asked.
   *
   * If stopping fails, the queue is paused and says so. The messages stay in
   * it, in their old order, so nothing is lost and nothing goes out by
   * surprise.
   *
   * @param id - the message. If it isn't waiting any more, nothing happens.
   * @returns when the reply has been stopped, or that has failed. The message
   *   itself may still be on its way. It never throws.
   */
  async sendNow(id: string) {
    const transport = this.transport;
    if (
      !transport ||
      this.operation?.phase === "cancelling" ||
      !this.state.messages.some((message) => message.id === id)
    )
      return;
    this.invalidateOperation();
    const operation: Operation = {
      phase: "cancelling",
      controller: new AbortController(),
    };
    this.operation = operation;
    this.update({ sendingId: id, editingId: null, error: null });
    try {
      await transport.cancel(operation.controller.signal);
      if (this.operation !== operation) return;
      const message = this.state.messages.find((item) => item.id === id);
      if (!message) return;
      this.update({
        messages: [
          message,
          ...this.state.messages.filter((item) => item.id !== id),
        ],
        paused: false,
      });
      this.immediateId = id;
      this.busy = false;
    } catch (error) {
      noteErrorKind("chat", "stopping a reply to send another message failed", error);
      if (this.operation === operation)
        this.update({
          paused: true,
          error: i18n.t("chat.queue.stopFailed"),
        });
    } finally {
      if (this.operation === operation) {
        this.operation = null;
        this.update({ sendingId: null });
        this.drain();
      }
    }
  }

  /**
   * Sends the first waiting message, if nothing stands in its way. Everything
   * that could clear the way calls it, so it can come at any time and does
   * nothing if it isn't needed: when no chat is attached, nothing waits, a
   * reply or another operation runs, the queue is paused, or a message is being
   * edited, whose turn it could be.
   *
   * It has two phases. While "preparing", the transport makes sure that the
   * reply before has ended, and the message is still in the list, where it can
   * be edited or removed. If the transport says that the reply before failed or
   * was stopped, the queue pauses and leaves it to the person. While "sending",
   * the message has left the list, since from now on it could reach the server.
   *
   * A message that was sent with nothing in the way is shown in the chat before
   * it has arrived (`preview`). As soon as the transport finds that it has to
   * wait after all, the preview goes away, and the message is seen in the
   * queue.
   *
   * If anything fails, the error is noted, and the queue pauses with a text for
   * the person. A message that has left the list by then isn't put back. At the
   * end the next message gets its turn. If another operation has taken over in
   * the meantime, neither happens, and only the note is written.
   */
  private drain() {
    const transport = this.transport;
    const message = this.state.messages[0];
    if (
      !transport ||
      !message ||
      this.busy ||
      this.operation ||
      this.state.paused ||
      this.state.editingId
    )
      return;
    const operation: Operation = {
      phase: "preparing",
      controller: new AbortController(),
    };
    this.operation = operation;
    this.update({ error: null });
    void (async () => {
      const ready = await transport.prepare(
        operation.controller.signal,
        this.immediateId === message.id,
        () => {
          if (
            this.operation === operation &&
            this.state.preview?.id === message.id
          )
            this.update({ preview: null });
        },
      );
      if (this.operation !== operation) return;
      if (ready === false) {
        this.pause();
        return;
      }
      operation.phase = "sending";
      this.update({
        preview:
          this.state.preview?.id === message.id ? this.state.preview : null,
        messages: this.state.messages.filter((item) => item.id !== message.id),
      });
      this.immediateId = null;
      await transport.send(message);
    })()
      .catch((error) => {
        noteErrorKind("chat", "sending a queued message failed", error);
        if (this.operation === operation)
          this.update({
            paused: true,
            preview: null,
            error: i18n.t("chat.queue.sendFailed"),
          });
      })
      .finally(() => {
        if (this.operation !== operation) return;
        this.operation = null;
        this.drain();
      });
  }
}

/** Owned by a client session/cache, never by a process-wide chat-ID map. */
class ChatQueueStore {
  private queues = new Map<
    string,
    { chatId: string; queue: ChatMessageQueue }
  >();

  get(scope: string, chatId: string) {
    return (
      this.queues.get(JSON.stringify([scope, chatId]))?.queue ??
      new ChatMessageQueue()
    );
  }

  retain(scope: string, chatId: string, queue: ChatMessageQueue) {
    const key = JSON.stringify([scope, chatId]);
    this.queues.set(key, { chatId, queue });
    return () => {
      if (
        this.queues.get(key)?.queue === queue &&
        !queue.getSnapshot().messages.length
      ) {
        this.queues.delete(key);
      }
    };
  }

  deleteChat(chatId: string) {
    for (const [key, entry] of this.queues) {
      if (entry.chatId !== chatId) continue;
      entry.queue.clear();
      this.queues.delete(key);
    }
  }

  clear() {
    for (const { queue } of this.queues.values()) queue.clear();
    this.queues.clear();
  }
}

const queueStores = new WeakMap<object, ChatQueueStore>();

export function getChatQueueStore(owner: object) {
  let store = queueStores.get(owner);
  if (!store) {
    store = new ChatQueueStore();
    queueStores.set(owner, store);
  }
  return store;
}
