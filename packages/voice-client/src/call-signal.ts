/**
 * What a call tells by sound: the connection was lost, it is back, or the call
 * is over.
 */
export type CallSignal = "lost" | "back" | "over";

/**
 * Each signal is a few tones, in hertz: falling when it is bad news, rising
 * when it is good. The end of a call has one more than a lost connection, so
 * that the two can be told apart without looking.
 */
const TONES_HZ: Record<CallSignal, number[]> = {
  lost: [660, 440],
  back: [440, 660],
  over: [440, 330, 220],
};
/** How long one tone lasts. */
const TONE_MS = 180;
/** The silence after each tone. */
const GAP_MS = 60;
/**
 * How long a tone takes to swell and to fade. One that begins or ends at full
 * strength clicks.
 */
const FADE_MS = 12;
/**
 * How loud a tone is, from 0 to 1. Soft, since it can come from a headset,
 * right at the ear.
 */
const VOLUME = 0.25;
/** 24,000 samples a second, as everywhere in a call. */
const SAMPLES_PER_MS = 24;

/** Longer than any of the signals, with some time to reach the speaker. */
export const CALL_SIGNAL_MS = 1_500;

/**
 * Makes the signal as the 16-bit sound that calls are made of, so that it plays
 * through the same speaker and needs no sound file.
 *
 * Each tone is a sine wave with a short fade at both ends, followed by a gap,
 * also after the last one.
 *
 * @param kind - which signal.
 * @returns the samples, mono, at 24 kHz.
 */
export function callSignal(kind: CallSignal): ArrayBuffer {
  const tones = TONES_HZ[kind];
  const step = (TONE_MS + GAP_MS) * SAMPLES_PER_MS;
  const length = TONE_MS * SAMPLES_PER_MS;
  const samples = new Int16Array(step * tones.length);
  tones.forEach((hertz, tone) => {
    for (let i = 0; i < length; i++) {
      // How far this sample is from the nearer end of its tone, in lengths of
      // the fade: less than 1 while it swells or fades.
      const edge = Math.min(i, length - i) / (FADE_MS * SAMPLES_PER_MS);
      const wave = Math.sin((2 * Math.PI * hertz * i) / (SAMPLES_PER_MS * 1_000));
      samples[tone * step + i] = Math.round(wave * VOLUME * Math.min(1, edge) * 32_767);
    }
  });
  return samples.buffer;
}
