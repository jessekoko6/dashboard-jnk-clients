CREATE TABLE `retention_checkin_insight_responses` (
	`id` varchar(40) NOT NULL,
	`submissionId` varchar(40) NOT NULL,
	`promptKey` varchar(191) NOT NULL,
	`responseText` text NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `retention_checkin_insight_responses_id` PRIMARY KEY(`id`),
	CONSTRAINT `retention_checkin_insight_response_submission_prompt_unique` UNIQUE(`submissionId`,`promptKey`)
);
--> statement-breakpoint
ALTER TABLE `retention_checkin_insight_responses` ADD CONSTRAINT `rci_response_submission_fk` FOREIGN KEY (`submissionId`) REFERENCES `retention_checkin_insight_submissions`(`id`) ON DELETE cascade ON UPDATE no action;
