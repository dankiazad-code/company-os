-- Lager und Versand: Artikel, Lagerplätze, Personal, Einkauf, Wareneingang, Entnahme, Lieferschein, Übergabe.
-- Der Bestand ergibt sich ausschließlich aus stock_moves (jede Bewegung genau einmal gebucht).

ALTER TABLE companies ADD COLUMN IF NOT EXISTS wh_style text NOT NULL DEFAULT 'standard'; -- 'muster' = Nummern wie DEMO-WE-01

CREATE TABLE staff (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name       text NOT NULL,
  role       text NOT NULL DEFAULT '',
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX staff_company ON staff(company_id);

CREATE TABLE articles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  sku         text NOT NULL,
  name        text NOT NULL,
  unit        text NOT NULL DEFAULT 'Karton',     -- Verpackungseinheit
  per_unit    int  NOT NULL DEFAULT 1 CHECK (per_unit > 0),
  base_unit   text NOT NULL DEFAULT 'Stück',      -- z. B. Gläser
  track_batch boolean NOT NULL DEFAULT false,     -- Charge und MHD erfassen
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, sku)
);

CREATE TABLE locations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  code       text NOT NULL,
  name       text NOT NULL DEFAULT '',
  kind       text NOT NULL DEFAULT 'lager' CHECK (kind IN ('lager', 'versand')),
  UNIQUE (company_id, code)
);

CREATE TABLE purchase_orders (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  no         text NOT NULL,
  supplier   text NOT NULL,
  article_id uuid NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  qty_units  int  NOT NULL CHECK (qty_units > 0),
  expected   date,
  status     text NOT NULL DEFAULT 'offen' CHECK (status IN ('offen', 'erhalten')),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, no)
);

CREATE TABLE receipts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  no            text NOT NULL,
  po_id         uuid NOT NULL UNIQUE REFERENCES purchase_orders(id) ON DELETE CASCADE, -- je Bestellung genau ein Eingang
  supplier_doc  text NOT NULL DEFAULT '',
  article_id    uuid NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  qty_units     int  NOT NULL CHECK (qty_units > 0),
  qty_base      int  NOT NULL,
  location_id   uuid NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  staff_id      uuid REFERENCES staff(id) ON DELETE SET NULL,
  batch         text NOT NULL DEFAULT '',
  best_before   date,
  note          text NOT NULL DEFAULT '',
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, no)
);

ALTER TABLE documents ADD COLUMN IF NOT EXISTS article_id uuid REFERENCES articles(id) ON DELETE SET NULL;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS ship_hint text NOT NULL DEFAULT '';

CREATE TABLE picks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  no          text NOT NULL,
  order_id    uuid NOT NULL UNIQUE REFERENCES documents(id) ON DELETE CASCADE, -- je Auftrag genau eine Entnahme
  article_id  uuid NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  qty_units   int  NOT NULL CHECK (qty_units > 0),
  qty_base    int  NOT NULL,
  from_loc    uuid NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  to_loc      uuid NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  batch       text NOT NULL DEFAULT '',
  best_before date,
  status      text NOT NULL DEFAULT 'offen' CHECK (status IN ('offen', 'gepackt', 'versendet')),
  picker_id   uuid REFERENCES staff(id) ON DELETE SET NULL,
  picked_at   timestamptz,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, no)
);

CREATE TABLE delivery_notes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  no           text NOT NULL,
  order_id     uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  pick_id      uuid NOT NULL UNIQUE REFERENCES picks(id) ON DELETE CASCADE, -- je Entnahme genau ein Lieferschein
  qty_units    int  NOT NULL,
  qty_base     int  NOT NULL,
  packages     int  NOT NULL,
  ship_to      text NOT NULL DEFAULT '',
  ship_hint    text NOT NULL DEFAULT '',
  staff_id     uuid REFERENCES staff(id) ON DELETE SET NULL,
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  handed_at    timestamptz,
  handed_by    uuid REFERENCES staff(id) ON DELETE SET NULL,
  driver       text NOT NULL DEFAULT '',
  carrier      text NOT NULL DEFAULT '',
  tour         text NOT NULL DEFAULT '',
  delivered_at timestamptz,
  received_by  text NOT NULL DEFAULT '',
  UNIQUE (company_id, no)
);

CREATE TABLE stock_moves (
  id          bigserial PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  article_id  uuid NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  from_loc    uuid REFERENCES locations(id) ON DELETE CASCADE,
  to_loc      uuid REFERENCES locations(id) ON DELETE CASCADE,
  qty_base    int  NOT NULL CHECK (qty_base > 0),
  kind        text NOT NULL CHECK (kind IN ('eingang', 'entnahme', 'ausgang')),
  ref         text NOT NULL,                   -- Belegnummer, die die Bewegung auslöst
  batch       text NOT NULL DEFAULT '',
  best_before date,
  staff_id    uuid REFERENCES staff(id) ON DELETE SET NULL,
  user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, kind, ref)               -- dieselbe Buchung kann nicht zweimal entstehen
);
CREATE INDEX stock_moves_company ON stock_moves(company_id, article_id);
