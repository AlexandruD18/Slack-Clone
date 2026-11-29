import { defineConfig } from "vitest/config";
import path from "path";

/** Database di test: mai quello di sviluppo, perché il setup lo svuota. */
const testDatabaseUrl =
    process.env.TEST_DATABASE_URL ?? "postgresql://dev:dev@localhost:5439/slack_test";

export default defineConfig({
    resolve: {
        alias: {
            "@": path.resolve(import.meta.dirname, "client", "src"),
            "@shared": path.resolve(import.meta.dirname, "shared"),
        },
    },
    test: {
        environment: "node",
        include: ["tests/**/*.test.ts"],
        globalSetup: ["tests/global-setup.ts"],
        // Tutti i file usano lo stesso database: li eseguo uno alla volta.
        fileParallelism: false,
        testTimeout: 15_000,
        hookTimeout: 30_000,
        env: {
            NODE_ENV: "test",
            DATABASE_URL: testDatabaseUrl,
            JWT_SECRET: "segreto-di-test-lungo-almeno-trentadue-caratteri-0123",
            DISABLE_RATE_LIMITS: "true",
        },
    },
});
