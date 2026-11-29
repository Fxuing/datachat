CREATE INDEX `run_events_conversation_created_seq_idx` ON `run_events` (`conversation_id`,`created_at`,`seq`);--> statement-breakpoint
CREATE INDEX `runs_created_idx` ON `runs` (`created_at`);
