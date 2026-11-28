CREATE TABLE `retention_source_owner_mappings` (
	`id` varchar(40) NOT NULL,
	`source` varchar(64) NOT NULL,
	`sourceOwnerKey` varchar(191) NOT NULL,
	`sourceOwnerLabel` varchar(320) NOT NULL,
	`coachId` varchar(128) NOT NULL,
	`active` boolean NOT NULL DEFAULT true,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `retention_source_owner_mappings_id` PRIMARY KEY(`id`),
	CONSTRAINT `retention_source_owner_source_key_unique` UNIQUE(`source`,`sourceOwnerKey`),
	CONSTRAINT `retention_source_owner_source_coach_unique` UNIQUE(`source`,`coachId`)
);
