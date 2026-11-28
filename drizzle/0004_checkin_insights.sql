CREATE TABLE `retention_checkin_insight_submissions` (
	`id` varchar(40) NOT NULL,
	`sourceSubmissionId` varchar(191) NOT NULL,
	`clientId` varchar(40),
	`surveyId` varchar(64) NOT NULL,
	`submittedAt` timestamp NOT NULL,
	`status` enum('pending','classifying','classified','no_eligible_text','retryable_error') NOT NULL DEFAULT 'pending',
	`attemptCount` int NOT NULL DEFAULT 0,
	`lastAttemptAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `retention_checkin_insight_submissions_id` PRIMARY KEY(`id`),
	CONSTRAINT `retention_checkin_insight_submission_source_unique` UNIQUE(`sourceSubmissionId`)
);
--> statement-breakpoint
CREATE TABLE `retention_checkin_insight_themes` (
	`id` varchar(40) NOT NULL,
	`submissionId` varchar(40) NOT NULL,
	`lens` enum('concern','working') NOT NULL,
	`theme` varchar(80) NOT NULL,
	`promptKeys` json NOT NULL,
	`confidence` enum('High','Medium','Low') NOT NULL,
	`excerpt` varchar(260),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `retention_checkin_insight_themes_id` PRIMARY KEY(`id`),
	CONSTRAINT `retention_checkin_insight_theme_submission_theme_unique` UNIQUE(`submissionId`,`theme`)
);
--> statement-breakpoint
ALTER TABLE `retention_checkin_insight_submissions` ADD CONSTRAINT `rci_submission_client_fk` FOREIGN KEY (`clientId`) REFERENCES `retention_clients`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `retention_checkin_insight_themes` ADD CONSTRAINT `rci_theme_submission_fk` FOREIGN KEY (`submissionId`) REFERENCES `retention_checkin_insight_submissions`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX `retention_checkin_insight_submission_at_idx` ON `retention_checkin_insight_submissions` (`submittedAt`);
--> statement-breakpoint
CREATE INDEX `retention_checkin_insight_submission_status_idx` ON `retention_checkin_insight_submissions` (`status`);
--> statement-breakpoint
CREATE INDEX `retention_checkin_insight_theme_lens_theme_idx` ON `retention_checkin_insight_themes` (`lens`,`theme`);
