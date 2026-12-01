// RF-1.2 / HU-1.2: Bitácora de Auditoría inmutable (solo inserción)
export function logAudit(db, { user, roomId = null, roomNumber = null, action, details }) {
  const serverNow = new Date().toISOString();
  db.prepare(
    `INSERT INTO audit_logs (user_id, username, user_role, room_id, room_number, action, details, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    user.id,
    user.username,
    user.role,
    roomId,
    roomNumber,
    action,
    details,
    serverNow
  );
}
