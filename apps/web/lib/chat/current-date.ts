const DEFAULT_TIME_ZONE = "UTC";

/** Resolve a client-supplied IANA time zone without trusting it blindly. */
export function normalizeTimeZone(timeZone?: string): string {
  const candidate = timeZone?.trim();
  if (!candidate) return DEFAULT_TIME_ZONE;

  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: candidate,
    }).resolvedOptions().timeZone;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

/**
 * The user's own calendar date, as YYYY-MM-DD.
 *
 * The server can stand in another part of the world, where it may already be
 * tomorrow, so the date is worked out in the user's time zone. The parts are
 * put together by hand, because the order in a formatted date depends on the
 * language.
 *
 * @param timeZone - The IANA name that the client sent. An unknown one, or
 *   none, counts as UTC.
 * @param now - The moment; today when left out.
 * @returns The date. Dates in this form can be compared as text.
 */
export function localDate(timeZone?: string, now = new Date()): string {
  const normalizedTimeZone = normalizeTimeZone(timeZone);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: normalizedTimeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(now)
      .map(({ type, value }) => [type, value]),
  );

  return `${parts.year}-${parts.month}-${parts.day}`;
}

/**
 * Build stable, date-only system metadata using the user's local time zone.
 *
 * There is no time of day in it, since the prompt would then differ with every
 * message, and providers charge a prompt that differs in full. For the same
 * reason `runChat` passes the day the chat started and not today;
 * `withTurnDates` tells the model about later days.
 *
 * @param timeZone - The IANA name that the client sent.
 * @param now - The moment whose date is stated.
 * @returns The line for the system prompt.
 */
export function currentDateSystemPrompt(
  timeZone?: string,
  now = new Date(),
): string {
  return `Current date: ${localDate(timeZone, now)}.`;
}
