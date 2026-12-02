import React, { useCallback, useEffect, useState } from 'react';
import { ShieldAlert, ArrowLeft } from 'lucide-react';
import { apiFetch, getStoredToken, setOnUnauthorized, setStoredToken } from './api/client.js';
import { useServerClock } from './hooks/useServerClock.js';
import Navbar from './components/Navbar.jsx';
import CashShiftModal from './components/CashShiftModal.jsx';
import LoginPage from './pages/LoginPage.jsx';
import DashboardPage from './pages/DashboardPage.jsx';
import RoomsAdminPage from './pages/RoomsAdminPage.jsx';
import CashShiftsPage from './pages/CashShiftsPage.jsx';
import AuditLogPage from './pages/AuditLogPage.jsx';

const TAB_TO_PATH = {
  dashboard: '/dashboard',
  cash: '/caja',
  rooms: '/habitaciones',
  audit: '/auditoria',
};

function resolveTabFromPath(pathname) {
  const clean = (pathname || '/').replace(/\/+$/, '') || '/';
  if (clean === '/' || clean === '/login' || clean === '/dashboard') return 'dashboard';
  if (clean === '/caja') return 'cash';
  if (clean === '/habitaciones' || clean === '/tarifas') return 'rooms';
  if (clean === '/auditoria') return 'audit';
  return 'dashboard';
}

export default function App() {
  const [user, setUser] = useState(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [activeTab, setActiveTab] = useState(() => resolveTabFromPath(window.location.pathname));
  const [rooms, setRooms] = useState([]);
  const [hotelName, setHotelName] = useState('Hotel Pacífico Real');
  const [activeShift, setActiveShift] = useState(null);
  const [showShiftModal, setShowShiftModal] = useState(false);
  const [toast, setToast] = useState(null);

  const serverNowMs = useServerClock();

  const navigateTab = useCallback((tab) => {
    setActiveTab(tab);
    const targetPath = TAB_TO_PATH[tab] || '/dashboard';
    if (window.location.pathname !== targetPath) {
      window.history.pushState(null, '', targetPath);
    }
  }, []);

  const notify = useCallback((message, type = 'info') => {
    setToast({ message, type });
    setTimeout(() => {
      setToast((prev) => (prev?.message === message ? null : prev));
    }, 4000);
  }, []);

  const loadOperationalData = useCallback(async () => {
    try {
      const [roomsRes, shiftRes] = await Promise.all([
        apiFetch('/api/rooms'),
        apiFetch('/api/cash-shifts/current'),
      ]);
      setRooms(roomsRes.rooms || []);
      if (roomsRes.settings?.hotel_name) {
        setHotelName(roomsRes.settings.hotel_name);
      }
      setActiveShift(shiftRes.shift || null);
    } catch (err) {
      if (err.status === 401) {
        setStoredToken(null);
        setUser(null);
        window.history.replaceState(null, '', '/login');
      }
    }
  }, []);

  // Manejo global de expiración de sesión (HTTP 401 desde cualquier pantalla o modal)
  useEffect(() => {
    setOnUnauthorized(() => {
      setUser(null);
      setActiveShift(null);
      setRooms([]);
      setShowShiftModal(false);
      setActiveTab('dashboard');
      window.history.replaceState(null, '', '/login');
      notify('Tu sesión expiró. Por favor vuelve a iniciar sesión.', 'error');
    });
    return () => setOnUnauthorized(null);
  }, [notify]);

  // Sincronizar navegación del botón Atrás/Adelante del navegador
  useEffect(() => {
    const onPopState = () => {
      setActiveTab(resolveTabFromPath(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // HU-1.1 / CP-01: Verificar sesión activa antes de habilitar cualquier ruta interna y redirigir a /login
  useEffect(() => {
    const token = getStoredToken();
    if (!token) {
      if (window.location.pathname !== '/login') {
        window.history.replaceState(null, '', '/login');
      }
      setCheckingSession(false);
      return;
    }

    apiFetch('/api/auth/me')
      .then((res) => {
        setUser(res.user);
        setActiveShift(res.active_shift || null);
        if (window.location.pathname === '/' || window.location.pathname === '/login') {
          window.history.replaceState(null, '', '/dashboard');
          setActiveTab('dashboard');
        }
      })
      .catch(() => {
        setStoredToken(null);
        setUser(null);
        window.history.replaceState(null, '', '/login');
      })
      .finally(() => {
        setCheckingSession(false);
      });
  }, []);

  // Cargar datos operativos al iniciar sesión y refrescar periódicamente cada 20s
  useEffect(() => {
    if (!user) return;
    loadOperationalData();
    const id = setInterval(loadOperationalData, 20000);
    return () => clearInterval(id);
  }, [user, loadOperationalData]);

  function handleLogout() {
    setStoredToken(null);
    setUser(null);
    setActiveShift(null);
    setRooms([]);
    setActiveTab('dashboard');
    window.history.replaceState(null, '', '/login');
  }

  if (checkingSession) {
    return (
      <div className="login-page">
        <div style={{ color: '#fff', fontWeight: 600 }}>Verificando sesión...</div>
      </div>
    );
  }

  if (!user) {
    return (
      <LoginPage
        onLoginSuccess={(loggedUser) => {
          setUser(loggedUser);
          navigateTab('dashboard');
        }}
      />
    );
  }

  const isAdminOnlyTab = activeTab === 'rooms' || activeTab === 'audit';
  const accessDenied = isAdminOnlyTab && user.role !== 'ADMIN';

  return (
    <div className="app-shell">
      <Navbar
        user={user}
        activeShift={activeShift}
        activeTab={activeTab}
        onSelectTab={navigateTab}
        onOpenShiftModal={() => setShowShiftModal(true)}
        onLogout={handleLogout}
        serverNowMs={serverNowMs}
        hotelName={hotelName}
      />

      <main className="main-container">
        {accessDenied ? (
          <div className="card" style={{ maxWidth: '520px', margin: '3rem auto', textAlign: 'center', padding: '2.25rem' }}>
            <ShieldAlert size={42} color="#dc2626" style={{ marginBottom: '0.75rem' }} />
            <h1 style={{ fontSize: '1.35rem', fontWeight: 800, color: '#991b1b', marginBottom: '0.5rem' }}>
              Acceso denegado
            </h1>
            <p style={{ fontSize: '0.9rem', color: '#475569', marginBottom: '1.25rem' }}>
              No tiene permisos de Administrador para acceder a esta sección del sistema.
            </p>
            <button type="button" className="btn btn-primary" onClick={() => navigateTab('dashboard')}>
              <ArrowLeft size={15} /> Volver al Dashboard
            </button>
          </div>
        ) : (
          <>
            {activeTab === 'dashboard' && (
              <DashboardPage
                rooms={rooms}
                activeShift={activeShift}
                serverNowMs={serverNowMs}
                onRefresh={loadOperationalData}
                onOpenShiftModal={() => setShowShiftModal(true)}
                notify={notify}
              />
            )}

            {activeTab === 'cash' && (
              <CashShiftsPage
                activeShift={activeShift}
                onOpenShiftModal={() => setShowShiftModal(true)}
                notify={notify}
              />
            )}

            {activeTab === 'rooms' && user.role === 'ADMIN' && (
              <RoomsAdminPage onChanged={loadOperationalData} notify={notify} />
            )}

            {activeTab === 'audit' && user.role === 'ADMIN' && <AuditLogPage notify={notify} />}
          </>
        )}
      </main>

      {showShiftModal && (
        <CashShiftModal
          activeShift={activeShift}
          onClose={() => setShowShiftModal(false)}
          onShiftChanged={(nextShift, msg) => {
            setActiveShift(nextShift);
            if (msg) notify(msg, 'success');
            loadOperationalData();
          }}
        />
      )}

      {toast && <div className={`toast ${toast.type}`}>{toast.message}</div>}
    </div>
  );
}
