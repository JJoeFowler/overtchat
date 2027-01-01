ALTER TABLE `model_configs` ADD `built_in_prompts` text;--> statement-breakpoint
ALTER TABLE `user_personalization` ADD `memory_limit` integer DEFAULT 4096 NOT NULL;--> statement-breakpoint
ALTER TABLE `voice_sessions` ADD `reasoning_level` text;