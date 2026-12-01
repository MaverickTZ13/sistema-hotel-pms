import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { CONFIG } from './config.js';
import { initDatabase } from './db/database.js';
import authRoutes from './routes/auth.js';
import settingsRoutes from './routes/settings.js';
import cashShiftsRoutes from './routes/cashShifts.js';
import roomsRoutes from './routes/rooms.js';
import guestsRoutes from './routes/guests.js';
import staysRoutes from './routes/stays.js';
import auditRoutes from './routes/audit.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createApp({ dbPath = CONFIG.DB_PATH } = {}) {
  initDatabase(dbPath);

  const app = express();
  app.use(cors({ exposedHeaders: ['X-Server-Time'] }));
  app.use(express.json({ limit: '1mb' }));

  // Inyectar marca de tiempo del servidor en cada respuesta para sincronizar relojes del frontend
  app.use((_req, res, next) => {
    res.setHeader('X-Server-Time', new Date().toISOString());
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', server_time: new Date().toISOString() });
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/settings', settingsRoutes);
  app.use('/api/cash-shifts', cashShiftsRoutes);
  app.use('/api/rooms', roomsRoutes);
  app.use('/api/guests', guestsRoutes);
  app.use('/api/stays', staysRoutes);
  app.use('/api/audit', auditRoutes);

  // Servir build de producción del frontend si existe
  const frontendDist = path.join(__dirname, '..', '..', 'frontend', 'dist');
  if (fs.existsSync(frontendDist)) {
    app.use(express.static(frontendDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      res.sendFile(path.join(frontendDist, 'index.html'));
    });
  }

  // Manejador de errores centralizado
  app.use((err, _req, res, _next) => {
    const status = err.statusCode || 500;
    const message = status < 500 ? err.message : 'Error interno del servidor.';
    if (status >= 500) {
      console.error('[HotelPMS Error]', err);
    }
    res.status(status).json({ error: message });
  });

  return app;
}

// Ejecutar servidor si es el punto de entrada directo
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  const app = createApp();
  app.listen(CONFIG.PORT, () => {
    console.log(`✅ Hotel PMS Backend activo en http://localhost:${CONFIG.PORT}`);
  });
}
