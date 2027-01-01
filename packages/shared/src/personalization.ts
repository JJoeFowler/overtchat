export const PREFERRED_NAME_MAX_LENGTH = 80;
export const OCCUPATION_MAX_LENGTH = 160;
export const ABOUT_MAX_LENGTH = 1_000;
export const MEMORY_KEY_MAX_LENGTH = 64;
export const MEMORY_VALUE_MAX_LENGTH = 500;
/** How much the profile and the memories may take together, in bytes of UTF-8. */
export const DEFAULT_MEMORY_LIMIT = 4_096;
/**
 * The smallest and the largest that somebody can choose for it, in the same
 * unit. What is in it is sent with each message while personalization is on, so
 * more of it costs more each time.
 */
export const MEMORY_LIMIT_MINIMUM = 1_024;
export const MEMORY_LIMIT_MAXIMUM = 200_000;

/**
 * The most memories that are allowed: one for every 80 bytes, rounded up, but
 * never fewer than 50. That is 52 in the default size, and more in a bigger
 * one, so that more room also holds more memories. The size itself is a second
 * limit.
 *
 * @param memoryLimit - the size that was chosen, in bytes of UTF-8.
 */
export function memoryEntryLimit(memoryLimit: number): number {
  return Math.max(50, Math.ceil(memoryLimit / 80));
}

/**
 * How many words a reply should have at least, unless somebody chooses
 * otherwise, and the most that can be chosen.
 */
export const DEFAULT_MINIMUM_REPLY_WORDS = 200;
export const MINIMUM_REPLY_WORDS_LIMIT = 2_000;
/**
 * Longest side, in pixels, of the photos a model gets, unless somebody chooses
 * otherwise. The next two are the smallest and the largest that can be chosen.
 */
export const DEFAULT_IMAGE_MAX_SIDE = 1_536;
export const IMAGE_MAX_SIDE_MINIMUM = 256;
export const IMAGE_MAX_SIDE_LIMIT = 8_192;

export type PersonalizationInput = {
  enabled: boolean;
  preferredName: string | null;
  occupation: string | null;
  about: string | null;
  /** Left out by clients that do not know the setting, which keeps it. */
  minimumReplyWords?: number;
  imageMaxSide?: number;
  sendFullImages?: boolean;
  memoryLimit?: number;
};

export type MemoryInput = {
  key: string;
  value: string;
};

export type Personalization = {
  enabled: boolean;
  preferredName: string | null;
  occupation: string | null;
  about: string | null;
  /** Zero asks for no particular length. */
  minimumReplyWords: number;
  /** Longest side, in pixels, of the photos a model gets. */
  imageMaxSide: number;
  /** Sends photos as they are, whatever `imageMaxSide` says. */
  sendFullImages: boolean;
  /** Room for the profile and the memories together, in bytes of UTF-8. */
  memoryLimit: number;
};

export type Memory = {
  id: string;
  key: string;
  value: string;
  createdAt: string;
  updatedAt: string;
};

export type PersonalizationSnapshot = {
  personalization: Personalization;
  memories: Memory[];
  contextUsage: {
    bytes: number;
    limit: number;
    entries: number;
    entryLimit: number;
  };
};
