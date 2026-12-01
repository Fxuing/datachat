CREATE TABLE `skill_files` (
  `id` text PRIMARY KEY NOT NULL,
  `skill_id` text NOT NULL,
  `rel_path` text NOT NULL,
  `content` blob NOT NULL,
  `size_bytes` integer NOT NULL,
  `is_text` integer DEFAULT 1 NOT NULL,
  `sha256` text NOT NULL,
  `updated_at` integer NOT NULL,
  FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `skill_files_skill_path_unique` ON `skill_files` (`skill_id`,`rel_path`);
--> statement-breakpoint
CREATE INDEX `skill_files_skill_idx` ON `skill_files` (`skill_id`);
