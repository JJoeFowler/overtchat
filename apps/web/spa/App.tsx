import "@/lib/random-uuid-fallback";
import { useEffect, useState } from "react";
import { RouterProvider, type RouterHistory } from "@tanstack/react-router";
import { I18nProvider } from "@/components/I18nProvider";
import { QueryProvider } from "@/components/QueryProvider";
import { ToastProvider } from "@/components/ui/toast";
import { installStrayFileDropGuard } from "@/lib/chat/file-drop";
import { startBrowserNotes } from "@/lib/diagnostics/browser";
import { queryClient } from "@/lib/queryClient";
import { errorDetailQuery } from "@/lib/queries/errorDetail";
import { createAppRouter } from "@/spa/router";

/**
 * Both run when this file loads and not in a component, so that errors of the
 * very first drawing are noted too.
 *
 * The second line asks whether errors may be noted with their full messages.
 * Until the answer is here, or if it fails, for example because nobody is
 * signed in, they are noted without. The start doesn't wait for it.
 */
startBrowserNotes();
void queryClient.prefetchQuery(errorDetailQuery);

/**
 * The OvertChat UI. Hosts render it inside `ThemeProvider`, so the theme can
 * be applied before the bundle loads.
 */
export function App({ history }: { history?: RouterHistory }) {
  const [router] = useState(() => createAppRouter(history));
  // A file dropped outside a drop zone would otherwise open in place of the app.
  useEffect(() => installStrayFileDropGuard(window), []);
  return (
    <I18nProvider>
      <QueryProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </QueryProvider>
    </I18nProvider>
  );
}
