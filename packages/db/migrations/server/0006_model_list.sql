CREATE TABLE `model_list` (
	`user_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`models` text NOT NULL,
	`error` text,
	`listed_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `connection_id`),
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
