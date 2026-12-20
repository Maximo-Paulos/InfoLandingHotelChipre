// Vinculación inicial owner-only de estadías existentes. Solo PGlite efímero.
import { iniciarBackend, CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION } from './backend-local.mjs';
import { textoCodigo } from '../src/checkin/checkinApi.js';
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
      ('VI-MATCH','por_verificar',now(),'fixture');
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

  // Same-number legacy assignment: owner can explicitly confirm this exact stay
  // without rewriting the stay/check-in, and the list reports its extended exit.
  const matching = (await b.sql(`insert into private.estadias
      (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,categoria_id,noche_operativa,llegada_real)
    values ('VI-MATCH',98000,'ARS',2,'${day}'::date-1,'Fixture',74000,1,2,$1,$2,'${day}'::date-1,now()-interval '1 day') returning id`, [channel, category]))[0].id;
  const matchingCheckin = (await b.sql(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
    values (82700,'{}'::jsonb,'{"aceptado":true}'::jsonb,'VI-MATCH',$1) returning id`, [matching]))[0].id;
  const matchingAnnotation = (await b.sql(`insert into private.reservas_anotadas
      (cargado_por,titular,fecha_ingreso,noches,habitacion,categoria_id,canal_id,huespedes_esperados,precio_efectivo,sena,estadia_id)
    values ('Fixture','Reserva exacta sintética','${day}'::date-1,2,'VI-MATCH',$1,$2,1,98000,0,$3) returning id`, [category, channel, matching]))[0].id;
  await b.sql(`insert into private.estadia_extensiones(estadia_id,noches,monto,moneda,cobertura,cargado_por)
    values ($1,1,0,'ARS','cubierta','Fixture')`, [matching]);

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
  const sameRoomCandidate = listed.candidatas?.find(x => Number(x.estadia_id) === Number(matching));
  const matchingExit = (await b.sql('select private.estadia_salida($1)::text salida, (noche_operativa+noches)::text base from private.estadias where id=$1', [matching]))[0];
  ok(listed.ok && listed.abierto && candidate?.checkins === 1 && candidate.fechas_verificables === true,
    'el dueño ve la estadía activa con check-in, fechas verificables y código legado fuera del padrón');
  ok(sameRoomCandidate?.destinos?.some(x => x.habitacion === 'VI-MATCH')
    && sameRoomCandidate.salida_prevista === matchingExit.salida
    && matchingExit.salida !== matchingExit.base,
    'un check-in cuyo número ya coincide se puede elegir para esa misma habitación y la salida prevista incluye extensiones');
  ok(!sameRoomCandidate?.destinos?.some(x => x.habitacion !== 'VI-MATCH'),
    'un check-in que ya coincide con el padrón no se ofrece para mudarlo a otra habitación durante la preparación');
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
  const matchingBefore = (await b.sql(`select e.id,e.habitacion,e.monto::text monto,e.pago_hotel::text pago,e.editado_en,
      (select id from private.checkins where estadia_id=e.id limit 1) checkin_id,
      (select id from private.reservas_anotadas where estadia_id=e.id and cancelada_en is null limit 1) annotation_id
    from private.estadias e where e.id=$1`, [matching]))[0];
  const matchingRequest = '20000000-0000-4000-8000-000000000012';
  const matchingResult = await b.llamar('admin_inventario_vincular_estadia_inicial', {
    p_clave: CLAVE_ADMIN, p_solicitud: matchingRequest, p_estadia_id: matching,
    p_habitacion_destino: 'VI-MATCH', p_motivo: 'Confirmación por tarjeta de habitación'
  });
  const matchingAfter = (await b.sql(`select e.id,e.habitacion,e.monto::text monto,e.pago_hotel::text pago,e.editado_en,
      (select id from private.checkins where estadia_id=e.id limit 1) checkin_id,
      (select id from private.reservas_anotadas where estadia_id=e.id and cancelada_en is null limit 1) annotation_id
    from private.estadias e where e.id=$1`, [matching]))[0];
  const exactLinkList = await b.llamar('admin_inventario_vinculaciones_iniciales', { p_clave: CLAVE_ADMIN });
  const exactSummary = exactLinkList.vinculadas?.find(x => Number(x.estadia_id) === Number(matching));
  ok(matchingResult.ok && matchingAfter.habitacion === 'VI-MATCH' && matchingAfter.id === matchingBefore.id
    && matchingAfter.monto === matchingBefore.monto && matchingAfter.pago === matchingBefore.pago
    && matchingAfter.editado_en === matchingBefore.editado_en
    && matchingAfter.checkin_id === matchingCheckin && matchingAfter.annotation_id === matchingAnnotation,
    'confirmar el mismo número solo deja auditoría y no reescribe la estadía, check-in, reserva ni pagos');
  ok(exactSummary?.salio_en == null && exactSummary?.checkins === 1
    && exactSummary?.salida_prevista === matchingExit.salida,
    'la tarjeta recibe vínculo activo, check-in existente y salida prevista efectiva con extensión');
  const retryExact = await b.llamar('admin_inventario_vincular_estadia_inicial', {
    p_clave: CLAVE_ADMIN, p_solicitud: matchingRequest, p_estadia_id: matching,
    p_habitacion_destino: 'VI-MATCH', p_motivo: 'Confirmación por tarjeta de habitación'
  });
  ok(retryExact.ok && retryExact.idempotente
    && (await b.sql('select count(*)::int n from private.inventario_vinculaciones_iniciales where estadia_id=$1', [matching])).at(0).n === 1,
    'reintentar el vínculo exacto no duplica auditoría');
  const noMoveExact = await b.llamar('admin_inventario_vincular_estadia_inicial', {
    p_clave: CLAVE_ADMIN, p_solicitud: '20000000-0000-4000-8000-000000000013', p_estadia_id: matching,
    p_habitacion_destino: 'VI-OTRA', p_motivo: 'No mover durante la preparación'
  });
  ok(!noMoveExact.ok && noMoveExact.error === 'inventario_inicial_ya_vinculada',
    'un check-in con número físico exacto no se puede mover a otro cuarto con la herramienta inicial');
  ok((await b.sql('select habilitado from private.inventario_config where id=1'))[0].habilitado === false
    && (await b.sql("select estado_operativo from private.habitaciones_fisicas where habitacion='VI-LIBRE'"))[0].estado_operativo === 'por_verificar',
    'el vínculo no activa el piloto ni declara que el destino esté limpio/disponible');
  const audit = (await b.sql(`select actor,motivo,habitacion_anterior,habitacion_nueva from private.inventario_vinculaciones_iniciales where solicitud=$1`, [solicitud]))[0];
  ok(audit.actor === 'Dueño' && audit.motivo === 'Conciliación física de fixture'
    && audit.habitacion_anterior === 'LEGACY-ROOM' && audit.habitacion_nueva === 'VI-LIBRE',
    'la vinculación deja actor, motivo y habitación anterior/nueva en auditoría');

  await b.sql('update private.estadias set anulada_en=now() where id=any($1::bigint[])', [ambiguous.map(x => x.id)]);
  const occupiedCandidate = (await b.llamar('admin_inventario_vinculaciones_iniciales', { p_clave: CLAVE_ADMIN })).candidatas
    ?.find(x => Number(x.estadia_id) === Number(busy));
  ok(occupiedCandidate?.destinos?.some(x => x.habitacion === 'VI-OCUPADA'),
    'la preparación permite confirmar en la misma tarjeta el check-in que ya ocupa esa habitación');
  const busyLinked = await b.llamar('admin_inventario_vincular_estadia_inicial', {
    p_clave: CLAVE_ADMIN, p_solicitud: '20000000-0000-4000-8000-000000000014', p_estadia_id: busy,
    p_habitacion_destino: 'VI-OCUPADA', p_motivo: 'Confirmación de ocupación existente'
  });
  ok(busyLinked.ok && busyLinked.habitacion === 'VI-OCUPADA',
    'el vínculo explícito no cambia una estadía activa que ya está en esa habitación');
  const noCandidates = await b.llamar('admin_inventario_vinculaciones_iniciales', { p_clave: CLAVE_ADMIN });
  ok(noCandidates.ok && noCandidates.abierto && noCandidates.candidatas.length === 0,
    'el dueño puede cerrar la preparación cuando todos los check-ins activos quedaron vinculados');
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
  const addedRoom = await b.llamar('admin_inventario_habitacion_guardar', {
    p_clave: CLAVE_ADMIN, p_habitacion: 'VI-POST', p_estado: 'por_verificar', p_motivo: null
  });
  const postAddList = await b.llamar('admin_inventario_vinculaciones_iniciales', { p_clave: CLAVE_ADMIN });
  const lateCandidate = postAddList.candidatas?.find(x => Number(x.estadia_id) === Number(late));
  const stayCountBeforeLateLink = (await b.sql('select count(*)::int n from private.estadias'))[0].n;
  const lateBefore = (await b.sql('select id,habitacion,monto::text monto,pago_hotel::text pago,fecha_cobro,noches from private.estadias where id=$1', [late]))[0];
  const lateCheckinBefore = (await b.sql('select id,estadia_id,habitacion from private.checkins where estadia_id=$1', [late]))[0];
  const lateLinked = await b.llamar('admin_inventario_vincular_estadia_inicial', {
    p_clave: CLAVE_ADMIN, p_solicitud: '20000000-0000-4000-8000-000000000009', p_estadia_id: late,
    p_habitacion_destino: 'VI-POST', p_motivo: 'Configurar habitación agregada'
  });
  const lateAfter = (await b.sql('select id,habitacion,monto::text monto,pago_hotel::text pago,fecha_cobro,noches from private.estadias where id=$1', [late]))[0];
  const lateCheckinAfter = (await b.sql('select id,estadia_id,habitacion from private.checkins where estadia_id=$1', [late]))[0];
  const postLinkConfig = (await b.sql('select habilitado,reservas_revisadas,vinculacion_inicial_cerrada from private.inventario_config where id=1'))[0];
  const postLinkRoom = (await b.sql("select estado_operativo from private.habitaciones_fisicas where habitacion='VI-POST'"))[0].estado_operativo;
  const stayCountAfterLateLink = (await b.sql('select count(*)::int n from private.estadias'))[0].n;
  ok(closed.ok && closed.abierto === false && closed.cerrada && addedRoom.ok
    && lateCandidate?.destinos?.some(x => x.habitacion === 'VI-POST')
    && lateLinked.ok && lateLinked.habitacion === 'VI-POST'
    && lateAfter.id === lateBefore.id && lateAfter.habitacion === 'VI-POST'
    && lateAfter.monto === lateBefore.monto && lateAfter.pago === lateBefore.pago
    && String(lateAfter.fecha_cobro) === String(lateBefore.fecha_cobro) && lateAfter.noches === lateBefore.noches
    && lateCheckinAfter.id === lateCheckinBefore.id && lateCheckinAfter.estadia_id === lateCheckinBefore.estadia_id
    && lateCheckinAfter.habitacion === 'VI-POST' && stayCountAfterLateLink === stayCountBeforeLateLink
    && postLinkRoom === 'por_verificar' && !postLinkConfig.habilitado && !postLinkConfig.reservas_revisadas
    && postLinkConfig.vinculacion_inicial_cerrada,
    'con el asistente cerrado, el dueño agrega y configura una habitación aparte, vinculando el check-in existente sin reabrir ni activar el piloto');

  // Corregir un número legado usa el padrón si existe, aunque el piloto siga OFF.
  // Dos huéspedes/estadías con el número 114: mover una a 208 deja la otra disponible.
  await b.exec(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por)
    values ('114','por_verificar',now(),'Fixture corrección'),('208','por_verificar',now(),'Fixture corrección'),
      ('209','por_verificar',now(),'Fixture corrección'),('210','por_verificar',now(),'Fixture corrección'),
      ('211','fuera_servicio',now(),'Fixture corrección'),('213','por_verificar',now(),'Fixture corrección'),
      ('214','por_verificar',now(),'Fixture corrección'),('215','por_verificar',now(),'Fixture corrección'),
      ('216','por_verificar',now(),'Fixture corrección'),('217','por_verificar',now(),'Fixture corrección');
    update private.inventario_config set habilitado=false where id=1;`);
  const ownerCorrectionKey = (await b.llamar('sesion_entrar', { p_clave: CLAVE_ADMIN })).token;
  const dup = await b.sql(`insert into private.estadias
      (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,categoria_id,noche_operativa,llegada_real)
    values ('114',84000,'ARS',1,'${day}'::date-1,'Fixture',64000,1,2,$1,$2,'${day}'::date-1,now()-interval '1 day'),
      ('114',56000,'ARS',1,'${day}'::date-1,'Fixture',56000,1,3,$1,$2,'${day}'::date-1,now()-interval '1 day') returning id`, [channel, category]);
  const dupeA = Number(dup[0].id);
  const dupeB = Number(dup[1].id);
  await b.sql(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
    values (82801,'{}'::jsonb,'{"aceptado":true}'::jsonb,'114',$1),
      (82802,'{}'::jsonb,'{"aceptado":true}'::jsonb,'114',$2)`, [dupeA, dupeB]);
  const linkedAnnotation = (await b.sql(`insert into private.reservas_anotadas
      (cargado_por,titular,fecha_ingreso,noches,habitacion,categoria_id,canal_id,huespedes_esperados,precio_efectivo,sena,estadia_id)
    values ('Fixture','Corrección vinculada sintética','${day}'::date-1,2,'114',$1,$2,1,84000,12000,$3) returning id`, [category, channel, dupeA]))[0].id;
  const ext = (await b.sql(`insert into private.estadia_extensiones(estadia_id,noches,monto,moneda,cobertura,cargado_por,salida_anterior)
    values ($1,1,18000,'ARS','cobro','Fixture',('${day}'::date-1)+2) returning id`, [dupeA]))[0].id;
  await b.sql(`insert into private.estadia_cobros(extension_id,estadia_id,monto,moneda,medio_pago_id,cargado_por)
    values ($1,$2,18000,'ARS',1,'Fixture')`, [ext, dupeA]);
  const dupBefore = (await b.sql(`select e.id,e.monto::text monto,e.pago_hotel::text pagado,e.fecha_cobro,e.noches,e.noche_operativa,e.huespedes_esperados,
      (select array_agg(c.id order by c.id)::text from private.checkins c where c.estadia_id=e.id) checkins,
      (select jsonb_agg(jsonb_build_object('id',c.id,'grupo',c.grupo,'datos',c.datos,'habilitado_por',c.habilitado_por) order by c.id)::text from private.checkins c where c.estadia_id=e.id) checkin_data,
      (select array_agg(x.id order by x.id)::text from private.estadia_extensiones x where x.estadia_id=e.id) extensiones,
      (select array_agg(c.id order by c.id)::text from private.estadia_cobros c where c.estadia_id=e.id) cobros
    from private.estadias e where e.id=$1`, [dupeA]))[0];
  const moveDup = await b.llamar('recepcion_estadia_habitacion_corregir', {
    p_clave: ownerCorrectionKey, p_id: dupeA, p_habitacion: '208'
  });
  const dupAfter = (await b.sql(`select e.id,e.habitacion,e.monto::text monto,e.pago_hotel::text pagado,e.fecha_cobro,e.noches,e.noche_operativa,e.huespedes_esperados,
      (select array_agg(c.id order by c.id)::text from private.checkins c where c.estadia_id=e.id) checkins,
      (select jsonb_agg(jsonb_build_object('id',c.id,'grupo',c.grupo,'datos',c.datos,'habilitado_por',c.habilitado_por) order by c.id)::text from private.checkins c where c.estadia_id=e.id) checkin_data,
      (select array_agg(x.id order by x.id)::text from private.estadia_extensiones x where x.estadia_id=e.id) extensiones,
      (select array_agg(c.id order by c.id)::text from private.estadia_cobros c where c.estadia_id=e.id) cobros
    from private.estadias e where e.id=$1`, [dupeA]))[0];
  const annAfter = (await b.sql('select habitacion,estadia_id,fecha_ingreso,noches,precio_efectivo::text precio,sena::text sena from private.reservas_anotadas where id=$1', [linkedAnnotation]))[0];
  const dupSame = ['monto','pagado','fecha_cobro','noches','noche_operativa','huespedes_esperados','checkins','checkin_data','extensiones','cobros'].every(k => String(dupBefore[k]) === String(dupAfter[k]));
  const annSame = annAfter.habitacion === '208' && Number(annAfter.estadia_id) === dupeA
    && new Date(annAfter.fecha_ingreso).toISOString().slice(0,10) === new Date(new Date(`${day}T00:00:00Z`).getTime() - 86400000).toISOString().slice(0,10)
    && annAfter.noches === 2 && Number(annAfter.precio) === 84000 && Number(annAfter.sena) === 12000;
  ok(moveDup.ok && moveDup.habitacion === '208' && dupAfter.id === dupeA && dupAfter.habitacion === '208'
    && dupSame && annSame,
    'con padrón y piloto apagado, el dueño corrige 114→208 sin duplicar ni alterar identidad, fechas, extensión o pagos');
  const still114 = (await b.sql('select habitacion from private.estadias where id=$1', [dupeB]))[0].habitacion;
  ok(still114 === '114', 'el segundo check-in legado permanece en 114, listo para su vínculo inicial explícito');

  const busyOld = (await b.sql(`insert into private.estadias
      (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
    values ('209',0,'ARS',1,'${day}'::date-20,'Fixture',0,1,1,$1,'${day}'::date-20,now()-interval '20 days') returning id`, [channel]))[0].id;
  await b.sql(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
    values (82803,'{}'::jsonb,'{"aceptado":true}'::jsonb,'209',$1)`, [busyOld]);
  const busyRejected = await b.llamar('recepcion_estadia_habitacion_corregir', {
    p_clave: ownerCorrectionKey, p_id: dupeB, p_habitacion: '209'
  });
  ok(busyRejected.error === 'habitacion_ocupada' && (await b.sql('select habitacion,salio_en from private.estadias where id=$1', [busyOld]))[0].habitacion === '209'
    && (await b.sql('select salio_en from private.estadias where id=$1', [busyOld]))[0].salio_en == null,
    'un check-in activo con fecha prevista vencida sigue bloqueando 209; no se inventa ni registra su salida');
  const blockedRejected = await b.llamar('recepcion_estadia_habitacion_corregir', {
    p_clave: ownerCorrectionKey, p_id: dupeB, p_habitacion: '211'
  });
  ok(blockedRejected.error === 'inventario_fuera_servicio'
    && (await b.sql('select habitacion from private.estadias where id=$1', [dupeB]))[0].habitacion === '114',
    'la corrección a una habitación bloqueada se rechaza sin cambiar la estadía');
  const blockedRoom = (await b.sql("select id from private.habitaciones_fisicas where habitacion='216'"))[0].id;
  await b.sql(`insert into private.habitaciones_mantenimiento
      (habitacion_id,inicia,termina,gravedad,bloquea_oferta,detalle,creado_por)
    values ($1,now()+interval '1 hour',now()+interval '3 hours','grave',true,'Mantenimiento sintético','Fixture')`, [blockedRoom]);
  const maintenanceRejected = await b.llamar('recepcion_estadia_habitacion_corregir', {
    p_clave: ownerCorrectionKey, p_id: dupeB, p_habitacion: '216'
  });
  ok(maintenanceRejected.error === 'inventario_mantenimiento'
    && (await b.sql('select habitacion from private.estadias where id=$1', [dupeB]))[0].habitacion === '114',
    'un mantenimiento grave vigente también bloquea destino sin cambiar la estadía');
  const missingRejected = await b.llamar('recepcion_estadia_habitacion_corregir', {
    p_clave: ownerCorrectionKey, p_id: dupeB, p_habitacion: '212'
  });
  ok(missingRejected.error === 'inventario_habitacion_desconocida'
    && (await b.sql('select habitacion from private.estadias where id=$1', [dupeB]))[0].habitacion === '114',
    'con padrón presente el servidor rechaza destino inexistente sin cambio parcial');
  await b.sql(`insert into private.reservas_anotadas
      (cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,huespedes_esperados,precio_efectivo,sena)
    values ('Fixture','Cruce futuro sintético','${day}',2,'213',$1,1,0,0)`, [channel]);
  const overlapRejected = await b.llamar('recepcion_estadia_habitacion_corregir', {
    p_clave: ownerCorrectionKey, p_id: dupeB, p_habitacion: '213'
  });
  ok(overlapRejected.error === 'inventario_reserva_conflicto'
    && (await b.sql('select habitacion from private.estadias where id=$1', [dupeB]))[0].habitacion === '114',
    'un intervalo de reserva anotada conocido que se cruza rechaza la corrección y conserva el dato anterior');
  ok(textoCodigo(overlapRejected.error) === 'El intervalo de la habitación se superpone con otra reserva. No se guardó ningún cambio.',
    'la interfaz explica el cruce sin atribuirlo a una extensión ni revelar datos de otra reserva');
  ok(textoCodigo('inventario_movimiento_requiere_operacion_owner').includes('Mover habitación')
    && textoCodigo('inventario_movimiento_requiere_operacion_owner').includes('No se guardó ningún cambio'),
    'la interfaz orienta al flujo owner-only sin mostrar información ajena');
  await b.sql(`insert into private.estadias
      (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa)
    values ('215',0,'ARS',1,'${day}','Fixture',0,1,null,$1,'${day}')`, [channel]);
  const unknownRejected = await b.llamar('recepcion_estadia_habitacion_corregir', {
    p_clave: ownerCorrectionKey, p_id: dupeB, p_habitacion: '215'
  });
  ok(unknownRejected.error === 'disponibilidad_desconocida'
    && (await b.sql('select habitacion from private.estadias where id=$1', [dupeB]))[0].habitacion === '114',
    'una estadía relevante sin intervalo verificable no se trata como destino libre');

  const historical = (await b.sql(`insert into private.estadias
      (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,salio_en)
    values ('217',0,'ARS',1,'${day}'::date-12,'Fixture',0,1,1,$1,'${day}'::date-12,now()-interval '2 days') returning id`, [channel]))[0].id;
  const pastNoOverlap = await b.llamar('recepcion_estadia_habitacion_corregir', {
    p_clave: ownerCorrectionKey, p_id: dupeB, p_habitacion: '217'
  });
  ok(pastNoOverlap.ok && (await b.sql('select id from private.estadias where id=$1 and habitacion=\'217\'', [dupeB])).length === 1
    && (await b.sql('select salio_en from private.estadias where id=$1', [historical]))[0].salio_en != null,
    'un checkout histórico efectivo anterior no se trata como una ocupación actual ni bloquea la corrección');

  const raceRooms = await b.sql(`insert into private.estadias
      (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
    values ('RACE-A',0,'ARS',1,'${day}','Fixture',0,1,2,$1,'${day}',now()),
      ('RACE-B',0,'ARS',1,'${day}','Fixture',0,1,2,$1,'${day}',now()) returning id`, [channel]);
  await b.sql(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por)
    values ('RACE-A','por_verificar',now(),'Fixture corrección'),('RACE-B','por_verificar',now(),'Fixture corrección'),('RACE-T','por_verificar',now(),'Fixture corrección')`);
  await b.sql(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
    values (82804,'{}'::jsonb,'{"aceptado":true}'::jsonb,'RACE-A',$1),
      (82805,'{}'::jsonb,'{"aceptado":true}'::jsonb,'RACE-B',$2)`, [raceRooms[0].id, raceRooms[1].id]);
  const race = await Promise.all(raceRooms.map(x => b.llamar('recepcion_estadia_habitacion_corregir', {
    p_clave: ownerCorrectionKey, p_id: Number(x.id), p_habitacion: 'RACE-T'
  })));
  const raceOccupied = (await b.sql(`select count(*)::int n from private.estadias e
    where e.habitacion='RACE-T' and e.salio_en is null and e.anulada_en is null
      and exists(select 1 from private.checkins_activos c where c.estadia_id=e.id)`))[0].n;
  ok(race.filter(x => x.ok).length === 1 && race.filter(x => x.error === 'habitacion_ocupada').length === 1 && raceOccupied === 1,
    'dos correcciones concurrentes al mismo destino se serializan; solo una ocupa RACE-T');
} catch (e) {
  console.error('ERROR prueba vinculación inicial:', e?.message ?? e);
  fallas++;
} finally { await b.cerrar(); }
if (fallas) process.exit(1);
console.log('Pruebas sintéticas de vinculación inicial: OK');
