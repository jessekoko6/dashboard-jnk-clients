import mysql from "mysql2/promise";
import { randomUUID } from "node:crypto";

const APPROVED_EMAIL = "jessekoko6@gmail.com";

/**
 * One-time-safe setup for the explicitly approved Head Coach mapping. It does
 * not create a user, grant users.role=admin, or autoapprove other visitors.
 * This finite CLI helper opens and closes its own database connection.
 */
export async function seedApprovedHeadCoachMembership(): Promise<"created" | "already_exists"> {
  if (!process.env.DATABASE_URL) throw new Error("Database is unavailable");
  const connection = await mysql.createConnection(process.env.DATABASE_URL);
  try {
    const [existing] = await connection.execute<mysql.RowDataPacket[]>(
      "SELECT id FROM retention_memberships WHERE email = ? LIMIT 1",
      [APPROVED_EMAIL]
    );
    if (existing[0]) return "already_exists";
    await connection.execute(
      "INSERT INTO retention_memberships (id, email, name, role, coachId, approvedAt) VALUES (?, ?, ?, ?, ?, ?)",
      [randomUUID(), APPROVED_EMAIL, "Jesse", "head_coach", null, new Date()]
    );
    return "created";
  } finally {
    await connection.end();
  }
}

if (process.argv[1]?.endsWith("seedApprovedMembership.ts")) {
  seedApprovedHeadCoachMembership()
    .then(result => console.log(`Approved Head Coach membership ${result}.`))
    .catch(error => {
      console.error(error instanceof Error ? error.message : "Membership seed failed.");
      process.exitCode = 1;
    });
}
