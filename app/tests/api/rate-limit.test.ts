import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerUser, startApp, type TestApp } from "../helpers";

// Questo file prova proprio i limiti: li riattivo prima che la configurazione venga letta.
process.env.DISABLE_RATE_LIMITS = "false";

let app: TestApp;

beforeAll(async () => {
    app = await startApp();
});

afterAll(async () => {
    await app.close();
});

describe("limiti di richieste", () => {
    it("blocca l'undicesimo login fallito sullo stesso account, non gli altri account", async () => {
        const victim = await registerUser(app, "Bersaglio");
        const other = await registerUser(app, "Altro");

        const attempts = [];
        for (let i = 0; i < 11; i++) {
            attempts.push(
                await app
                    .http()
                    .post("/api/auth/login")
                    .send({ email: victim.email, password: `sbagliata-${i}` }),
            );
        }
        expect(attempts.slice(0, 10).every((r) => r.status === 401)).toBe(true);
        expect(attempts[10].status).toBe(429);
        expect(attempts[10].body.message).toContain("Troppe richieste");

        // Stessa email con maiuscole diverse: conta come lo stesso account.
        await app
            .http()
            .post("/api/auth/login")
            .send({ email: victim.email.toUpperCase(), password: "password-sicura" })
            .expect(429);

        // Un altro account dallo stesso IP entra senza problemi.
        await app
            .http()
            .post("/api/auth/login")
            .send({ email: other.email, password: "password-sicura" })
            .expect(200);
    });

    it("i login riusciti non consumano il limite", async () => {
        const user = await registerUser(app, "Assiduo");
        for (let i = 0; i < 12; i++) {
            await app
                .http()
                .post("/api/auth/login")
                .send({ email: user.email, password: "password-sicura" })
                .expect(200);
        }
    });
});
