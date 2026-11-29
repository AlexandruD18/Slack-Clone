import { describe, expect, it } from "vitest";
import {
    channelSchema,
    loginSchema,
    messageSchema,
    profileSchema,
    registerSchema,
} from "@shared/validation";
import { safeNextPath } from "../../client/src/lib/redirect";

describe("registerSchema", () => {
    it("normalizza email e nome", () => {
        const data = registerSchema.parse({
            email: "  Giulia.Rossi@Esempio.IT ",
            password: "password-sicura",
            name: "  Giulia  ",
        });
        expect(data.email).toBe("giulia.rossi@esempio.it");
        expect(data.name).toBe("Giulia");
    });

    it("rifiuta password corte e lunghe con un messaggio in italiano", () => {
        const short = registerSchema.safeParse({ email: "a@b.it", password: "corta", name: "Al" });
        expect(short.success).toBe(false);
        expect(short.error?.issues[0].message).toContain("almeno 8 caratteri");

        const long = registerSchema.safeParse({
            email: "a@b.it",
            password: "x".repeat(129),
            name: "Al",
        });
        expect(long.success).toBe(false);
    });

    it("rifiuta email non valide", () => {
        expect(
            registerSchema.safeParse({ email: "non-una-mail", password: "password1", name: "Al" })
                .success,
        ).toBe(false);
    });
});

describe("loginSchema", () => {
    it("non impone il minimo di caratteri alla password", () => {
        expect(loginSchema.safeParse({ email: "a@b.it", password: "x" }).success).toBe(true);
    });
});

describe("channelSchema", () => {
    it("trasforma il nome in minuscolo con trattini", () => {
        const data = channelSchema.parse({ name: " Marketing Italia ", isPrivate: false });
        expect(data.name).toBe("marketing-italia");
        expect(data.description).toBeNull();
    });

    it("rifiuta simboli nel nome", () => {
        expect(channelSchema.safeParse({ name: "a b!", isPrivate: false }).success).toBe(false);
    });

    it("accetta la descrizione nulla (il client la rimanda così)", () => {
        expect(
            channelSchema.safeParse({ name: "generale", description: null, isPrivate: true })
                .success,
        ).toBe(true);
    });
});

describe("messageSchema", () => {
    it("toglie gli spazi e rifiuta i messaggi vuoti o troppo lunghi", () => {
        expect(messageSchema.parse({ content: "  ciao  " }).content).toBe("ciao");
        expect(messageSchema.safeParse({ content: "   " }).success).toBe(false);
        expect(messageSchema.safeParse({ content: "x".repeat(4001) }).success).toBe(false);
    });
});

describe("profileSchema", () => {
    it("accetta solo avatar https e rifiuta campi sconosciuti", () => {
        expect(profileSchema.safeParse({ avatar: "https://esempio.it/a.png" }).success).toBe(true);
        expect(profileSchema.safeParse({ avatar: "http://esempio.it/a.png" }).success).toBe(false);
        expect(profileSchema.safeParse({ avatar: "javascript:alert(1)" }).success).toBe(false);
        expect(profileSchema.safeParse({ isAdmin: true }).success).toBe(false);
    });
});

describe("safeNextPath", () => {
    const origin = "https://chat.esempio.it";
    const next = (value: string) => safeNextPath(`?next=${encodeURIComponent(value)}`, origin);

    it("tiene i percorsi interni", () => {
        expect(next("/invito/abc")).toBe("/invito/abc");
        expect(next("/canale?x=1#y")).toBe("/canale?x=1#y");
    });

    it.each(["//evil.com", "/\\evil.com", "/\t/evil.com", "https://evil.com", "evil.com"])(
        "riporta alla home con %j",
        (value) => {
            expect(next(value)).toBe("/");
        },
    );

    it("riporta alla home senza parametro", () => {
        expect(safeNextPath("", origin)).toBe("/");
    });
});
