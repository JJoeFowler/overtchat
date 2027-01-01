/**
 * A problem with the phone's own audio. Its message is written for the person
 * to read, in their language.
 *
 * It is a class of its own because a call treats it differently from a lost
 * connection: connecting again would not help, so the call ends and shows the
 * message. Other errors in a call have technical messages, and a general text
 * is shown in their place.
 */
export class VoiceAudioError extends Error {}

/**
 * A problem that a call found by itself, such as an answer that makes no sense.
 * Its message is one of the fixed English texts in session.ts, so the log may
 * keep it. An error of a request is different: on Android its message names the
 * server and its address.
 */
export class VoiceCallError extends Error {}
