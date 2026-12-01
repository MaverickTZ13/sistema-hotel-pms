import React from 'react';
import { Clock, AlertTriangle, Users, Sparkles, CheckCircle2 } from 'lucide-react';
import {
  formatDateTimePeru,
  formatDurationHHMMSS,
  formatMoney,
  getRoomVisualState,
} from '../utils/formatters.js';

export default function RoomCard({ room, serverNowMs, onClick }) {
  const visual = getRoomVisualState(room, serverNowMs);
  const stay = room.active_stay;
  const titular = stay?.guests?.find((g) => g.is_titular) || stay?.guests?.[0];

  return (
    <button
      type="button"
      className={`room-card state-${visual.key}`}
      onClick={() => onClick(room)}
    >
      <div>
        <div className="room-top">
          <div>
            <div className="room-number">Hab. {room.room_number}</div>
            <div className="room-category">
              {room.category} · Máx. {room.max_capacity} pers.
            </div>
          </div>
          <span className={`status-chip chip-${visual.key}`}>{visual.label}</span>
        </div>

        {room.status === 'OCUPADA' && stay && (
          <>
            <div className="room-timer">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.78rem' }}>
                {visual.key === 'vencida' ? (
                  <>
                    <AlertTriangle size={14} /> EXCEDIDO
                  </>
                ) : (
                  <>
                    <Clock size={14} /> {stay.modality === 'HORAS' ? 'RESTANTE' : 'CORTE'}
                  </>
                )}
              </span>
              <span>
                {visual.remainingSec <= 0
                  ? `+${formatDurationHHMMSS(Math.abs(visual.remainingSec))}`
                  : formatDurationHHMMSS(visual.remainingSec)}
              </span>
            </div>

            <div style={{ marginTop: '0.55rem', fontSize: '0.8rem', color: '#334155' }}>
              <div style={{ fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {titular ? `${titular.first_name} ${titular.last_name}` : 'Huésped registrado'}
              </div>
              <div style={{ fontSize: '0.74rem', color: '#64748b' }}>
                {stay.modality === 'HORAS'
                  ? `Por Horas (${stay.quantity}h)`
                  : `Por Días (${stay.quantity}d)`}{' '}
                · Salida: {formatDateTimePeru(stay.expected_check_out_at)}
              </div>
            </div>
          </>
        )}

        {room.status === 'DISPONIBLE' && (
          <div style={{ marginTop: '0.75rem', fontSize: '0.82rem', color: '#065f46' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>Tarifa Hora:</span>
              <strong>{formatMoney(room.hourly_rate)}</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '0.2rem' }}>
              <span>Tarifa Día:</span>
              <strong>{formatMoney(room.daily_rate)}</strong>
            </div>
          </div>
        )}

        {room.status === 'EN_LIMPIEZA' && (
          <div
            style={{
              marginTop: '0.8rem',
              padding: '0.5rem 0.65rem',
              background: 'rgba(99, 102, 241, 0.1)',
              borderRadius: '8px',
              fontSize: '0.8rem',
              color: '#3730a3',
              display: 'flex',
              alignItems: 'center',
              gap: '0.45rem',
              fontWeight: 600,
            }}
          >
            <Sparkles size={15} />
            <span>Pendiente de limpieza — Clic para liberar</span>
          </div>
        )}
      </div>

      <div className="room-footer">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
          <Users size={13} /> Piso {room.floor}
        </span>
        <span style={{ fontWeight: 600 }}>
          {room.status === 'DISPONIBLE' && 'Check-in →'}
          {room.status === 'OCUPADA' && 'Gestionar / Salida →'}
          {room.status === 'EN_LIMPIEZA' && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', color: '#4338ca' }}>
              <CheckCircle2 size={13} /> Marcar Lista
            </span>
          )}
        </span>
      </div>
    </button>
  );
}
