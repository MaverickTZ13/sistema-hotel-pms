import React from 'react';
import {
  Building2,
  Clock,
  LayoutGrid,
  BedDouble,
  Wallet,
  ShieldCheck,
  LogOut,
  Lock,
  Unlock,
} from 'lucide-react';
import { formatClockPeru } from '../utils/formatters.js';

export default function Navbar({
  user,
  activeShift,
  activeTab,
  onSelectTab,
  onOpenShiftModal,
  onLogout,
  serverNowMs,
  hotelName,
}) {
  return (
    <header className="navbar no-print">
      <div className="brand">
        <div className="brand-badge">
          <Building2 size={18} />
        </div>
        <div>
          <div>{hotelName || 'Hotel PMS'}</div>
          <div style={{ fontSize: '0.68rem', color: '#94a3b8', fontWeight: 500 }}>
            Control Operativo & Antifraude
          </div>
        </div>
      </div>

      <nav className="nav-links">
        <button
          className={`nav-btn ${activeTab === 'dashboard' ? 'active' : ''}`}
          onClick={() => onSelectTab('dashboard')}
        >
          <LayoutGrid size={16} /> Dashboard
        </button>

        <button
          className={`nav-btn ${activeTab === 'cash' ? 'active' : ''}`}
          onClick={() => onSelectTab('cash')}
        >
          <Wallet size={16} /> Caja y Turnos
        </button>

        {user.role === 'ADMIN' && (
          <>
            <button
              className={`nav-btn ${activeTab === 'rooms' ? 'active' : ''}`}
              onClick={() => onSelectTab('rooms')}
            >
              <BedDouble size={16} /> Catálogo y Tarifas
            </button>
            <button
              className={`nav-btn ${activeTab === 'audit' ? 'active' : ''}`}
              onClick={() => onSelectTab('audit')}
            >
              <ShieldCheck size={16} /> Bitácora Auditoría
            </button>
          </>
        )}
      </nav>

      <div className="nav-right">
        <div className="server-clock-pill" title="Hora sincronizada con el servidor (Perú)">
          <Clock size={14} />
          <span>{formatClockPeru(serverNowMs)}</span>
        </div>

        <button
          type="button"
          className={`shift-pill ${activeShift ? 'open' : 'closed'}`}
          onClick={onOpenShiftModal}
          title="Gestionar apertura o cierre de caja"
        >
          {activeShift ? <Unlock size={13} /> : <Lock size={13} />}
          <span>{activeShift ? `Caja #${activeShift.id} Abierta` : 'Caja Cerrada'}</span>
        </button>

        <div className="user-pill">
          <strong>{user.full_name}</strong>
          <span>{user.role === 'ADMIN' ? 'Administrador' : 'Recepcionista'}</span>
        </div>

        <button
          type="button"
          className="nav-btn"
          onClick={onLogout}
          title="Cerrar sesión"
          style={{ color: '#fca5a5' }}
        >
          <LogOut size={16} />
        </button>
      </div>
    </header>
  );
}
