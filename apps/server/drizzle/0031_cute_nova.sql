CREATE TABLE `datasource_benchmarks` (
	`id` text PRIMARY KEY NOT NULL,
	`datasource_id` text NOT NULL,
	`question` text NOT NULL,
	`reference_sql` text NOT NULL,
	`explanation` text,
	`category` text DEFAULT 'other' NOT NULL,
	`ordered` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`source` text DEFAULT 'manual' NOT NULL,
	`source_run_id` text,
	`source_example_id` text,
	`tables_json` text DEFAULT '[]' NOT NULL,
	`last_preview_json` text,
	`last_eval_status` text,
	`last_eval_at` integer,
	`verified_by` text,
	`verified_at` integer,
	`created_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`datasource_id`) REFERENCES `datasources`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`verified_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "datasource_benchmarks_status_check" CHECK("datasource_benchmarks"."status" in ('draft', 'verified', 'drifted', 'archived')),
	CONSTRAINT "datasource_benchmarks_source_check" CHECK("datasource_benchmarks"."source" in ('checkup_ai', 'manual', 'feedback_fix', 'feedback_up')),
	CONSTRAINT "datasource_benchmarks_ordered_check" CHECK("datasource_benchmarks"."ordered" in (0, 1))
);
--> statement-breakpoint
CREATE INDEX `datasource_benchmarks_ds_status_idx` ON `datasource_benchmarks` (`datasource_id`,`status`);--> statement-breakpoint
CREATE INDEX `datasource_benchmarks_source_run_idx` ON `datasource_benchmarks` (`source_run_id`);--> statement-breakpoint
CREATE TABLE `datasource_eval_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`datasource_id` text NOT NULL,
	`trigger` text DEFAULT 'manual' NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`model_id` text,
	`semantic_revision_hash` text,
	`total_cases` integer DEFAULT 0 NOT NULL,
	`verified_cases` integer DEFAULT 0 NOT NULL,
	`passed_cases` integer DEFAULT 0 NOT NULL,
	`failed_cases` integer DEFAULT 0 NOT NULL,
	`drifted_cases` integer DEFAULT 0 NOT NULL,
	`pass_rate` integer,
	`improved_count` integer DEFAULT 0 NOT NULL,
	`regressed_count` integer DEFAULT 0 NOT NULL,
	`duration_ms` integer,
	`error` text,
	`created_by` text,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`datasource_id`) REFERENCES `datasources`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "datasource_eval_runs_status_check" CHECK("datasource_eval_runs"."status" in ('running', 'completed', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE INDEX `datasource_eval_runs_ds_started_idx` ON `datasource_eval_runs` (`datasource_id`,`started_at`);--> statement-breakpoint
CREATE TABLE `datasource_eval_results` (
	`id` text PRIMARY KEY NOT NULL,
	`eval_run_id` text NOT NULL,
	`benchmark_id` text NOT NULL,
	`question` text NOT NULL,
	`reference_sql` text NOT NULL,
	`generated_sql` text,
	`status` text NOT NULL,
	`failure_reason` text,
	`error_message` text,
	`diff_json` text,
	`prev_status` text,
	`duration_ms` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`eval_run_id`) REFERENCES `datasource_eval_runs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`benchmark_id`) REFERENCES `datasource_benchmarks`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "datasource_eval_results_status_check" CHECK("datasource_eval_results"."status" in ('passed', 'failed', 'drifted', 'error'))
);
--> statement-breakpoint
CREATE INDEX `datasource_eval_results_run_idx` ON `datasource_eval_results` (`eval_run_id`);--> statement-breakpoint
CREATE INDEX `datasource_eval_results_benchmark_idx` ON `datasource_eval_results` (`benchmark_id`,`created_at`);
