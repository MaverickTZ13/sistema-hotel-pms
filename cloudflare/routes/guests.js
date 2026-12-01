import { HttpError, jsonResponse } from '../http.js';
import { authenticate } from '../middleware/auth.js';
import { calculateAgeServerSide } from '../services/pricing.js';

// GET /api/guests/by-dni/:dni — RF-3.4 / HU-3.4
export async function handleGuestByDni(request, env, rawDni) {
  await authenticate(request, env);

  const dni = String(rawDni || '').trim();
  if (!/^\d{8}$/.test(dni)) {
    throw new HttpError(400, 'El DNI debe contener exactamente 8 dígitos numéricos.');
  }

  const guest = await env.DB.prepare(
    'SELECT id, dni, first_name, last_name, birth_date FROM guests WHERE dni = ?'
  )
    .bind(dni)
    .first();

  if (!guest) {
    return jsonResponse({ found: false, guest: null });
  }

  const serverAge = calculateAgeServerSide(guest.birth_date);
  return jsonResponse({
    found: true,
    guest: {
      ...guest,
      server_age: serverAge,
      is_adult: serverAge !== null && serverAge >= 18,
    },
    server_time: new Date().toISOString(),
  });
}
