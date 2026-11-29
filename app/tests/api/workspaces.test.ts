import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWorkspace, joinWithInvite, registerUser, startApp, type TestApp } from "../helpers";

let app: TestApp;

beforeAll(async () => {
    app = await startApp();
});

afterAll(async () => {
    await app.close();
});

describe("workspace", () => {
    it("nasce con il proprietario e il canale #general", async () => {
        const owner = await registerUser(app, "Proprietaria");
        const { workspace, general } = await createWorkspace(app, owner);
        expect(general).toBeDefined();

        const members = await app
            .http()
            .get(`/api/workspaces/${workspace.id}/members`)
            .set(owner.auth)
            .expect(200);
        expect(members.body).toEqual([
            expect.objectContaining({
                role: "owner",
                user: expect.objectContaining({ id: owner.user.id }),
            }),
        ]);
    });

    it("i membri non mostrano email né password", async () => {
        const owner = await registerUser(app, "Anna");
        const guest = await registerUser(app, "Bruno");
        const { workspace } = await createWorkspace(app, owner);
        await joinWithInvite(app, owner, guest, workspace.id);

        const res = await app
            .http()
            .get(`/api/workspaces/${workspace.id}/members`)
            .set(guest.auth)
            .expect(200);
        expect(res.body).toHaveLength(2);
        expect(JSON.stringify(res.body)).not.toMatch(/@esempio\.it|password|\$2b\$/);
    });

    it("chi non è membro riceve 404, senza scoprire che il workspace esiste", async () => {
        const owner = await registerUser(app, "Carla");
        const stranger = await registerUser(app, "Estraneo");
        const { workspace } = await createWorkspace(app, owner);

        await app.http().get(`/api/workspaces/${workspace.id}`).set(stranger.auth).expect(404);
        await app
            .http()
            .get(`/api/workspaces/${workspace.id}/members`)
            .set(stranger.auth)
            .expect(404);
        await app
            .http()
            .get(`/api/workspaces/${workspace.id}/channels`)
            .set(stranger.auth)
            .expect(404);
    });
});

describe("canali", () => {
    it("normalizza il nome e rifiuta i doppioni con 409", async () => {
        const owner = await registerUser(app, "Dario");
        const { workspace } = await createWorkspace(app, owner);
        const created = await app
            .http()
            .post(`/api/workspaces/${workspace.id}/channels`)
            .set(owner.auth)
            .send({ name: "Marketing Italia", isPrivate: false })
            .expect(201);
        expect(created.body.name).toBe("marketing-italia");

        await app
            .http()
            .post(`/api/workspaces/${workspace.id}/channels`)
            .set(owner.auth)
            .send({ name: "marketing-italia", isPrivate: false })
            .expect(409);
        await app
            .http()
            .post(`/api/workspaces/${workspace.id}/channels`)
            .set(owner.auth)
            .send({ name: "a b!", isPrivate: false })
            .expect(400);
    });

    it("un canale privato resta invisibile, illeggibile e non scrivibile per i non membri", async () => {
        const owner = await registerUser(app, "Elena");
        const guest = await registerUser(app, "Fabio");
        const { workspace } = await createWorkspace(app, owner);
        await joinWithInvite(app, owner, guest, workspace.id);

        const secret = await app
            .http()
            .post(`/api/workspaces/${workspace.id}/channels`)
            .set(owner.auth)
            .send({ name: "direzione", isPrivate: true })
            .expect(201);

        const visible = await app
            .http()
            .get(`/api/workspaces/${workspace.id}/channels`)
            .set(guest.auth)
            .expect(200);
        expect(visible.body.map((c: { id: string }) => c.id)).not.toContain(secret.body.id);

        await app
            .http()
            .get(`/api/channels/${secret.body.id}/messages`)
            .set(guest.auth)
            .expect(404);
        await app
            .http()
            .post(`/api/channels/${secret.body.id}/messages`)
            .set(guest.auth)
            .send({ content: "entro?" })
            .expect(404);
        await app
            .http()
            .post(`/api/channels/${secret.body.id}/members`)
            .set(guest.auth)
            .send({ userId: guest.user.id })
            .expect(404);
    });

    it("un membro del canale privato può aggiungere chi è nel workspace, non gli estranei", async () => {
        const owner = await registerUser(app, "Gianni");
        const guest = await registerUser(app, "Ilaria");
        const stranger = await registerUser(app, "Luca");
        const { workspace } = await createWorkspace(app, owner);
        await joinWithInvite(app, owner, guest, workspace.id);
        const secret = await app
            .http()
            .post(`/api/workspaces/${workspace.id}/channels`)
            .set(owner.auth)
            .send({ name: "progetto-x", isPrivate: true });

        await app
            .http()
            .post(`/api/channels/${secret.body.id}/members`)
            .set(owner.auth)
            .send({ userId: stranger.user.id })
            .expect(400);
        await app
            .http()
            .post(`/api/channels/${secret.body.id}/members`)
            .set(owner.auth)
            .send({ userId: guest.user.id })
            .expect(204);
        // Idempotente: aggiungere di nuovo non dà errore.
        await app
            .http()
            .post(`/api/channels/${secret.body.id}/members`)
            .set(owner.auth)
            .send({ userId: guest.user.id })
            .expect(204);

        const members = await app
            .http()
            .get(`/api/channels/${secret.body.id}/members`)
            .set(guest.auth)
            .expect(200);
        expect(members.body).toHaveLength(2);
    });
});
