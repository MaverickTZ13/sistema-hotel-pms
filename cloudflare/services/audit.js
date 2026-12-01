// RF-1.2 / HU-1.2: Bitácora de Auditoría inmutable (solo inserción)

export function buildAuditStatement(
  db,
  { user, roomId = null, roomNumber = null, action, details, createdAt = new Date().toISOString() }
) {
  return db
    .prepare(
      `INSERT INTO audit_logs (user_id, username, user_role, room_id, room_number, action, details, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(user.id, user.username, user.role, roomId, roomNumber, action, details, createdAt);
}

export async function logAudit(db, entry) {
  await buildAuditStatement(db, entry).run();
}
