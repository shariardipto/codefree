CREATE TABLE `mcp_approval` (
	`server_id` text PRIMARY KEY NOT NULL,
	`fingerprint` text NOT NULL,
	`approved_at` integer NOT NULL
);
