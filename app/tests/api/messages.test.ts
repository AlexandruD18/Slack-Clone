import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createWorkspace, joinWithInvite, registerUser, startApp, type TestApp } from "../helpers";

let app: TestApp;

beforeAll(async () => {
    app = await startApp();
});

afterAll(async () => {
    await app.close();
});

type Msg = { id: string; content: string };

/** Legge tutta la cronologia pagina per pagina, come fa il client. */
async function readAll(app: TestApp, url: string, auth: Record<string, string>, limit: number) {
    const seen: Msg[] = [];
    let before: string | undefined;
    for (let page = 0; page < 50; page++) {
        const res = await app
            .http()
            .get(url)
            .query({ limit, ...(before ? { before } : {}) })
            .set(auth)
            .expect(200);
        const batch = res.body as Msg[];
        seen.unshift(...batch);
        if (batch.length < limit) break;
        before = batch[0].id;
    }
    return seen;
}

describe("messaggi nei canali", () => {
    it("restituisce gli ultimi messaggi in ordine cronologico", async () => {
        const owner = await registerUser(app, "Mara");
        const { general } = await createWorkspace(app, owner);
        for (let i = 1; i <= 7; i++) {
            await app
                .http()
                .post(`/api/channels/${general.id}/messages`)
                .set(owner.auth)
                .send({ content: `messaggio ${i}` })
                .expect(201);
        }

        const res = await app
            .http()
            .get(`/api/channels/${general.id}/messages`)
            .query({ limit: 3 })
            .set(owner.auth)
            .expect(200);
        expect(res.body.map((m: Msg) => m.content)).toEqual([
            "messaggio 5",
            "messaggio 6",
            "messaggio 7",
        ]);
    });

    it("non perde messaggi scritti nello stesso millisecondo", async () => {
        const owner = await registerUser(app, "Nadia");
        const { general } = await createWorkspace(app, owner);
        // Dieci messaggi nello stesso millisecondo, distinti solo dai microsecondi.
        await app.db.execute(sql`
            insert into messages (channel_id, sender_id, content, created_at)
            select ${general.id}, ${owner.user.id}, 'm' || g,
                   timestamp '2026-11-23 10:00:00.123' + (g || ' microseconds')::interval
            from generate_series(1, 10) g
        `);

        const all = await readAll(app, `/api/channels/${general.id}/messages`, owner.auth, 3);
        expect(all.map((m) => m.content)).toEqual(
            Array.from({ length: 10 }, (_, i) => `m${i + 1}`),
        );
    });

    it("convalida contenuto e parametri", async () => {
        const owner = await registerUser(app, "Omar");
        const { general } = await createWorkspace(app, owner);
        const url = `/api/channels/${general.id}/messages`;

        await app.http().post(url).set(owner.auth).send({ content: "   " }).expect(400);
        await app
            .http()
            .post(url)
            .set(owner.auth)
            .send({ content: "x".repeat(4001) })
            .expect(400);
        await app.http().get(url).query({ limit: 500 }).set(owner.auth).expect(400);
        await app.http().get(url).query({ before: "non-un-uuid" }).set(owner.auth).expect(400);
        // Cursore valido ma di un altro canale.
        await app
            .http()
            .get(url)
            .query({ before: "00000000-0000-4000-8000-000000000000" })
            .set(owner.auth)
            .expect(400);
    });

    it("la risposta all'invio contiene il mittente senza email", async () => {
        const owner = await registerUser(app, "Paola");
        const { general } = await createWorkspace(app, owner);
        const res = await app
            .http()
            .post(`/api/channels/${general.id}/messages`)
            .set(owner.auth)
            .send({ content: "  ciao  " })
            .expect(201);
        expect(res.body).toMatchObject({ content: "ciao", sender: { id: owner.user.id } });
        expect(res.body.sender).not.toHaveProperty("email");
    });
});

describe("messaggi diretti", () => {
    it("sono possibili solo tra persone che condividono un workspace", async () => {
        const anna = await registerUser(app, "Quinto");
        const bruno = await registerUser(app, "Rita");
        const stranger = await registerUser(app, "Sara");
        const { workspace } = await createWorkspace(app, anna);
        await joinWithInvite(app, anna, bruno, workspace.id);

        await app
            .http()
            .post(`/api/dm/${bruno.user.id}`)
            .set(anna.auth)
            .send({ content: "ciao Bruno" })
            .expect(201);
        const conversation = await app
            .http()
            .get(`/api/dm/${anna.user.id}`)
            .set(bruno.auth)
            .expect(200);
        expect(conversation.body).toHaveLength(1);
        expect(JSON.stringify(conversation.body)).not.toMatch(/@esempio\.it|\$2b\$/);

        // Estraneo e utente inesistente rispondono allo stesso modo.
        const toStranger = await app
            .http()
            .post(`/api/dm/${stranger.user.id}`)
            .set(anna.auth)
            .send({ content: "ciao" });
        const toNobody = await app
            .http()
            .post(`/api/dm/00000000-0000-4000-8000-000000000000`)
            .set(anna.auth)
            .send({ content: "ciao" });
        expect(toStranger.status).toBe(404);
        expect(toNobody.status).toBe(404);
        expect(toStranger.body).toEqual(toNobody.body);
        await app.http().get(`/api/dm/non-un-uuid`).set(anna.auth).expect(404);
    });

    it("pagina anche le conversazioni", async () => {
        const anna = await registerUser(app, "Teo");
        const bruno = await registerUser(app, "Ugo");
        const { workspace } = await createWorkspace(app, anna);
        await joinWithInvite(app, anna, bruno, workspace.id);
        for (let i = 1; i <= 5; i++) {
            const [from, to] = i % 2 ? [anna, bruno] : [bruno, anna];
            await app
                .http()
                .post(`/api/dm/${to.user.id}`)
                .set(from.auth)
                .send({ content: `dm ${i}` })
                .expect(201);
        }
        const all = await readAll(app, `/api/dm/${bruno.user.id}`, anna.auth, 2);
        expect(all.map((m) => m.content)).toEqual(["dm 1", "dm 2", "dm 3", "dm 4", "dm 5"]);
    });
});
