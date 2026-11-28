ALTER TABLE `sync_counter` ADD `push_window_start` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `sync_counter` ADD `pushes` integer DEFAULT 0 NOT NULL;