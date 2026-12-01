# Sistema Web de Gestión Hotelera (PMS) — Control Operativo y Antifraude

Aplicación web **Full-Stack** desarrollada con **React (Vite) + Node.js (Express) + SQLite (`node:sqlite`)** que implementa el 100% de los **19 Requisitos Funcionales (RF)** y **19 Historias de Usuario (HU)** definidos en la especificación.

---

## Arquitectura y Estructura

```text
sistema-hotel-pms/
├── iniciar.bat                  # Arranque rápido en Windows (doble clic)
├── package.json                 # Scripts raíz del monorepo
├── backend/
│   ├── data/hotel_pms.sqlite    # Base de datos SQLite persistente (generada automáticamente)
│   ├── src/
│   │   ├── config.js            # Matriz fija de capacidad, zona horaria Perú y parámetros
│   │   ├── server.js            # Servidor Express + sincronización de reloj + estáticos
│   │   ├── db/database.js       # Esquema SQLite, triggers antifraude inmutables y datos semilla
│   │   ├── middleware/auth.js   # Autenticación JWT y control de roles (RBAC)
│   │   ├── services/audit.js    # Registro inmutable en bitácora (append-only)
│   │   ├── services/pricing.js  # Edad >=18 servidor, hora corte, penalidad hora extra
│   │   └── routes/              # auth, settings, cashShifts, rooms, guests, stays, audit
│   └── tests/api.test.js        # Suite automatizada E2E de los 19 requisitos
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
| **1. Seguridad y Antifraude** | RF-1.1, RF-1.2, RF-1.3 | Login JWT con error genérico, RBAC (`ADMIN` / `RECEPCIONISTA`), triggers SQLite que impiden `UPDATE`/`DELETE` en `audit_logs`, `payments` y turnos cerrados, y bloqueo de check-in/cobros sin caja abierta. |
| **2. Catálogo de Habitaciones** | RF-2.1, RF-2.2, RF-2.3, RF-2.4 | CRUD Admin, tarifario dual obligatorio (> 0) con *snapshot* en cada estadía, aforo fijo inmutable (`Simple=1`, `Matrimonial=2`, `Doble=2`, `Triple=3`) y ciclo estricto `Disponible → Ocupada → En Limpieza → Disponible`. |
| **3. Validación de Huéspedes** | RF-3.1, RF-3.2, RF-3.3, RF-3.4 | DNI exacto de 8 dígitos sin duplicados, cálculo de edad `≥ 18` contra fecha del servidor (`America/Lima`), candado dinámico de formularios y autocompletado por DNI de clientes frecuentes. |
| **4. Check-in y Modalidades** | RF-4.1, RF-4.2, RF-4.3, RF-4.4 | Modalidad `Por Horas` (reloj regresivo `HH:MM:SS` en vivo) vs. `Por Días` (hora de corte configurable), y conversión (*Upgrade*) con cálculo automático del diferencial. |
| **5. Check-out y Alertas** | RF-5.1, RF-5.2, RF-5.3 | Alerta Naranja (`≤ 15 min`), Rojo Parpadeante (`vencida` + contador de exceso), penalidad automática de Hora Extra tras margen de tolerancia configurable, boleta/ticket imprimible y paso atómico a `En Limpieza`. |
| **6. Dashboard Operativo** | RF-6.1, RF-6.2 | Grilla interactiva por piso codificada por color, acciones contextuales por estado y filtros rápidos con contadores sin recarga. |

---

## Credenciales Iniciales de Prueba

| Rol | Usuario | Contraseña |
| --- | --- | --- |
| **Administrador** | `admin` | `Admin123!` |
| **Recepcionista 1** | `recepcion1` | `Recep123!` |
| **Recepcionista 2** | `recepcion2` | `Recep123!` |

**Clientes frecuentes precargados (para probar autocompletado por DNI):** `72345678`, `45678912`, `70112233`.

---

## Cómo Ejecutar

### Opción 1: Modo producción integrado (1 solo comando)
```powershell
npm.cmd run build
npm.cmd start
```
Luego abre: **http://localhost:4000**

*(También puedes hacer doble clic en `iniciar.bat`.)*

### Opción 2: Modo desarrollo (Frontend + Backend separados)
```powershell
# Terminal 1
npm.cmd run dev:backend

# Terminal 2
npm.cmd run dev:frontend
```
Abre **http://localhost:5173** (con proxy automático hacia `/api` en el puerto `4000`).

### Ejecutar pruebas automatizadas
```powershell
npm.cmd test
```
