-- Einkaufspreise für die Gewinn-Auswertung. Bewusst eine eigene Tabelle: Artikel, Preisliste und Bestellungen lesen auch
-- Mitarbeiter und Demo-Gäste, Einkaufspreise und Gewinn nur der Inhaber (src/gewinn.js).
CREATE TABLE cost_prices (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  article_id uuid REFERENCES articles(id) ON DELETE CASCADE, -- Lagerartikel, Preis je Verpackungseinheit
  service    text NOT NULL DEFAULT '',                       -- sonst Leistung mit genau dieser Bezeichnung
  valid_from date NOT NULL,
  price      numeric(12,4) NOT NULL CHECK (price >= 0),      -- netto; 0 = verursacht keine Kosten
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((article_id IS NULL) = (service <> ''))
);
CREATE UNIQUE INDEX cost_prices_article_uq ON cost_prices(company_id, article_id, valid_from) WHERE article_id IS NOT NULL;
CREATE UNIQUE INDEX cost_prices_service_uq ON cost_prices(company_id, service, valid_from) WHERE article_id IS NULL;
