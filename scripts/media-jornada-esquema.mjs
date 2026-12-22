// El orden coincide con el despliegue. Se carga sólo en bases desechables.
import { readFileSync } from 'node:fs';
export async function completarEsquemaMediaJornada(backend) {
  const migraciones = [
    'supabase/migrations/20261223050000_reservas_correccion_historica.sql',
    'supabase/migrations/20261223030000_inventario_tablero_historial_checkins.sql',
    'supabase/migrations/20261223040000_reservas_edicion_solo_dueno.sql',
    'supabase/migrations/20261223060000_inventario_corregir_vinculo_activo.sql',
    'supabase/migrations/20261224010000_inventario_ocupaciones_fechadas.sql',
  ];
  for (const ruta of migraciones) await backend.exec(readFileSync(new URL('../' + ruta, import.meta.url), 'utf8'));
}
