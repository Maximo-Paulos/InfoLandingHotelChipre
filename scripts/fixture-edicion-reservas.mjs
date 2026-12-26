// En el backend efímero con INVENTARIO_PREVIEW=1, completar la cadena en el orden
// aplicado en producción. Instalar las tablas no habilita los pilotos.
import fs from 'node:fs';

const aplicar = (db, archivo) => db.exec(fs.readFileSync(new URL('../supabase/migrations/' + archivo, import.meta.url), 'utf8'));
export async function esquemaAnterior(db) {
  for (const archivo of [
    '20261223050000_reservas_correccion_historica.sql',
    '20261223030000_inventario_tablero_historial_checkins.sql',
    '20261223060000_inventario_corregir_vinculo_activo.sql',
    '20261223040000_reservas_edicion_solo_dueno.sql',
    '20261224010000_inventario_ocupaciones_fechadas.sql'
  ]) await aplicar(db, archivo);
}

export const migrarEditor = (db) => aplicar(db, '20261226010000_correccion_reserva_dueno.sql');

export async function historialDestino(db, canal, categoria, fecha) {
  await db.exec("insert into private.habitaciones_fisicas(habitacion) values ('9'),('112')");
  await db.sql(`with antiguas as (
    insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,
      huespedes_esperados,noches,canal_id,categoria_id,noche_operativa,llegada_real,salio_en)
    select '112',1000,'ARS',2,$3::date-30-i,'Fixture',1000,1,1,$1,$2,$3::date-30-i,
      ($3::date-30-i+time '14:00') at time zone 'America/Argentina/Buenos_Aires',
      ($3::date+time '14:27') at time zone 'America/Argentina/Buenos_Aires'
    from generate_series(1,4) i returning id
  ) insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
    select 76000+id,'{}','{}','112',id from antiguas`,[canal,categoria,fecha]);
}
