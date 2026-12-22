CREATE TABLE `user_feedback` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`category` text DEFAULT 'bug' NOT NULL,
	`title` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`last_message_at` integer NOT NULL,
	`last_admin_reply_at` integer,
	`last_user_message_at` integer NOT NULL,
	`user_last_read_at` integer NOT NULL,
	`admin_last_read_at` integer,
	`message_count` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "user_feedback_category_check" CHECK("user_feedback"."category" in ('bug', 'feature', 'question', 'other')),
	CONSTRAINT "user_feedback_status_check" CHECK("user_feedback"."status" in ('open', 'in_progress', 'resolved', 'closed'))
);
--> statement-breakpoint
CREATE INDEX `user_feedback_user_last_msg_idx` ON `user_feedback` (`user_id`,`last_message_at`);--> statement-breakpoint
CREATE INDEX `user_feedback_status_last_msg_idx` ON `user_feedback` (`status`,`last_message_at`);--> statement-breakpoint
CREATE INDEX `user_feedback_last_msg_idx` ON `user_feedback` (`last_message_at`);--> statement-breakpoint
CREATE TABLE `user_feedback_attachments` (
	`id` text PRIMARY KEY NOT NULL,
	`feedback_id` text NOT NULL,
	`message_id` text NOT NULL,
	`uploader_user_id` text,
	`file_name` text NOT NULL,
	`storage_ext` text NOT NULL,
	`mime_type` text NOT NULL,
	`is_image` integer DEFAULT 0 NOT NULL,
	`size_bytes` integer NOT NULL,
	`sha256` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`feedback_id`) REFERENCES `user_feedback`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `user_feedback_messages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`uploader_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "user_feedback_attachments_is_image_check" CHECK("user_feedback_attachments"."is_image" in (0, 1)),
	CONSTRAINT "user_feedback_attachments_size_check" CHECK("user_feedback_attachments"."size_bytes" > 0)
);
--> statement-breakpoint
CREATE INDEX `user_feedback_attachments_feedback_idx` ON `user_feedback_attachments` (`feedback_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `user_feedback_attachments_message_idx` ON `user_feedback_attachments` (`message_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `user_feedback_attachments_uploader_idx` ON `user_feedback_attachments` (`uploader_user_id`);--> statement-breakpoint
CREATE TABLE `user_feedback_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`feedback_id` text NOT NULL,
	`author_user_id` text,
	`author_role` text NOT NULL,
	`content` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`feedback_id`) REFERENCES `user_feedback`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "user_feedback_messages_role_check" CHECK("user_feedback_messages"."author_role" in ('user', 'admin'))
);
--> statement-breakpoint
CREATE INDEX `user_feedback_messages_feedback_idx` ON `user_feedback_messages` (`feedback_id`,`created_at`);