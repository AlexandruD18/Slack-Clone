import { config } from "./config";
import { createApp, errorHandler, log } from "./app";
import { pool } from "./db";
import { logError } from "./http-utils";
import { serveStatic } from "./static";
import { storage } from "./storage";

const { app, httpServer } = createApp();

(async () => {
    // Le route catch-all del client vanno dopo le API, altrimenti le intercettano.
    if (config.NODE_ENV === "production") {
        serveStatic(app);
    } else {
        const { setupVite } = await import("./vite");
        await setupVite(httpServer, app);
    }
    app.use(errorHandler);

    await storage.resetPresence();

    httpServer.listen({ port: config.PORT, host: "0.0.0.0" }, () => {
        log(`in ascolto sulla porta ${config.PORT}`);
    });
})().catch((error) => {
    logError("Avvio del server", error);
    process.exit(1);
});

function shutdown(signal: string) {
    log(`${signal} ricevuto, chiudo il server`);
    httpServer.close(() => {
        pool.end().finally(() => process.exit(0));
    });
    // Se qualche connessione resta aperta, esco comunque dopo 10 secondi.
    setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
