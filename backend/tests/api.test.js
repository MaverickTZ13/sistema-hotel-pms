import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/server.js';
import { closeDatabase, getDb } from '../src/db/database.js';

let server;
let baseUrl;
let adminToken;
let recepToken;

async function api(path, { method = 'GET', token = null, body = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, headers: res.headers };
}

before(async () => {
  const app = createApp({ dbPath: ':memory:' });
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeDatabase();
});

describe('Sistema Web de Reserva de Hotel — Validación integral de 19 HUs', () => {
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

  it('HU-1.2: Solo Admin puede consultar bitácora y BD bloquea UPDATE/DELETE antifraude', async () => {
    const forbidden = await api('/api/audit', { token: recepToken });
    assert.equal(forbidden.status, 403);

    const allowed = await api('/api/audit', { token: adminToken });
    assert.equal(allowed.status, 200);
    assert.ok(allowed.data.logs.length >= 2);

    // Verificar inmutabilidad a nivel SQLite
    const db = getDb();
    assert.throws(() => {
      db.prepare('DELETE FROM audit_logs').run();
    }, /No se permite eliminar registros de auditoría/);
    assert.throws(() => {
      db.prepare("UPDATE audit_logs SET details = 'alterado'").run();
    }, /inmutable/);
  });

  it('HU-2.1, HU-2.2, HU-2.3: CRUD habitaciones, tarifario dual obligatorio y capacidad fija inmutable', async () => {
    // Recepcionista no puede crear habitaciones
    const forbidden = await api('/api/rooms', {
      method: 'POST',
      token: recepToken,
      body: { room_number: '401', floor: 4, category: 'Simple', hourly_rate: 20, daily_rate: 80 },
    });
    assert.equal(forbidden.status, 403);

    // Rechaza tarifa <= 0 o faltante
    const badRate = await api('/api/rooms', {
      method: 'POST',
      token: adminToken,
      body: { room_number: '401', floor: 4, category: 'Simple', hourly_rate: 0, daily_rate: 80 },
    });
    assert.equal(badRate.status, 400);

    // Crea habitación intentando manipular max_capacity -> backend impone capacidad fija (Matrimonial = 2)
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

    // Rechaza número duplicado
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

    // Abrir caja
    const opened = await api('/api/cash-shifts/open', {
      method: 'POST',
      token: recepToken,
      body: { opening_notes: 'Turno mañana prueba' },
    });
    assert.equal(opened.status, 201);
    assert.equal(opened.data.shift.status, 'OPEN');
  });

  it('HU-3.1, HU-3.2, HU-3.3, HU-3.4: DNI 8 dígitos, bloqueo menores de 18, candado de capacidad y autocompletado', async () => {
    // Autocompletado cliente frecuente (HU-3.4)
    const lookup = await api('/api/guests/by-dni/72345678', { token: recepToken });
    assert.equal(lookup.status, 200);
    assert.equal(lookup.data.found, true);
    assert.equal(lookup.data.guest.first_name, 'Luis Alberto');

    const roomsRes = await api('/api/rooms', { token: recepToken });
    const roomMatrimonial = roomsRes.data.rooms.find((r) => r.room_number === '201');

    // HU-3.1: DNI inválido (<8 dígitos)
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

    // HU-3.2: Menor de 18 años bloqueado con fecha del servidor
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

    // HU-3.3: 3 DNIs en Matrimonial (máx 2) -> incongruencia habitacional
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

    // HU-3.1: DNI duplicado en el mismo Check-in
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

    // Check-in por 2 horas = S/ 56 vía EFECTIVO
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

    // HU-2.1: No se puede desactivar mientras esté Ocupada
    const deactivateOccupied = await api(`/api/rooms/${room201.id}/active`, {
      method: 'PATCH',
      token: adminToken,
      body: { active: false },
    });
    assert.equal(deactivateOccupied.status, 409);

    // HU-4.4: Upgrade de Por Horas a Por Día (120 - 56 = 64 diferencial vía YAPE_PLIN)
    const upgrade = await api(`/api/stays/${stayId}/upgrade`, {
      method: 'POST',
      token: recepToken,
      body: { payment_method: 'YAPE_PLIN' },
    });
    assert.equal(upgrade.status, 200);
    assert.equal(upgrade.data.differential_paid, 64);
    assert.equal(upgrade.data.stay.modality, 'DIAS');
    assert.equal(upgrade.data.stay.upgraded_from_hours, 1);

    // HU-5.2: Simular vencimiento de 40 minutos (> 15 min de tolerancia -> 1 hora extra = S/ 28)
    const db = getDb();
    const pastIso = new Date(Date.now() - 40 * 60 * 1000).toISOString();
    db.prepare('UPDATE stays SET expected_check_out_at = ? WHERE id = ?').run(pastIso, stayId);

    const preview = await api(`/api/stays/${stayId}`, { token: recepToken });
    assert.equal(preview.data.stay.penalty.extraHours, 1);
    assert.equal(preview.data.stay.penalty.overtimeAmount, 28);

    // HU-5.3: Check-out pagando penalidad con TARJETA -> habitación pasa a EN_LIMPIEZA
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

    // HU-2.4: No permite Check-in en estado EN_LIMPIEZA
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

    // HU-2.4: Confirmación manual En Limpieza -> Disponible
    const ready = await api(`/api/rooms/${room201.id}/mark-available`, {
      method: 'POST',
      token: recepToken,
    });
    assert.equal(ready.status, 200);
    assert.equal(ready.data.room.status, 'DISPONIBLE');

    // HU-1.3: Cierre de Caja cuadra exactamente por medio de pago y queda inmutable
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
      db.prepare('UPDATE cash_shifts SET total_efectivo = 0 WHERE id = ?').run(closeShift.data.shift.id);
    }, /solo lectura/);
  });
});
