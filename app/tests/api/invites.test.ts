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

describe("inviti", () => {
    it("solo owner e admin creano, vedono e revocano inviti", async () => {
        const owner = await registerUser(app, "Vera");
        const member = await registerUser(app, "Walter");
        const stranger = await registerUser(app, "Zoe");
        const { workspace } = await createWorkspace(app, owner);
        await joinWithInvite(app, owner, member, workspace.id);
        const url = `/api/workspaces/${workspace.id}/invites`;

        await app.http().post(url).set(member.auth).expect(403);
        await app.http().get(url).set(member.auth).expect(403);
        // Per chi non è membro il workspace non esiste.
        await app.http().post(url).set(stranger.auth).expect(404);
    });

    it("il token esce una volta sola e nel database c'è solo il suo hash", async () => {
        const owner = await registerUser(app, "Alba");
        const { workspace } = await createWorkspace(app, owner);
        const created = await app
            .http()
            .post(`/api/workspaces/${workspace.id}/invites`)
            .set(owner.auth)
            .expect(201);
        expect(created.body.token).toMatch(/^[A-Za-z0-9_-]{32}$/);
        expect(created.body.path).toBe(`/invito/${created.body.token}`);

        const rows = await app.db.execute(
            sql`select token_hash from workspace_invites where id = ${created.body.id}`,
        );
        expect(rows.rows[0].token_hash).not.toBe(created.body.token);

        const list = await app
            .http()
            .get(`/api/workspaces/${workspace.id}/invites`)
            .set(owner.auth)
            .expect(200);
        expect(list.body).toEqual([expect.objectContaining({ id: created.body.id, uses: 0 })]);
        expect(JSON.stringify(list.body)).not.toMatch(/token/i);
    });

    it("anteprima, accettazione idempotente e conteggio degli utilizzi", async () => {
        const owner = await registerUser(app, "Bice");
        const guest = await registerUser(app, "Ciro");
        const { workspace, general } = await createWorkspace(app, owner, "Studio");
        const invite = await app
            .http()
            .post(`/api/workspaces/${workspace.id}/invites`)
            .set(owner.auth);

        await app.http().get(`/api/invites/${invite.body.token}`).expect(401);
        const preview = await app
            .http()
            .get(`/api/invites/${invite.body.token}`)
            .set(guest.auth)
            .expect(200);
        expect(preview.body).toEqual({
            workspace: { id: workspace.id, name: "Studio" },
            alreadyMember: false,
        });

        await app
            .http()
            .post(`/api/invites/${invite.body.token}/accept`)
            .set(guest.auth)
            .expect(200);
        await app
            .http()
            .post(`/api/invites/${invite.body.token}/accept`)
            .set(guest.auth)
            .expect(200);

        const members = await app
            .http()
            .get(`/api/channels/${general.id}/members`)
            .set(guest.auth)
            .expect(200);
        expect(members.body.map((u: { id: string }) => u.id)).toContain(guest.user.id);

        const list = await app
            .http()
            .get(`/api/workspaces/${workspace.id}/invites`)
            .set(owner.auth);
        expect(list.body[0].uses).toBe(1);

        await app.http().get(`/api/invites/token-inventato`).set(guest.auth).expect(404);
    });

    it("un invito revocato o scaduto non funziona più", async () => {
        const owner = await registerUser(app, "Dora");
        const late = await registerUser(app, "Ezio");
        const { workspace } = await createWorkspace(app, owner);
        const url = `/api/workspaces/${workspace.id}/invites`;

        const revoked = await app.http().post(url).set(owner.auth);
        await app.http().delete(`${url}/${revoked.body.id}`).set(owner.auth).expect(204);
        await app.http().delete(`${url}/${revoked.body.id}`).set(owner.auth).expect(404);
        await app
            .http()
            .post(`/api/invites/${revoked.body.token}/accept`)
            .set(late.auth)
            .expect(404);

        const expired = await app.http().post(url).set(owner.auth);
        await app.db.execute(
            sql`update workspace_invites set expires_at = now() - interval '1 minute' where id = ${expired.body.id}`,
        );
        await app.http().get(`/api/invites/${expired.body.token}`).set(late.auth).expect(404);
        await app
            .http()
            .post(`/api/invites/${expired.body.token}/accept`)
            .set(late.auth)
            .expect(404);

        const list = await app.http().get(url).set(owner.auth);
        expect(list.body).toEqual([]);
    });

    it("con accettazioni e revoca in parallelo, ogni 200 corrisponde a un membro", async () => {
        const owner = await registerUser(app, "Fiore");
        const { workspace } = await createWorkspace(app, owner);
        const guests = await Promise.all(
            Array.from({ length: 8 }, (_, i) => registerUser(app, `Ospite${i}`)),
        );
        const invite = await app
            .http()
            .post(`/api/workspaces/${workspace.id}/invites`)
            .set(owner.auth);

        const accepts = guests.map((guest) =>
            app.http().post(`/api/invites/${invite.body.token}/accept`).set(guest.auth),
        );
        const revoke = app
            .http()
            .delete(`/api/workspaces/${workspace.id}/invites/${invite.body.id}`)
            .set(owner.auth);
        const [results, revokeResult] = await Promise.all([Promise.all(accepts), revoke]);
        expect(revokeResult.status).toBe(204);

        const members = await app
            .http()
            .get(`/api/workspaces/${workspace.id}/members`)
            .set(owner.auth);
        const memberIds = new Set(members.body.map((m: { user: { id: string } }) => m.user.id));
        guests.forEach((guest, i) => {
            expect(results[i].status === 200).toBe(memberIds.has(guest.user.id));
        });
    });
});

describe("join tramite invito", () => {
    it("chi entra diventa member e vede i canali pubblici", async () => {
        const owner = await registerUser(app, "Gaia");
        const guest = await registerUser(app, "Elio");
        const { workspace } = await createWorkspace(app, owner);
        await joinWithInvite(app, owner, guest, workspace.id);
        const members = await app
            .http()
            .get(`/api/workspaces/${workspace.id}/members`)
            .set(owner.auth);
        expect(members.body).toContainEqual(
            expect.objectContaining({
                role: "member",
                user: expect.objectContaining({ id: guest.user.id }),
            }),
        );
    });
});
