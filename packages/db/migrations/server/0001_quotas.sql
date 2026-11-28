CREATE TABLE `rate_counter` (
	`key` text NOT NULL,
	`window_start` integer NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`key`, `window_start`)
);
--> statement-breakpoint
CREATE INDEX `rate_counter_window_idx` ON `rate_counter` (`window_start`);--> statement-breakpoint
ALTER TABLE `sync_counter` ADD `purged_rev` integer DEFAULT 0 NOT NULL;