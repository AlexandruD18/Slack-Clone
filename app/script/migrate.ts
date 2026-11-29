import "dotenv/config";
import pg from "pg";
import path from "path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

/**
 * Applica le migrazioni di migrations/. Rispetto a `drizzle-kit migrate` mostra
 * il messaggio di Postgres quando una migrazione si ferma (es. email doppie).
 */
async function main() {
    const url = process.env.DATABASE_URL;
    if (!url) {
        console.error("DATABASE_URL non impostata: controlla il file .env");
        process.exit(1);
    }

    const pool = new pg.Pool({ connectionString: url });
    try {
        await migrate(drizzle(pool), {
            migrationsFolder: path.resolve(import.meta.dirname, "..", "migrations"),
        });
        console.log("Migrazioni applicate.");
    } catch (error) {
        const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
        console.error("Migrazione non riuscita, nessuna modifica applicata:");
        console.error(cause instanceof Error ? cause.message : cause);
        process.exitCode = 1;
    } finally {
        await pool.end();
    }
}

void main();
