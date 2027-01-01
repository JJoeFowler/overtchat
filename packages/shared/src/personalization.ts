export const PREFERRED_NAME_MAX_LENGTH = 80;
export const OCCUPATION_MAX_LENGTH = 160;
export const ABOUT_MAX_LENGTH = 1_000;
export const MEMORY_KEY_MAX_LENGTH = 64;
export const MEMORY_VALUE_MAX_LENGTH = 500;
export const PERSONALIZATION_CONTEXT_BYTE_LIMIT = 4_096;
export const MEMORY_ENTRY_LIMIT = 50;
export const DEFAULT_MINIMUM_REPLY_WORDS = 200;
export const MINIMUM_REPLY_WORDS_LIMIT = 2_000;
/** Longest side, in pixels, of the photos a model gets. */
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
