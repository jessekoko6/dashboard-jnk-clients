CREATE TABLE `retention_zoom_attendance` (
	`id` varchar(40) NOT NULL,
	`clientId` varchar(40) NOT NULL,
	`meetingId` varchar(16) NOT NULL,
	`callDate` varchar(10) NOT NULL,
	`attended` enum('yes','no','unknown') NOT NULL,
	`sourceSyncedAt` timestamp NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
	`updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `retention_zoom_attendance_id` PRIMARY KEY(`id`),
	CONSTRAINT `retention_zoom_attendance_client_call_unique` UNIQUE(`clientId`,`meetingId`,`callDate`)
);
--> statement-breakpoint
CREATE TABLE `retention_outreach_notes` (
	`id` varchar(40) NOT NULL,
	`clientId` varchar(40) NOT NULL,
	`authorName` varchar(160) NOT NULL,
	`notedAt` timestamp NOT NULL,
	`note` varchar(500) NOT NULL,
	`followUpDue` timestamp NULL,
	`createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
	CONSTRAINT `retention_outreach_notes_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `retention_zoom_attendance` ADD CONSTRAINT `zoom_attendance_client_fk` FOREIGN KEY (`clientId`) REFERENCES `retention_clients`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retention_outreach_notes` ADD CONSTRAINT `outreach_notes_client_fk` FOREIGN KEY (`clientId`) REFERENCES `retention_clients`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `retention_zoom_attendance_call_idx` ON `retention_zoom_attendance` (`callDate`);--> statement-breakpoint
CREATE INDEX `retention_outreach_notes_client_idx` ON `retention_outreach_notes` (`clientId`,`notedAt`);
