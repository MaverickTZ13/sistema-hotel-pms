# Sistema Web de Gestión Hotelera (PMS) — Control Operativo y Antifraude

[![DevOps CI/CD](https://github.com/MaverickTZ13/sistema-hotel-pms/actions/workflows/ci-cd.yml/badge.svg)](https://github.com/MaverickTZ13/sistema-hotel-pms/actions/workflows/ci-cd.yml)

Aplicación web **Full-Stack Serverless** desplegada **100% en Cloudflare Pages** con **React (Vite) + Cloudflare Pages Functions + Cloudflare D1 (SQLite distribuido)** y pipeline **DevOps CI/CD en GitHub Actions**, que implementa el 100% de los **19 Requisitos Funcionales (RF)** y **19 Historias de Usuario (HU)** definidos en la especificación.

---

## Arquitectura y Estructura

```text
sistema-hotel-pms/
├── wrangler.toml                # Configuración de Cloudflare Pages + binding D1 (DB)
├── schema.sql                   # Tablas, índices, 7 triggers antifraude y datos iniciales para D1
├── .dev.vars.example            # Plantilla de secretos locales (JWT_SECRET)
├── package.json                 # Scripts de build, D1, Wrangler Pages y tests
├── functions/
│   └── api/[[path]].js          # Entrypoint catch-all de Cloudflare Pages Functions (/api/*)
├── cloudflare/
│   ├── config.js                # Matriz fija de capacidad, zona horaria Perú y parámetros
│   ├── crypto.js                # PBKDF2-SHA256 y JWT HS256 con Web Crypto API (sin deps Node)
│   ├── http.js                  # Respuestas JSON, CORS y cabecera X-Server-Time
│   ├── router.js                # Enrutador REST de /api/* con manejo centralizado de errores
│   ├── middleware/auth.js       # Autenticación JWT y control de roles (RBAC)
│   ├── services/audit.js        # Bitácora inmutable append-only para D1.batch()
│   ├── services/pricing.js      # Edad >=18 servidor, hora corte, penalidad hora extra
│   └── routes/                  # auth, settings, cashShifts, rooms, guests, stays, audit
├── tests/
│   └── api.test.js              # Suite automatizada E2E contra Pages Functions + schema.sql
└── frontend/
    └── src/
        ├── api/client.js        # Cliente HTTP con sincronización automática de reloj servidor
        ├── hooks/useServerClock.js
        ├── components/          # Navbar, RoomCard, CheckInModal, StayDetailModal, TicketModal, CashShiftModal
        └── pages/               # LoginPage, DashboardPage, RoomsAdminPage, CashShiftsPage, AuditLogPage
```

---

## Cobertura de Requisitos (6 Módulos / 19 RF)

| Módulo | Requisitos | Implementación clave |
| --- | --- | --- |
| **1. Seguridad y Antifraude** | RF-1.1, RF-1.2, RF-1.3 | Login JWT (Web Crypto HS256) + PBKDF2-SHA256 con error genérico, RBAC (`ADMIN` / `RECEPCIONISTA`), 7 triggers en D1 que impiden `UPDATE`/`DELETE` en `audit_logs`, `payments`, `stays` y turnos cerrados, y bloqueo de check-in/cobros sin caja abierta. |
| **2. Catálogo de Habitaciones** | RF-2.1, RF-2.2, RF-2.3, RF-2.4 | CRUD Admin, tarifario dual obligatorio (> 0) con *snapshot* en cada estadía, aforo fijo inmutable (`Simple=1`, `Matrimonial=2`, `Doble=2`, `Triple=3`) y ciclo estricto `Disponible → Ocupada → En Limpieza → Disponible`. |
| **3. Validación de Huéspedes** | RF-3.1, RF-3.2, RF-3.3, RF-3.4 | DNI exacto de 8 dígitos sin duplicados, cálculo de edad `≥ 18` contra fecha del servidor (`America/Lima`), candado dinámico de formularios y autocompletado por DNI de clientes frecuentes. |
| **4. Check-in y Modalidades** | RF-4.1, RF-4.2, RF-4.3, RF-4.4 | Modalidad `Por Horas` (reloj regresivo `HH:MM:SS` en vivo) vs. `Por Días` (hora de corte configurable), y conversión (*Upgrade*) con cálculo automático del diferencial en transacción atómica `D1.batch()`. |
| **5. Check-out y Alertas** | RF-5.1, RF-5.2, RF-5.3 | Alerta Naranja (`≤ 15 min`), Rojo Parpadeante (`vencida` + contador de exceso), penalidad automática de Hora Extra tras margen de tolerancia configurable, boleta/ticket imprimible y paso atómico a `En Limpieza`. |
| **6. Dashboard Operativo** | RF-6.1, RF-6.2 | Grilla interactiva por piso codificada por color, acciones contextuales por estado y filtros rápidos con contadores sin recarga. |

---

## Credenciales Iniciales de Prueba (cargadas por `schema.sql`)

| Rol | Usuario | Contraseña |
| --- | --- | --- |
| **Administrador** | `admin` | `Admin123!` |
| **Recepcionista 1** | `recepcion1` | `Recep123!` |
| **Recepcionista 2** | `recepcion2` | `Recep123!` |

**Clientes frecuentes precargados (autocompletado por DNI):** `72345678`, `45678912`, `70112233`.

---

## Despliegue en Cloudflare Pages + D1

### 1. Crear la base de datos Cloudflare D1
```powershell
npx wrangler login
npx wrangler d1 create sistema-hotel-pms-db
```
Copia el `database_id` (UUID) que devuelve Cloudflare y pégalo en `wrangler.toml` dentro de `[[d1_databases]]`.

### 2. Aplicar el esquema inicial y triggers antifraude en D1 remoto
```powershell
npm run db:init:remote
```
*(Equivale a `npx wrangler d1 execute sistema-hotel-pms-db --remote --file=./schema.sql`.)*

### 3. Configurar el proyecto en Cloudflare Pages (GitHub CI/CD)
En el Dashboard de Cloudflare (**Workers & Pages → Create → Pages → Connect to Git**):
- **Build command:** `npm --prefix frontend install && npm --prefix frontend run build`
- **Build output directory:** `frontend/dist`
- **Settings → Bindings → Add D1 database binding:**
  - Variable name: `DB`
  - D1 database: `sistema-hotel-pms-db`
- **Settings → Variables and Secrets → Add Secret:**
  - `JWT_SECRET`: una clave aleatoria larga y segura (mínimo 32 caracteres)

*(Opcional: también puedes desplegar directo desde CLI con `npm run deploy`.)*

---

## Desarrollo Local con Wrangler + D1

```powershell
# 1) Instalar dependencias del frontend
npm run install:all

# 2) (Opcional) Crear archivo de secretos locales
copy .dev.vars.example .dev.vars

# 3) Inicializar la base de datos D1 local
npm run db:init:local

# 4) Compilar frontend y levantar Cloudflare Pages Functions + D1 local
npm run build
npm run dev:pages
```
Luego abre **http://127.0.0.1:8788**.

Para desarrollo con hot-reload de Vite, ejecuta `npm run dev:pages` en una terminal y `npm run dev:frontend` en otra (Vite redirige `/api` automáticamente a `http://127.0.0.1:8788`).

### Ejecutar pruebas automatizadas (19 HUs + 7 triggers D1)
```powershell
npm test
```

---

## DevOps — Pipeline CI/CD (GitHub Actions)

El flujo [`.github/workflows/ci-cd.yml`](.github/workflows/ci-cd.yml) automatiza dos etapas en cada `push` o Pull Request hacia `main` (y también permite ejecución manual con *Run workflow*):

1. **Stage CI (`ci`):**
   - Instala dependencias limpias (`npm --prefix frontend ci`).
   - Ejecuta `npm test` (validando los 19 requisitos y los 7 triggers antifraude de `schema.sql`).
   - Audita que `cloudflare/` y `functions/` no usen APIs exclusivas de Node.js.
   - Compila `frontend/dist` (`npm run build`) y verifica `index.html` y `qa-report.html`.
2. **Stage CD (`cd`, depende de `ci`):**
   - Solo corre si **CI pasa al 100%** (Quality Gate).
   - Si existe el secreto `CLOUDFLARE_API_TOKEN` en **GitHub → Settings → Secrets and variables → Actions**, despliega automáticamente `frontend/dist` y `functions/` a **Cloudflare Pages** (`https://sistema-hotel-pms.pages.dev`).
