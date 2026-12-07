CREATE TABLE `conversation_attachments` (
	`id` text PRIMARY KEY NOT NULL,
	`conversation_id` text,
	`user_id` text NOT NULL,
	`file_name` text NOT NULL,
	`file_type` text NOT NULL,
	`mime_type` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`status` text DEFAULT 'ready' NOT NULL,
	`page_count` integer DEFAULT 0 NOT NULL,
	`char_count` integer DEFAULT 0 NOT NULL,
	`table_count` integer DEFAULT 0 NOT NULL,
	`image_count` integer DEFAULT 0 NOT NULL,
	`scanned_pages_json` text DEFAULT '[]' NOT NULL,
	`has_visual_content` integer DEFAULT 0 NOT NULL,
	`outline_json` text DEFAULT '[]' NOT NULL,
	`tables_meta_json` text DEFAULT '[]' NOT NULL,
	`images_meta_json` text DEFAULT '[]' NOT NULL,
	`warnings_json` text DEFAULT '[]' NOT NULL,
	`summary` text,
	`error` text,
	`created_at` integer NOT NULL,
	CONSTRAINT "conversation_attachments_type_check" CHECK("conversation_attachments"."file_type" in ('docx', 'pdf', 'txt', 'md', 'image')),
	CONSTRAINT "conversation_attachments_status_check" CHECK("conversation_attachments"."status" in ('ready', 'error')),
	CONSTRAINT "conversation_attachments_visual_check" CHECK("conversation_attachments"."has_visual_content" in (0, 1))
);
--> statement-breakpoint
CREATE INDEX `conversation_attachments_conversation_idx` ON `conversation_attachments` (`conversation_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `conversation_attachments_user_idx` ON `conversation_attachments` (`user_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `run_attachments` (
	`run_id` text NOT NULL,
	`attachment_id` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`run_id`, `attachment_id`)
);
--> statement-breakpoint
CREATE INDEX `run_attachments_attachment_idx` ON `run_attachments` (`attachment_id`);