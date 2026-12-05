// Migration/rollback idempotente sobre el esquema completo y datos sintéticos.
import fs from 'node:fs';
import { CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION, iniciarBackend } from './backend-local.mjs';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const b = await iniciarBackend({ puerto: 54472, estadias: true });
let fallas = 0;
const ok = (c, m) => { console.log(`${c ? 'OK    ' : 'FALLA '}${m}`); if (!c) fallas += 1; };
await b.sql(`update private.checkin_config set activo=true, edicion_activa=true, edicion_min=10, dias_recepcion=10 where id=1`);
await b.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
await b.exec(read('../supabase/migrations/20261205150000_corregir_habitacion.sql'));
await b.exec(read('../supabase/migrations/20261205150000_corregir_habitacion.sql'));
await b.exec(read('../supabase/migrations/20261205221800_habitacion_corregir_sin_bloqueo_solape.sql'));
await b.exec(read('../supabase/migrations/20261205221800_habitacion_corregir_sin_bloqueo_solape.sql'));
const rec = (await b.llamar('sesion_entrar', { p_clave: CLAVE_RECEPCION })).token;
const dueno = (await b.llamar('sesion_entrar', { p_clave: CLAVE_ADMIN })).token;
const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
const canal = (await b.sql(`select id from private.catalogo where tipo='canal' and nombre='Directo'`))[0].id;
const categoria = (await b.sql(`select id from private.catalogo where tipo='categoria' and nombre='Doble'`))[0].id;
const medio = (await b.sql(`select id from private.medios_pago where nombre='Efectivo'`))[0].id;
const crear = async (hab, quien = rec) => {
  const x = await b.llamar('recepcion_reserva_nueva', { p_clave: quien, p_habitacion: hab, p_monto: 120000, p_moneda: 'ARS', p_medio_pago: medio,
    p_fecha: hoy, p_pago_hotel: 90000, p_fecha_sena: null, p_noches: 3, p_canal: canal, p_categoria: categoria, p_huespedes: 1 });
  if (!x.ok) throw new Error(`alta: ${x.error}`);
  return x.id;
};
const a = await crear('105');
const libre = await b.llamar('recepcion_estadia_habitacion_corregir', { p_clave: rec, p_id: a, p_habitacion: '106' });
ok(libre.ok === true, 'el RPC nuevo funciona después de aplicar la migración al esquema completo');
const ocupante = await crear('108');
const destino = await crear('107');
ok((await b.llamar('recepcion_estadia_habitacion_corregir', { p_clave: rec, p_id: destino, p_habitacion: '108' })).ok === true, 'la migración permite corregir aunque el destino tenga un solape sintético');
await b.sql(`update private.estadias set creado=now()-interval '11 minutes' where id=$1`, [a]);
ok((await b.llamar('recepcion_estadia_habitacion_corregir', { p_clave: rec, p_id: a, p_habitacion: '109' })).error === 'fuera_de_tiempo', 'el endpoint migra el límite de recepción al servidor');
ok((await b.llamar('recepcion_estadia_habitacion_corregir', { p_clave: dueno, p_id: a, p_habitacion: '109' })).ok === true, 'el dueño conserva permiso sin límite');
const objetivoRollback = await crear('110');
await b.exec(read('../supabase/migrations/20261205221800_habitacion_corregir_sin_bloqueo_solape.rollback.sql'));
ok((await b.llamar('recepcion_estadia_habitacion_corregir', { p_clave: rec, p_id: objetivoRollback, p_habitacion: '108' })).error === 'habitacion_ocupada', 'el rollback restaura el rechazo de solapes');
const cuentaAntesRollbackBase = (await b.sql(`select count(*)::int n from private.estadias`))[0].n;
await b.exec(read('../supabase/migrations/20261205150000_corregir_habitacion.rollback.sql'));
const cuentaDespues = (await b.sql(`select count(*)::int n from private.estadias`))[0].n;
const proc = (await b.sql(`select to_regprocedure('public.recepcion_estadia_habitacion_corregir(text,bigint,text)') p`))[0].p;
ok(proc == null && Number(cuentaAntesRollbackBase) === Number(cuentaDespues), 'rollback quita el endpoint sin borrar ni alterar filas');
await b.cerrar();
if (fallas) process.exit(1);
console.log('Todo bien.');
