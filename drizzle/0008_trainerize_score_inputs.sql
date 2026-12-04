ALTER TABLE `retention_activity_aggregates`
  ADD `habitsTracked` int NULL,
  ADD `habitsPastScheduled` int NULL,
  ADD `habitsSeen` boolean NOT NULL DEFAULT false,
  ADD `nutritionLoggedDays` int NULL,
  ADD `nutritionSeen` boolean NOT NULL DEFAULT false,
  ADD `programName` varchar(160) NULL,
  ADD `programStart` varchar(10) NULL,
  ADD `programEnd` varchar(10) NULL,
  ADD `habitWindowStart` varchar(10) NULL,
  ADD `habitWindowEnd` varchar(10) NULL;
