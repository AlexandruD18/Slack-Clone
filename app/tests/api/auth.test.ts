import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerUser, startApp, type TestApp } from "../helpers";

let app: TestApp;

beforeAll(async () => {
    app = await startApp();
});

afterAll(async () => {
    await app.close();
});

describe("registrazione", () => {
    it("crea l'utente, restituisce un token e mai la password", async () => {
        const res = await app
            .http()
            .post("/api/auth/register")
            .send({ email: " Nuovo@Esempio.IT ", password: "password-sicura", name: " Nuovo " })
            .expect(201);

        expect(res.body.token).toEqual(expect.any(String));
        expect(res.body.user).toMatchObject({ email: "nuovo@esempio.it", name: "Nuovo" });
        expect(JSON.stringify(res.body)).not.toMatch(/password|\$2b\$/);
    });

    it("rifiuta un'email già registrata con 409", async () => {
        const user = await registerUser(app, "Doppio");
        const res = await app
            .http()
            .post("/api/auth/register")
            .send({ email: user.email.toUpperCase(), password: "password-sicura", name: "Altro" });
        expect(res.status).toBe(409);
    });

    it("risponde 400 con il primo errore di validazione", async () => {
        const res = await app
            .http()
            .post("/api/auth/register")
            .send({ email: "a@b.it", password: "corta", name: "Al" });
        expect(res.status).toBe(400);
        expect(res.body.message).toContain("8 caratteri");
    });
});

describe("email nel database", () => {
    it("l'indice unico impedisce due account che differiscono solo per le maiuscole", async () => {
        const user = await registerUser(app, "Indice");
        const { sql } = await import("drizzle-orm");
        await expect(
            app.db.execute(
                sql`insert into users (email, password, name) values (${user.email.toUpperCase()}, 'x', 'Doppio')`,
            ),
        ).rejects.toThrow();
    });

    it("i messaggi di validazione predefiniti sono in italiano", async () => {
        const res = await app.http().post("/api/auth/register").send({}).expect(400);
        expect(res.body.message).not.toMatch(/expected|required|invalid input/i);
    });
});

describe("login", () => {
    it("accetta l'email con maiuscole diverse", async () => {
        const user = await registerUser(app, "Login");
        const res = await app
            .http()
            .post("/api/auth/login")
            .send({ email: user.email.toUpperCase(), password: "password-sicura" })
            .expect(200);
        expect(res.body.user.id).toBe(user.user.id);
        expect(JSON.stringify(res.body)).not.toMatch(/\$2b\$/);
    });

    it("dà lo stesso 401 per password sbagliata ed email inesistente", async () => {
        const user = await registerUser(app, "Errato");
        const wrong = await app
            .http()
            .post("/api/auth/login")
            .send({ email: user.email, password: "sbagliata" });
        const missing = await app
            .http()
            .post("/api/auth/login")
            .send({ email: "nessuno@esempio.it", password: "sbagliata" });
        expect(wrong.status).toBe(401);
        expect(missing.status).toBe(401);
        expect(wrong.body).toEqual(missing.body);
    });
});

describe("sessione", () => {
    it("/api/auth/me restituisce l'utente con la sua email", async () => {
        const user = await registerUser(app, "Io");
        const res = await app.http().get("/api/auth/me").set(user.auth).expect(200);
        expect(res.body).toMatchObject({ id: user.user.id, email: user.email });
        expect(res.body).not.toHaveProperty("password");
    });

    it("senza token o con un token falso risponde 401", async () => {
        await app.http().get("/api/auth/me").expect(401);
        await app.http().get("/api/auth/me").set("Authorization", "Bearer a.b.c").expect(401);
        await app.http().get("/api/workspaces").set("Authorization", "Basic xyz").expect(401);
    });

    it("aggiorna il profilo e rifiuta campi non previsti", async () => {
        const user = await registerUser(app, "Profilo");
        const ok = await app
            .http()
            .patch("/api/users/me")
            .set(user.auth)
            .send({ statusMessage: "In riunione", avatar: "https://esempio.it/a.png" })
            .expect(200);
        expect(ok.body.statusMessage).toBe("In riunione");

        await app.http().patch("/api/users/me").set(user.auth).send({ isAdmin: true }).expect(400);
        await app
            .http()
            .patch("/api/users/me")
            .set(user.auth)
            .send({ avatar: "javascript:alert(1)" })
            .expect(400);
    });
});

describe("errori e intestazioni", () => {
    it("JSON malformato 400, corpo troppo grande 413", async () => {
        const user = await registerUser(app, "Errori");
        await app
            .http()
            .post("/api/workspaces")
            .set(user.auth)
            .set("Content-Type", "application/json")
            .send("{non json")
            .expect(400);
        await app
            .http()
            .post("/api/workspaces")
            .set(user.auth)
            .send({ name: "x".repeat(200_000) })
            .expect(413);
    });

    it("imposta le intestazioni di sicurezza", async () => {
        const res = await app.http().get("/api/health").expect(200);
        expect(res.headers["x-content-type-options"]).toBe("nosniff");
        expect(res.headers["referrer-policy"]).toBe("no-referrer");
        expect(res.headers["x-powered-by"]).toBeUndefined();
    });
});
