import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import path from "path";

/**
 * Prima di tutti i test: applica le migrazioni al database di test e lo svuota.
 * Così i test partono sempre dallo stesso stato e provano anche le migrazioni.
 */
export default async function setup() {
    const url = process.env.TEST_DATABASE_URL ?? "postgresql://dev:dev@localhost:5439/slack_test";
    if (!/test/i.test(new URL(url).pathname)) {
        // Protezione: il setup cancella tutti i dati.
        throw new Error(`Il database dei test deve avere "test" nel nome, non ${url}`);
    }

    const pool = new pg.Pool({ connectionString: url });
    try {
        await migrate(drizzle(pool), {
            migrationsFolder: path.resolve(import.meta.dirname, "..", "migrations"),
        });
        await pool.query(`
            TRUNCATE users, workspaces, workspace_members, channels, channel_members,
                     messages, direct_messages, workspace_invites
            RESTART IDENTITY CASCADE
        `);
    } finally {
        await pool.end();
    }
}
