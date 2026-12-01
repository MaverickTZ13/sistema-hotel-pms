import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { CONFIG, CATEGORY_CAPACITY } from '../config.js';

let dbInstance = null;

export function getDb() {
  if (!dbInstance) {
    throw new Error('La base de datos no ha sido inicializada.');
  }
  return dbInstance;
}

export function initDatabase(dbPath = CONFIG.DB_PATH) {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }

  createSchema(db);
  seedInitialData(db);

  dbInstance = db;
  return db;
}

export function closeDatabase() {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

export function runTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    throw err;
  }
}

function createSchema(db) {
  db.exec(`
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

    -- Índices para consultas rápidas
    CREATE INDEX IF NOT EXISTS idx_stays_room_status ON stays(room_id, status);
    CREATE INDEX IF NOT EXISTS idx_payments_shift ON payments(cash_shift_id);
    CREATE INDEX IF NOT EXISTS idx_payments_stay ON payments(stay_id);
    CREATE INDEX IF NOT EXISTS idx_audit_created_at ON audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_shifts_user_status ON cash_shifts(user_id, status);

    -- Triggers de inmutabilidad antifraude (RF-1.2 / HU-1.2 / HU-1.3)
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
  `);
}

function seedInitialData(db) {
  const now = new Date().toISOString();

  // Configuración por defecto del hotel
  const upsertSetting = db.prepare(
    `INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)`
  );
  upsertSetting.run('hotel_name', 'Hotel Pacífico Real', now);
  upsertSetting.run('cutoff_time', CONFIG.DEFAULT_CUTOFF_TIME, now);
  upsertSetting.run('tolerance_minutes', String(CONFIG.DEFAULT_TOLERANCE_MINUTES), now);

  // Usuarios iniciales si la tabla está vacía
  const userCount = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  if (userCount === 0) {
    const insertUser = db.prepare(
      `INSERT INTO users (username, password_hash, full_name, role, active, created_at)
       VALUES (?, ?, ?, ?, 1, ?)`
    );
    insertUser.run('admin', bcrypt.hashSync('Admin123!', 10), 'Administrador General', 'ADMIN', now);
    insertUser.run('recepcion1', bcrypt.hashSync('Recep123!', 10), 'Ana Torres', 'RECEPCIONISTA', now);
    insertUser.run('recepcion2', bcrypt.hashSync('Recep123!', 10), 'Carlos Mendoza', 'RECEPCIONISTA', now);
  }

  // Catálogo inicial de habitaciones
  const roomCount = db.prepare('SELECT COUNT(*) AS count FROM rooms').get().count;
  if (roomCount === 0) {
    const insertRoom = db.prepare(
      `INSERT INTO rooms (room_number, floor, category, max_capacity, hourly_rate, daily_rate, status, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'DISPONIBLE', 1, ?, ?)`
    );
    const seedRooms = [
      { number: '101', floor: 1, category: 'Simple', hourly: 18, daily: 70 },
      { number: '102', floor: 1, category: 'Simple', hourly: 18, daily: 70 },
      { number: '103', floor: 1, category: 'Matrimonial', hourly: 25, daily: 110 },
      { number: '104', floor: 1, category: 'Doble', hourly: 25, daily: 115 },
      { number: '201', floor: 2, category: 'Matrimonial', hourly: 28, daily: 120 },
      { number: '202', floor: 2, category: 'Matrimonial', hourly: 28, daily: 120 },
      { number: '203', floor: 2, category: 'Doble', hourly: 30, daily: 130 },
      { number: '204', floor: 2, category: 'Triple', hourly: 38, daily: 165 },
      { number: '301', floor: 3, category: 'Simple', hourly: 20, daily: 80 },
      { number: '302', floor: 3, category: 'Matrimonial', hourly: 32, daily: 140 },
      { number: '303', floor: 3, category: 'Doble', hourly: 32, daily: 145 },
      { number: '304', floor: 3, category: 'Triple', hourly: 42, daily: 180 },
    ];
    for (const r of seedRooms) {
      insertRoom.run(
        r.number,
        r.floor,
        r.category,
        CATEGORY_CAPACITY[r.category],
        r.hourly,
        r.daily,
        now,
        now
      );
    }
  }

  // Clientes frecuentes de ejemplo (para probar RF-3.4 / HU-3.4)
  const guestCount = db.prepare('SELECT COUNT(*) AS count FROM guests').get().count;
  if (guestCount === 0) {
    const insertGuest = db.prepare(
      `INSERT INTO guests (dni, first_name, last_name, birth_date, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    insertGuest.run('72345678', 'Luis Alberto', 'Ramírez Paredes', '1994-05-14', now, now);
    insertGuest.run('45678912', 'María Elena', 'Quispe Flores', '1989-11-02', now, now);
    insertGuest.run('70112233', 'Jorge Diego', 'Salazar Vargas', '1998-08-21', now, now);
  }
}
