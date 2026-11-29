-- Le email ora si salvano in minuscolo e senza spazi: allineo quelle già presenti.
-- Se due account differiscono solo per maiuscole o spazi la migrazione si ferma:
-- unirli o rinominarli è una decisione da prendere a mano, non da indovinare.
DO $$
DECLARE
    duplicates text;
BEGIN
    SELECT string_agg(normalized, ', ') INTO duplicates
    FROM (
        SELECT lower(trim("email")) AS normalized
        FROM "users"
        GROUP BY 1
        HAVING count(*) > 1
    ) d;
    IF duplicates IS NOT NULL THEN
        RAISE EXCEPTION 'Account con la stessa email a meno di maiuscole o spazi: %. Risolvili a mano e rilancia la migrazione.', duplicates;
    END IF;
END $$;--> statement-breakpoint
UPDATE "users" SET "email" = lower(trim("email")) WHERE "email" <> lower(trim("email"));--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "users_email_lower_idx" ON "users" USING btree (lower("email"));
