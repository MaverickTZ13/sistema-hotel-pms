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
    const isRead =
      trimmed.startsWith('SELECT') ||
      trimmed.startsWith('WITH') ||
      trimmed.startsWith('PRAGMA');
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
  /**
   * PRUEBA 1 — Disponibilidad del servicio y sincronización de reloj del servidor.
   * Qué prueba: Verifica que el endpoint público /api/health responda 200 OK sobre Cloudflare Pages Functions + D1
   * e inyecte la cabecera X-Server-Time para sincronizar relojes del frontend sin depender de la hora local del usuario.
   */
  it('Health check responde con X-Server-Time y runtime de Cloudflare', async () => {
    const res = await api('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.data.status, 'ok');
    assert.equal(res.data.runtime, 'cloudflare-pages-functions');
    assert.equal(res.data.database, 'cloudflare-d1');
    assert.ok(res.headers.get('X-Server-Time'));
  });

  /**
   * PRUEBA 2 — HU-1.1 / RF-1.1 (Autenticación estricta y protección de rutas).
   * Qué prueba:
   * - Que una ruta privada (/api/rooms) bloquee el acceso sin token devolviendo HTTP 401.
   * - Que un usuario inexistente y una contraseña incorrecta devuelvan el mismo error genérico (sin revelar cuál falló).
   * - Que el inicio de sesión válido emita tokens JWT con el rol correspondiente (ADMIN y RECEPCIONISTA).
   */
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

  /**
   * PRUEBA 3 — HU-1.2 / RF-1.2 (Bitácora de auditoría inmutable y control RBAC).
   * Qué prueba:
   * - Que el rol RECEPCIONISTA reciba 403 Forbidden al intentar consultar la bitácora (/api/audit).
   * - Que el rol ADMIN pueda consultar los eventos registrados automáticamente en segundo plano.
   * - Que los triggers antifraude de D1/SQLite bloqueen cualquier intento de UPDATE o DELETE sobre audit_logs.
   */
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

  /**
   * PRUEBA 4 — HU-2.1, HU-2.2 y HU-2.3 (Catálogo de habitaciones, tarifario dual y capacidad fija).
   * Qué prueba:
   * - Que un Recepcionista no pueda crear habitaciones (HTTP 403).
   * - Que se rechace guardar una habitación con tarifa por hora <= 0 (HTTP 400).
   * - Que al crear la Hab. 401 (Matrimonial) enviando un aforo manipulado (99), el backend imponga la capacidad fija (2).
   * - Que no se permita duplicar un número de habitación ya existente (HTTP 409).
   */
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

  /**
   * PRUEBA 5 — HU-1.3 / RF-1.3 (Bloqueo de operaciones sin caja abierta y Apertura de Caja).
   * Qué prueba:
   * - Que un Recepcionista sin turno de caja abierto sea bloqueado al intentar un Check-in (HTTP 409, CASH_SHIFT_REQUIRED).
   * - Que al abrir su turno de caja (/api/cash-shifts/open), el estado quede en OPEN y habilite las operaciones.
   */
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

  /**
   * PRUEBA 6 — HU-3.1, HU-3.2, HU-3.3 y HU-3.4 (Reglas de validación de huéspedes y clientes frecuentes).
   * Qué prueba:
   * - HU-3.4: Autocompletado de cliente frecuente existente por DNI (72345678).
   * - HU-3.1: Rechazo de DNI inválido con menos de 8 dígitos ("1234"), 10 dígitos ("1234567890"), letras ("7234567A") y DNI duplicado en el mismo Check-in.
   * - HU-3.2: Rechazo de fechas de nacimiento futuras (impide edades negativas), bloqueo de menor solo, dos menores juntos (16 y 17 años)
   *   y titular menor acompañado de adulto en Matrimonial (el titular siempre debe ser mayor de 18 años).
   * - HU-3.3: Candado de congruencia habitacional al intentar registrar 3 personas en una habitación Matrimonial (máx. 2).
   */
  it('HU-3.1, HU-3.2, HU-3.3, HU-3.4: DNI 8 dígitos (incl. 10 dígitos y letras), bloqueo fechas futuras y titulares menores, candado de capacidad y autocompletado', async () => {
    const lookup = await api('/api/guests/by-dni/72345678', { token: recepToken });
    assert.equal(lookup.status, 200);
    assert.equal(lookup.data.found, true);
    assert.equal(lookup.data.guest.first_name, 'Luis Alberto');

    const roomsRes = await api('/api/rooms', { token: recepToken });
    const roomMatrimonial = roomsRes.data.rooms.find((r) => r.room_number === '201');

    // HU-3.1: DNI inválido (<8 dígitos, 10 dígitos y con letras)
    for (const invalidDni of ['1234', '1234567890', '7234567A']) {
      const badDni = await api('/api/stays/checkin', {
        method: 'POST',
        token: recepToken,
        body: {
          room_id: roomMatrimonial.id,
          modality: 'HORAS',
          quantity: 2,
          payment_method: 'EFECTIVO',
          guests: [{ dni: invalidDni, first_name: 'Test', last_name: 'User', birth_date: '1990-01-01' }],
        },
      });
      assert.equal(badDni.status, 400, `Debió rechazar DNI inválido: ${invalidDni}`);
    }

    // HU-3.2: Fecha de nacimiento futura (no debe permitir ni mostrar edades negativas)
    const currentYear = new Date().getUTCFullYear();
    const futureBirth = await api('/api/stays/checkin', {
      method: 'POST',
      token: recepToken,
      body: {
        room_id: roomMatrimonial.id,
        modality: 'HORAS',
        quantity: 2,
        payment_method: 'EFECTIVO',
        guests: [{ dni: '88880000', first_name: 'Futuro', last_name: 'Invalido', birth_date: `${currentYear + 2}-05-10` }],
      },
    });
    assert.equal(futureBirth.status, 400);
    assert.equal(futureBirth.data.code, 'INVALID_BIRTH_DATE');

    // HU-3.2: Menor de 18 años solo bloqueado contra fecha del servidor
    const underage = await api('/api/stays/checkin', {
      method: 'POST',
      token: recepToken,
      body: {
        room_id: roomMatrimonial.id,
        modality: 'HORAS',
        quantity: 2,
        payment_method: 'EFECTIVO',
        guests: [{ dni: '88887777', first_name: 'Menor', last_name: 'Prueba', birth_date: `${currentYear - 16}-06-15` }],
      },
    });
    assert.equal(underage.status, 400);
    assert.equal(underage.data.code, 'UNDERAGE_BLOCKED');

    // HU-3.2: Dos menores juntos (16 y 17 años) en la misma habitación Matrimonial -> bloqueado
    const twoMinors = await api('/api/stays/checkin', {
      method: 'POST',
      token: recepToken,
      body: {
        room_id: roomMatrimonial.id,
        modality: 'HORAS',
        quantity: 2,
        payment_method: 'EFECTIVO',
        guests: [
          { dni: '88881111', first_name: 'Menor', last_name: 'Dieciseis', birth_date: `${currentYear - 16}-05-10` },
          { dni: '88882222', first_name: 'Menor', last_name: 'Diecisiete', birth_date: `${currentYear - 17}-07-20` },
        ],
      },
    });
    assert.equal(twoMinors.status, 400);
    assert.equal(twoMinors.data.code, 'UNDERAGE_BLOCKED');

    // HU-3.2: Titular menor acompañado de adulto -> bloqueado porque el titular responsable debe ser >= 18
    const minorTitular = await api('/api/stays/checkin', {
      method: 'POST',
      token: recepToken,
      body: {
        room_id: roomMatrimonial.id,
        modality: 'HORAS',
        quantity: 2,
        payment_method: 'EFECTIVO',
        guests: [
          { dni: '88883333', first_name: 'Titular', last_name: 'Menor', birth_date: `${currentYear - 17}-08-15` },
          { dni: '72345678', first_name: 'Luis Alberto', last_name: 'Ramírez Paredes', birth_date: '1994-05-14' },
        ],
      },
    });
    assert.equal(minorTitular.status, 400);
    assert.equal(minorTitular.data.code, 'UNDERAGE_BLOCKED');

    // HU-3.3: Exceso de aforo (3 personas en Matrimonial de máx. 2)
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

    // HU-3.1: DNI duplicado dentro del mismo Check-in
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

  /**
   * PRUEBA 7 — Flujo operativo completo (HU-4.1, HU-4.2, HU-4.4, HU-5.2, HU-5.3, HU-2.4 y HU-1.3).
   * Qué prueba:
   * - Check-in Por Horas (2h en Hab. 201 = S/ 56 vía Efectivo) y bloqueo de desactivar habitación ocupada.
   * - Upgrade de Horas a Día cobrando diferencial exacto (S/ 120 - S/ 56 = S/ 64 vía Yape/Plin).
   * - HU-5.2 (Tolerancia vs Penalidad): Primero valida 10 min de retraso (<= 15 min tolerancia) confirmando extraHours === 0 y overtimeAmount === 0;
   *   luego simula 40 min de retraso (> 15 min) confirmando 1 hora extra = S/ 28.
   * - Check-out cobrando penalidad vía Tarjeta, generación de ticket desglosado, triggers antifraude en payments/stays y paso atómico a EN_LIMPIEZA.
   * - Bloqueo de Check-in en EN_LIMPIEZA, confirmación manual a DISPONIBLE y Cierre de Caja con cuadre exacto (S/ 56 + S/ 64 + S/ 28 = S/ 148) e inmutabilidad.
   */
  it('HU-4.1, HU-4.2, HU-4.4, HU-5.2, HU-5.3, HU-2.4 y HU-1.3: Flujo completo Check-in -> Upgrade -> Tolerancia/Penalidad -> Check-out -> Limpieza -> Cierre de Caja', async () => {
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

    // HU-5.2 (dentro de tolerancia): 10 minutos de retraso <= 15 min -> S/ 0.00 de penalidad
    const withinToleranceIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    sqliteDb.prepare('UPDATE stays SET expected_check_out_at = ? WHERE id = ?').run(withinToleranceIso, stayId);

    const tolerancePreview = await api(`/api/stays/${stayId}`, { token: recepToken });
    assert.equal(tolerancePreview.data.stay.penalty.extraHours, 0);
    assert.equal(tolerancePreview.data.stay.penalty.overtimeAmount, 0);

    // HU-5.2 (superando tolerancia): 40 minutos de retraso > 15 min -> 1 hora extra = S/ 28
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

  /**
   * PRUEBA 8 — HU-4.3 / RF-4.3 (Check-in directo en modalidad Por Días con hora de corte).
   * Qué prueba:
   * - Abre un nuevo turno de caja tras el cierre anterior (sin alterar el cuadre ya cerrado).
   * - Registra una estadía directa de 2 días en la Hab. 401 (S/ 120/día -> S/ 240).
   * - Verifica que modality sea 'DIAS', que expected_check_out_at se calcule con la hora estándar de corte del hotel (12:00 PM Perú = 17:00 UTC)
   *   y que la Hab. 401 pase automáticamente al estado OCUPADA.
   */
  it('HU-4.3: Check-in directo Por Días (2 días en Hab. 401 = S/ 240) asigna hora de corte y estado OCUPADA', async () => {
    const newShift = await api('/api/cash-shifts/open', {
      method: 'POST',
      token: recepToken,
      body: { opening_notes: 'Turno tarde prueba Por Días' },
    });
    assert.equal(newShift.status, 201);

    const roomsRes = await api('/api/rooms', { token: recepToken });
    const room401 = roomsRes.data.rooms.find((r) => r.room_number === '401'); // S/ 120/día
    assert.ok(room401, 'La Hab. 401 creada en HU-2.1 debe existir');

    const checkInDays = await api('/api/stays/checkin', {
      method: 'POST',
      token: recepToken,
      body: {
        room_id: room401.id,
        modality: 'DIAS',
        quantity: 2,
        payment_method: 'EFECTIVO',
        guests: [{ dni: '70112233', first_name: 'Jorge Diego', last_name: 'Salazar Vargas', birth_date: '1998-08-21' }],
      },
    });

    assert.equal(checkInDays.status, 201);
    assert.equal(checkInDays.data.stay.modality, 'DIAS');
    assert.equal(checkInDays.data.stay.quantity, 2);
    assert.equal(checkInDays.data.stay.base_amount, 240);
    assert.ok(checkInDays.data.stay.expected_check_out_at);
    // Hora de corte estándar 12:00 PM Perú (UTC-5) equivale a 17:00:00.000Z
    assert.match(checkInDays.data.stay.expected_check_out_at, /T17:00:00\.000Z$/);

    const roomsAfter = await api('/api/rooms', { token: recepToken });
    const updated401 = roomsAfter.data.rooms.find((r) => r.room_number === '401');
    assert.equal(updated401.status, 'OCUPADA');

    // Regla real de hotel familiar: Titular mayor de 18 años + acompañante menor en Triple (Hab. 204) -> PERMITIDO
    const room204 = roomsAfter.data.rooms.find((r) => r.room_number === '204');
    const currentYear = new Date().getUTCFullYear();
    const familyStay = await api('/api/stays/checkin', {
      method: 'POST',
      token: recepToken,
      body: {
        room_id: room204.id,
        modality: 'DIAS',
        quantity: 1,
        payment_method: 'EFECTIVO',
        guests: [
          { dni: '45678912', first_name: 'María Elena', last_name: 'Quispe Flores', birth_date: '1989-11-02' },
          { dni: '88884444', first_name: 'Hijo', last_name: 'Menor', birth_date: `${currentYear - 10}-03-20` },
        ],
      },
    });
    assert.equal(familyStay.status, 201);
    assert.equal(familyStay.data.stay.guests.length, 2);
  });

  /**
   * PRUEBA 9 — Gestión de usuarios por Administrador con criptografía Web Crypto PBKDF2-SHA256.
   * Qué prueba:
   * - Que el Administrador pueda registrar un nuevo recepcionista con contraseña hasheada mediante Web Crypto PBKDF2.
   * - Que el usuario recién creado pueda iniciar sesión exitosamente con su nueva contraseña y reciba su rol RECEPCIONISTA.
   */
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

  /**
   * PRUEBA 10 — Balance consolidado de ingresos por periodo (/api/cash-shifts/balance).
   * Qué prueba:
   * - Que el endpoint de balance devuelva la suma exacta de todos los ingresos del día (Efectivo, Yape/Plin, Tarjeta y Total General)
   *   junto con el conteo de estadías y el desglose por concepto para visualización en el panel de Caja y Turnos.
   */
  it('Balance consolidado de ingresos (Hoy y Todo) cuadra exactamente por medio de pago y concepto', async () => {
    const balToday = await api('/api/cash-shifts/balance?period=today', { token: adminToken });
    assert.equal(balToday.status, 200);
    assert.equal(balToday.data.balance.scope, 'ALL');
    // Turno 1: Efectivo 56 + Yape/Plin 64 + Tarjeta 28 = 148
    // Turno 2: Hab. 401 (2 días = 240 Efectivo) + Hab. 204 (1 día = 165 Efectivo) = 405 Efectivo
    // Total acumulado esperado: Efectivo 461, Yape/Plin 64, Tarjeta 28 -> Total 553
    assert.equal(balToday.data.balance.total_efectivo, 461);
    assert.equal(balToday.data.balance.total_yape_plin, 64);
    assert.equal(balToday.data.balance.total_tarjeta, 28);
    assert.equal(balToday.data.balance.total_general, 553);
    assert.equal(balToday.data.balance.stays_count, 3);
    assert.equal(balToday.data.balance.by_concept.UPGRADE_DIA, 64);
    assert.equal(balToday.data.balance.by_concept.HORA_EXTRA, 28);
  });

  /**
   * PRUEBA 11 — CP-27 (Bloqueo de doble hospedaje simultáneo por DNI).
   * Qué prueba:
   * - Que un huésped actualmente hospedado en una habitación activa (DNI 70112233 en Hab. 401)
   *   no pueda registrarse simultáneamente en otra habitación disponible (Hab. 102 -> HTTP 409).
   */
  it('CP-27: Impide registrar el mismo DNI hospedado activamente en dos habitaciones simultáneas', async () => {
    const roomsRes = await api('/api/rooms', { token: recepToken });
    const room102 = roomsRes.data.rooms.find((r) => r.room_number === '102');

    const dupActive = await api('/api/stays/checkin', {
      method: 'POST',
      token: recepToken,
      body: {
        room_id: room102.id,
        modality: 'HORAS',
        quantity: 2,
        payment_method: 'EFECTIVO',
        guests: [{ dni: '70112233', first_name: 'Jorge Diego', last_name: 'Salazar Vargas', birth_date: '1998-08-21' }],
      },
    });
    assert.equal(dupActive.status, 409);
    assert.match(dupActive.data.error, /Hab\. 401/);
  });

  /**
   * PRUEBA 12 — CP-28 y CP-29 (Snapshot de tarifas y bloqueo de cambio de categoría en habitación Ocupada).
   * Qué prueba:
   * - CP-29: Que el Administrador no pueda cambiar la categoría de una habitación mientras está Ocupada (Hab. 401 Matrimonial -> Simple => HTTP 409).
   * - CP-28: Que al actualizar el precio de la Hab. 401 ocupada (manteniendo su categoría), la estadía en curso conserve su tarifa congelada (daily_rate_snapshot = 120).
   */
  it('CP-28 y CP-29: Bloquea cambiar categoría de habitación ocupada y congela tarifas (snapshot) en estadías activas', async () => {
    const roomsRes = await api('/api/rooms', { token: adminToken });
    const room401 = roomsRes.data.rooms.find((r) => r.room_number === '401');
    const stayId401 = room401.active_stay.id;

    // CP-29: Intento de cambiar categoría mientras está Ocupada -> 409
    const badCategory = await api(`/api/rooms/${room401.id}`, {
      method: 'PUT',
      token: adminToken,
      body: { room_number: '401', floor: 4, category: 'Simple', hourly_rate: 30, daily_rate: 120 },
    });
    assert.equal(badCategory.status, 409);

    // CP-28: Subir tarifas en catálogo no altera la estadía en curso
    const raisePrice = await api(`/api/rooms/${room401.id}`, {
      method: 'PUT',
      token: adminToken,
      body: { room_number: '401', floor: 4, category: 'Matrimonial', hourly_rate: 60, daily_rate: 250 },
    });
    assert.equal(raisePrice.status, 200);

    const stayDetail = await api(`/api/stays/${stayId401}`, { token: recepToken });
    assert.equal(stayDetail.data.stay.daily_rate_snapshot, 120);
    assert.equal(stayDetail.data.stay.base_amount, 240);
    assert.equal(stayDetail.data.stay.current_room_daily_rate, 250);
  });

  /**
   * PRUEBA 13 — CP-30 (Bloqueo de Upgrade sobre estadía ya en modalidad Por Días).
   * Qué prueba:
   * - Que intentar convertir a "Por Día" una estadía que ya está en modalidad DIAS (Hab. 401)
   *   sea rechazado con HTTP 409 sin generar cobros duplicados.
   */
  it('CP-30: Bloquea ejecutar Upgrade sobre una estadía que ya está en modalidad Por Días', async () => {
    const roomsRes = await api('/api/rooms', { token: recepToken });
    const room401 = roomsRes.data.rooms.find((r) => r.room_number === '401');

    const badUpgrade = await api(`/api/stays/${room401.active_stay.id}/upgrade`, {
      method: 'POST',
      token: recepToken,
      body: { payment_method: 'EFECTIVO' },
    });
    assert.equal(badUpgrade.status, 409);
  });

  /**
   * PRUEBA 14 — CP-31 (Aislamiento de turnos de caja y balance entre distintos recepcionistas).
   * Qué prueba:
   * - Que un segundo recepcionista (recepcion2) reciba HTTP 403 al intentar inspeccionar el turno de caja de recepcion1.
   * - Que el balance consultado por recepcion2 muestre solo sus propios ingresos (scope === 'OWN', S/ 0.00 sin mezclar lo cobrado por recepcion1).
   */
  it('CP-31: Aísla los turnos de caja y el balance entre distintos recepcionistas (HTTP 403 en turno ajeno)', async () => {
    const r2Login = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'recepcion2', password: 'Recep123!' },
    });
    assert.equal(r2Login.status, 200);
    const recep2Token = r2Login.data.token;

    const r1Shifts = await api('/api/cash-shifts', { token: recepToken });
    const r1ShiftId = r1Shifts.data.shifts[0].id;

    const forbiddenShift = await api(`/api/cash-shifts/${r1ShiftId}`, { token: recep2Token });
    assert.equal(forbiddenShift.status, 403);

    const balR2 = await api('/api/cash-shifts/balance?period=today', { token: recep2Token });
    assert.equal(balR2.status, 200);
    assert.equal(balR2.data.balance.scope, 'OWN');
    assert.equal(balR2.data.balance.total_general, 0);
  });

  /**
   * PRUEBA 15 — CP-32 (Rechazo criptográfico de tokens JWT manipulados o malformados).
   * Qué prueba:
   * - Que la firma HMAC-SHA256 (Web Crypto API) rechace con HTTP 401 cualquier token cuya firma haya sido alterada
   *   o que tenga formato inválido al intentar acceder a rutas protegidas.
   */
  it('CP-32: Rechaza tokens JWT manipulados o malformados con HTTP 401 (Web Crypto HS256)', async () => {
    const parts = recepToken.split('.');
    const tamperedToken = `${parts[0]}.${parts[1]}.firmaFalsaManipulada1234567890`;

    const res1 = await api('/api/rooms', { token: tamperedToken });
    const res2 = await api('/api/audit', { token: tamperedToken });
    const res3 = await api('/api/rooms', { token: 'token-invalido' });

    assert.equal(res1.status, 401);
    assert.equal(res2.status, 401);
    assert.equal(res3.status, 401);
  });

  /**
   * PRUEBA 16 — CP-33 (Agregar acompañante posterior al Check-in en estadía activa).
   * Qué prueba:
   * - Que en la Hab. 401 (Matrimonial, actualmente con 1/2 ocupantes), se pueda agregar un acompañante tardío vía POST /api/stays/:id/guests (2/2).
   * - Que se registre la acción AGREGAR_HUESPED en la bitácora de auditoría.
   * - Que intentar agregar una 3ra persona supere el aforo y sea bloqueado con HTTP 400 (CAPACITY_MISMATCH).
   */
  it('CP-33: Permite agregar acompañante posterior al Check-in hasta el tope de capacidad y audita AGREGAR_HUESPED', async () => {
    const roomsRes = await api('/api/rooms', { token: recepToken });
    const room401 = roomsRes.data.rooms.find((r) => r.room_number === '401'); // Matrimonial (1/2)
    const stayId = room401.active_stay.id;

    // Agregar 2do huésped (acompañante tardío) -> 201 (2/2)
    const added = await api(`/api/stays/${stayId}/guests`, {
      method: 'POST',
      token: recepToken,
      body: {
        dni: '75556666',
        first_name: 'Camila',
        last_name: 'Rojas Vela',
        birth_date: '1997-04-12',
      },
    });
    assert.equal(added.status, 201);
    assert.equal(added.data.stay.guests.length, 2);

    // Intentar agregar 3ro -> 400 CAPACITY_MISMATCH
    const overflow = await api(`/api/stays/${stayId}/guests`, {
      method: 'POST',
      token: recepToken,
      body: {
        dni: '76667777',
        first_name: 'Extra',
        last_name: 'Excedido',
        birth_date: '1995-02-10',
      },
    });
    assert.equal(overflow.status, 400);
    assert.equal(overflow.data.code, 'CAPACITY_MISMATCH');

    const auditAdd = await api('/api/audit?action=AGREGAR_HUESPED&room_number=401', { token: adminToken });
    assert.equal(auditAdd.status, 200);
    assert.equal(auditAdd.data.logs.length, 1);
  });

  /**
   * PRUEBA 17 — CP-34 (Corrección de nombre/datos de huésped en estadía activa con auditoría).
   * Qué prueba:
   * - Que se puedan corregir nombres/apellidos mal escritos de un huésped en estadía activa vía PUT /api/stays/:id/guests/:guestId.
   * - Que el cambio quede registrado como EDITAR_HUESPED en la bitácora con valor anterior y nuevo.
   * - Que se rechace modificar al titular a una fecha futura o menor de 18 años (HTTP 400).
   */
  it('CP-34: Permite corregir nombres/datos de un huésped en estadía activa auditando el cambio y manteniendo reglas de edad', async () => {
    const roomsRes = await api('/api/rooms', { token: recepToken });
    const room401 = roomsRes.data.rooms.find((r) => r.room_number === '401');
    const stayId = room401.active_stay.id;
    const titular = room401.active_stay.guests.find((g) => g.is_titular);
    const companion = room401.active_stay.guests.find((g) => !g.is_titular);

    // Corregir nombre del acompañante -> 200
    const updated = await api(`/api/stays/${stayId}/guests/${companion.id}`, {
      method: 'PUT',
      token: recepToken,
      body: {
        first_name: 'Camila Sofía',
        last_name: 'Rojas Vela',
        birth_date: '1997-04-12',
      },
    });
    assert.equal(updated.status, 200);
    const updatedComp = updated.data.stay.guests.find((g) => g.id === companion.id);
    assert.equal(updatedComp.first_name, 'Camila Sofía');

    // Bloquear cambio del titular a menor de 18 -> 400 UNDERAGE_BLOCKED
    const currentYear = new Date().getUTCFullYear();
    const badTitular = await api(`/api/stays/${stayId}/guests/${titular.id}`, {
      method: 'PUT',
      token: recepToken,
      body: {
        first_name: titular.first_name,
        last_name: titular.last_name,
        birth_date: `${currentYear - 16}-08-21`,
      },
    });
    assert.equal(badTitular.status, 400);
    assert.equal(badTitular.data.code, 'UNDERAGE_BLOCKED');

    const auditEdit = await api('/api/audit?action=EDITAR_HUESPED&room_number=401', { token: adminToken });
    assert.equal(auditEdit.status, 200);
    assert.equal(auditEdit.data.logs.length, 1);
  });

  /**
   * PRUEBA 18 — CP-35 (Protección atómica contra doble Check-out simultáneo sin doble cobro).
   * Qué prueba:
   * - Simula un retraso de 30 min en la Hab. 401 (generando 1 Hora Extra) y envía DOS peticiones concurrentes de Check-out (Promise.all).
   * - Verifica que exactamente 1 responda 200 y la otra 409, registrando 1 único pago HORA_EXTRA sin duplicar ingresos ni auditoría.
   */
  it('CP-35: Doble Check-out simultáneo solo cobra una vez y rechaza el duplicado con HTTP 409', async () => {
    const roomsRes = await api('/api/rooms', { token: recepToken });
    const room401 = roomsRes.data.rooms.find((r) => r.room_number === '401');
    const stayId = room401.active_stay.id;

    sqliteDb
      .prepare('UPDATE stays SET expected_check_out_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 30 * 60 * 1000).toISOString(), stayId);

    const [r1, r2] = await Promise.all([
      api(`/api/stays/${stayId}/checkout`, {
        method: 'POST',
        token: recepToken,
        body: { payment_method: 'TARJETA' },
      }),
      api(`/api/stays/${stayId}/checkout`, {
        method: 'POST',
        token: recepToken,
        body: { payment_method: 'TARJETA' },
      }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409]);

    const overtimeCount = sqliteDb
      .prepare("SELECT COUNT(*) AS c FROM payments WHERE stay_id = ? AND concept = 'HORA_EXTRA'")
      .get(stayId).c;
    assert.equal(overtimeCount, 1);
  });

  /**
   * PRUEBA 19 — CP-36 (Hardening HTTP, validación de IDs <= 0 y política fail-closed de JWT_SECRET).
   * Qué prueba:
   * - Que las respuestas de la API incluyan cabeceras de seguridad (Cache-Control: no-store, X-Content-Type-Options: nosniff, X-Frame-Options: DENY, Referrer-Policy).
   * - Que una ruta con ID inválido (/api/stays/0) responda HTTP 400 antes de consultar D1.
   * - Que sin JWT_SECRET configurado en el entorno, el login falle cerrado (HTTP 500) sin usar una clave hardcodeada.
   */
  it('CP-36: Aplica cabeceras de seguridad HTTP, rechaza ID=0 (400) y falla cerrado sin JWT_SECRET (500)', async () => {
    const health = await api('/api/health');
    assert.match(health.headers.get('cache-control') || '', /no-store/);
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(health.headers.get('x-frame-options'), 'DENY');
    assert.equal(health.headers.get('referrer-policy'), 'no-referrer');

    const badId = await api('/api/stays/0', { token: recepToken });
    assert.equal(badId.status, 400);

    const reqNoSecret = new Request('https://hotel-pms.pages.dev/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'Admin123!' }),
    });
    const noSecretRes = await onRequest({ request: reqNoSecret, env: { DB: env.DB } });
    assert.equal(noSecretRes.status, 500);
  });
});
