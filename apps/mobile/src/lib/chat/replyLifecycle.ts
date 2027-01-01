import type { ReplyLifecycle } from "@overtchat/shared";
import { noteError } from "@overtchat/shared/diagnostics";
import { AppState } from "react-native";
import * as Network from "expo-network";

type Listener = (change: { reconnect: boolean }) => void;

// What the phone tells the reply reader. The system takes the sockets of an
// app in the background within seconds, so the reader holds no connection
// there and makes a new one when the app is back in front. A network that
// returns after being away means the same: the old connection is gone.

const listeners = new Set<Listener>();
let stopWatching: (() => void) | null = null;

function notify() {
  for (const listener of [...listeners]) listener({ reconnect: true });
}

/**
 * Starts watching the phone for the two moments at which a connection has to be
 * made anew, and tells the listeners through `notify`:
 *
 * - The app changes between front and background, in either direction. Changes
 *   among the background states count as none.
 * - The network returns after it was away. Android also reports changes while
 *   it stays online, and those are ignored.
 *
 * The phone may report nothing until the network changes, so its state is also
 * asked for once. That answer counts only if nothing was reported in the
 * meantime, because it could be older. If asking fails, that is noted, and the
 * reports still work.
 *
 * @returns A function that ends the watching. A late answer to the question is
 *   then ignored.
 */
function watch(): () => void {
  let foreground = AppState.currentState === "active";
  const appState = AppState.addEventListener("change", (state) => {
    const next = state === "active";
    if (next === foreground) return;
    foreground = next;
    notify();
  });

  // Android also reports capability changes while it stays online. Only a
  // network that was away and has returned replaces the connection.
  let online: boolean | undefined;
  let heardFromNetwork = false;
  let stopped = false;
  const isOnline = (state: Network.NetworkState) => {
    if (state.isConnected === false || state.isInternetReachable === false) {
      return false;
    }
    return state.isConnected === true ? true : undefined;
  };
  const network = Network.addNetworkStateListener((state) => {
    heardFromNetwork = true;
    const next = isOnline(state);
    if (next === undefined) return;
    const returned = online === false && next;
    online = next;
    if (returned) notify();
  });
  // Learn of being offline even if the platform reports nothing at first. A
  // late answer must not replace what the listener has heard since.
  void Network.getNetworkStateAsync()
    .then((state) => {
      if (!stopped && !heardFromNetwork) online = isOnline(state);
    })
    .catch((error) => noteError("network", "could not ask for the network state", error));

  return () => {
    stopped = true;
    appState.remove();
    network.remove();
  };
}

export const replyLifecycle: ReplyLifecycle = {
  active: () => AppState.currentState === "active",
  subscribe(listener) {
    listeners.add(listener);
    stopWatching ??= watch();
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        stopWatching?.();
        stopWatching = null;
      }
    };
  },
};
