CREATE TABLE `local_manifest` (
	`kind` text NOT NULL,
	`id` text NOT NULL,
	`data` text NOT NULL,
	`added_at` integer NOT NULL,
	PRIMARY KEY(`kind`, `id`)
);
--> statement-breakpoint
CREATE TABLE `local_tool_approval` (
	`tool_id` text PRIMARY KEY NOT NULL,
	`fingerprint` text NOT NULL,
	`approved_at` integer NOT NULL
);
