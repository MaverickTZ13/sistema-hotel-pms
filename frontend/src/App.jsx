import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch, getStoredToken, setStoredToken } from './api/client.js';
import { useServerClock } from './hooks/useServerClock.js';
import Navbar from './components/Navbar.jsx';
import CashShiftModal from './components/CashShiftModal.jsx';
import LoginPage from './pages/LoginPage.jsx';
import DashboardPage from './pages/DashboardPage.jsx';
import RoomsAdminPage from './pages/RoomsAdminPage.jsx';
import CashShiftsPage from './pages/CashShiftsPage.jsx';
import AuditLogPage from './pages/AuditLogPage.jsx';

export default function App() {
  const [user, setUser] = useState(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [activeTab, setActiveTab] = useState('dashboard');
  const [rooms, setRooms] = useState([]);
  const [hotelName, setHotelName] = useState('Hotel Pacífico Real');
  const [activeShift, setActiveShift] = useState(null);
  const [showShiftModal, setShowShiftModal] = useState(false);
  const [toast, setToast] = useState(null);

  const serverNowMs = useServerClock();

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
      }
    }
  }, []);

  // HU-1.1: Verificar sesión activa antes de habilitar cualquier ruta interna
  useEffect(() => {
    const token = getStoredToken();
    if (!token) {
      setCheckingSession(false);
      return;
    }

    apiFetch('/api/auth/me')
      .then((res) => {
        setUser(res.user);
        setActiveShift(res.active_shift || null);
      })
      .catch(() => {
        setStoredToken(null);
        setUser(null);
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
          setActiveTab('dashboard');
        }}
      />
    );
  }

  return (
    <div className="app-shell">
      <Navbar
        user={user}
        activeShift={activeShift}
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onOpenShiftModal={() => setShowShiftModal(true)}
        onLogout={handleLogout}
        serverNowMs={serverNowMs}
        hotelName={hotelName}
      />

      <main className="main-container">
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
