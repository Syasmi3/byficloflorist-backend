CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'admin')),
  verified      BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_key ON users (lower(email));

-- Satu OTP aktif per (email, purpose). OTP disimpan dalam bentuk hash.
CREATE TABLE IF NOT EXISTS otps (
  email      TEXT NOT NULL,
  purpose    TEXT NOT NULL CHECK (purpose IN ('register', 'reset')),
  code_hash  TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (email, purpose)
);

CREATE TABLE IF NOT EXISTS products (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  category    TEXT NOT NULL,
  ingredients TEXT,
  price       INTEGER NOT NULL CHECK (price >= 0),
  image       TEXT,
  flower_type TEXT[] NOT NULL DEFAULT '{}',
  occasion    TEXT[] NOT NULL DEFAULT '{}',
  color       TEXT[] NOT NULL DEFAULT '{}',
  recipient   TEXT[] NOT NULL DEFAULT '{}',
  stock       INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  best_seller BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order  SERIAL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS products_category_idx ON products (category);

-- =====================================================================
-- Tahap 2: pesanan, pembayaran, admin, game, chatbot (idempotent)
-- =====================================================================
ALTER TABLE users ADD COLUMN IF NOT EXISTS name  TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone TEXT;

ALTER TABLE products ADD COLUMN IF NOT EXISTS min_stock INTEGER NOT NULL DEFAULT 3;

-- Satu baris pengaturan toko (diubah admin lewat dashboard).
CREATE TABLE IF NOT EXISTS store_settings (
  id                     INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  bank_name              TEXT NOT NULL DEFAULT 'BCA',
  bca_account_number     TEXT,
  bca_account_name       TEXT,
  cutoff_hour            INTEGER NOT NULL DEFAULT 14 CHECK (cutoff_hour BETWEEN 0 AND 23),
  payment_deadline_hours INTEGER NOT NULL DEFAULT 6 CHECK (payment_deadline_hours BETWEEN 1 AND 72),
  shipping_fee           INTEGER NOT NULL DEFAULT 0 CHECK (shipping_fee >= 0),
  whatsapp_number        TEXT NOT NULL DEFAULT '62895358378840',
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO store_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

-- Item untuk game Create Your Bouquet (bunga satuan, wrapping, pita, dll).
CREATE TABLE IF NOT EXISTS inventory_items (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name       TEXT NOT NULL,
  type       TEXT NOT NULL DEFAULT 'flower' CHECK (type IN ('flower','filler','wrapping','ribbon','extra')),
  price      INTEGER NOT NULL CHECK (price >= 0),
  stock      INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  min_stock  INTEGER NOT NULL DEFAULT 5,
  image      TEXT,
  color      TEXT,
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- File biner (bukti bayar, foto produk) disimpan di Postgres karena Vercel tidak punya disk permanen.
CREATE TABLE IF NOT EXISTS files (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind       TEXT NOT NULL CHECK (kind IN ('payment_proof','product_image')),
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  data       BYTEA NOT NULL,
  owner_id   UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS order_counters (
  day DATE PRIMARY KEY,
  n   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number     TEXT NOT NULL UNIQUE,
  user_id          UUID NOT NULL REFERENCES users(id),
  status           TEXT NOT NULL CHECK (status IN
                     ('pending_payment','awaiting_verification','payment_rejected',
                      'processing','ready','completed','expired','cancelled')),
  delivery_method  TEXT NOT NULL CHECK (delivery_method IN ('delivery','pickup')),
  recipient_name   TEXT NOT NULL,
  recipient_phone  TEXT NOT NULL,
  address          TEXT NOT NULL DEFAULT '',
  delivery_date    DATE NOT NULL,
  note             TEXT NOT NULL DEFAULT '',
  subtotal         INTEGER NOT NULL,
  shipping_fee     INTEGER NOT NULL DEFAULT 0,
  unique_code      INTEGER NOT NULL DEFAULT 0,
  total            INTEGER NOT NULL,
  payment_deadline TIMESTAMPTZ NOT NULL,
  paid_at          TIMESTAMPTZ,
  receipt_issued_at TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS orders_user_idx ON orders (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_status_idx ON orders (status, payment_deadline);

CREATE TABLE IF NOT EXISTS order_items (
  id        SERIAL PRIMARY KEY,
  order_id  UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  item_type TEXT NOT NULL CHECK (item_type IN ('product','inventory')),
  ref_id    TEXT NOT NULL,
  name      TEXT NOT NULL,
  price     INTEGER NOT NULL,
  qty       INTEGER NOT NULL CHECK (qty > 0)
);
CREATE INDEX IF NOT EXISTS order_items_order_idx ON order_items (order_id);

CREATE TABLE IF NOT EXISTS payments (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id      UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  file_id       UUID NOT NULL REFERENCES files(id),
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','rejected')),
  reject_reason TEXT,
  reviewed_by   UUID REFERENCES users(id),
  reviewed_at   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payments_order_idx ON payments (order_id, created_at DESC);

CREATE TABLE IF NOT EXISTS order_status_logs (
  id         SERIAL PRIMARY KEY,
  order_id   UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status     TEXT NOT NULL,
  note       TEXT,
  actor_id   UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_logs_idx ON order_status_logs (order_id, id);

CREATE TABLE IF NOT EXISTS notifications (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  order_id   UUID REFERENCES orders(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  read_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS bouquet_designs (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  items      JSONB NOT NULL DEFAULT '[]',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS designs_user_idx ON bouquet_designs (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS faqs (
  id         TEXT PRIMARY KEY,
  question   TEXT NOT NULL,
  answer     TEXT NOT NULL,
  keywords   TEXT[] NOT NULL DEFAULT '{}',
  sort_order SERIAL
);

CREATE TABLE IF NOT EXISTS chat_logs (
  id         BIGSERIAL PRIMARY KEY,
  session_id TEXT NOT NULL,
  user_id    UUID,
  role       TEXT NOT NULL CHECK (role IN ('user','bot')),
  message    TEXT NOT NULL,
  source     TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_logs_session_idx ON chat_logs (session_id, id);

-- Riwayat inferensi layanan Gen AI / Data Science (checklist Side Quest).
CREATE TABLE IF NOT EXISTS ai_inference_logs (
  id         BIGSERIAL PRIMARY KEY,
  user_id    UUID,
  kind       TEXT NOT NULL CHECK (kind IN ('chat','recommendation')),
  input      JSONB NOT NULL,
  output     JSONB,
  source     TEXT NOT NULL,
  latency_ms INTEGER,
  error      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
