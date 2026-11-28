export type RiskLevel = "clear" | "watch" | "at_risk";

export function assessRisk(input: {
  missedCheckIn: boolean;
  daysSinceActivity: number | null;
  inFirst30Days: boolean;
  daysUntilProgramEnd: number | null;
}): { level: RiskLevel; signals: string[] } {
  const signals: string[] = [];
  if (input.missedCheckIn) signals.push("Missed this week's check-in");
  const activityLimit = input.inFirst30Days ? 4 : 7;
  if (input.daysSinceActivity !== null && input.daysSinceActivity >= activityLimit) {
    signals.push(
      input.daysSinceActivity >= 400
        ? "No Trainerize workout on file"
        : `No workout logged in ${input.daysSinceActivity} days`,
    );
  }
  if (input.daysUntilProgramEnd !== null && input.daysUntilProgramEnd >= 0 && input.daysUntilProgramEnd <= 14) {
    signals.push(`Program ends in ${input.daysUntilProgramEnd} days`);
  }

  const lowActivity = signals.some((signal) => signal.startsWith("No workout") || signal.startsWith("No Trainerize"));
  let level: RiskLevel = "clear";
  if (input.missedCheckIn || (lowActivity && input.inFirst30Days)) level = "at_risk";
  else if (lowActivity || signals.length > 0) level = "watch";
  return { level, signals };
}
