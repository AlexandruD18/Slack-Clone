import type { AddressInfo } from "net";
import request from "supertest";
import WebSocket from "ws";

/**
 * Avvia l'app su una porta libera. L'import è dinamico: così un file di test può
 * cambiare le variabili d'ambiente (es. DISABLE_RATE_LIMITS) prima che la configurazione
 * venga letta.
 */
export async function startApp() {
    const { createApp, errorHandler } = await import("../server/app");
    const { pool, db } = await import("../server/db");
    const { app, httpServer, wss } = createApp();
    app.use(errorHandler);

    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    const { port } = httpServer.address() as AddressInfo;

    return {
        app,
        port,
        db,
        pool,
        http: () => request(app),
        async close() {
            for (const client of wss.clients) client.terminate();
            await new Promise<void>((resolve) => wss.close(() => resolve()));
            // I socket chiusi aggiornano la presenza nel database: aspetto prima di chiudere il pool.
            await sleep(200);
            httpServer.closeAllConnections();
            await new Promise<void>((resolve) => httpServer.close(() => resolve()));
            await pool.end();
        },
    };
}

export type TestApp = Awaited<ReturnType<typeof startApp>>;

let counter = 0;

/** Registra un utente con email unica e restituisce token e dati. */
export async function registerUser(app: TestApp, name = "Utente") {
    counter += 1;
    const email = `${name.toLowerCase().replace(/\W/g, "")}.${Date.now()}.${counter}@esempio.it`;
    const res = await app
        .http()
        .post("/api/auth/register")
        .send({ email, password: "password-sicura", name });
    if (res.status !== 201) {
        throw new Error(`Registrazione fallita (${res.status}): ${JSON.stringify(res.body)}`);
    }
    return {
        token: res.body.token as string,
        user: res.body.user as { id: string; name: string; email: string },
        email,
        auth: { Authorization: `Bearer ${res.body.token}` },
    };
}

export type TestUser = Awaited<ReturnType<typeof registerUser>>;

/** Crea un workspace e restituisce anche il suo #general. */
export async function createWorkspace(app: TestApp, owner: TestUser, name = "Redazione") {
    const ws = await app.http().post("/api/workspaces").set(owner.auth).send({ name });
    const channels = await app.http().get(`/api/workspaces/${ws.body.id}/channels`).set(owner.auth);
    return {
        workspace: ws.body as { id: string; name: string },
        general: channels.body.find((c: { name: string }) => c.name === "general") as {
            id: string;
        },
    };
}

/** Porta un utente dentro un workspace passando da un vero invito. */
export async function joinWithInvite(
    app: TestApp,
    owner: TestUser,
    guest: TestUser,
    workspaceId: string,
) {
    const invite = await app.http().post(`/api/workspaces/${workspaceId}/invites`).set(owner.auth);
    await app.http().post(`/api/invites/${invite.body.token}/accept`).set(guest.auth).expect(200);
    return invite.body as { id: string; token: string };
}

/** Client WebSocket che registra tutti gli eventi ricevuti. */
export function connectSocket(app: TestApp, token?: string) {
    const ws = new WebSocket(`ws://127.0.0.1:${app.port}/ws`);
    const events: { type: string; payload: unknown }[] = [];
    const closed = new Promise<number>((resolve) => ws.on("close", (code) => resolve(code)));
    const ready = new Promise<void>((resolve, reject) => {
        ws.on("open", () => {
            if (token) ws.send(JSON.stringify({ type: "auth", token }));
        });
        ws.on("message", (data) => {
            const event = JSON.parse(String(data));
            events.push(event);
            if (event.type === "auth:ok") resolve();
        });
        ws.on("close", () => reject(new Error("connessione chiusa prima dell'autenticazione")));
    });
    // Evita "unhandled rejection" nei test che si aspettano la chiusura.
    ready.catch(() => {});

    return {
        ws,
        events,
        ready,
        closed,
        send: (type: string, payload: unknown) => ws.send(JSON.stringify({ type, payload })),
        /** Aspetta un evento che soddisfa la condizione, oppure fallisce dopo il timeout. */
        async waitFor(type: string, match: (payload: never) => boolean = () => true, ms = 2000) {
            const deadline = Date.now() + ms;
            while (Date.now() < deadline) {
                const found = events.find((e) => e.type === type && match(e.payload as never));
                if (found) return found.payload;
                await new Promise((r) => setTimeout(r, 20));
            }
            throw new Error(`Evento ${type} non arrivato entro ${ms} ms`);
        },
        close: () => ws.close(),
    };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
