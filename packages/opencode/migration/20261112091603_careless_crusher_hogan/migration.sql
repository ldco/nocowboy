CREATE TABLE `run_checkpoint` (
	`id` text PRIMARY KEY,
	`session_id` text NOT NULL,
	`message_id` text NOT NULL,
	`part_id` text,
	`tool` text NOT NULL,
	`args_digest` text,
	`args` text,
	`directory` text,
	`worktree` text,
	`run_id` text,
	`state` text NOT NULL,
	`time_created` integer NOT NULL,
	`time_updated` integer NOT NULL,
	CONSTRAINT `fk_run_checkpoint_session_id_session_id_fk` FOREIGN KEY (`session_id`) REFERENCES `session`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `run_checkpoint_session_idx` ON `run_checkpoint` (`session_id`);
--> statement-breakpoint
CREATE INDEX `run_checkpoint_state_idx` ON `run_checkpoint` (`state`);
