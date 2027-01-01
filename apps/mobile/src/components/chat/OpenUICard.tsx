import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  Linking,
  Pressable,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { WebView } from "./WebView";
import {
  normalizeOpenUILang,
  openUIFallbackText,
  readOpenUIAction,
  type OpenUIAction,
  type OpenUIFormState,
  type OpenUIToolPart,
} from "@overtchat/shared";
import { note } from "@overtchat/shared/diagnostics";
import { useServerUrl } from "@/lib/server-url";
import { useTheme } from "@/lib/theme";
import { noteErrorKind, noteLinkFailed } from "@/lib/noteFailures";
import { toastError } from "@/lib/toast";
import { MarkdownBody } from "./MarkdownBody";

const MAX_CARD_HEIGHT = 4000;

/**
 * The longest message taken from a card, in characters. A card is written by a
 * model, so what it sends is limited. Only a very full form gets here.
 */
const MAX_CARD_MESSAGE = 70_000;

/**
 * A card that a model made: a small page drawn by the server's own viewer
 * inside a web view.
 *
 * What happens, in order:
 *
 * 1. The viewer's page is loaded from the server. It reports "ready", and only
 *    then gets the card. Each change of the card is sent again.
 * 2. The card reports its height, and the view takes it. A card higher than the
 *    limit gets part of the screen and scrolls inside.
 * 3. A button in the card sends an action. It is passed on only if the card is
 *    finished and the action names this very card.
 *
 * The page is the server's, but what it draws was written by a model, so it is
 * shut in: no cookies, no files, and no address but the viewer's own. A link
 * opens outside the app, and only to the web, a mail address or a phone number.
 *
 * The card is replaced by its readable text in two kinds of cases. Either there
 * is no usable card: making it failed or was broken off, or no server is
 * chosen. Or the viewer fails: the server can't be reached, answers with an
 * error, or isn't ready within 15 seconds, or the system ends the view. The
 * viewer's failures are noted, apart from the 15 seconds, with their code and
 * never with the card's content. A message that isn't JSON, or whose handling
 * fails, is noted and otherwise ignored. One longer than `MAX_CARD_MESSAGE` is
 * noted by its size, and the person sees a general error, because a button they
 * pressed did nothing. One of an unknown kind is dropped without a note.
 *
 * An older card shows its text and a button, because each live one is a whole
 * web view. Once opened, it stays live until its row leaves the list.
 *
 * @param messageId - The message the card belongs to.
 * @param part - The tool call with the card.
 * @param streaming - Whether the reply is still being written.
 * @param initialState - What was filled in before, to show it again.
 * @param onAction - Gets the card's actions. Without it, the card can't act.
 */
export function OpenUICard({
  messageId,
  part,
  streaming,
  initialState,
  onAction,
  deferred = false,
}: {
  messageId: string;
  part: OpenUIToolPart;
  streaming: boolean;
  initialState?: OpenUIFormState;
  onAction?: (action: OpenUIAction) => void;
  /** Older cards show their readable answer until opened; each live card is a WebView. */
  deferred?: boolean;
}) {
  const { colors, fonts, scheme } = useTheme();
  const { height: windowHeight } = useWindowDimensions();
  const { t } = useTranslation();
  const server = useServerUrl();
  const ref = useRef<WebView>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [height, setHeight] = useState(160);
  const oversized = height > MAX_CARD_HEIGHT;
  // Leave room to scroll the chat outside a card that needs its own scroll.
  const cardHeight = oversized ? Math.min(1200, Math.floor(windowHeight * 0.6)) : height;
  // Once live, a card stays live until its cell is recycled.
  const [activated, setActivated] = useState(!deferred);
  const live = activated || !deferred;
  const uri = `${server?.replace(/\/$/, "")}/openui/index.html`;
  const source = useMemo(() => ({ uri }), [uri]);
  const pending =
    part.state === "input-streaming" || part.state === "input-available";
  const isStreaming = streaming && pending;
  const text = openUIFallbackText(part);
  const code = normalizeOpenUILang(part.input?.ui ?? part.rawInput?.ui);
  const payload = JSON.stringify({
    messageId,
    toolCallId: part.toolCallId,
    code,
    isStreaming,
    fallbackText: text,
    mode: scheme,
    colors,
    initialState,
    canAct: Boolean(onAction) && part.state === "output-available",
  });
  useEffect(() => {
    if (ready)
      ref.current?.injectJavaScript(
        `window.overtchatOpenUI?.render(${payload}); true;`,
      );
  }, [ready, payload]);

  useEffect(() => {
    if (!live || ready || failed || !code.trim()) return;
    const timer = setTimeout(() => setFailed(true), 15_000);
    return () => clearTimeout(timer);
  }, [live, ready, failed, code]);

  const interrupted = !streaming && pending;
  if (failed || part.state === "output-error" || interrupted || !server) {
    return (
      <View style={{ marginVertical: 8, gap: 8 }}>
        <Text style={{ color: colors.mutedForeground }}>
          {part.errorText ??
            (interrupted
              ? t("chat.openui.interrupted")
              : t("chat.mobile.openui.unavailableFallback"))}
        </Text>
        {text ? <MarkdownBody text={text} /> : null}
      </View>
    );
  }
  if (!code.trim())
    return isStreaming ? (
      <ActivityIndicator color={colors.mutedForeground} />
    ) : (
      <MarkdownBody text={text || t("chat.openui.unavailable")} />
    );
  if (!live)
    return (
      <View style={{ marginVertical: 8, gap: 8 }}>
        {text ? <MarkdownBody text={text} /> : null}
        <Pressable
          accessibilityRole="button"
          onPress={() => setActivated(true)}
          hitSlop={6}
          style={({ pressed }) => ({
            alignSelf: "flex-start",
            opacity: pressed ? 0.65 : 1,
          })}
        >
          <Text style={{ color: colors.primary, fontFamily: fonts.sansMedium }}>
            {t("chat.mobile.openui.showInteractiveView")}
          </Text>
        </Pressable>
      </View>
    );
  return (
    <View style={{ marginVertical: 8, width: "100%" }}>
      {!ready && (
        <ActivityIndicator
          accessibilityLabel={t("chat.mobile.openui.loading")}
          color={colors.mutedForeground}
        />
      )}
      <WebView
        ref={ref}
        source={source}
        style={{ height: cardHeight, backgroundColor: colors.background }}
        nestedScrollEnabled={oversized}
        // A full-height card has nothing to scroll. Left on, iOS moves the page
        // inside the card when a field takes focus, and the field leaves the screen.
        scrollEnabled={oversized}
        incognito
        sharedCookiesEnabled={false}
        thirdPartyCookiesEnabled={false}
        allowFileAccess={false}
        javaScriptCanOpenWindowsAutomatically={false}
        setSupportMultipleWindows
        onShouldStartLoadWithRequest={(request) => request.url === uri}
        onError={(event) => {
          note("chat", "a card could not load", { code: event.nativeEvent.code });
          setFailed(true);
        }}
        onHttpError={(event) => {
          note("chat", "a card was refused", { status: event.nativeEvent.statusCode });
          setFailed(true);
        }}
        onContentProcessDidTerminate={() => {
          note("chat", "a card was ended by the system");
          setFailed(true);
        }}
        onMessage={(event) => {
          const size = event.nativeEvent.data.length;
          if (size > MAX_CARD_MESSAGE) {
            note("chat", "a message from a card was too long", { size });
            toastError(t("common.errors.generic"));
            return;
          }
          try {
            const data = JSON.parse(event.nativeEvent.data);
            if (data.type === "ready") setReady(true);
            else if (
              data.type === "height" &&
              typeof data.height === "number" &&
              Number.isFinite(data.height)
            )
              setHeight(Math.max(80, Math.ceil(data.height) + 8));
            else if (
              data.type === "action" &&
              onAction &&
              part.state === "output-available"
            ) {
              const action = readOpenUIAction(data.action);
              if (
                action?.messageId === messageId &&
                action.toolCallId === part.toolCallId
              )
                onAction(action);
            } else if (
              data.type === "open-url" &&
              typeof data.url === "string"
            ) {
              const url = new URL(data.url);
              if (["http:", "https:", "mailto:", "tel:"].includes(url.protocol))
                void Linking.openURL(url.href).catch(noteLinkFailed("card"));
            }
          } catch (error) {
            noteErrorKind("chat", "could not handle a message from a card", error);
            /* Ignore malformed bridge messages. */
          }
        }}
      />
    </View>
  );
}
