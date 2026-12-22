-- KI-Assistent: Schalter je Firma (aus) und Verknüpfung eines Vorschlags mit dem, was der Mensch daraus gemacht hat.
ALTER TABLE companies ADD COLUMN ai_assistant_on boolean NOT NULL DEFAULT false;
ALTER TABLE ai_runs ADD COLUMN customer_id uuid REFERENCES customers(id) ON DELETE SET NULL;
ALTER TABLE ai_runs ADD COLUMN offer_id uuid REFERENCES documents(id) ON DELETE SET NULL;
ALTER TABLE ai_runs ADD COLUMN offer_at timestamptz;
ALTER TABLE ai_runs ADD COLUMN reply_at timestamptz;
CREATE INDEX ai_runs_customer ON ai_runs(customer_id) WHERE customer_id IS NOT NULL;
