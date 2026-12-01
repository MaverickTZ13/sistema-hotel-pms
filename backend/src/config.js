import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const CONFIG = {
  PORT: Number(process.env.PORT || 4000),
  JWT_SECRET: process.env.JWT_SECRET || 'hotel-pms-antifraude-secret-key-2026',
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || '12h',
  DB_PATH: process.env.DB_PATH || path.join(__dirname, '..', 'data', 'hotel_pms.sqlite'),
  TIMEZONE: 'America/Lima',
  TIMEZONE_OFFSET_MINUTES: -300, // UTC-5 (Perú, sin horario de verano)
  DEFAULT_CUTOFF_TIME: '12:00',
  DEFAULT_TOLERANCE_MINUTES: 15,
};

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
