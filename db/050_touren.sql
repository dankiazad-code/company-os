-- Tourenplanung: Fahrzeuge, Lieferzeiten je Kunde, Touren mit ihren Aufträgen.

CREATE TABLE vehicles (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name         text NOT NULL,
  plate        text NOT NULL DEFAULT '',
  max_packages int CHECK (max_packages > 0),            -- NULL = keine Grenze hinterlegt
  driver_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  driver_name  text NOT NULL DEFAULT '',                -- üblicher Fahrer, auch ohne eigenen Zugang
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX vehicles_name_uq ON vehicles(company_id, lower(name)) WHERE active;

-- Zeiten sind Minuten seit Mitternacht (deutsche Zeit)
CREATE TABLE delivery_prefs (
  customer_id uuid PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  from_min    int CHECK (from_min BETWEEN 0 AND 1439),
  to_min      int CHECK (to_min BETWEEN 1 AND 1440),
  unload_min  int NOT NULL DEFAULT 15 CHECK (unload_min BETWEEN 1 AND 240),
  closed_days int[] NOT NULL DEFAULT '{}',              -- 0 = Sonntag … 6 = Samstag
  CHECK (from_min IS NULL OR to_min IS NULL OR from_min < to_min)
);
CREATE INDEX delivery_prefs_company ON delivery_prefs(company_id);

CREATE TABLE delivery_wishes (                          -- Wunschtermin: nicht vor diesem Tag liefern
  order_id   uuid PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  deliver_on date NOT NULL
);

CREATE TABLE tour_settings (
  company_id uuid PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  start_min  int NOT NULL DEFAULT 420 CHECK (start_min BETWEEN 0 AND 1439),
  end_min    int NOT NULL DEFAULT 1080 CHECK (end_min BETWEEN 1 AND 1440),
  auto_day   date,                                      -- letzter Tag, für den die Automatik geplant hat
  CHECK (start_min < end_min)
);

CREATE TABLE tours (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  no          text NOT NULL,
  day         date NOT NULL,
  vehicle_id  uuid REFERENCES vehicles(id) ON DELETE SET NULL,
  driver_id   uuid REFERENCES users(id) ON DELETE SET NULL,
  driver_name text NOT NULL DEFAULT '',
  status      text NOT NULL DEFAULT 'entwurf' CHECK (status IN ('entwurf', 'freigegeben')),
  start_min   int NOT NULL,
  end_min     int NOT NULL DEFAULT 0,                   -- geplante Rückkehr
  km          int NOT NULL DEFAULT 0,
  drive_min   int NOT NULL DEFAULT 0,
  break_min   int NOT NULL DEFAULT 0,
  started_at  timestamptz,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, no)
);
CREATE INDEX tours_day ON tours(company_id, day);
CREATE INDEX tours_driver ON tours(driver_id, day);

-- Eine Zeile je Auftrag. Aufträge desselben Kunden mit gleicher Position sind ein Halt.
CREATE TABLE tour_orders (
  tour_id     uuid NOT NULL REFERENCES tours(id) ON DELETE CASCADE,
  order_id    uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  pos         int NOT NULL,
  arrive_min  int NOT NULL DEFAULT 0,
  km          int NOT NULL DEFAULT 0,                   -- Strecke vom vorigen Halt
  failed_at   timestamptz,                              -- nicht zugestellt, Auftrag geht zurück in die Planung
  failed_note text NOT NULL DEFAULT '',
  PRIMARY KEY (tour_id, order_id)
);
CREATE UNIQUE INDEX tour_orders_active_uq ON tour_orders(order_id) WHERE failed_at IS NULL;
CREATE INDEX tour_orders_company ON tour_orders(company_id);
