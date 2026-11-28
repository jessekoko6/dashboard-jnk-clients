import { migrate } from "drizzle-orm/mysql2/migrator";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import path from "node:path";
import { env } from "./env";
import * as schema from "./schema";

export const pool = mysql.createPool({
  uri: env.databaseUrl,
  connectionLimit: 10,
  timezone: "Z",
  waitForConnections: true,
});

export const db = drizzle(pool, { schema, mode: "default" });

export async function runMigrations() {
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
}

export async function pingDatabase() {
  await pool.query("SELECT 1");
}

export async function withMysqlLock<T>(
  name: string,
  work: () => Promise<T>,
): Promise<{ skipped: true } | { skipped: false; value: T }> {
  const connection = await pool.getConnection();
  try {
    const [rows] = await connection.query("SELECT GET_LOCK(?, 0) AS locked", [name]);
    const locked = Array.isArray(rows) && Number((rows[0] as { locked?: number } | undefined)?.locked) === 1;
    if (!locked) return { skipped: true };
    try {
      const value = await work();
      return { skipped: false, value };
    } finally {
      await connection.query("SELECT RELEASE_LOCK(?)", [name]);
    }
  } finally {
    connection.release();
  }
}
