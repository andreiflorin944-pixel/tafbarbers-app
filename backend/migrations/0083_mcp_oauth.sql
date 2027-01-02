-- Conectorul Claude (MCP) pentru administrare: florin leagă contul lui de Claude de panou, cu autentificare OAuth.
-- Aplicațiile care cer acces (Claude pe web, telefon, desktop), înregistrate singure (RFC 7591).
CREATE TABLE IF NOT EXISTS oauth_clients (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL DEFAULT '',
  redirect_uris TEXT NOT NULL, -- JSON: lista adreselor de întoarcere permise
  created_at    TEXT NOT NULL
);
-- Codul de o singură folosință dat după intrarea cu parola (10 minute), legat de PKCE.
CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash    TEXT PRIMARY KEY,
  client_id    TEXT NOT NULL,
  admin_id     TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  challenge    TEXT NOT NULL,
  expires_at   TEXT NOT NULL
);
-- Cheia de reînnoire: la fiecare folosire se schimbă, iar sesiunea veche (access_hash) se șterge.
CREATE TABLE IF NOT EXISTS oauth_refresh (
  token_hash  TEXT PRIMARY KEY,
  client_id   TEXT NOT NULL,
  admin_id    TEXT NOT NULL,
  access_hash TEXT NOT NULL,
  expires_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_oauth_refresh_admin ON oauth_refresh(admin_id);
