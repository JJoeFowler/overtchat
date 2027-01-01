/** Whether a chat's costs are shown, kept in the browser. */
export const SESSION_COST_STORAGE_KEY = "overtchat_session_cost";
/** Costs are shown until somebody turns them off. */
export const DEFAULT_SESSION_COST_ENABLED = true;

/**
 * From which average cost of a turn on to warn, in cents, or null for no
 * warning.
 */
export const AVERAGE_LIMIT_STORAGE_KEY = "overtchat_turn_cost_limit";
/**
 * From which rise of that cost on to warn, in cents, or null for no warning.
 */
export const RISE_LIMIT_STORAGE_KEY = "overtchat_turn_cost_rise_limit";
