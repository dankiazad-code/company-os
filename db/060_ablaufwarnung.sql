-- Warnung vor ablaufender Ware: Vorwarnzeit je Artikel, Merkzettel je Charge, Ausbuchung mit Grund.

ALTER TABLE articles ADD COLUMN warn_days int CHECK (warn_days BETWEEN 1 AND 730); -- Vorwarnzeit in Tagen; leer = Standard (30)

-- Eine Zeile je Charge, vor der gewarnt wird. stage steigt mit dem Ablauf; jede neue Stufe hebt „Gesehen“ wieder auf.
CREATE TABLE expiry_alerts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  article_id  uuid NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  batch       text NOT NULL DEFAULT '',
  best_before date NOT NULL,
  stage       text NOT NULL CHECK (stage IN ('bald', 'dringend', 'abgelaufen')),
  seen_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  seen_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (article_id, batch, best_before)
);
CREATE INDEX expiry_alerts_company ON expiry_alerts(company_id);

ALTER TABLE stock_moves DROP CONSTRAINT stock_moves_kind_check;
ALTER TABLE stock_moves ADD CONSTRAINT stock_moves_kind_check CHECK (kind IN ('eingang', 'entnahme', 'ausgang', 'ausbuchung'));
ALTER TABLE stock_moves ADD COLUMN reason text NOT NULL DEFAULT ''; -- nur bei Ausbuchungen
