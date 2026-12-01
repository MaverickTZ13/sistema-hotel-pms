import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from '../functions/api/[[path]].js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SCHEMA_PATH = path.join(__dirname, '..', 'schema.sql');

/**
 * Adaptador ligero compatible con la API de Cloudflare D1 sobre node:sqlite (:memory:)
 * para probar exactamente las Cloudflare Pages Functions y schema.sql en local.
 */
function createD1Adapter(sqliteDb) {
  function executeStatement(sql, params) {
    const stmt = sqliteDb.prepare(sql);
    const trimmed = sql.trimStart().toUpperCase();
    const isRead = trimmed.startsWith('SELECT') || trimmed.startsWith('WITH') || trimmed.startsWith('PRAGMA');
    if (isRead) {
      const results = stmt.all(...params);
      return { success: true, results, meta: { changes: 0, last_row_id: 0 } };
    }
    const info = stmt.run(...params);
    return {
      success: true,
      results: [],
      meta: {
        changes: Number(info.changes ?? 0),
        last_row_id: Number(info.lastInsertRowid ?? 0),
      },
    };
  }

  function makePrepared(sql, params = []) {
    return {
      _sql: sql,
      _params: params,
      bind(...values) {
        return makePrepared(sql, values);
      },
      async first(colName) {
        const row = sqliteDb.prepare(sql).get(...params);
        if (!row) return null;
        return colName ? row[colName] : row;
      },
      async all() {
        return executeStatement(sql, params);
      },
      async run() {
        return executeStatement(sql, params);
      },
    };
  }

  return {
    prepare(sql) {
      return makePrepared(sql);
    },
    async batch(statements) {
      sqliteDb.exec('BEGIN IMMEDIATE');
      try {
        const results = statements.map((st) => executeStatement(st._sql, st._params));
        sqliteDb.exec('COMMIT');
        return results;
      } catch (err) {
        try {
          sqliteDb.exec('ROLLBACK');
        } catch {
          // ignore rollback error
        }
        throw err;
      }
    },
  };
}

let sqliteDb;
let env;
let adminToken;
let recepToken;

async function api(routePath, { method = 'GET', token = null, body = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  const request = new Request(`https://hotel-pms.pages.dev${routePath}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined,
  });

  const res = await onRequest({ request, env });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, headers: res.headers };
}

before(() => {
  sqliteDb = new DatabaseSync(':memory:');
  sqliteDb.exec('PRAGMA foreign_keys = ON;');
  const schemaSql = fs.readFileSync(SCHEMA_PATH, 'utf8');
  sqliteDb.exec(schemaSql);

  env = {
    DB: createD1Adapter(sqliteDb),
    JWT_SECRET: 'test-cloudflare-pages-secret-key',
    JWT_EXPIRES_IN: '12h',
  };
});

after(() => {
  if (sqliteDb) {
    sqliteDb.close();
  }
});

describe('Sistema Web de Reserva de Hotel (Cloudflare Pages Functions + D1) — Validación integral de 19 HUs', () => {
  it('Health check responde con X-Server-Time y runtime de Cloudflare', async () => {
    const res = await api('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.data.status, 'ok');
    assert.equal(res.data.runtime, 'cloudflare-pages-functions');
    assert.equal(res.data.database, 'cloudflare-d1');
    assert.ok(res.headers.get('X-Server-Time'));
  });

  it('HU-1.1: Bloquea rutas sin sesión y muestra error genérico en login inválido', async () => {
    const unauth = await api('/api/rooms');
    assert.equal(unauth.status, 401);

    const badUser = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'noexiste', password: '123' },
    });
    const badPass = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'wrong' },
    });
    assert.equal(badUser.status, 401);
    assert.equal(badPass.status, 401);
    assert.equal(badUser.data.error, badPass.data.error);

    const adminLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'Admin123!' },
    });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.data.user.role, 'ADMIN');
    adminToken = adminLogin.data.token;

    const recepLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'recepcion1', password: 'Recep123!' },
    });
    assert.equal(recepLogin.status, 200);
    assert.equal(recepLogin.data.user.role, 'RECEPCIONISTA');
    recepToken = recepLogin.data.token;
  });

  it('HU-1.2: Solo Admin puede consultar bitácora y triggers D1 bloquean UPDATE/DELETE antifraude', async () => {
    const forbidden = await api('/api/audit', { token: recepToken });
    assert.equal(forbidden.status, 403);

    const allowed = await api('/api/audit', { token: adminToken });
    assert.equal(allowed.status, 200);
    assert.ok(allowed.data.logs.length >= 2);

    assert.throws(() => {
      sqliteDb.prepare('DELETE FROM audit_logs').run();
    }, /No se permite eliminar registros de auditoría/);
    assert.throws(() => {
      sqliteDb.prepare("UPDATE audit_logs SET details = 'alterado'").run();
    }, /inmutable/);
  });

  it('HU-2.1, HU-2.2, HU-2.3: CRUD habitaciones, tarifario dual obligatorio y capacidad fija inmutable', async () => {
    const forbidden = await api('/api/rooms', {
      method: 'POST',
      token: recepToken,
      body: { room_number: '401', floor: 4, category: 'Simple', hourly_rate: 20, daily_rate: 80 },
    });
    assert.equal(forbidden.status, 403);

    const badRate = await api('/api/rooms', {
      method: 'POST',
      token: adminToken,
      body: { room_number: '401', floor: 4, category: 'Simple', hourly_rate: 0, daily_rate: 80 },
    });
    assert.equal(badRate.status, 400);

    const created = await api('/api/rooms', {
      method: 'POST',
      token: adminToken,
      body: {
        room_number: '401',
        floor: 4,
        category: 'Matrimonial',
        max_capacity: 99,
        hourly_rate: 30,
        daily_rate: 120,
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.room.max_capacity, 2);

    const dup = await api('/api/rooms', {
      method: 'POST',
      token: adminToken,
      body: { room_number: '401', floor: 4, category: 'Simple', hourly_rate: 20, daily_rate: 80 },
    });
    assert.equal(dup.status, 409);
  });

  it('HU-1.3: Impide Check-in si el recepcionista no tiene turno de caja abierto', async () => {
    const roomsRes = await api('/api/rooms', { token: recepToken });
    const room101 = roomsRes.data.rooms.find((r) => r.room_number === '101');

    const blocked = await api('/api/stays/checkin', {
      method: 'POST',
      token: recepToken,
      body: {
        room_id: room101.id,
        modality: 'HORAS',
        quantity: 3,
        payment_method: 'EFECTIVO',
        guests: [{ dni: '72345678', first_name: 'Luis', last_name: 'Ramirez', birth_date: '1994-05-14' }],
      },
    });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.data.code, 'CASH_SHIFT_REQUIRED');

    const opened = await api('/api/cash-shifts/open', {
      method: 'POST',
      token: recepToken,
      body: { opening_notes: 'Turno mañana prueba' },
    });
    assert.equal(opened.status, 201);
    assert.equal(opened.data.shift.status, 'OPEN');
  });

  it('HU-3.1, HU-3.2, HU-3.3, HU-3.4: DNI 8 dígitos, bloqueo menores de 18, candado de capacidad y autocompletado', async () => {
    const lookup = await api('/api/guests/by-dni/72345678', { token: recepToken });
    assert.equal(lookup.status, 200);
    assert.equal(lookup.data.found, true);
    assert.equal(lookup.data.guest.first_name, 'Luis Alberto');

    const roomsRes = await api('/api/rooms', { token: recepToken });
    const roomMatrimonial = roomsRes.data.rooms.find((r) => r.room_number === '201');

    const badDni = await api('/api/stays/checkin', {
      method: 'POST',
      token: recepToken,
      body: {
        room_id: roomMatrimonial.id,
        modality: 'HORAS',
        quantity: 2,
        payment_method: 'EFECTIVO',
        guests: [{ dni: '1234', first_name: 'Test', last_name: 'User', birth_date: '1990-01-01' }],
      },
    });
    assert.equal(badDni.status, 400);

    const underageYear = new Date().getUTCFullYear() - 16;
    const underage = await api('/api/stays/checkin', {
      method: 'POST',
      token: recepToken,
      body: {
        room_id: roomMatrimonial.id,
        modality: 'HORAS',
        quantity: 2,
        payment_method: 'EFECTIVO',
        guests: [{ dni: '88887777', first_name: 'Menor', last_name: 'Prueba', birth_date: `${underageYear}-06-15` }],
      },
    });
    assert.equal(underage.status, 400);
    assert.equal(underage.data.code, 'UNDERAGE_BLOCKED');

    const mismatch = await api('/api/stays/checkin', {
      method: 'POST',
      token: recepToken,
      body: {
        room_id: roomMatrimonial.id,
        modality: 'HORAS',
        quantity: 2,
        payment_method: 'EFECTIVO',
        guests: [
          { dni: '11111111', first_name: 'Uno', last_name: 'Uno', birth_date: '1990-01-01' },
          { dni: '22222222', first_name: 'Dos', last_name: 'Dos', birth_date: '1991-01-01' },
          { dni: '33333333', first_name: 'Tres', last_name: 'Tres', birth_date: '1992-01-01' },
        ],
      },
    });
    assert.equal(mismatch.status, 400);
    assert.equal(mismatch.data.code, 'CAPACITY_MISMATCH');

    const dupDni = await api('/api/stays/checkin', {
      method: 'POST',
      token: recepToken,
      body: {
        room_id: roomMatrimonial.id,
        modality: 'HORAS',
        quantity: 2,
        payment_method: 'EFECTIVO',
        guests: [
          { dni: '11111111', first_name: 'Uno', last_name: 'Uno', birth_date: '1990-01-01' },
          { dni: '11111111', first_name: 'Uno', last_name: 'Copia', birth_date: '1991-01-01' },
        ],
      },
    });
    assert.equal(dupDni.status, 400);
  });

  it('HU-4.1, HU-4.2, HU-4.4, HU-5.2, HU-5.3, HU-2.4 y HU-1.3: Flujo completo Check-in -> Upgrade -> Penalidad -> Check-out -> Limpieza -> Cierre de Caja', async () => {
    const roomsRes = await api('/api/rooms', { token: recepToken });
    const room201 = roomsRes.data.rooms.find((r) => r.room_number === '201'); // S/ 28/h, S/ 120/día

    const checkIn = await api('/api/stays/checkin', {
      method: 'POST',
      token: recepToken,
      body: {
        room_id: room201.id,
        modality: 'HORAS',
        quantity: 2,
        payment_method: 'EFECTIVO',
        guests: [
          { dni: '72345678', first_name: 'Luis Alberto', last_name: 'Ramírez Paredes', birth_date: '1994-05-14' },
          { dni: '45678912', first_name: 'María Elena', last_name: 'Quispe Flores', birth_date: '1989-11-02' },
        ],
      },
    });
    assert.equal(checkIn.status, 201);
    const stayId = checkIn.data.stay.id;
    assert.equal(checkIn.data.stay.base_amount, 56);

    const deactivateOccupied = await api(`/api/rooms/${room201.id}/active`, {
      method: 'PATCH',
      token: adminToken,
      body: { active: false },
    });
    assert.equal(deactivateOccupied.status, 409);

    const upgrade = await api(`/api/stays/${stayId}/upgrade`, {
      method: 'POST',
      token: recepToken,
      body: { payment_method: 'YAPE_PLIN' },
    });
    assert.equal(upgrade.status, 200);
    assert.equal(upgrade.data.differential_paid, 64);
    assert.equal(upgrade.data.stay.modality, 'DIAS');
    assert.equal(upgrade.data.stay.upgraded_from_hours, 1);

    // Simular vencimiento de 40 minutos (> 15 min de tolerancia -> 1 hora extra = S/ 28)
    const pastIso = new Date(Date.now() - 40 * 60 * 1000).toISOString();
    sqliteDb.prepare('UPDATE stays SET expected_check_out_at = ? WHERE id = ?').run(pastIso, stayId);

    const preview = await api(`/api/stays/${stayId}`, { token: recepToken });
    assert.equal(preview.data.stay.penalty.extraHours, 1);
    assert.equal(preview.data.stay.penalty.overtimeAmount, 28);

    const checkout = await api(`/api/stays/${stayId}/checkout`, {
      method: 'POST',
      token: recepToken,
      body: { payment_method: 'TARJETA' },
    });
    assert.equal(checkout.status, 200);
    assert.equal(checkout.data.room_new_status, 'EN_LIMPIEZA');
    assert.equal(checkout.data.ticket.base_amount, 120);
    assert.equal(checkout.data.ticket.overtime_amount, 28);
    assert.equal(checkout.data.ticket.total_paid, 148);

    // Triggers antifraude en payments y stays
    assert.throws(() => {
      sqliteDb.prepare('UPDATE payments SET amount = 1').run();
    }, /inmutable/);
    assert.throws(() => {
      sqliteDb.prepare('DELETE FROM payments').run();
    }, /No se permite eliminar registros de ingresos/);
    assert.throws(() => {
      sqliteDb.prepare('DELETE FROM stays').run();
    }, /No se permite eliminar estadías/);

    const blockedCleaning = await api('/api/stays/checkin', {
      method: 'POST',
      token: recepToken,
      body: {
        room_id: room201.id,
        modality: 'HORAS',
        quantity: 1,
        payment_method: 'EFECTIVO',
        guests: [{ dni: '70112233', first_name: 'Jorge', last_name: 'Salazar', birth_date: '1998-08-21' }],
      },
    });
    assert.equal(blockedCleaning.status, 409);

    const ready = await api(`/api/rooms/${room201.id}/mark-available`, {
      method: 'POST',
      token: recepToken,
    });
    assert.equal(ready.status, 200);
    assert.equal(ready.data.room.status, 'DISPONIBLE');

    const closeShift = await api('/api/cash-shifts/close', {
      method: 'POST',
      token: recepToken,
      body: { closing_notes: 'Cuadre exacto' },
    });
    assert.equal(closeShift.status, 200);
    assert.equal(closeShift.data.shift.status, 'CLOSED');
    assert.equal(closeShift.data.shift.total_efectivo, 56);
    assert.equal(closeShift.data.shift.total_yape_plin, 64);
    assert.equal(closeShift.data.shift.total_tarjeta, 28);
    assert.equal(closeShift.data.shift.total_general, 148);

    assert.throws(() => {
      sqliteDb
        .prepare('UPDATE cash_shifts SET total_efectivo = 0 WHERE id = ?')
        .run(closeShift.data.shift.id);
    }, /solo lectura/);
    assert.throws(() => {
      sqliteDb.prepare('DELETE FROM cash_shifts').run();
    }, /No se permite eliminar turnos de caja/);
  });

  it('Admin puede crear usuarios nuevos con PBKDF2 Web Crypto e iniciar sesión con ellos', async () => {
    const created = await api('/api/auth/users', {
      method: 'POST',
      token: adminToken,
      body: {
        username: 'recepcion3',
        password: 'NuevaClave123!',
        full_name: 'Sofía Paredes',
        role: 'RECEPCIONISTA',
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.user.username, 'recepcion3');

    const loginNew = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'recepcion3', password: 'NuevaClave123!' },
    });
    assert.equal(loginNew.status, 200);
    assert.equal(loginNew.data.user.role, 'RECEPCIONISTA');
  });
});
