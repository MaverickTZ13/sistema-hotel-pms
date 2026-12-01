-- =============================================================================
-- Sistema Web de Gestión Hotelera (PMS) — Control Operativo y Antifraude
-- Esquema inicial y datos semilla para Cloudflare D1 (SQLite)
-- =============================================================================
-- Aplicar en local:
--   npx wrangler d1 execute sistema-hotel-pms-db --local --file=./schema.sql
-- Aplicar en producción (remoto):
--   npx wrangler d1 execute sistema-hotel-pms-db --remote --file=./schema.sql
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. TABLAS PRINCIPALES
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('ADMIN', 'RECEPCIONISTA')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_number TEXT NOT NULL UNIQUE,
  floor INTEGER NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('Simple', 'Matrimonial', 'Doble', 'Triple')),
  max_capacity INTEGER NOT NULL CHECK (max_capacity IN (1, 2, 3)),
  hourly_rate REAL NOT NULL CHECK (hourly_rate > 0),
  daily_rate REAL NOT NULL CHECK (daily_rate > 0),
  status TEXT NOT NULL DEFAULT 'DISPONIBLE' CHECK (status IN ('DISPONIBLE', 'OCUPADA', 'EN_LIMPIEZA')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS guests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dni TEXT NOT NULL UNIQUE,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  birth_date TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cash_shifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  opened_at TEXT NOT NULL,
  closed_at TEXT,
  opening_notes TEXT DEFAULT '',
  closing_notes TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  total_efectivo REAL NOT NULL DEFAULT 0,
  total_yape_plin REAL NOT NULL DEFAULT 0,
  total_tarjeta REAL NOT NULL DEFAULT 0,
  total_general REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS stays (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id INTEGER NOT NULL REFERENCES rooms(id),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'COMPLETED')),
  modality TEXT NOT NULL CHECK (modality IN ('HORAS', 'DIAS')),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  hourly_rate_snapshot REAL NOT NULL,
  daily_rate_snapshot REAL NOT NULL,
  check_in_at TEXT NOT NULL,
  expected_check_out_at TEXT NOT NULL,
  actual_check_out_at TEXT,
  base_amount REAL NOT NULL DEFAULT 0,
  extra_hours INTEGER NOT NULL DEFAULT 0,
  overtime_amount REAL NOT NULL DEFAULT 0,
  total_amount REAL NOT NULL DEFAULT 0,
  upgraded_from_hours INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER NOT NULL REFERENCES users(id),
  closed_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stay_guests (
  stay_id INTEGER NOT NULL REFERENCES stays(id),
  guest_id INTEGER NOT NULL REFERENCES guests(id),
  is_titular INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (stay_id, guest_id)
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  stay_id INTEGER NOT NULL REFERENCES stays(id),
  cash_shift_id INTEGER NOT NULL REFERENCES cash_shifts(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  concept TEXT NOT NULL CHECK (concept IN ('CHECK_IN', 'UPGRADE_DIA', 'HORA_EXTRA', 'CHECK_OUT_SALDO')),
  method TEXT NOT NULL CHECK (method IN ('EFECTIVO', 'YAPE_PLIN', 'TARJETA')),
  amount REAL NOT NULL CHECK (amount > 0),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  username TEXT NOT NULL,
  user_role TEXT NOT NULL,
  room_id INTEGER REFERENCES rooms(id),
  room_number TEXT,
  action TEXT NOT NULL,
  details TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- -----------------------------------------------------------------------------
-- 2. ÍNDICES DE RENDIMIENTO E INTEGRIDAD CONCURRENTE
-- -----------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_stays_room_status ON stays(room_id, status);
CREATE INDEX IF NOT EXISTS idx_payments_shift ON payments(cash_shift_id);
CREATE INDEX IF NOT EXISTS idx_payments_stay ON payments(stay_id);
CREATE INDEX IF NOT EXISTS idx_audit_created_at ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shifts_user_status ON cash_shifts(user_id, status);

-- Garantiza a nivel de BD que un usuario tenga como máximo 1 turno OPEN
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_open_shift_per_user
  ON cash_shifts(user_id)
  WHERE status = 'OPEN';

-- Garantiza a nivel de BD que una habitación tenga como máximo 1 estadía ACTIVE
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_stay_per_room
  ON stays(room_id)
  WHERE status = 'ACTIVE';

-- -----------------------------------------------------------------------------
-- 3. TRIGGERS DE INMUTABILIDAD ANTIFRAUDE (RF-1.2 / HU-1.2 / HU-1.3)
-- -----------------------------------------------------------------------------

CREATE TRIGGER IF NOT EXISTS prevent_audit_update
BEFORE UPDATE ON audit_logs
BEGIN
  SELECT RAISE(ABORT, 'Registro de auditoría inmutable por política antifraude');
END;

CREATE TRIGGER IF NOT EXISTS prevent_audit_delete
BEFORE DELETE ON audit_logs
BEGIN
  SELECT RAISE(ABORT, 'No se permite eliminar registros de auditoría');
END;

CREATE TRIGGER IF NOT EXISTS prevent_payments_update
BEFORE UPDATE ON payments
BEGIN
  SELECT RAISE(ABORT, 'Registro de ingreso inmutable por política antifraude');
END;

CREATE TRIGGER IF NOT EXISTS prevent_payments_delete
BEFORE DELETE ON payments
BEGIN
  SELECT RAISE(ABORT, 'No se permite eliminar registros de ingresos');
END;

CREATE TRIGGER IF NOT EXISTS prevent_stays_delete
BEFORE DELETE ON stays
BEGIN
  SELECT RAISE(ABORT, 'No se permite eliminar estadías registradas');
END;

CREATE TRIGGER IF NOT EXISTS prevent_closed_shift_update
BEFORE UPDATE ON cash_shifts
WHEN OLD.status = 'CLOSED'
BEGIN
  SELECT RAISE(ABORT, 'Un turno de caja cerrado es de solo lectura');
END;

CREATE TRIGGER IF NOT EXISTS prevent_cash_shift_delete
BEFORE DELETE ON cash_shifts
BEGIN
  SELECT RAISE(ABORT, 'No se permite eliminar turnos de caja');
END;

-- -----------------------------------------------------------------------------
-- 4. DATOS INICIALES (IDEMPOTENTES)
-- -----------------------------------------------------------------------------

-- Configuración por defecto del hotel
INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES
  ('hotel_name', 'Hotel Pacífico Real', '2026-01-01T00:00:00.000Z'),
  ('cutoff_time', '12:00', '2026-01-01T00:00:00.000Z'),
  ('tolerance_minutes', '15', '2026-01-01T00:00:00.000Z');

-- Usuarios iniciales (PBKDF2-SHA256, 100000 iteraciones, compatible con Web Crypto / Workers)
-- Credenciales iniciales:
--   admin      / Admin123!
--   recepcion1 / Recep123!
--   recepcion2 / Recep123!
INSERT OR IGNORE INTO users (username, password_hash, full_name, role, active, created_at) VALUES
  ('admin', 'pbkdf2_sha256$100000$P1JgQDT0BdlIX47JtfueZg==$uby5zT7DQtoKdGjEArBpsSEcTJT+zO1jZz/IhWa+M8s=', 'Administrador General', 'ADMIN', 1, '2026-01-01T00:00:00.000Z'),
  ('recepcion1', 'pbkdf2_sha256$100000$5bTfwpEarIeVhEU41ItwKw==$WpR8ebn1sLWc4orBLnr3m4xoNKcByZwllRHHxf9ZahQ=', 'Ana Torres', 'RECEPCIONISTA', 1, '2026-01-01T00:00:00.000Z'),
  ('recepcion2', 'pbkdf2_sha256$100000$0wb/21vZZDbNWO5bAFyrAA==$t2utWDJIIgHQJXWvJ2RVjeH/odfGK8I/Cgyc7om24NY=', 'Carlos Mendoza', 'RECEPCIONISTA', 1, '2026-01-01T00:00:00.000Z');

-- Catálogo inicial de habitaciones (RF-2.3: Simple=1, Matrimonial=2, Doble=2, Triple=3)
INSERT OR IGNORE INTO rooms (room_number, floor, category, max_capacity, hourly_rate, daily_rate, status, active, created_at, updated_at) VALUES
  ('101', 1, 'Simple', 1, 18, 70, 'DISPONIBLE', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  ('102', 1, 'Simple', 1, 18, 70, 'DISPONIBLE', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  ('103', 1, 'Matrimonial', 2, 25, 110, 'DISPONIBLE', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  ('104', 1, 'Doble', 2, 25, 115, 'DISPONIBLE', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  ('201', 2, 'Matrimonial', 2, 28, 120, 'DISPONIBLE', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  ('202', 2, 'Matrimonial', 2, 28, 120, 'DISPONIBLE', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  ('203', 2, 'Doble', 2, 30, 130, 'DISPONIBLE', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  ('204', 2, 'Triple', 3, 38, 165, 'DISPONIBLE', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  ('301', 3, 'Simple', 1, 20, 80, 'DISPONIBLE', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  ('302', 3, 'Matrimonial', 2, 32, 140, 'DISPONIBLE', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  ('303', 3, 'Doble', 2, 32, 145, 'DISPONIBLE', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  ('304', 3, 'Triple', 3, 42, 180, 'DISPONIBLE', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');

-- Clientes frecuentes de ejemplo (RF-3.4 / HU-3.4)
INSERT OR IGNORE INTO guests (dni, first_name, last_name, birth_date, created_at, updated_at) VALUES
  ('72345678', 'Luis Alberto', 'Ramírez Paredes', '1994-05-14', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  ('45678912', 'María Elena', 'Quispe Flores', '1989-11-02', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  ('70112233', 'Jorge Diego', 'Salazar Vargas', '1998-08-21', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
