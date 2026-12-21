-- Una fila por llamada a una herramienta. No guarda IPs: el pagador es una dirección pública.
CREATE TABLE calls (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ts          TEXT    NOT NULL,             -- ISO 8601, UTC
  tool        TEXT    NOT NULL,             -- slug de la herramienta (cron, email, ...)
  channel     TEXT    NOT NULL,             -- rest | mcp | demo
  method      TEXT    NOT NULL,             -- GET | POST
  outcome     TEXT    NOT NULL,             -- paid | free | unpaid_402 | invalid | error
  status      INTEGER NOT NULL,             -- código HTTP (en MCP: 200, o 402 si pidió pago)
  payer       TEXT,                         -- wallet que pagó, en minúsculas
  amount      INTEGER NOT NULL DEFAULT 0,   -- unidades de USDC (6 decimales): 2000 = 0.002
  tx          TEXT,                         -- hash de la liquidación
  network     TEXT,                         -- eip155:8453 ...
  duration_ms INTEGER NOT NULL
);
CREATE INDEX calls_ts ON calls (ts);
CREATE INDEX calls_payer ON calls (payer) WHERE payer IS NOT NULL;
