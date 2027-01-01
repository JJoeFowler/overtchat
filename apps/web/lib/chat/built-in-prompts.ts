/**
 * The app's own instructions in one place, so that the settings can show them
 * and offer to go back to them. Each text is kept beside the feature it belongs
 * to.
 */

import "server-only";
import type { BuiltInPromptKey } from "@overtchat/shared";
import { VOICE_RESPONSE_STYLE_V2 } from "@/lib/chat/response-style";
import { DOCUMENT_TOOL_PROMPT } from "@/lib/documents/tools";
import { IMAGE_TOOL_PROMPT } from "@/lib/images/tools";
import { CODE_EXECUTION_PROMPT } from "@/lib/sandbox/tools";
import { WEB_SEARCH_CITATION_PROMPT } from "@/lib/tools";

/** What a model gets where its administrator has written nothing else. */
export const DEFAULT_BUILT_IN_PROMPTS: Record<BuiltInPromptKey, string> = {
  voice: VOICE_RESPONSE_STYLE_V2,
  webSearch: WEB_SEARCH_CITATION_PROMPT,
  documents: DOCUMENT_TOOL_PROMPT,
  codeExecution: CODE_EXECUTION_PROMPT,
  images: IMAGE_TOOL_PROMPT,
};
