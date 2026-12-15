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

-- =====================================================================
-- Tahap 3: penyesuaian dengan desain Figma (idempotent)
-- =====================================================================

-- ---- produk: deskripsi, harga coret, galeri foto, tampil di katalog ----
ALTER TABLE products ADD COLUMN IF NOT EXISTS description    TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS original_price INTEGER CHECK (original_price IS NULL OR original_price >= 0);
ALTER TABLE products ADD COLUMN IF NOT EXISTS images         JSONB   NOT NULL DEFAULT '[]';
ALTER TABLE products ADD COLUMN IF NOT EXISTS active         BOOLEAN NOT NULL DEFAULT TRUE;

-- Ukuran (Small/Medium/Large) dengan harga & stok sendiri. Opsional: produk tanpa varian memakai harga/stok produk.
CREATE TABLE IF NOT EXISTS product_variants (
  id         SERIAL PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  key        TEXT NOT NULL,
  label      TEXT NOT NULL,
  stems      INTEGER,
  price      INTEGER NOT NULL CHECK (price >= 0),
  stock      INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE (product_id, key)
);

-- ---- pengaturan toko ----
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS whatsapp_enabled     BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS assembly_fee         INTEGER NOT NULL DEFAULT 25000 CHECK (assembly_fee >= 0);
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS assembly_fee_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS unique_code_enabled  BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS unique_code_min      INTEGER NOT NULL DEFAULT 1   CHECK (unique_code_min >= 0);
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS unique_code_max      INTEGER NOT NULL DEFAULT 999 CHECK (unique_code_max <= 9999);
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS delivery_slots       JSONB   NOT NULL DEFAULT '["10:00–12:00","13:00–15:00","15:00–18:00"]';
ALTER TABLE store_settings ALTER COLUMN payment_deadline_hours SET DEFAULT 24;
-- Figma: batas waktu bayar 24 jam. Hanya mengubah nilai bawaan lama (6) yang belum pernah diubah admin.
UPDATE store_settings SET payment_deadline_hours = 24 WHERE id = 1 AND payment_deadline_hours = 6;

-- Zona tarif ongkir (diatur admin, bukan API kurir).
CREATE TABLE IF NOT EXISTS shipping_zones (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  area       TEXT NOT NULL,
  keywords   TEXT[] NOT NULL DEFAULT '{}',
  fee        INTEGER NOT NULL CHECK (fee >= 0),
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 0
);

-- Tambahan opsional di checkout (boneka, kartu premium, lampu).
CREATE TABLE IF NOT EXISTS add_ons (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  price      INTEGER NOT NULL CHECK (price >= 0),
  image      TEXT,
  stock      INTEGER CHECK (stock IS NULL OR stock >= 0),   -- NULL = tanpa batas stok
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 0
);

-- Template email notifikasi yang bisa diedit admin.
CREATE TABLE IF NOT EXISTS email_templates (
  key     TEXT PRIMARY KEY,
  title   TEXT NOT NULL,
  subject TEXT NOT NULL,
  body    TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE
);

-- ---- inventaris game ----
ALTER TABLE inventory_items DROP CONSTRAINT IF EXISTS inventory_items_type_check;
ALTER TABLE inventory_items DROP COLUMN IF EXISTS type;
ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS category  TEXT NOT NULL DEFAULT 'Bunga fresh';
ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS game_type TEXT NOT NULL DEFAULT 'main';
ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS asset_key TEXT;
ALTER TABLE inventory_items DROP CONSTRAINT IF EXISTS inventory_items_game_type_check;
ALTER TABLE inventory_items ADD CONSTRAINT inventory_items_game_type_check
  CHECK (game_type IN ('main','fill','leaf','wrapping','paper','ribbon','acc'));
CREATE UNIQUE INDEX IF NOT EXISTS inventory_asset_key_idx ON inventory_items (asset_key) WHERE asset_key IS NOT NULL;

ALTER TABLE files DROP CONSTRAINT IF EXISTS files_kind_check;
ALTER TABLE files ADD CONSTRAINT files_kind_check CHECK (kind IN ('payment_proof','product_image','inventory_image','avatar'));

ALTER TABLE bouquet_designs ADD COLUMN IF NOT EXISTS layout     JSONB NOT NULL DEFAULT '{}';
ALTER TABLE bouquet_designs ADD COLUMN IF NOT EXISTS thumbnail  TEXT;
ALTER TABLE bouquet_designs ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- ---- pesanan ----
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
UPDATE orders SET status = 'shipped'  WHERE status = 'ready';
UPDATE orders SET status = 'rejected' WHERE status = 'payment_rejected';
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN
  ('pending_payment','awaiting_verification','rejected','processing','shipped','completed','expired','cancelled'));

ALTER TABLE orders ADD COLUMN IF NOT EXISTS zone_id          INTEGER;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS zone_name        TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_area    TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_slot    TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS card_message     TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS district_city    TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS postal_code      TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS landmark         TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_fee     INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS addons_total     INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS courier_note     TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipped_at       TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS completed_at     TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS stock_locked     BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS reminder_sent_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS design_id        UUID;

ALTER TABLE order_items DROP CONSTRAINT IF EXISTS order_items_item_type_check;
ALTER TABLE order_items ADD CONSTRAINT order_items_item_type_check CHECK (item_type IN ('product','inventory','addon'));
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS variant_key   TEXT;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS variant_label TEXT;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS color         TEXT;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS image         TEXT;

ALTER TABLE order_status_logs ADD COLUMN IF NOT EXISTS actor_label TEXT;

ALTER TABLE payments ADD COLUMN IF NOT EXISTS sender_name   TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS transfer_date DATE;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS original_name TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS reject_code   TEXT;

ALTER TABLE notifications ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'order';

-- ---- keranjang, alamat, wishlist, ulasan ----
CREATE TABLE IF NOT EXISTS cart_items (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id  TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  variant_key TEXT NOT NULL DEFAULT '',
  color       TEXT NOT NULL DEFAULT '',
  qty         INTEGER NOT NULL CHECK (qty > 0),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, product_id, variant_key, color)
);

CREATE TABLE IF NOT EXISTS addresses (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label          TEXT NOT NULL DEFAULT 'Rumah',
  recipient_name TEXT NOT NULL,
  phone          TEXT NOT NULL,
  street         TEXT NOT NULL,
  district_city  TEXT NOT NULL,
  postal_code    TEXT NOT NULL DEFAULT '',
  landmark       TEXT NOT NULL DEFAULT '',
  is_default     BOOLEAN NOT NULL DEFAULT FALSE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS addresses_user_idx ON addresses (user_id);

CREATE TABLE IF NOT EXISTS wishlist_items (
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS reviews (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id    TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  order_id      UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  rating        INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment       TEXT NOT NULL DEFAULT '',
  variant_label TEXT,
  color         TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (product_id, user_id, order_id)
);
CREATE INDEX IF NOT EXISTS reviews_product_idx ON reviews (product_id, created_at DESC);

-- ---- FAQ chatbot dari dataset tim AI ----
ALTER TABLE faqs ADD COLUMN IF NOT EXISTS category   TEXT;
ALTER TABLE faqs ADD COLUMN IF NOT EXISTS variations TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE faqs ADD COLUMN IF NOT EXISTS escalate   BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE faqs ADD COLUMN IF NOT EXISTS active     BOOLEAN NOT NULL DEFAULT TRUE;

-- Foto profil pengguna (pelanggan & admin). Menyimpan URL publik /api/v1/files/:id.
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar TEXT;
