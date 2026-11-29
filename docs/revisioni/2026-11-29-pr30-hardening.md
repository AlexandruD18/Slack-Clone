# Revisione di sicurezza e correttezza PR #30: hardening di server e client

- **Data**: 29 novembre 2026
- **Branch**: `fix/hardening` (commit `3d5fa63`) contro `origin/main`
- **Revisione**: indipendente, sicurezza e correttezza. Ho letto per intero `server/` (config, http-utils, index, realtime, access, auth, routes, storage), `shared/validation.ts` e i file del client toccati (`socket.tsx`, `auth.tsx`, `queryClient.ts`, `use-message-history.ts`, chat, DM, sidebar, pagina di accesso). Ho fatto prove mirate su un server avviato da un worktree temporaneo (porta 5077, `NODE_ENV=development`, `TRUST_PROXY=0`), con Postgres locale (container `slackclone-pg`, database di prova `rev30_test` creato e poi eliminato; `slack` e `slack_test` non sono stati toccati). `tsc` ed `eslint` passano.
- **Fuori scopo** (già tracciati): testi dell'interfaccia in inglese e revisione visiva (#15), aggiornamento a Vite 8, test automatici (#31). Dei test di #31 ho solo letto cosa coprono.

## Esito

**Da correggere.** La PR fa quasi tutto quello che promette. La validazione è centralizzata e regge agli input ostili che ho provato. Il gestore degli errori non fa trapelare dettagli in produzione. Il token del WebSocket non viaggia più nella URL e la CSP è compatibile con le risorse che l'app carica davvero. I limiti di richieste non si aggirano con `X-Forwarded-For`.

Resta un bloccante. Lo schema ora porta l'email in minuscolo, ma i dati esistenti no: gli utenti registrati prima con maiuscole non riescono più ad accedere, e chiunque può creare un secondo account con la loro email in minuscolo. Ci sono poi quattro punti da correggere:

- la presenza resta "online" per sempre se il socket si chiude durante l'autenticazione;
- il limitatore del login si può usare per riempire la memoria del server e tenere occupato bcrypt;
- i log degli errori contengono i parametri delle query, password hashate comprese;
- i limiti per IP sono troppo stretti per una classe dietro lo stesso NAT, che è proprio il caso d'uso dichiarato.

## Come ho verificato

| Prova | Risultato |
|---|---|
| Registrazione con `"  Race@Test.it "` | 201, email salvata come `race@test.it`; il client gestisce il 201 (`apiRequest` controlla `res.ok`) |
| Utente legacy inserito come `Legacy.User@Scuola.it`, login con la stessa stringa | **401** "Email o password non corrette" |
| Registrazione di `legacy.user@scuola.it` (con l'account legacy già presente) | **201**: secondo account con la "stessa" email |
| 12 login falliti ruotando `X-Forwarded-For` (`TRUST_PROXY=0`) | 401 ×10, poi 429: l'header è ignorato, nessun aggiramento |
| Varianti `VICTIM@test.it`, `" victim@TEST.it"`, `"victim@test.it\t"` dopo il blocco | 429 per tutte: la normalizzazione del keyGenerator coincide con lo schema |
| 15 login su email diverse dallo stesso IP | 15 × 401, nessun limite per IP |
| 200 login dallo stesso IP con email distinte da 90 KB | 200 × 400, nessun 429: ogni chiave da ~90 KB resta in memoria per 15 minuti |
| 20 connessioni WS che mandano `auth` e chiudono subito | dopo 1,5 s l'utente è ancora **`status = 'online'`** nel database |
| Primo messaggio WS diverso da `auth` (`typing:start`) | chiusura 1008 "Token non valido" |
| Upgrade WebSocket su `/other` in sviluppo, poi reset della connessione dal client | **il processo del server cade** (`Error: read ECONNRESET`, evento `'error'` non gestito) |
| JSON malformato / corpo vuoto al login | 400 "Richiesta non valida" / 400 "Invalid input: expected string, received undefined" |
| Avatar `javascript:…`, `http://…`, `https://…` | 400 / 400 / 200 |
| Email limite: `a@b`, `"q"@x.it`, `àà@x.it` / `a+b@x.it`, punycode | 400 / 201 |
| Sorgente di `DrizzleQueryError` (drizzle-orm 0.45) | `message` = `Failed query: <sql>\nparams: <parametri>` |

## Problemi

### Bloccante

**B1. Le email esistenti non vengono normalizzate: utenti legacy bloccati e account doppi**

- **Dove**: `app/shared/validation.ts:22-27` (`.trim().toLowerCase()`), `app/server/storage.ts` (`getUserWithPasswordByEmail` ed `emailExists` usano `eq(users.email, email)`), `app/server/routes.ts:115` e `:139`. Nessuna migrazione accompagna il cambio.
- **Scenario**: su `main` lo schema salvava l'email così come veniva scritta. `Mario.Rossi@Scuola.it` si è registrato prima della PR. Dopo il deploy il login confronta `mario.rossi@scuola.it` con `Mario.Rossi@Scuola.it`, non trova nulla e risponde 401: l'utente è chiuso fuori e non c'è un recupero password. Peggio, `emailExists` non trova la riga legacy e il vincolo unico è sul testo esatto. Chiunque può quindi registrare `mario.rossi@scuola.it` e ottenere un account che, a occhio umano, ha l'email di Mario. Provato: login legacy 401, registrazione del "gemello" 201.
- **Correzione**: una migrazione che porti i dati allo stato che lo schema presuppone, più un vincolo che lo garantisca.
    ```sql
    -- 1. controllo preventivo: se restituisce righe, i doppioni vanno risolti a mano
    select lower(trim(email)), count(*) from users group by 1 having count(*) > 1;
    -- 2. normalizzazione
    update users set email = lower(trim(email)) where email <> lower(trim(email));
    -- 3. vincolo a prova di futuro
    create unique index users_email_lower_idx on users (lower(email));
    ```
    In alternativa (o in aggiunta) si possono fare le ricerche con `lower(users.email) = $1`. Se si è certi che non esista un database con utenti reali, basta scriverlo nella PR e la gravità scende a "da correggere" per via del solo indice.

### Da correggere

**C1. Socket chiuso durante l'autenticazione: presenza "online" per sempre e connessione mai rilasciata**

- **Dove**: `app/server/realtime.ts:183-197` e `:143-151`.
- **Scenario**: il gestore di `close` viene registrato dentro `onAuthenticated`, quindi solo dopo `await storage.getUser(...)`. Se il client chiude mentre la query è in corso (rete mobile che cade, scheda chiusa subito dopo l'apertura, riconnessioni rapide), l'evento `close` è già passato. Quando la query torna, `onAuthenticated` aggiunge alla mappa `connections` un socket già chiuso e annuncia "online". Il gestore di `close` non scatterà mai: l'utente resta online nel database e per gli altri membri fino al riavvio, e la mappa conserva un socket morto. Il battito cardiaco non aiuta, perché `wss.clients` ha già tolto quel socket. Provato: 20 connessioni chiuse subito dopo `auth` lasciano `status = 'online'`.
- **Correzione**: dopo l'`await` controllare lo stato del socket, e cancellare il timer anche alla chiusura.
    ```ts
    const user = await storage.getUser(tokenUser.id);
    if (ws.readyState !== WebSocket.OPEN) return; // chiuso mentre aspettavo il database
    ```
    E in `connection`: `ws.once("close", () => clearTimeout(authTimer));`. Conviene un test in #31 che apre, manda `auth`, chiude subito e controlla che lo stato torni `offline`.

**C2. Limitatore del login: memoria senza tetto e bcrypt illimitato dallo stesso IP**

- **Dove**: `app/server/routes.ts:57-67`.
- **Scenario**: la chiave è `IP:email` con l'email presa grezza dal corpo, prima della validazione e senza limite di lunghezza (il corpo arriva fino a 100 KB). Ogni richiesta con un'email diversa crea una nuova voce nel `MemoryStore`, che resta lì per 15 minuti. Provato: 200 richieste con email distinte da 90 KB dallo stesso IP passano tutte (400, nessun 429), e lasciano circa 18 MB di chiavi. Con qualche migliaio di richieste al minuto si arriva a gigabyte. Le email valide ma diverse, poi, superano lo schema e arrivano a `bcrypt.compare` (circa 60 ms di CPU ciascuna, sul pool di 4 thread di libuv). Un solo IP può fare password spraying senza limite e rallentare il login di tutti. Provato: 15 email diverse, 15 tentativi accettati.
- **Correzione**: chiave corta e un secondo tetto per IP.
    ```ts
    const email = typeof req.body?.email === "string"
        ? req.body.email.trim().toLowerCase().slice(0, LIMITS.emailMax)
        : "";
    // oppure createHash("sha256").update(email).digest("base64url")

    const loginIpLimiter = rateLimit({ ...limiterOptions, windowMs: 15 * 60 * 1000, limit: 100 });
    app.post("/api/auth/login", loginIpLimiter, loginLimiter, route(...));
    ```
    Un tetto da 100 a IP ogni 15 minuti non disturba una classe (i login riusciti non contano se si usa anche lì `skipSuccessfulRequests`) e ferma lo spraying.

**C3. I log degli errori contengono i parametri delle query**

- **Dove**: `app/server/http-utils.ts:47-53` (`logError`), usato da `app/server/index.ts:104` e da `realtime.ts`.
- **Scenario**: il commento dice "senza i dettagli di Postgres", ma con drizzle-orm 0.45 l'errore che arriva è un `DrizzleQueryError`. Il suo `message` è `Failed query: <sql>\nparams: <parametri>` (verificato nel sorgente `node_modules/drizzle-orm/errors.js`). `logError` stampa proprio `error.message`. Qualsiasi errore del database durante la registrazione (connessione caduta, timeout, vincolo diverso da quello unico) scrive nei log l'email e l'hash bcrypt della password. Durante l'invio di un messaggio scrive il contenuto del messaggio privato. È lo stesso tipo di fuga che la PR chiude per il corpo delle richieste.
- **Correzione**: per gli errori di drizzle registrare solo il codice e il messaggio della causa (`pg`), mai `params`.
    ```ts
    import { DrizzleQueryError } from "drizzle-orm/errors";

    export function logError(context: string, error: unknown) {
        const root = error instanceof DrizzleQueryError && error.cause instanceof Error
            ? error.cause : error;
        if (root instanceof Error) {
            const code = "code" in root ? ` [${String(root.code)}]` : "";
            console.error(`${context}: ${root.name}${code}: ${root.message}\n${root.stack ?? ""}`);
        } else {
            console.error(`${context}: errore non di tipo Error`);
        }
    }
    ```
    Il `message` di `pg` contiene il nome del vincolo ma non i valori (quelli stanno in `detail`, che resta fuori). Nel ramo `else` non va stampato l'oggetto intero.

**C4. Limiti per IP troppo stretti per una classe dietro lo stesso NAT**

- **Dove**: `app/server/routes.ts:70-74`.
- **Scenario**: il commento del login tiene conto di "un'aula dietro lo stesso IP", ma gli altri limitatori no.
    - **Inviti** (30 ogni 15 minuti per IP): la pagina `/invito/:token` fa una `GET` di anteprima e una `POST` di accettazione, cioè 2 richieste a persona. Il sedicesimo studente che apre il link nello stesso quarto d'ora riceve 429.
    - **Registrazione** (30 all'ora per IP): il trentunesimo studente non riesce a registrarsi per un'ora.
    - **API** (300 al minuto per IP, condivise da tutta la classe): un caricamento dell'app chiama workspace, canali, membri, messaggi e DM. Con 30 persone che aprono l'app e cambiano canale insieme, il tetto si raggiunge.
- **Correzione**: per `apiLimiter` e `inviteLimiter` usare l'utente come chiave, visto che girano dopo `authenticateToken`: `keyGenerator: (req) => (req as AuthenticatedRequest).user!.id`, con `limit` intorno a 300 al minuto per utente. Per la registrazione alzare il tetto per IP (per esempio 100 all'ora) o renderlo configurabile da `.env`, come `TRUST_PROXY`.

### Minori

**M1. In sviluppo un upgrade su un percorso diverso da `/ws` può far cadere il server.** `app/server/realtime.ts:165-170`. Con Vite attivo `listenerCount("upgrade") > 1`, quindi il socket resta aperto. L'HMR di Vite ignora le richieste senza protocollo `vite-hmr` e nessuno registra un gestore `error`: se il client resetta la connessione, il processo esce con `ECONNRESET` non gestito (provato). In produzione non succede, perché lì si risponde 404. Correzione: `socket.on("error", () => socket.destroy())` prima del controllo, ed eventualmente un timeout che chiude i socket non presi in carico.

**M2. Il codice di chiusura 1008 porta sempre al logout.** `app/server/realtime.ts:179` e `app/client/src/lib/socket.tsx:79-82`. Il server usa 1008 anche per il timeout di 5 secondi ("Autenticazione mancante"). Un client lento o una scheda sospesa tra `open` e `send` viene quindi disconnesso dall'intera app, anche se il token è valido. Correzione: usare un codice applicativo (per esempio 4001) solo per token non valido o utente inesistente, e far riprovare il client con un altro codice per il timeout.

**M3. Cache dei permessi per i "sta scrivendo": 60 secondi sono accettabili, oggi.** `app/server/realtime.ts:94-102`. La cache è per connessione e salva solo i risultati positivi. Oggi non esiste una route che rimuova qualcuno da un canale o da un workspace, quindi non c'è un caso reale. Se arriverà, la persona rimossa potrà ancora mandare eventi di digitazione ai membri del canale privato per al massimo 60 secondi, con il proprio nome: nessun contenuto, impatto basso. Basta un commento che ricordi di svuotare la cache (o di chiudere i socket dell'utente) quando si aggiunge la rimozione. Collegato: `userName` è fissato all'autenticazione, quindi dopo un cambio di nome gli eventi mostrano il vecchio nome fino alla riconnessione.

**M4. Nessun limite sui messaggi WebSocket autenticati.** `app/server/realtime.ts:104-141`. Ogni `typing:*` su un canale pubblico esegue `getWorkspaceMemberIds`, e ogni `dm:typing:*` esegue `shareWorkspace`: una connessione può mandare migliaia di eventi al secondo, ciascuno con una query. Correzione: un semplice token bucket per connessione (per esempio 10 eventi al secondo, poi si scartano) e, per i canali pubblici, la cache anche dei destinatari.

**M5. Messaggi di zod in inglese nelle risposte.** `app/shared/validation.ts`. I controlli di tipo non personalizzati producono, per esempio, "Invalid input: expected string, received undefined" (provato con un corpo vuoto al login). Correzione: `z.config(z.locales.it())` in `shared/validation.ts`, oppure un `error` personalizzato a livello di oggetto. Lo segnalo qui perché riguarda le risposte delle API, non l'interfaccia di #15.

**M6. Messaggio in tempo reale perso durante il primo caricamento.** `app/client/src/hooks/use-message-history.ts:87-96`. Se `message:new` arriva mentre la prima pagina è ancora in caricamento, `setQueryData` trova `data` vuoto e scarta il messaggio. Se la query era partita prima dell'inserimento, il messaggio manca finché non si ricarica. Prima della PR l'invalidazione copriva il caso. Correzione: se `data` è `undefined`, chiamare `queryClient.invalidateQueries({ queryKey })`.

**M7. `connect-src` troppo largo.** `app/server/index.ts:28`. `ws:` e `wss:` permettono connessioni WebSocket verso qualsiasi host. Nei browser attuali `'self'` copre già `ws(s)://` sulla stessa origine, quindi basta `connectSrc: ["'self'"]`. Va verificato dietro il proxy del deploy prima di toglierli.

**M8. Commento fuori posto in `config.ts`.** `app/server/config.ts:7-8`. Il commento di `TRUST_PROXY` ("Numero di proxy…") sta sopra `DISABLE_RATE_LIMITS` e si fonde con il suo. Correzione: spostare la prima riga sopra `TRUST_PROXY`.

**M9. `getToken` non protetto.** `app/client/src/lib/queryClient.ts:3-5`. `auth.tsx` legge `localStorage` dentro `try`, ma `queryClient.ts` no. Con lo storage bloccato (alcune modalità private, cookie di terze parti disattivati in un iframe) ogni richiesta lancia un'eccezione. Correzione: lo stesso `try/catch` di `readStorage`.

## Punti verificati senza problemi

- **`X-Forwarded-For` con `TRUST_PROXY=0`**: ignorato, il limite del login scatta all'undicesimo tentativo anche ruotando l'header. Con `TRUST_PROXY=N` il valore va tenuto uguale al numero reale di proxy, come spiega `.env.example`.
- **Normalizzazione nel keyGenerator**: `trim().toLowerCase()` coincide con lo schema (zod usa `String.prototype.trim`). Le varianti di maiuscole e spazi finiscono nello stesso contatore. Resta il problema della lunghezza (C2).
- **`DISABLE_RATE_LIMITS`**: ignorato in produzione. Nel bundle `process.env.NODE_ENV` è sostituito da esbuild con `"production"`, quindi la condizione non si può aggirare dall'ambiente.
- **Messaggi WS prima dell'autenticazione**: il primo messaggio deve essere `auth`, altrimenti 1008. Quelli che arrivano durante la query dell'utente vengono scartati, e un secondo `auth` dopo l'autenticazione viene ignorato. Più connessioni dello stesso utente sono gestite con un `Set`, e la presenza passa a offline solo all'ultima chiusura (a parte C1).
- **Gestore degli errori**: in produzione i 500 rispondono con un testo generico. Gli errori 4xx di `express.json` hanno risposte fisse e gli `HttpError` contengono solo testi scritti nel codice. Nessuno stack trace raggiunge il client.
- **CSP**: compatibile con `index.html` (script del bundle da `'self'`, Google Fonts in `style-src` e `font-src`, avatar `https:` in `img-src`). `'unsafe-inline'` sugli stili serve agli attributi `style` di Radix.
- **Regressioni del client**: il 201 della registrazione e dei messaggi è gestito, perché `apiRequest` controlla `res.ok`. Il payload dei POST dei messaggi (`{ ...message, sender }`, e `receiver` per i DM) è quello che `appendMessage` si aspetta. Le route chiamate dal client esistono tutte sul server.
- **Zod 4**: `z.email`, `z.url({ protocol: /^https$/ })` (rifiuta `javascript:` e `http:`), `z.uuid` (gli id sono `gen_random_uuid()`, versione 4, quindi validi) e `.strict()` sul profilo si comportano come previsto. `drizzle-zod` 0.8 e `@hookform/resolvers` 7 compilano con zod 4.
- **Email**: esposta solo all'utente stesso (`selfUserColumns` in `/api/auth/me`, login, registrazione e profilo). Membri, messaggi, DM ed eventi usano `publicUserColumns`.
- **Transazioni**: `createWorkspaceWithGeneral` e `createChannelWithCreator` non lasciano più workspace senza proprietario o canali senza creatore.
- **Log delle richieste**: solo metodo, percorso e stato, con il token degli inviti mascherato.

## Correzioni consigliate prima del merge

1. Migrazione di normalizzazione delle email e indice unico su `lower(email)` (B1).
2. Controllo di `readyState` dopo l'`await` nell'autenticazione WS (C1).
3. Chiave del login troncata o hashata, più un tetto per IP (C2).
4. `logError` senza `params` di drizzle (C3).
5. Limitatori delle API e degli inviti per utente, e tetto della registrazione più alto (C4).

I minori possono andare in una issue separata. M1 e M6 sono correzioni di una riga, quindi conviene farle subito.
