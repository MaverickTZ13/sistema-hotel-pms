import { Router } from 'express';
import { getDb } from '../db/database.js';
import { authenticate } from '../middleware/auth.js';
import { calculateAgeServerSide } from '../services/pricing.js';

const router = Router();

// RF-3.4 / HU-3.4: Autocompletado de clientes frecuentes por DNI (exacto 8 dígitos)
router.get('/by-dni/:dni', authenticate, (req, res) => {
  const dni = String(req.params.dni || '').trim();
  if (!/^\d{8}$/.test(dni)) {
    return res.status(400).json({ error: 'El DNI debe contener exactamente 8 dígitos numéricos.' });
  }

  const db = getDb();
  const guest = db
    .prepare('SELECT id, dni, first_name, last_name, birth_date FROM guests WHERE dni = ?')
    .get(dni);

  if (!guest) {
    return res.json({ found: false, guest: null });
  }

  const serverAge = calculateAgeServerSide(guest.birth_date);
  return res.json({
    found: true,
    guest: {
      ...guest,
      server_age: serverAge,
      is_adult: serverAge !== null && serverAge >= 18,
    },
    server_time: new Date().toISOString(),
  });
});

export default router;
