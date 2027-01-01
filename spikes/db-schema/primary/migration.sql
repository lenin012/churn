-- revision 1
CREATE TABLE `command_keys` (
	`command` text NOT NULL,
	`key` text NOT NULL,
	`result` text NOT NULL,
	`at` text NOT NULL,
	CONSTRAINT `command_keys_pk` PRIMARY KEY(`command`, `key`)
);
--> statement-breakpoint
CREATE TABLE `home_patches` (
	`order_id` text PRIMARY KEY,
	`base_commit` text NOT NULL,
	`attempt_id` text,
	`ready_at` text,
	`reviewed` integer DEFAULT false NOT NULL,
	`proposed_path` text,
	`tree` text,
	CONSTRAINT `fk_home_patches_order_id_orders_order_id_fk` FOREIGN KEY (`order_id`) REFERENCES `orders`(`order_id`),
	CONSTRAINT "home_patches_reviewed" CHECK("reviewed" IN (0, 1))
);
--> statement-breakpoint
CREATE TABLE `orders` (
	`order_id` text PRIMARY KEY,
	`repo` text NOT NULL,
	`state` text NOT NULL
);

-- revision 1 to 2
ALTER TABLE `home_patches` ADD `patch_path` text;
