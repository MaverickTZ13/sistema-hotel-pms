export const CATEGORY_CAPACITY = {
  Simple: 1,
  Matrimonial: 2,
  Doble: 2,
  Triple: 3,
};

export const PAYMENT_METHOD_LABELS = {
  EFECTIVO: 'Efectivo',
  YAPE_PLIN: 'Yape / Plin',
  TARJETA: 'Tarjeta',
};

export function formatMoney(amount) {
  return `S/ ${Number(amount || 0).toFixed(2)}`;
}

export function formatDateTimePeru(iso) {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('es-PE', {
    timeZone: 'America/Lima',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(iso));
}

export function formatClockPeru(ms) {
  return new Intl.DateTimeFormat('es-PE', {
    timeZone: 'America/Lima',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).format(new Date(ms));
}

export function formatDurationHHMMSS(totalSeconds) {
  const abs = Math.max(0, Math.floor(Math.abs(totalSeconds)));
  const h = Math.floor(abs / 3600);
  const m = Math.floor((abs % 3600) / 60);
  const s = abs % 60;
  return [h, m, s].map((n) => String(n).padStart(2, '0')).join(':');
}

export function getPeruTodayISO(serverNowMs) {
  const peruMs = serverNowMs - 5 * 60 * 60 * 1000;
  const now = new Date(peruMs);
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function validateBirthDateClient(birthDateStr, serverNowMs) {
  if (!birthDateStr || !/^\d{4}-\d{2}-\d{2}$/.test(birthDateStr)) {
    return { valid: false, isFuture: false, isTooOld: false, age: null };
  }
  const [y, m, d] = birthDateStr.split('-').map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== m - 1 ||
    check.getUTCDate() !== d
  ) {
    return { valid: false, isFuture: false, isTooOld: false, age: null };
  }

  const peruMs = serverNowMs - 5 * 60 * 60 * 1000;
  const now = new Date(peruMs);
  const cy = now.getUTCFullYear();
  const cm = now.getUTCMonth() + 1;
  const cd = now.getUTCDate();

  // Comparación directa de fecha calendario (evita mostrar edades negativas)
  if (y > cy || (y === cy && (m > cm || (m === cm && d > cd)))) {
    return { valid: false, isFuture: true, isTooOld: false, age: null };
  }

  let age = cy - y;
  if (cm < m || (cm === m && cd < d)) age -= 1;

  if (age < 0) {
    return { valid: false, isFuture: true, isTooOld: false, age: null };
  }
  if (y < 1900 || age > 125) {
    return { valid: false, isFuture: false, isTooOld: true, age: null };
  }

  return { valid: true, isFuture: false, isTooOld: false, age };
}

export function calculateAgeClientPreview(birthDateStr, serverNowMs) {
  const res = validateBirthDateClient(birthDateStr, serverNowMs);
  return res.valid ? res.age : null;
}

/**
 * Determina el estado visual completo de una habitación (HU-5.1 + HU-6.1)
 */
export function getRoomVisualState(room, serverNowMs) {
  if (room.status === 'DISPONIBLE') {
    return { key: 'disponible', label: 'Disponible', remainingSec: null };
  }
  if (room.status === 'EN_LIMPIEZA') {
    return { key: 'en-limpieza', label: 'En Limpieza', remainingSec: null };
  }
  if (room.status === 'OCUPADA' && room.active_stay) {
    const expectedMs = new Date(room.active_stay.expected_check_out_at).getTime();
    const remainingSec = Math.floor((expectedMs - serverNowMs) / 1000);
    if (remainingSec <= 0) {
      return { key: 'vencida', label: 'Vencida', remainingSec };
    }
    if (remainingSec <= 15 * 60) {
      return { key: 'por-vencer', label: 'Por Vencer', remainingSec };
    }
    return { key: 'ocupada', label: 'Ocupada', remainingSec };
  }
  return { key: 'ocupada', label: 'Ocupada', remainingSec: null };
}
