import React, { useMemo, useState } from 'react';
import { RefreshCw, AlertTriangle, Sparkles, Unlock } from 'lucide-react';
import RoomCard from '../components/RoomCard.jsx';
import CheckInModal from '../components/CheckInModal.jsx';
import StayDetailModal from '../components/StayDetailModal.jsx';
import TicketModal from '../components/TicketModal.jsx';
import { apiFetch } from '../api/client.js';
import { getRoomVisualState } from '../utils/formatters.js';

export default function DashboardPage({
  rooms,
  activeShift,
  serverNowMs,
  onRefresh,
  onOpenShiftModal,
  notify,
}) {
  const [filter, setFilter] = useState('ALL');
  const [selectedForCheckIn, setSelectedForCheckIn] = useState(null);
  const [selectedForStay, setSelectedForStay] = useState(null);
  const [selectedForCleaning, setSelectedForCleaning] = useState(null);
  const [ticketData, setTicketData] = useState(null);
  const [cleaningBusy, setCleaningBusy] = useState(false);

  // HU-6.2: Contadores actualizados en tiempo real
  const counts = useMemo(() => {
    let disponibles = 0;
    let ocupadas = 0;
    let limpieza = 0;
    let alertas = 0;
    for (const r of rooms) {
      if (r.status === 'DISPONIBLE') disponibles += 1;
      else if (r.status === 'EN_LIMPIEZA') limpieza += 1;
      else if (r.status === 'OCUPADA') {
        ocupadas += 1;
        const vis = getRoomVisualState(r, serverNowMs);
        if (vis.key === 'por-vencer' || vis.key === 'vencida') alertas += 1;
      }
    }
    return { total: rooms.length, disponibles, ocupadas, limpieza, alertas };
  }, [rooms, serverNowMs]);

  const filteredRooms = useMemo(() => {
    if (filter === 'ALL') return rooms;
    return rooms.filter((r) => r.status === filter);
  }, [rooms, filter]);

  const roomsByFloor = useMemo(() => {
    const groups = new Map();
    for (const r of filteredRooms) {
      if (!groups.has(r.floor)) groups.set(r.floor, []);
      groups.get(r.floor).push(r);
    }
    return Array.from(groups.entries()).sort((a, b) => a[0] - b[0]);
  }, [filteredRooms]);

  function handleRoomClick(room) {
    if (room.status === 'DISPONIBLE') {
      setSelectedForCheckIn(room);
    } else if (room.status === 'OCUPADA') {
      setSelectedForStay(room);
    } else if (room.status === 'EN_LIMPIEZA') {
      setSelectedForCleaning(room);
    }
  }

  async function confirmRoomCleaned() {
    if (!selectedForCleaning) return;
    setCleaningBusy(true);
    try {
      await apiFetch(`/api/rooms/${selectedForCleaning.id}/mark-available`, { method: 'POST' });
      notify(`Habitación ${selectedForCleaning.room_number} marcada como Disponible.`, 'success');
      setSelectedForCleaning(null);
      onRefresh();
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setCleaningBusy(false);
    }
  }

  return (
    <div>
      {!activeShift && (
        <div className="banner banner-danger">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
            <AlertTriangle size={20} />
            <div>
              <strong>Turno de caja no iniciado.</strong> Por control antifraude (RF-1.3), debe
              realizar la Apertura de Caja para poder registrar Check-in, Upgrades o Check-out.
            </div>
          </div>
          <button type="button" className="btn btn-danger btn-sm" onClick={onOpenShiftModal}>
            <Unlock size={14} /> Abrir Caja Ahora
          </button>
        </div>
      )}

      {counts.alertas > 0 && (
        <div className="banner" style={{ background: '#fff7ed', border: '1px solid #fb923c', color: '#9a3412' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            <AlertTriangle size={20} />
            <span>
              <strong>Atención recepción:</strong> Hay {counts.alertas} habitación(es) por vencer o
              con tiempo vencido.
            </span>
          </div>
        </div>
      )}

      <div className="dashboard-header">
        <div>
          <h1 style={{ fontSize: '1.35rem', fontWeight: 800 }}>Mapa Interactivo de Habitaciones</h1>
          <p style={{ fontSize: '0.84rem', color: '#64748b' }}>
            Verde: Disponible · Azul: Ocupada · Violeta: En Limpieza · Naranja: ≤15 min · Rojo parpadeante: Vencida
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          <div className="filter-bar">
            <button
              type="button"
              className={`filter-btn ${filter === 'ALL' ? 'active' : ''}`}
              onClick={() => setFilter('ALL')}
            >
              Todas <span className="count-badge">{counts.total}</span>
            </button>
            <button
              type="button"
              className={`filter-btn ${filter === 'DISPONIBLE' ? 'active' : ''}`}
              onClick={() => setFilter('DISPONIBLE')}
            >
              Disponibles <span className="count-badge">{counts.disponibles}</span>
            </button>
            <button
              type="button"
              className={`filter-btn ${filter === 'OCUPADA' ? 'active' : ''}`}
              onClick={() => setFilter('OCUPADA')}
            >
              Ocupadas <span className="count-badge">{counts.ocupadas}</span>
            </button>
            <button
              type="button"
              className={`filter-btn ${filter === 'EN_LIMPIEZA' ? 'active' : ''}`}
              onClick={() => setFilter('EN_LIMPIEZA')}
            >
              Por Limpiar <span className="count-badge">{counts.limpieza}</span>
            </button>
          </div>

          <button type="button" className="btn btn-outline btn-sm" onClick={onRefresh} title="Actualizar estado">
            <RefreshCw size={15} />
          </button>
        </div>
      </div>

      {roomsByFloor.length === 0 ? (
        <div className="card" style={{ textAlign: 'center', padding: '2.5rem', color: '#64748b' }}>
          No hay habitaciones en el filtro seleccionado.
        </div>
      ) : (
        roomsByFloor.map(([floor, floorRooms]) => (
          <section className="floor-section" key={floor}>
            <div className="floor-title">
              <span>Piso {floor}</span>
              <span style={{ fontWeight: 500, fontSize: '0.8rem' }}>
                ({floorRooms.length} habitación{floorRooms.length === 1 ? '' : 'es'})
              </span>
            </div>
            <div className="rooms-grid">
              {floorRooms.map((room) => (
                <RoomCard
                  key={room.id}
                  room={room}
                  serverNowMs={serverNowMs}
                  onClick={handleRoomClick}
                />
              ))}
            </div>
          </section>
        ))
      )}

      {/* Modal Check-in */}
      {selectedForCheckIn && (
        <CheckInModal
          room={selectedForCheckIn}
          activeShift={activeShift}
          serverNowMs={serverNowMs}
          onClose={() => setSelectedForCheckIn(null)}
          onNeedOpenShift={onOpenShiftModal}
          onSuccess={(stay) => {
            setSelectedForCheckIn(null);
            notify(`Check-in confirmado en Hab. ${stay.room_number}.`, 'success');
            onRefresh();
          }}
        />
      )}

      {/* Modal Detalle / Upgrade / Check-out */}
      {selectedForStay && (
        <StayDetailModal
          room={selectedForStay}
          activeShift={activeShift}
          serverNowMs={serverNowMs}
          onClose={() => setSelectedForStay(null)}
          onNeedOpenShift={onOpenShiftModal}
          onGuestAdded={(res) => {
            notify(
              `Acompañante registrado en Hab. ${res.stay.room_number} (${res.stay.guests.length}/${res.stay.max_capacity}).`,
              'success'
            );
            onRefresh();
          }}
          onGuestUpdated={(res) => {
            notify(`Datos de huésped actualizados en Hab. ${res.stay.room_number}.`, 'success');
            onRefresh();
          }}
          onUpgraded={(res) => {
            notify(
              `Upgrade aplicado en Hab. ${res.stay.room_number}. Diferencial cobrado: S/ ${res.differential_paid.toFixed(2)}.`,
              'success'
            );
            onRefresh();
          }}
          onCheckedOut={(res) => {
            setSelectedForStay(null);
            setTicketData(res.ticket);
            notify(
              `Check-out completado en Hab. ${res.ticket.room_number}. Habitación pasó a En Limpieza.`,
              'success'
            );
            onRefresh();
          }}
        />
      )}

      {/* Modal Confirmación En Limpieza -> Disponible (HU-2.4) */}
      {selectedForCleaning && (
        <div className="modal-backdrop">
          <div className="modal modal-sm">
            <div className="modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <Sparkles size={18} color="#4f46e5" />
                <h2>Confirmar Limpieza — Hab. {selectedForCleaning.room_number}</h2>
              </div>
            </div>
            <div className="modal-body">
              <p style={{ fontSize: '0.9rem', color: '#334155' }}>
                ¿Confirma que la habitación <strong>{selectedForCleaning.room_number}</strong> (
                {selectedForCleaning.category}) ya fue limpiada y revisada para quedar{' '}
                <strong>Disponible</strong>?
              </p>
              <p style={{ fontSize: '0.78rem', color: '#64748b', marginTop: '0.6rem' }}>
                Esta confirmación quedará registrada en la bitácora de auditoría con su usuario y la
                hora exacta del servidor.
              </p>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => setSelectedForCleaning(null)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="btn btn-success"
                disabled={cleaningBusy}
                onClick={confirmRoomCleaned}
              >
                {cleaningBusy ? 'Actualizando...' : 'Sí, Marcar como Disponible'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Ticket / Boleta Imprimible (HU-5.3) */}
      <TicketModal ticket={ticketData} onClose={() => setTicketData(null)} />
    </div>
  );
}
