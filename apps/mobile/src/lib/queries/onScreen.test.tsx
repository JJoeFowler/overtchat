/**
 * Tests what the lists of the app do while it is out of sight, with the real
 * query library, since the point is how that behaves on a phone.
 */

import React, { act } from "react";
import { focusManager, QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { holdQueriesOffScreen } from "@/lib/queries/onScreen";
import { reset, show } from "@/testing/fakes";

const phone = vi.hoisted(() => {
  // Without a window, the library takes this for a server and never asks again.
  Object.assign(globalThis, { window: globalThis });
  return { currentState: "active", listeners: new Set<() => void>() };
});
vi.mock("react-native", () => ({
  AppState: {
    get currentState() { return phone.currentState; },
    addEventListener: (_: string, listener: () => void) => {
      phone.listeners.add(listener);
      return { remove: () => phone.listeners.delete(listener) };
    },
  },
}));
const app = (state: string) => {
  phone.currentState = state;
  for (const listener of [...phone.listeners]) listener();
};

beforeEach(() => { vi.useFakeTimers(); });
afterEach(async () => {
  await reset();
  app("active");
  focusManager.setFocused(undefined);
  vi.useRealTimers();
});

/**
 * Catches: a list that is asked for every few seconds for hours behind a dark
 * screen, one that is drawn there, and one that stays old after the return.
 */
it("asks for nothing and tells nobody out of sight, and both again on return", async () => {
  // Arrange: a list that is asked for every five seconds, and a component
  // (`drawn`) that shows it.
  holdQueriesOffScreen();
  // As in the app, coming back asks for nothing by itself.
  const client = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false } } });
  const ask = vi.fn(async () => ask.mock.calls.length);
  const drawn = vi.fn();
  function List() {
    drawn(useQuery({ queryKey: ["list"], queryFn: ask, refetchInterval: 5_000 }).data);
    return null;
  }
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  await show(<QueryClientProvider client={client}><List /></QueryClientProvider>);
  await pass(5_100);
  expect(ask).toHaveBeenCalledTimes(2);
  drawn.mockClear();

  // Act: ten minutes out of sight, in which something else changes the list.
  app("background");
  await pass(600_000);
  client.setQueryData(["list"], 100);
  await pass(1_000);

  // Assert: the change is stored, but nobody was asked or told.
  expect(ask).toHaveBeenCalledTimes(2);
  expect(drawn).not.toHaveBeenCalled();
  expect(client.getQueryData(["list"])).toBe(100);

  // Act and assert: on return the change is told, and asking goes on.
  await act(async () => app("active"));
  await pass(10);
  expect(drawn).toHaveBeenLastCalledWith(100);
  await pass(5_000);
  expect(ask).toHaveBeenCalledTimes(3);
  client.clear();
});
