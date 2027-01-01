ALTER TABLE `uploads` ADD `image_max_side` integer;--> statement-breakpoint
ALTER TABLE `user_personalization` ADD `image_max_side` integer DEFAULT 1536 NOT NULL;--> statement-breakpoint
ALTER TABLE `user_personalization` ADD `send_full_images` integer DEFAULT false NOT NULL;