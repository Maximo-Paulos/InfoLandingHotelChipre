// Handles the canonical roles used by new audit rows and the display names
// stored in historical rows. Old rows remain unchanged and readable.
export function actorAuditoria(r) {
  const rol = r.quien === 'admin' || r.quien === 'Dueño' ? 'dueño'
    : r.quien === 'recepcion' || r.quien === 'Recepción' ? 'recepción'
      : r.quien === 'sistema' || r.quien === 'Sistema' ? 'sistema' : 'recepción';
  if (r.detalle?.alias && r.accion !== 'usuario_creado' && r.accion !== 'usuario_editado') return `${r.detalle.alias} (${rol})`;
  if (r.quien === 'admin' || r.quien === 'Dueño') return 'Dueño';
  if (r.quien === 'sistema' || r.quien === 'Sistema') return 'Sistema';
  return 'Recepción';
}
