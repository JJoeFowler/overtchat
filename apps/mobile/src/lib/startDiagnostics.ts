/**
 * Starts the diagnostic log as a side effect of being imported.
 *
 * The root layout imports this file right after the polyfills and before the
 * rest of the app. Imports run in order and before any code of the importing
 * file, so a call in the layout itself would come too late to note an error in
 * one of the app's own modules.
 */

import { startDiagnostics } from "./diagnostics";

startDiagnostics();
