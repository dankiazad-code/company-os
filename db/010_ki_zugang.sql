-- Gemeinsamer KI-Zugang (Assistent, Chatbot): Freigabe je Firma und Verbrauch. Bestehende Daten bleiben unverändert.
-- Ohne ausdrückliche Freigabe durch den Plattform-Admin dürfen nur Beispiel- und Musterfirmen den KI-Dienst nutzen.
ALTER TABLE companies ADD COLUMN ai_live_ok_at timestamptz;
ALTER TABLE companies ADD COLUMN ai_live_ok_by uuid REFERENCES users(id) ON DELETE SET NULL;

-- Eine Zeile je Aufruf. Bewusst ohne Anfrage- und Antworttexte.
CREATE TABLE ai_runs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id       uuid REFERENCES users(id) ON DELETE SET NULL,
  purpose       text NOT NULL,
  status        text NOT NULL DEFAULT 'laeuft' CHECK (status IN ('laeuft','fertig','fehler')),
  model         text NOT NULL,
  input_tokens  int NOT NULL DEFAULT 0,
  output_tokens int NOT NULL DEFAULT 0,
  -- während des Aufrufs der reservierte Höchstbetrag, danach die abgerechneten Kosten in US-Dollar
  cost_usd      numeric(12,6) NOT NULL DEFAULT 0,
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz
);
CREATE INDEX ai_runs_company ON ai_runs(company_id, created_at);
