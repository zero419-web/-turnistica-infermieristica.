-- Schema SQLite: dati tabellari e indice documenti.
-- I file restano fuori dal database: qui solo percorso e impronta SHA-256.
-- Il database NON è cifrato: va protetto con permessi e cifratura del server/disco.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS operatore (
    id    TEXT PRIMARY KEY,
    nome  TEXT NOT NULL CHECK (length(nome) BETWEEN 1 AND 80)
);

CREATE TABLE IF NOT EXISTS turno_tipo (
    codice       TEXT PRIMARY KEY,
    descrizione  TEXT NOT NULL,
    ore          INTEGER NOT NULL,
    assenza      INTEGER NOT NULL DEFAULT 0 CHECK (assenza IN (0, 1))
);
INSERT OR IGNORE INTO turno_tipo VALUES
    ('M','Mattina',7,0), ('P','Pomeriggio',7,0), ('N','Notte',10,0), ('S','Smonto',0,0), ('R','Riposo',0,0),
    ('F','Ferie',0,1), ('104','104',0,1), ('MAL','Malattia',0,1), ('PERM','Permesso',0,1);

CREATE TABLE IF NOT EXISTS turno (
    operatore_id  TEXT NOT NULL REFERENCES operatore(id) ON DELETE CASCADE,
    data          TEXT NOT NULL CHECK (data IS date(data)),
    codice        TEXT NOT NULL REFERENCES turno_tipo(codice),
    PRIMARY KEY (operatore_id, data)
);
CREATE INDEX IF NOT EXISTS turno_per_data ON turno (data, codice);

CREATE TABLE IF NOT EXISTS nota (
    operatore_id  TEXT PRIMARY KEY REFERENCES operatore(id) ON DELETE CASCADE,
    testo         TEXT NOT NULL CHECK (length(testo) <= 4000)
);

CREATE TABLE IF NOT EXISTS documento (
    percorso     TEXT PRIMARY KEY,
    titolo       TEXT NOT NULL,
    mime         TEXT NOT NULL,
    byte         INTEGER NOT NULL,
    sha256       TEXT NOT NULL CHECK (length(sha256) = 64),
    indicizzato  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE VIEW IF NOT EXISTS copertura AS
    SELECT data, codice, count(*) AS presenti FROM turno WHERE codice IN ('M','P','N') GROUP BY data, codice;
