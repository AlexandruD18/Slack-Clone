import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { z } from "zod";

/** Errore con stato HTTP: le route lo lanciano, il gestore finale lo trasforma in risposta. */
export class HttpError extends Error {
    constructor(
        public status: number,
        message: string,
    ) {
        super(message);
    }
}

/** Convalida un input con uno schema zod; se non va, risponde 400 con il primo messaggio. */
export function parseOrThrow<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
    const result = schema.safeParse(input);
    if (!result.success) {
        throw new HttpError(400, result.error.issues[0]?.message ?? "Dati non validi");
    }
    return result.data;
}

/** Inoltra al gestore degli errori anche le eccezioni delle funzioni async (Express 4 non lo fa). */
export function route<R extends Request = Request>(
    handler: (req: R, res: Response) => Promise<unknown>,
): RequestHandler {
    return (req, res, next: NextFunction) => {
        handler(req as R, res).catch(next);
    };
}

/** Errore Postgres 23505: violazione di un vincolo di unicità. */
export function isUniqueViolation(error: unknown): boolean {
    // drizzle-orm avvolge l'errore di pg: il codice può stare sull'errore o nella sua causa.
    for (let current = error, depth = 0; current && depth < 3; depth++) {
        if (typeof current !== "object") return false;
        if ("code" in current && current.code === "23505") return true;
        current = "cause" in current ? current.cause : undefined;
    }
    return false;
}

/**
 * Registra un errore senza dati personali.
 * - drizzle-orm 0.45 mette nel messaggio la query con i parametri (email, hash, testi):
 *   per i suoi errori registro solo la causa di Postgres.
 * - di pg non registro il campo `detail`, che contiene i valori della riga.
 */
export function logError(context: string, error: unknown) {
    let current = error;
    if (
        current instanceof Error &&
        current.name === "DrizzleQueryError" &&
        "cause" in current &&
        current.cause instanceof Error
    ) {
        current = current.cause;
    }
    if (current instanceof Error) {
        const code = "code" in current ? ` [${String(current.code)}]` : "";
        const stack = (current.stack ?? "").split("\n").slice(1).join("\n");
        console.error(`${context}: ${current.name}${code}: ${current.message}\n${stack}`);
    } else {
        console.error(`${context}: errore non standard`);
    }
}
