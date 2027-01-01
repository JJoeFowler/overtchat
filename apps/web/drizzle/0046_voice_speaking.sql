CREATE TABLE `voice_speaking` (
	`session_id` text PRIMARY KEY NOT NULL,
	`chat_id` text NOT NULL,
	`user_ms` integer NOT NULL,
	`assistant_ms` integer NOT NULL,
	`turns` text NOT NULL,
	FOREIGN KEY (`chat_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `voice_speaking_chatId_idx` ON `voice_speaking` (`chat_id`);