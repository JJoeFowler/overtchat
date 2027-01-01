import { z } from "zod";
import {
  ABOUT_MAX_LENGTH,
  IMAGE_MAX_SIDE_LIMIT,
  IMAGE_MAX_SIDE_MINIMUM,
  MEMORY_LIMIT_MAXIMUM,
  MEMORY_LIMIT_MINIMUM,
  MEMORY_KEY_MAX_LENGTH,
  MEMORY_VALUE_MAX_LENGTH,
  MINIMUM_REPLY_WORDS_LIMIT,
  OCCUPATION_MAX_LENGTH,
  PREFERRED_NAME_MAX_LENGTH,
} from "@overtchat/shared";

export {
  ABOUT_MAX_LENGTH,
  DEFAULT_IMAGE_MAX_SIDE,
  DEFAULT_MINIMUM_REPLY_WORDS,
  IMAGE_MAX_SIDE_LIMIT,
  IMAGE_MAX_SIDE_MINIMUM,
  DEFAULT_MEMORY_LIMIT,
  MEMORY_LIMIT_MAXIMUM,
  MEMORY_LIMIT_MINIMUM,
  memoryEntryLimit,
  MEMORY_KEY_MAX_LENGTH,
  MEMORY_VALUE_MAX_LENGTH,
  MINIMUM_REPLY_WORDS_LIMIT,
  OCCUPATION_MAX_LENGTH,
  PREFERRED_NAME_MAX_LENGTH,
} from "@overtchat/shared";
export type {
  Memory,
  MemoryInput,
  Personalization,
  PersonalizationInput,
  PersonalizationSnapshot,
} from "@overtchat/shared";

const optionalProfileField = (max: number) =>
  z
    .string()
    .max(max)
    .nullable()
    .optional()
    .transform((value) => {
      if (value == null) return null;
      const trimmed = value.trim();
      return trimmed || null;
    });

export const PersonalizationInputSchema = z.object({
  enabled: z.boolean(),
  preferredName: optionalProfileField(PREFERRED_NAME_MAX_LENGTH),
  occupation: optionalProfileField(OCCUPATION_MAX_LENGTH),
  about: optionalProfileField(ABOUT_MAX_LENGTH),
  // This one and those below may be missing, which means "unchanged". An older
  // app doesn't know them and would otherwise reset them with every save.
  minimumReplyWords: z
    .number()
    .int()
    .min(0)
    .max(MINIMUM_REPLY_WORDS_LIMIT)
    .optional(),
  imageMaxSide: z
    .number()
    .int()
    .min(IMAGE_MAX_SIDE_MINIMUM)
    .max(IMAGE_MAX_SIDE_LIMIT)
    .optional(),
  sendFullImages: z.boolean().optional(),
  memoryLimit: z
    .number()
    .int()
    .min(MEMORY_LIMIT_MINIMUM)
    .max(MEMORY_LIMIT_MAXIMUM)
    .optional(),
});

export const MemoryInputSchema = z.object({
  key: z
    .string()
    .trim()
    .toLowerCase()
    .min(1)
    .max(MEMORY_KEY_MAX_LENGTH)
    .regex(
      /^[a-z][a-z0-9_]*$/,
      "Key must start with a letter and contain only lowercase letters, numbers, and underscores",
    ),
  value: z.string().trim().min(1).max(MEMORY_VALUE_MAX_LENGTH),
});
