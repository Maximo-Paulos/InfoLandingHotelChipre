// Vinculación inicial owner-only de estadías existentes. Solo PGlite efímero.
import { iniciarBackend, CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION } from './backend-local.mjs';
process.env.INVENTARIO_PREVIEW = '1';
const b = await iniciarBackend({ puerto: 0, estadias: true });
let fallas = 0;
const ok = (v, m) => { console.log(`${v ? 'OK    ' : 'FALLA '}${m}`); if (!v) fallas++; };
try {
  await b.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const day = (await b.sql("select to_char((now() at time zone 'America/Argentina/Buenos_Aires')::date,'YYYY-MM-DD') d"))[0].d;
  const channel = (await b.sql("select id from private.catalogo where tipo='canal' and nombre='Directo' limit 1"))[0].id;
  const category = (await b.sql("select id from private.catalogo where tipo='categoria' and nombre='Doble' limit 1"))[0].id;
  await b.exec(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por)
    values ('VI-LIBRE','por_verificar',now(),'fixture'),('VI-OCUPADA','ocupada',now(),'fixture'),
      ('VI-BLOQUEADA','fuera_servicio',now(),'fixture'),('VI-SUCIA','falta_limpiar',now(),'fixture'),
      ('VI-CRUCE','por_verificar',now(),'fixture'),('VI-OTRA','por_verificar',now(),'fixture'),
      ('VI-POST','por_verificar',now(),'fixture');
    update private.inventario_config set habilitado=false,padron_confirmado=true,reservas_revisadas=false where id=1;`);
  const source = (await b.sql(`insert into private.estadias
      (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,categoria_id,noche_operativa,llegada_real)
    values ('LEGACY-ROOM',84000,'ARS',1,'${day}'::date-1,'Fixture',64000,1,2,$1,$2,'${day}'::date-1,now()-interval '1 day') returning id`, [channel, category]))[0].id;
  const checkin = (await b.sql(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
    values (82701,'{"nombre":"Fixture","apellido":"Sintético"}'::jsonb,'{"aceptado":true}'::jsonb,'LEGACY-ROOM',$1) returning id`, [source]))[0].id;
  const linked = (await b.sql(`insert into private.reservas_anotadas
      (cargado_por,titular,fecha_ingreso,noches,habitacion,categoria_id,canal_id,huespedes_esperados,precio_efectivo,sena,estadia_id)
    values ('Fixture','Reserva vinculada sintética','${day}'::date-1,2,'LEGACY-ROOM',$1,$2,1,84000,0,$3) returning id`, [category, channel, source]))[0].id;
  await b.sql(`insert into private.estadia_extensiones(estadia_id,noches,monto,moneda,cobertura,cargado_por)
    values ($1,1,0,'ARS','cubierta','Fixture')`, [source]);

  const busy = (await b.sql(`insert into private.estadias
      (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
    values ('VI-OCUPADA',0,'ARS',1,'${day}','Fixture',0,1,1,$1,'${day}',now()) returning id`, [channel]))[0].id;
  await b.sql(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
    values (82702,'{}'::jsonb,'{"aceptado":true}'::jsonb,'VI-OCUPADA',$1)`, [busy]);
  const noCheckin = (await b.sql(`insert into private.estadias
      (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa)
    values ('LEG-NO-CI',0,'ARS',1,'${day}','Fixture',0,1,1,$1,'${day}') returning id`, [channel]))[0].id;
  const ambiguous = await b.sql(`insert into private.estadias
      (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
    values ('LEG-AMB',0,'ARS',1,'${day}','Fixture',0,1,1,$1,'${day}',now()),
      ('LEG-AMB',0,'ARS',1,'${day}','Fixture',0,1,1,$1,'${day}',now()) returning id`, [channel]);
  await b.sql(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
    select 82710+row_number() over(order by id),'{}'::jsonb,'{"aceptado":true}'::jsonb,'LEG-AMB',id
    from private.estadias where habitacion='LEG-AMB'`);
  const second = (await b.sql(`insert into private.estadias
      (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
    values ('LEG-SECOND',56000,'ARS',1,'${day}','Fixture',56000,1,1,$1,'${day}'::date-1,now()-interval '1 day') returning id`, [channel]))[0].id;
  await b.sql(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
    values (82720,'{}'::jsonb,'{"aceptado":true}'::jsonb,'LEG-SECOND',$1)`, [second]);
  await b.sql(`insert into private.reservas_anotadas
      (cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,huespedes_esperados,precio_efectivo,sena)
    values ('Fixture','Reserva en cruce sintética','${day}'::date,1,'VI-CRUCE',$1,1,0,0)`, [channel]);

  const listed = await b.llamar('admin_inventario_vinculaciones_iniciales', { p_clave: CLAVE_ADMIN });
  const staffList = await b.llamar('admin_inventario_vinculaciones_iniciales', { p_clave: CLAVE_RECEPCION });
  const candidate = listed.candidatas?.find(x => Number(x.estadia_id) === Number(source));
  ok(listed.ok && listed.abierto && candidate?.checkins === 1 && candidate.fechas_verificables === true,
    'el dueño ve la estadía activa con check-in, fechas verificables y código legado fuera del padrón');
  ok(staffList.error === 'clave_incorrecta', 'la clave de recepción no puede listar vinculaciones iniciales');
  ok(!JSON.stringify(listed).includes('Sintético') && !JSON.stringify(listed).includes('Fixture'),
    'la lista inicial no expone nombres ni otros datos de huéspedes');
  const missingRoom = await b.llamar('admin_inventario_vincular_estadia_inicial', {
    p_clave: CLAVE_ADMIN, p_solicitud: '20000000-0000-4000-8000-000000000001', p_estadia_id: source,
    p_habitacion_destino: 'VI-NO-EXISTE', p_motivo: 'Prueba de fixture'
  });
  ok(!missingRoom.ok && missingRoom.error === 'inventario_habitacion_desconocida', 'el servidor rechaza un destino que no está en el padrón');
  const staffMove = await b.llamar('admin_inventario_vincular_estadia_inicial', {
    p_clave: CLAVE_RECEPCION, p_solicitud: '20000000-0000-4000-8000-000000000002', p_estadia_id: source,
    p_habitacion_destino: 'VI-LIBRE', p_motivo: 'Prueba recepción'
  });
  ok(!staffMove.ok && staffMove.error === 'clave_incorrecta', 'recepción no puede ejecutar ni mutar una vinculación inicial');
  const occupiedMove = await b.llamar('admin_inventario_vincular_estadia_inicial', {
    p_clave: CLAVE_ADMIN, p_solicitud: '20000000-0000-4000-8000-000000000003', p_estadia_id: source,
    p_habitacion_destino: 'VI-OCUPADA', p_motivo: 'Prueba de habitación ocupada'
  });
  ok(!occupiedMove.ok && occupiedMove.error === 'inventario_habitacion_ocupada', 'no se superpone un destino con check-in activo');
  const blockedMove = await b.llamar('admin_inventario_vincular_estadia_inicial', {
    p_clave: CLAVE_ADMIN, p_solicitud: '20000000-0000-4000-8000-000000000004', p_estadia_id: source,
    p_habitacion_destino: 'VI-BLOQUEADA', p_motivo: 'Prueba de bloqueo'
  });
  ok(!blockedMove.ok && blockedMove.error === 'inventario_fuera_servicio', 'no se usa una habitación fuera de servicio como destino inicial');
  const dirtyMove = await b.llamar('admin_inventario_vincular_estadia_inicial', {
    p_clave: CLAVE_ADMIN, p_solicitud: '20000000-0000-4000-8000-000000000005', p_estadia_id: source,
    p_habitacion_destino: 'VI-SUCIA', p_motivo: 'Prueba de limpieza pendiente'
  });
  ok(!dirtyMove.ok && dirtyMove.error === 'inventario_limpieza_pendiente', 'no se usa una habitación pendiente de limpieza');
  const overlap = await b.llamar('admin_inventario_vincular_estadia_inicial', {
    p_clave: CLAVE_ADMIN, p_solicitud: '20000000-0000-4000-8000-000000000006', p_estadia_id: source,
    p_habitacion_destino: 'VI-CRUCE', p_motivo: 'Prueba de cruce de fecha'
  });
  ok(!overlap.ok && overlap.error === 'inventario_reserva_conflicto', 'el servidor rechaza una reserva anotada que cruza el período extendido');
  const noCheckinResult = await b.llamar('admin_inventario_vincular_estadia_inicial', {
    p_clave: CLAVE_ADMIN, p_solicitud: '20000000-0000-4000-8000-000000000007', p_estadia_id: noCheckin,
    p_habitacion_destino: 'VI-LIBRE', p_motivo: 'Prueba sin check-in'
  });
  ok(!noCheckinResult.ok && noCheckinResult.error === 'inventario_inicial_sin_checkin', 'no se fabrica ni vincula una estadía sin check-in real');
  const ambiguousResult = await b.llamar('admin_inventario_vincular_estadia_inicial', {
    p_clave: CLAVE_ADMIN, p_solicitud: '20000000-0000-4000-8000-000000000010', p_estadia_id: ambiguous[0].id,
    p_habitacion_destino: 'VI-LIBRE', p_motivo: 'Prueba de origen ambiguo'
  });
  const ambiguousListed = listed.candidatas?.find(x => Number(x.estadia_id) === Number(ambiguous[0].id));
  ok(!ambiguousResult.ok && ambiguousResult.error === 'inventario_inicial_origen_ambiguo' && ambiguousListed?.origen_ambiguo === true,
    'la pantalla y el servidor identifican dos estadías activas con el mismo código legado y no eligen una');

  const before = (await b.sql(`select e.id,e.habitacion,e.monto::text monto,e.pago_hotel::text pago,e.moneda,e.fecha_cobro,e.noches,e.noche_operativa,
      (select count(*)::int from private.checkins c where c.estadia_id=e.id) checkins,
      (select count(*)::int from private.estadia_extensiones x where x.estadia_id=e.id) extensiones
    from private.estadias e where e.id=$1`, [source]))[0];
  const auditBefore = (await b.sql("select count(*)::int n from private.inventario_vinculaciones_iniciales"))[0].n;
  const solicitud = '20000000-0000-4000-8000-000000000008';
  const linkedResult = await b.llamar('admin_inventario_vincular_estadia_inicial', {
    p_clave: CLAVE_ADMIN, p_solicitud: solicitud, p_estadia_id: source,
    p_habitacion_destino: 'VI-LIBRE', p_motivo: 'Conciliación física de fixture'
  });
  const after = (await b.sql(`select e.id,e.habitacion,e.monto::text monto,e.pago_hotel::text pago,e.moneda,e.fecha_cobro,e.noches,e.noche_operativa,
      (select count(*)::int from private.checkins c where c.estadia_id=e.id) checkins,
      (select count(*)::int from private.estadia_extensiones x where x.estadia_id=e.id) extensiones
    from private.estadias e where e.id=$1`, [source]))[0];
  const preservation = { id: before.id === after.id, room: after.habitacion === 'VI-LIBRE', checkins: before.checkins === after.checkins,
    extensions: before.extensiones === after.extensiones, amount: before.monto === after.monto, paid: before.pago === after.pago,
    currency: before.moneda === after.moneda, chargeDate: String(before.fecha_cobro) === String(after.fecha_cobro),
    nights: before.noches === after.noches, operationalNight: String(before.noche_operativa) === String(after.noche_operativa) };
  const checkinAfter = (await b.sql('select id,estadia_id,habitacion from private.checkins where id=$1', [checkin]))[0];
  const annotationAfter = (await b.sql('select id,estadia_id,habitacion,fecha_ingreso,noches,precio_efectivo::text precio,sena::text sena from private.reservas_anotadas where id=$1', [linked]))[0];
  ok(linkedResult.ok && linkedResult.habitacion === 'VI-LIBRE' && linkedResult.checkins_preservados === 1,
    'el dueño vincula la misma estadía y conserva su check-in existente');
  ok(Object.values(preservation).every(Boolean),
    'la operación solo cambia habitación: identidad, extensión, fechas y pagos se conservan');
  ok(checkinAfter.id === checkin && checkinAfter.estadia_id === source && checkinAfter.habitacion === 'VI-LIBRE',
    'el registro de check-in conserva su ID y vínculo a la misma estadía');
  ok(annotationAfter.id === linked && annotationAfter.estadia_id === source && annotationAfter.habitacion === 'VI-LIBRE'
    && annotationAfter.noches === 2 && Number(annotationAfter.precio) === 84000 && Number(annotationAfter.sena) === 0,
    'la reserva anotada ligada conserva identidad, fecha, noches, tarifa y seña');
  const retry = await b.llamar('admin_inventario_vincular_estadia_inicial', {
    p_clave: CLAVE_ADMIN, p_solicitud: solicitud, p_estadia_id: source,
    p_habitacion_destino: 'VI-LIBRE', p_motivo: 'Conciliación física de fixture'
  });
  const auditAfter = (await b.sql("select count(*)::int n from private.inventario_vinculaciones_iniciales"))[0].n;
  ok(retry.ok && retry.idempotente && auditAfter === auditBefore + 1, 'el reintento idempotente no duplica cambios ni auditoría');
  const afterFirstList = await b.llamar('admin_inventario_vinculaciones_iniciales', { p_clave: CLAVE_ADMIN });
  const secondAfterFirst = afterFirstList.candidatas?.find(x => Number(x.estadia_id) === Number(second));
  ok(!afterFirstList.candidatas?.some(x => Number(x.estadia_id) === Number(source))
    && !secondAfterFirst?.destinos?.some(x => x.habitacion === 'VI-LIBRE')
    && secondAfterFirst?.destinos?.some(x => x.habitacion === 'VI-OTRA'),
    'tras vincular la primera estadía, el destino ocupado deja de ofrecerse al siguiente check-in existente');
  const staffClose = await b.llamar('admin_inventario_vinculacion_inicial_cerrar', { p_clave: CLAVE_RECEPCION });
  ok(staffClose.error === 'clave_incorrecta', 'recepción no puede cerrar la herramienta de vinculación inicial');
  const refusedClose = await b.llamar('admin_inventario_vinculacion_inicial_cerrar', { p_clave: CLAVE_ADMIN });
  ok(!refusedClose.ok && refusedClose.error === 'inventario_vinculaciones_pendientes'
    && refusedClose.pendientes >= 1 && (await b.sql('select vinculacion_inicial_cerrada from private.inventario_config where id=1'))[0].vinculacion_inicial_cerrada === false,
    'el servidor no cierra la herramienta mientras quede un check-in activo sin habitación del padrón');
  const secondLinked = await b.llamar('admin_inventario_vincular_estadia_inicial', {
    p_clave: CLAVE_ADMIN, p_solicitud: '20000000-0000-4000-8000-000000000011', p_estadia_id: second,
    p_habitacion_destino: 'VI-OTRA', p_motivo: 'Segunda vinculación sintética'
  });
  ok(secondLinked.ok && secondLinked.habitacion === 'VI-OTRA', 'el segundo check-in conserva su identidad y se vincula a otro destino válido');
  ok((await b.sql('select habilitado from private.inventario_config where id=1'))[0].habilitado === false
    && (await b.sql("select estado_operativo from private.habitaciones_fisicas where habitacion='VI-LIBRE'"))[0].estado_operativo === 'por_verificar',
    'el vínculo no activa el piloto ni declara que el destino esté limpio/disponible');
  const audit = (await b.sql(`select actor,motivo,habitacion_anterior,habitacion_nueva from private.inventario_vinculaciones_iniciales where solicitud=$1`, [solicitud]))[0];
  ok(audit.actor === 'Dueño' && audit.motivo === 'Conciliación física de fixture'
    && audit.habitacion_anterior === 'LEGACY-ROOM' && audit.habitacion_nueva === 'VI-LIBRE',
    'la vinculación deja actor, motivo y habitación anterior/nueva en auditoría');

  await b.sql('update private.estadias set anulada_en=now() where id=any($1::bigint[])', [ambiguous.map(x => x.id)]);
  const noCandidates = await b.llamar('admin_inventario_vinculaciones_iniciales', { p_clave: CLAVE_ADMIN });
  ok(noCandidates.ok && noCandidates.abierto && noCandidates.candidatas.length === 0,
    'el dueño puede cerrar la preparación cuando ya no quedan check-ins activos sin coincidencia');
  const closedByOwner = await b.llamar('admin_inventario_vinculacion_inicial_cerrar', { p_clave: CLAVE_ADMIN });
  const closedConfig = (await b.sql('select habilitado,reservas_revisadas,vinculacion_inicial_cerrada from private.inventario_config where id=1'))[0];
  ok(closedByOwner.ok && closedByOwner.cerrada && !closedByOwner.idempotente && closedConfig.vinculacion_inicial_cerrada
    && !closedConfig.habilitado && !closedConfig.reservas_revisadas,
    'el dueño cierra la vinculación sin SQL directo, sin activar piloto ni afirmar revisión de cobertura');
  const closed = await b.llamar('admin_inventario_vinculaciones_iniciales', { p_clave: CLAVE_ADMIN });
  const late = (await b.sql(`insert into private.estadias
      (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
    values ('LEG-LATE',42000,'ARS',1,'${day}','Fixture',42000,1,1,$1,'${day}',now()) returning id`, [channel]))[0].id;
  await b.sql(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
    values (82730,'{}'::jsonb,'{"aceptado":true}'::jsonb,'LEG-LATE',$1)`, [late]);
  let lateRejected = false;
  try {
    await b.llamar('admin_inventario_vincular_estadia_inicial', {
      p_clave: CLAVE_ADMIN, p_solicitud: '20000000-0000-4000-8000-000000000009', p_estadia_id: late,
      p_habitacion_destino: 'VI-POST', p_motivo: 'No debe reabrir conciliación'
    });
  } catch (e) { lateRejected = String(e?.message ?? e).includes('inventario_vinculacion_inicial_cerrada'); }
  const lateRoom = (await b.sql('select habitacion from private.estadias where id=$1', [late]))[0].habitacion;
  ok(closed.ok && closed.abierto === false && closed.cerrada && lateRejected && lateRoom === 'LEG-LATE',
    'cerrar oculta la herramienta y el guard del servidor revierte una vinculación tardía sin cambiar filas');
} catch (e) {
  console.error('ERROR prueba vinculación inicial:', e?.message ?? e);
  fallas++;
} finally { await b.cerrar(); }
if (fallas) process.exit(1);
console.log('Pruebas sintéticas de vinculación inicial: OK');
