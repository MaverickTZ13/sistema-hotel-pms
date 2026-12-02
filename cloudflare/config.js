import { HttpError } from './http.js';

export const DEFAULTS = Object.freeze({
  JWT_EXPIRES_IN: '12h',
  TIMEZONE: 'America/Lima',
  TIMEZONE_OFFSET_MINUTES: -300, // UTC-5 (Perú, sin horario de verano)
  DEFAULT_CUTOFF_TIME: '12:00',
  DEFAULT_TOLERANCE_MINUTES: 15,
});

/**
 * Política Fail-Closed para JWT_SECRET:
 * nunca firma ni verifica tokens con un secreto por defecto embebido en código fuente.
 */
export function getRuntimeConfig(env = {}) {
  const secret = String(env?.JWT_SECRET || '').trim();
  if (secret.length < 16) {
    throw new HttpError(
      500,
      'Configuración de seguridad incompleta: falta JWT_SECRET (mínimo 16 caracteres) en el entorno.'
    );
  }

  return {
    JWT_SECRET: secret,
    JWT_EXPIRES_IN: env.JWT_EXPIRES_IN || DEFAULTS.JWT_EXPIRES_IN,
    TIMEZONE: env.TIMEZONE || DEFAULTS.TIMEZONE,
    TIMEZONE_OFFSET_MINUTES: DEFAULTS.TIMEZONE_OFFSET_MINUTES,
    DEFAULT_CUTOFF_TIME: DEFAULTS.DEFAULT_CUTOFF_TIME,
    DEFAULT_TOLERANCE_MINUTES: DEFAULTS.DEFAULT_TOLERANCE_MINUTES,
  };
}

// RF-2.3 / HU-2.3: Matriz de Capacidad Estricta (inmutable)
export const CATEGORY_CAPACITY = Object.freeze({
  Simple: 1,
  Matrimonial: 2,
  Doble: 2,
  Triple: 3,
});

export const VALID_CATEGORIES = Object.freeze(Object.keys(CATEGORY_CAPACITY));

export const ROOM_STATUSES = Object.freeze({
  DISPONIBLE: 'DISPONIBLE',
  OCUPADA: 'OCUPADA',
  EN_LIMPIEZA: 'EN_LIMPIEZA',
});

export const PAYMENT_METHODS = Object.freeze(['EFECTIVO', 'YAPE_PLIN', 'TARJETA']);
export const STAY_MODALITIES = Object.freeze(['HORAS', 'DIAS']);
