import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
    connectSocket,
    createWorkspace,
    joinWithInvite,
    registerUser,
    sleep,
    startApp,
    type TestApp,
} from "./helpers";

let app: TestApp;

beforeAll(async () => {
    app = await startApp();
});

afterAll(async () => {
    await app.close();
});

describe("autenticazione del WebSocket", () => {
    it("accetta il token nel primo messaggio", async () => {
        const user = await registerUser(app, "Socket");
        const socket = connectSocket(app, user.token);
        await socket.ready;
        expect(socket.events[0]).toEqual({ type: "auth:ok", payload: { userId: user.user.id } });
        socket.close();
    });

    it("chiude con 1008 un token falso", async () => {
        const socket = connectSocket(app, "token.falso.davvero");
        expect(await socket.closed).toBe(1008);
    });

    it("non accetta più il token nella URL", async () => {
        const user = await registerUser(app, "Url");
        const ws = new WebSocket(`ws://127.0.0.1:${app.port}/ws?token=${user.token}`);
        const received: string[] = [];
        ws.on("message", (data) => received.push(String(data)));
        const code = await new Promise((resolve) => ws.on("close", resolve));
        // Trattato come chi non si autentica: nessun auth:ok e chiusura per timeout.
        expect(code).toBe(4000);
        expect(received.some((m) => m.includes("auth:ok"))).toBe(false);
    }, 10_000);

    it("chiude chi non si autentica entro 5 secondi con 4000 (non 1008: il client riprova)", async () => {
        const socket = connectSocket(app);
        const started = Date.now();
        expect(await socket.closed).toBe(4000);
        expect(Date.now() - started).toBeGreaterThanOrEqual(4500);
    }, 10_000);

    it("rifiuta con 404 gli upgrade su altri percorsi quando nessuno li gestisce", async () => {
        const ws = new WebSocket(`ws://127.0.0.1:${app.port}/altro`);
        const error = await new Promise<Error>((resolve) => ws.on("error", resolve));
        expect(error.message).toContain("404");
    });
});

describe("eventi in tempo reale", () => {
    it("i messaggi dei canali pubblici arrivano a tutto il workspace, tranne al mittente", async () => {
        const anna = await registerUser(app, "Anna");
        const bruno = await registerUser(app, "Bruno");
        const { workspace, general } = await createWorkspace(app, anna);
        await joinWithInvite(app, anna, bruno, workspace.id);

        const sockA = connectSocket(app, anna.token);
        const sockB = connectSocket(app, bruno.token);
        await Promise.all([sockA.ready, sockB.ready]);

        await app
            .http()
            .post(`/api/channels/${general.id}/messages`)
            .set(anna.auth)
            .send({ content: "ciao a tutti" })
            .expect(201);

        const received = (await sockB.waitFor(
            "message:new",
            (p: { content: string }) => p.content === "ciao a tutti",
        )) as { sender: Record<string, unknown> };
        expect(received.sender).not.toHaveProperty("email");
        expect(sockA.events.some((e) => e.type === "message:new")).toBe(false);

        sockA.close();
        sockB.close();
    });

    it('messaggi e "sta scrivendo" dei canali privati arrivano solo ai membri', async () => {
        const anna = await registerUser(app, "Carlo");
        const bruno = await registerUser(app, "Dina");
        const { workspace } = await createWorkspace(app, anna);
        await joinWithInvite(app, anna, bruno, workspace.id);
        const secret = await app
            .http()
            .post(`/api/workspaces/${workspace.id}/channels`)
            .set(anna.auth)
            .send({ name: "segreto", isPrivate: true });

        const sockB = connectSocket(app, bruno.token);
        const sockA = connectSocket(app, anna.token);
        await Promise.all([sockA.ready, sockB.ready]);

        await app
            .http()
            .post(`/api/channels/${secret.body.id}/messages`)
            .set(anna.auth)
            .send({ content: "riservato" });
        sockA.send("typing:start", { channelId: secret.body.id });
        // Bruno prova a scrivere nel canale privato: non deve arrivare ad Anna.
        sockB.send("typing:start", { channelId: secret.body.id });
        await sleep(400);

        expect(sockB.events.some((e) => e.type === "message:new")).toBe(false);
        expect(sockB.events.some((e) => e.type === "typing:start")).toBe(false);
        expect(sockA.events.some((e) => e.type === "typing:start")).toBe(false);

        sockA.close();
        sockB.close();
    });

    it("i DM arrivano solo al destinatario", async () => {
        const anna = await registerUser(app, "Elia");
        const bruno = await registerUser(app, "Fede");
        const carla = await registerUser(app, "Greta");
        const { workspace } = await createWorkspace(app, anna);
        await joinWithInvite(app, anna, bruno, workspace.id);
        await joinWithInvite(app, anna, carla, workspace.id);

        const sockB = connectSocket(app, bruno.token);
        const sockC = connectSocket(app, carla.token);
        await Promise.all([sockB.ready, sockC.ready]);

        await app
            .http()
            .post(`/api/dm/${bruno.user.id}`)
            .set(anna.auth)
            .send({ content: "solo per te" });
        await sockB.waitFor("dm:new", (p: { content: string }) => p.content === "solo per te");
        await sleep(200);
        expect(sockC.events.some((e) => e.type === "dm:new")).toBe(false);

        sockB.close();
        sockC.close();
    });

    it("annuncia chi entra con un invito e la presenza", async () => {
        const anna = await registerUser(app, "Ivo");
        const bruno = await registerUser(app, "Lia");
        const { workspace } = await createWorkspace(app, anna);
        const sockA = connectSocket(app, anna.token);
        await sockA.ready;

        await joinWithInvite(app, anna, bruno, workspace.id);
        await sockA.waitFor(
            "member:joined",
            (p: { user: { id: string } }) => p.user.id === bruno.user.id,
        );

        const sockB = connectSocket(app, bruno.token);
        await sockB.ready;
        await sockA.waitFor(
            "presence:update",
            (p: { userId: string; status: string }) =>
                p.userId === bruno.user.id && p.status === "online",
        );
        sockB.close();
        await sockA.waitFor(
            "presence:update",
            (p: { userId: string; status: string }) =>
                p.userId === bruno.user.id && p.status === "offline",
        );
        sockA.close();
    });
});
