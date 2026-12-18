// Pruebas sintéticas de la migración de inventario. PGlite en memoria; sin servicios externos.
import fs from 'node:fs';
import { iniciarBackend } from './backend-local.mjs';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const b = await iniciarBackend({ puerto: 0, estadias: true });
let failures = 0;
const hoyAR = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
const moverDias = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const ok = (condition, message) => {
  console.log(`${condition ? 'OK    ' : 'FALLA '}${message}`);
  if (!condition) failures += 1;
};
const fails = async (fn, contains) => {
  try { await fn(); return false; }
  catch (e) { const matched = String(e.message).includes(contains); if (!matched) console.log(`  esperado «${contains}», recibido «${e.message}»`); return matched; }
};
try {
  const migration = read('../supabase/migrations/20261213235000_inventario_base_apagado.sql');
  await b.exec(migration);
  await b.exec(migration);
  await b.exec(read('../supabase/migrations/20261217070000_inventario_mantenimiento_fechas_y_checkin_real.sql'));
  ok((await b.sql(`select habilitado from private.inventario_config where id=1`))[0].habilitado === false,
    'la migración es repetible y el interruptor queda apagado');
  ok((await b.sql(`select count(*)::int n from private.habitaciones_fisicas`))[0].n === 0,
    'no crea ni inventa padrón físico');
  ok((await b.sql(`select count(*)::int n from private.reserva_origenes`))[0].n === 5
    && (await b.sql(`select count(*)::int n from information_schema.columns where table_schema='private' and table_name='habitaciones_fisicas' and column_name='categoria_id'`))[0].n === 0,
    'origenes comerciales existen separados y la habitación física no tiene categoría');
  ok((await b.sql(`select private.inventario_validar_intervalo('101', date '2026-12-14', date '2026-12-15', null, null, false, false) r`))[0].r === 'inventario_apagado',
    'la validación no afecta el flujo mientras el switch está apagado');

  await b.exec(`insert into private.habitaciones_fisicas (habitacion) values ('101');`);
  const enableSinReconciliar = await fails(() => b.exec(`update private.inventario_config set habilitado=true, padron_confirmado=true, reservas_revisadas=true, cobertura_desde=date '2026-01-01', cobertura_hasta_exclusiva=date '2027-01-01' where id=1`), 'inventario_habitaciones_pendientes');
  ok(enableSinReconciliar, 'no se activa mientras haya habitación Por verificar');
  await b.exec(`update private.habitaciones_fisicas set estado_operativo='lista', estado_desde=now(), estado_por='fixture' where habitacion='101';
    update private.inventario_config set padron_confirmado=true, reservas_revisadas=true, cobertura_desde=date '2026-01-01', cobertura_hasta_exclusiva=date '2027-01-01' where id=1;
    update private.inventario_config set habilitado=true where id=1;`);
  ok((await b.sql(`select habilitado from private.inventario_config where id=1`))[0].habilitado === true,
    'habilitar requiere conciliación explícita y estado verificado');
  ok((await b.sql(`select not has_table_privilege('anon','private.habitaciones_fisicas','select')
    and not has_table_privilege('authenticated','private.habitaciones_fisicas','insert')
    and not has_table_privilege('anon','private.reserva_origenes','select') ok`))[0].ok,
    'roles de app no tienen acceso SQL directo al padrón ni a los orígenes');
  ok((await b.sql(`select count(*)::int n from private.habitaciones_eventos where tipo='alta'`))[0].n === 1,
    'alta de habitación deja rastro auditable');
  ok(await fails(() => b.exec(`insert into private.habitaciones_fisicas (habitacion) values ('103')`), 'inventario_padron_habilitado_requiere_verificar'),
    'con el inventario activo no se puede agregar una habitación desconocida');
  await b.exec(`update private.habitaciones_fisicas set estado_operativo='ocupada',estado_desde=now(),estado_por='fixture' where habitacion='101';`);
  ok((await b.sql(`select count(*)::int n from private.habitaciones_eventos where tipo='estado'`))[0].n >= 2,
    'cambio de estado deja rastro auditable');
  await b.exec(`update private.habitaciones_fisicas set estado_operativo='lista',estado_desde=now(),estado_por='fixture' where habitacion='101';
    insert into private.habitaciones_fisicas (habitacion,estado_operativo,estado_desde,estado_por) values ('102','lista',now(),'fixture');
    insert into private.habitaciones_mantenimiento (habitacion_id,inicia,gravedad,bloquea_oferta,detalle,creado_por)
      select id,now()-interval '1 minute','grave',true,'Fixture grave','fixture' from private.habitaciones_fisicas where habitacion='102';`);
  ok((await b.sql(`select estado_operativo from private.habitaciones_fisicas where habitacion='102'`))[0].estado_operativo === 'fuera_servicio',
    'mantenimiento grave activo saca la habitación de oferta');
  await b.exec(`update private.habitaciones_mantenimiento set resuelto_en=now(),resuelto_por='fixture',resolucion='Trabajo sintético finalizado' where detalle='Fixture grave';`);
  ok((await b.sql(`select estado_operativo from private.habitaciones_fisicas where habitacion='102'`))[0].estado_operativo === 'falta_limpiar',
    'resolver mantenimiento no prueba limpieza ni vuelve a ofrecer la habitación');
  await b.exec(`update private.habitaciones_fisicas set estado_operativo='lista',estado_desde=now(),estado_por='fixture' where habitacion='102';
    insert into private.habitaciones_mantenimiento (habitacion_id,inicia,termina,gravedad,bloquea_oferta,detalle,creado_por)
      select id,now()+interval '3 days',now()+interval '8 days','grave',true,'Fixture cancelado antes del inicio','fixture'
      from private.habitaciones_fisicas where habitacion='102';
    update private.habitaciones_mantenimiento set resuelto_en=now(),resuelto_por='fixture',resolucion='Cancelado antes del inicio'
      where detalle='Fixture cancelado antes del inicio';`);
  ok((await b.sql(`select estado_operativo from private.habitaciones_fisicas where habitacion='102'`))[0].estado_operativo === 'lista',
    'resolver un mantenimiento futuro antes de iniciar conserva el estado físico');
  ok((await b.sql(`select count(*)::int n from private.habitaciones_eventos where habitacion_id=(select id from private.habitaciones_fisicas where habitacion='102') and tipo='mantenimiento'`))[0].n === 4,
    'alta de mantenimiento futura y su resolución también quedan en Cronología');
  await b.exec(`update private.habitaciones_fisicas set estado_operativo='falta_limpiar',estado_desde=now(),estado_por='fixture' where habitacion='102';`);

  const insertStay = (room, day, nights = 1) => b.exec(`insert into private.estadias
    (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa)
    values ('${room}',0,'ARS',1,date '${day}','fixture',0,1,${nights},1,date '${day}')`);
  await b.exec(`insert into private.reservas_anotadas
    (cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,huespedes_esperados,precio_efectivo,sena)
    values ('fixture','Reserva futura sintética',date '2026-12-20',1,'102',1,1,0,0);`);
  ok((await b.sql(`select count(*)::int n from private.reservas_anotadas where habitacion='102'`))[0].n === 1,
    'una reserva anotada futura puede ocupar el cuarto por fechas aunque hoy falte limpiar');
  ok(await fails(() => insertStay('102', '2026-12-14', 1), 'inventario_limpieza_pendiente'),
    'el check-in actual sigue bloqueado hasta registrar limpieza');
  await b.exec(`insert into private.habitaciones_fisicas (habitacion,estado_operativo,estado_desde,estado_por) values ('103','lista',now(),'fixture');`);
  await insertStay('103','2026-12-14',1);
  await b.exec(`update private.habitaciones_fisicas set estado_operativo='ocupada',estado_desde=now(),estado_por='fixture' where habitacion='103';
    insert into private.reservas_anotadas
      (cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,huespedes_esperados,precio_efectivo,sena)
      values ('fixture','Reserva futura ocupada',date '2026-12-20',1,'103',1,1,0,0);`);
  ok((await b.sql(`select count(*)::int n from private.reservas_anotadas where habitacion='103'`))[0].n === 1,
    'un cuarto ocupado puede aceptar una reserva futura si el rango no se solapa');
  await b.exec(`insert into private.habitaciones_fisicas (habitacion,estado_operativo,estado_desde,estado_por) values ('104','lista',now(),'fixture');`);
  await b.exec(`update private.inventario_config set habilitado=false where id=1;
    insert into private.estadias (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,salio_en,salio_por)
      values ('104',0,'ARS',1,date '2026-12-14','fixture',0,1,1,1,date '2026-12-12','2026-12-13 10:00:00-03','fixture');
    insert into private.estadias (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa)
      values ('104',0,'ARS',1,date '2026-12-14','fixture',0,1,1,1,date '2026-12-16');
    update private.inventario_config set habilitado=true where id=1;
    update private.habitaciones_fisicas set estado_operativo='ocupada',estado_desde=now(),estado_por='fixture' where habitacion='104';`);
  const [vieja] = await b.sql(`select id from private.estadias where habitacion='104' order by id`);
  await b.exec(`insert into private.habitaciones_limpiezas (habitacion_id,estadia_id,salida_verificada_en,limpiada_en,limpiada_por)
      select h.id,${vieja.id},'2026-12-13 10:00:00-03','2026-12-13 11:00:00-03','fixture'
      from private.habitaciones_fisicas h where h.habitacion='104';`);
  ok((await b.sql(`select estado_operativo from private.habitaciones_fisicas where habitacion='104'`))[0].estado_operativo === 'ocupada',
    'limpieza tardía de una estadía vieja no libera un cuarto con estadía posterior activa');
  await insertStay('101', '2026-12-14', 1);
  const roomId = (await b.sql(`select id from private.habitaciones_fisicas where habitacion='101'`))[0].id;
  const stayId = (await b.sql(`select id from private.estadias where habitacion='101' order by id limit 1`))[0].id;
  ok((await b.sql(`select estado_operativo from private.habitaciones_fisicas where id=${roomId}`))[0].estado_operativo === 'lista',
    'crear una estadía/cascarón consume fechas pero no marca ocupación física');
  await b.exec(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
    values (99001,'{}'::jsonb,'{"aceptado":true}'::jsonb,'101',${stayId});`);
  ok((await b.sql(`select estado_operativo from private.habitaciones_fisicas where id=${roomId}`))[0].estado_operativo === 'ocupada',
    'el primer check-in real marca la habitación como ocupada');
  ok(await fails(() => b.exec(`update private.estadias set habitacion='105' where id=${stayId}`), 'inventario_reubicacion_atomica_no_disponible'),
    'reubicar una estadía queda bloqueado hasta contar con la operación atómica');
  ok((await b.sql(`select origen_id is null legado_sin_origen from private.estadias order by id limit 1`))[0].legado_sin_origen,
    'origen no altera canales ni pagos históricos y admite NULL legado');
  ok(await fails(() => b.exec(`insert into private.estadias
    (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id)
    values ('101',0,'ARS',1,date '2026-12-14','fixture-legado',0,1,1,1)`), 'inventario_fecha_desconocida'),
    'fecha de llegada histórica desconocida no se infiere desde la fecha de alta');
  await b.exec(`update private.habitaciones_fisicas set estado_operativo='lista',estado_desde=now(),estado_por='fixture' where id=${roomId};`);
  ok(await fails(() => insertStay('101', '2026-12-14', 1), 'inventario_reserva_conflicto'),
    'reserva solapada se rechaza con conflicto');
  await b.exec(`update private.habitaciones_fisicas set estado_operativo='ocupada',estado_desde=now(),estado_por='fixture' where id=${roomId};`);
  ok(await fails(() => insertStay('101', '2027-01-01', 1), 'inventario_cobertura_desconocida'),
    'fecha fuera de cobertura falla de forma cerrada');
  await b.exec(`insert into private.habitaciones_fisicas (habitacion,estado_operativo,estado_desde,estado_por) values ('105','lista',now(),'fixture');
    insert into private.reservas_anotadas (cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,huespedes_esperados,precio_efectivo,sena)
      values ('fixture','Fecha real sintética',date '2026-12-20',1,'105',1,1,0,0);
    insert into private.estadias (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,llegada_real)
      values ('105',0,'ARS',1,date '2026-12-14','fixture',0,1,1,1,'2026-12-14 15:00:00-03');
    update private.habitaciones_fisicas set estado_operativo='lista',estado_desde=now(),estado_por='fixture' where habitacion='105';`);
  const fechaRealId = (await b.sql(`select id from private.estadias where habitacion='105'`))[0].id;
  ok(await fails(() => b.exec(`update private.estadias set llegada_real='2026-12-20 15:00:00-03' where id=${fechaRealId}`), 'inventario_reserva_conflicto'),
    'editar la llegada real vuelve a validar el intervalo y detecta el solapamiento');

  await b.exec(`update private.estadias set salio_en='2026-12-14 10:00:00-03',salio_por='fixture' where id=${stayId};`);
  ok((await b.sql(`select estado_operativo from private.habitaciones_fisicas where id=${roomId}`))[0].estado_operativo === 'falta_limpiar',
    'registrar salida deja el cuarto pendiente de limpieza');
  ok(await fails(() => insertStay('101', '2026-12-16', 1), 'inventario_limpieza_pendiente'),
    'un checkout sin limpieza posterior mantiene bloqueo');
  await b.exec(`insert into private.habitaciones_limpiezas (habitacion_id,estadia_id,salida_verificada_en,limpiada_en,limpiada_por)
    values (${roomId},${stayId},'2026-12-14 10:00:00-03','2026-12-14 11:00:00-03','fixture');`);
  ok((await b.sql(`select estado_operativo from private.habitaciones_fisicas where id=${roomId}`))[0].estado_operativo === 'lista',
    'limpieza posterior al checkout registra el estado y el evento');
  const inicioMantenimiento = moverDias(hoyAR, -1);
  const finMantenimiento = moverDias(hoyAR, 5);
  await b.exec(`insert into private.habitaciones_mantenimiento (habitacion_id,inicia,termina,gravedad,bloquea_oferta,detalle,creado_por)
    values (${roomId},'${inicioMantenimiento} 00:00-03','${finMantenimiento} 00:00-03','grave',true,'Fixture fuera de servicio','fixture');`);
  ok(await fails(() => b.exec(`insert into private.reservas_anotadas(cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,huespedes_esperados,precio_efectivo,sena)
    values('fixture','Reserva en mantenimiento',date '${moverDias(hoyAR,3)}',1,'101',1,1,0,0)`), 'inventario_mantenimiento'),
    'mantenimiento grave vigente bloquea una reserva que se cruza con su intervalo');
  ok((await b.sql(`select private.inventario_validar_intervalo('101','${moverDias(hoyAR,7)}','${moverDias(hoyAR,8)}',null,null,false,true) r`))[0].r === 'ok',
    'reserva para D+7 puede planificarse fuera del mantenimiento finito de cinco días');
  ok(await fails(() => b.exec(`insert into private.reservas_anotadas(cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,huespedes_esperados,precio_efectivo,sena)
    values('fixture','Extensión en período',date '${moverDias(hoyAR,4)}',2,'101',1,1,0,0)`), 'inventario_mantenimiento'),
    'una extensión que se cruza con mantenimiento se bloquea');
  ok(await fails(() => insertStay('101', moverDias(hoyAR, 7), 1), 'inventario_fuera_servicio'),
    'habitación con defecto grave vencido pero no resuelto sigue fuera de servicio para entrega/check-in');
  await b.exec(`update private.habitaciones_mantenimiento set termina=now()-interval '1 second' where detalle='Fixture fuera de servicio';
    insert into private.habitaciones_mantenimiento(habitacion_id,inicia,termina,gravedad,bloquea_oferta,detalle,creado_por)
    values(${roomId},now()-interval '1 day',null,'grave',true,'Fixture bloqueo indefinido','fixture');`);
  ok((await b.sql(`select private.inventario_validar_intervalo('101','${moverDias(hoyAR,7)}','${moverDias(hoyAR,8)}',null,null,false,true) r`))[0].r === 'fuera_servicio',
    'bloqueo indefinido no permite reservar futuro');
  ok((await b.sql(`select estado_operativo from private.habitaciones_fisicas where id=${roomId}`))[0].estado_operativo === 'fuera_servicio',
    'mantenimiento activo deja fuera de servicio la habitación física');

  const rollback = read('../supabase/migrations/20261213235000_inventario_base_apagado.rollback.sql');
  ok(await fails(() => b.exec(rollback), 'Rollback detenido'),
    'rollback se detiene ante datos de inventario para evitar pérdida silenciosa');
} catch (e) {
  console.error(`ERROR DE EJECUCIÓN: ${e.message}`);
  failures += 1;
} finally { await b.cerrar(); }
if (!failures) {
  const clean = await iniciarBackend({ puerto: 0, estadias: true });
  try {
    await clean.exec(read('../supabase/migrations/20261213235000_inventario_base_apagado.sql'));
    await clean.exec(read('../supabase/migrations/20261213235000_inventario_base_apagado.rollback.sql'));
    ok((await clean.sql(`select to_regclass('private.habitaciones_fisicas') r`))[0].r === null,
      'rollback completo funciona si no hay configuración ni datos');
  } catch (e) { console.error(`ERROR DE ROLLBACK LIMPIO: ${e.message}`); failures += 1; }
  finally { await clean.cerrar(); }
}
if (failures) process.exit(1);
console.log('Pruebas sintéticas de inventario: todo bien.');
