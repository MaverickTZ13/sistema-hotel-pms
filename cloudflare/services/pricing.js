import { DEFAULTS } from '../config.js';

/**
 * Obtiene los valores actuales de configuración del hotel desde Cloudflare D1.
 */
export async function getHotelSettings(db) {
  const { results } = await db.prepare('SELECT key, value FROM settings').all();
  const map = Object.fromEntries((results || []).map((r) => [r.key, r.value]));
  return {
    hotel_name: map.hotel_name || 'Hotel Pacífico Real',
    cutoff_time: map.cutoff_time || DEFAULTS.DEFAULT_CUTOFF_TIME,
    tolerance_minutes: Number(map.tolerance_minutes ?? DEFAULTS.DEFAULT_TOLERANCE_MINUTES),
  };
}

/**
 * Convierte un Date UTC a componentes calendario en zona horaria Perú (UTC-5).
 */
export function getPeruDateParts(date = new Date()) {
  const peruMs = date.getTime() + DEFAULTS.TIMEZONE_OFFSET_MINUTES * 60 * 1000;
  const d = new Date(peruMs);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1, // 1..12
    day: d.getUTCDate(),
    hours: d.getUTCHours(),
    minutes: d.getUTCMinutes(),
    seconds: d.getUTCSeconds(),
  };
}

/**
 * RF-3.2 / HU-3.2: Calcula la edad exacta en años contra la fecha actual del servidor (Perú UTC-5).
 */
export function calculateAgeServerSide(birthDateStr, now = new Date()) {
  if (typeof birthDateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(birthDateStr)) {
    return null;
  }
  const [y, m, d] = birthDateStr.split('-').map(Number);
  const checkDate = new Date(Date.UTC(y, m - 1, d));
  if (
    checkDate.getUTCFullYear() !== y ||
    checkDate.getUTCMonth() !== m - 1 ||
    checkDate.getUTCDate() !== d
  ) {
    return null;
  }

  const today = getPeruDateParts(now);
  let age = today.year - y;
  if (today.month < m || (today.month === m && today.day < d)) {
    age -= 1;
  }
  return age;
}

/**
 * RF-4.2 / RF-4.3: Calcula la fecha y hora exacta de check-out esperada.
 * - HORAS: checkInAt + quantity horas exactas.
 * - DIAS: (fecha Perú de checkIn + quantity días) a la hora de corte configurada (ej. 12:00 PM Perú).
 */
export function calculateExpectedCheckOut({
  modality,
  quantity,
  checkInDate = new Date(),
  cutoffTime = '12:00',
}) {
  if (modality === 'HORAS') {
    return new Date(checkInDate.getTime() + quantity * 60 * 60 * 1000);
  }

  const [cutHourStr, cutMinStr] = cutoffTime.split(':');
  const cutHour = Number(cutHourStr ?? 12);
  const cutMin = Number(cutMinStr ?? 0);

  const peruParts = getPeruDateParts(checkInDate);
  // Construimos la fecha local Perú + quantity días a la hora de corte, y convertimos a UTC sumando 5 horas
  const targetUtcMs =
    Date.UTC(peruParts.year, peruParts.month - 1, peruParts.day + quantity, cutHour, cutMin, 0, 0) -
    DEFAULTS.TIMEZONE_OFFSET_MINUTES * 60 * 1000;

  return new Date(targetUtcMs);
}

/**
 * RF-5.2 / HU-5.2: Calcula penalidad automática por tiempo extra.
 * - Dentro del margen de tolerancia configurable: recargo S/ 0.00.
 * - Superando la tolerancia: cobra 1 tarifa por hora por cada hora o fracción adicional excedida.
 */
export function calculateOvertimePenalty({
  expectedCheckOutAt,
  hourlyRate,
  toleranceMinutes,
  now = new Date(),
}) {
  const expectedMs = new Date(expectedCheckOutAt).getTime();
  const diffMs = now.getTime() - expectedMs;

  if (diffMs <= 0) {
    return {
      isOverdue: false,
      overtimeMinutes: 0,
      billableMinutes: 0,
      extraHours: 0,
      overtimeAmount: 0,
    };
  }

  const overtimeMinutes = Math.floor(diffMs / 60000);
  const toleranceMs = toleranceMinutes * 60 * 1000;

  if (diffMs <= toleranceMs) {
    return {
      isOverdue: true,
      overtimeMinutes,
      billableMinutes: 0,
      extraHours: 0,
      overtimeAmount: 0,
    };
  }

  const excessMs = diffMs - toleranceMs;
  const extraHours = Math.ceil(excessMs / (60 * 60 * 1000));
  const overtimeAmount = roundMoney(extraHours * Number(hourlyRate));

  return {
    isOverdue: true,
    overtimeMinutes,
    billableMinutes: Math.ceil(excessMs / 60000),
    extraHours,
    overtimeAmount,
  };
}

export function roundMoney(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}
