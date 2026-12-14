// Fixtures sintéticos para RPC owner-only de preparación de padrón.
import fs from 'node:fs';
import { iniciarBackend, CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION } from './backend-local.mjs';
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const b = await iniciarBackend({ puerto: 0, estadias: true });
let failures = 0;
const ok = (condition, message) => { console.log(`${condition ? 'OK    ' : 'FALLA '}${message}`); if (!condition) failures += 1; };
try {
  for (const p of ['../supabase/migrations/20261213235000_inventario_base_apagado.sql','../supabase/migrations/20261214000100_extender_y_reubicar_atomico.sql','../supabase/migrations/20261214000200_inventario_dueno_rpc.sql']) await b.exec(read(p));
  await b.sql(SQL_RECEPCION,[CLAVE_RECEPCION]);
  const state = await b.llamar('admin_inventario_habitaciones',{p_clave:CLAVE_ADMIN});
  ok(state.ok && state.habilitado === false && state.habitaciones.length === 0,'dueño ve padrón vacío y el piloto sigue apagado');
  const created = await b.llamar('admin_inventario_habitacion_guardar',{p_clave:CLAVE_ADMIN,p_habitacion:' 20A ',p_estado:'por_verificar',p_motivo:null});
  ok(created.ok && created.habitacion === '20A' && created.estado === 'por_verificar','el alta normaliza el número y empieza Por verificar');
  const dup = await b.llamar('admin_inventario_habitacion_guardar',{p_clave:CLAVE_ADMIN,p_habitacion:'20a',p_estado:'por_verificar',p_motivo:null});
  ok(!dup.ok && dup.error === 'habitacion_duplicada','la unicidad ignora espacios y mayúsculas/minúsculas');
  const noReason = await b.llamar('admin_inventario_habitacion_guardar',{p_clave:CLAVE_ADMIN,p_habitacion:'21',p_estado:'lista',p_motivo:null});
  ok(!noReason.ok && noReason.error === 'motivo_obligatorio','no permite declarar una habitación Lista sin motivo');
  const verified = await b.llamar('admin_inventario_habitacion_estado',{p_clave:CLAVE_ADMIN,p_id:created.id,p_estado:'lista',p_motivo:'Verificada en fixture'});
  ok(verified.ok && verified.estado === 'lista','dueño puede guardar un estado confirmado con motivo');
  const rec = await b.llamar('admin_inventario_habitaciones',{p_clave:CLAVE_RECEPCION});
  ok(!rec.ok,'la recepción no obtiene el padrón mediante RPC owner-only');
  const recInvalido = await b.llamar('admin_inventario_habitacion_guardar',{p_clave:CLAVE_RECEPCION,p_habitacion:'@@inválida',p_estado:'lista',p_motivo:'motivo sintético'});
  ok(!recInvalido.ok && recInvalido.error === 'clave_incorrecta','el servidor rechaza recepción antes de validar el número enviado');
  const after = await b.llamar('admin_inventario_habitaciones',{p_clave:CLAVE_ADMIN});
  ok(after.ok && after.habitaciones.length === 1 && after.habitaciones[0].estado === 'lista' && after.habilitado === false,
    'la sección persiste estado/auditoría sin activar disponibilidad');
  const event = (await b.sql(`select actor,rol,motivo from private.habitaciones_eventos where habitacion_id=${created.id} order by id desc limit 1`))[0];
  ok(event.actor === 'Dueño' && event.rol === 'admin' && event.motivo === 'Verificada en fixture','Cronología guarda actor dueño, rol y motivo');
  ok((await b.sql(`select not has_table_privilege('anon','private.habitaciones_fisicas','select') and not has_table_privilege('authenticated','private.habitaciones_fisicas','update') ok`))[0].ok,
    'anon y authenticated no tienen lectura/escritura SQL directo del padrón');
  await b.sql('delete from private.inventario_config where id=1');
  const sinCfg = await b.llamar('admin_inventario_habitaciones',{p_clave:CLAVE_ADMIN});
  const sinCfgEstado = await b.llamar('admin_inventario_habitacion_estado',{p_clave:CLAVE_ADMIN,p_id:created.id,p_estado:'ocupada',p_motivo:'fixture faltante'});
  ok(sinCfg.error === 'config_no_disponible' && sinCfgEstado.error === 'config_no_disponible','las RPC fallan de forma controlada si falta la configuración');
} catch (e) { console.error(`ERROR DE PRUEBA DE PADRÓN: ${e.message}`); failures++; }
finally { await b.cerrar(); }
if (failures) process.exit(1);
const rb = await iniciarBackend({ puerto: 0, estadias: true });
try {
  for (const p of ['../supabase/migrations/20261213235000_inventario_base_apagado.sql','../supabase/migrations/20261214000100_extender_y_reubicar_atomico.sql','../supabase/migrations/20261214000200_inventario_dueno_rpc.sql']) await rb.exec(read(p));
  await rb.exec(read('../supabase/migrations/20261214000200_inventario_dueno_rpc.rollback.sql'));
  const rollback = (await rb.sql(`select to_regprocedure('public.admin_inventario_habitaciones(text)') is null as rpc_removed,
    position('app.inventario_actor' in pg_get_functiondef('private.inventario_auditar_habitacion()'::regprocedure))=0 as trigger_restored`))[0];
  ok(rollback.rpc_removed && rollback.trigger_restored,'rollback retira las RPC nuevas y restaura la auditoría base');
} catch (e) { console.error(`ERROR DE PRUEBA DE ROLLBACK: ${e.message}`); failures++; }
finally { await rb.cerrar(); }
if (failures) process.exit(1);
console.log('Pruebas owner-only de Inventario preliminar: todo bien.');
