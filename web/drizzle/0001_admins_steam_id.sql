ALTER TABLE `admins` ADD `steam_id` varchar(64);--> statement-breakpoint
ALTER TABLE `admins` ADD `steam_id_legacy` varchar(64);--> statement-breakpoint
ALTER TABLE `admins` ADD CONSTRAINT `uq_admins_steam_id` UNIQUE(`steam_id`);