// Synthetic only: verifies extension-over-incoming-reservation behavior in PGlite.
import { iniciarBackend, CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION } from './backend-local.mjs';
process.env.INVENTARIO_PREVIEW = '1';
const b = await iniciarBackend({ puerto: 0, estadias: true });
let fallas = 0;
let stage='inicio';
const ok = (v, m) => { console.log(`${v ? 'OK    ' : 'FALLA '}${m}`); if (!v) fallas++; };
try {
  await b.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const day = (await b.sql("select (now() at time zone 'America/Argentina/Buenos_Aires')::date::text d"))[0].d;
  const channel = (await b.sql("select id from private.catalogo where tipo='canal' and nombre='Directo' limit 1"))[0].id;
  const base = (await b.sql(`insert into private.estadias
    (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
    values ('EP-A',64000,'ARS',1,'${day}','Fixture',64000,1,1,$1,'${day}',now()-interval '2 hours') returning id`,[channel]))[0].id;
  const checkin = (await b.sql(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
    values (82901,'{"nombre":"Ficticio","apellido":"QA"}'::jsonb,'{"aceptado":true}'::jsonb,'EP-A',$1) returning id`,[base]))[0].id;
  const ann = (await b.sql(`insert into private.reservas_anotadas
    (cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,huespedes_esperados,precio_efectivo,sena)
    values ('Fixture','Reserva futura ficticia','${day}'::date+2,1,'EP-A',$1,1,30000,0) returning id`,[channel]))[0].id;
  await b.exec(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por)
    values ('EP-A','ocupada',now(),'Fixture'),('EP-B','lista',now(),'Fixture'),('EP-C','lista',now(),'Fixture');
    update private.inventario_config set habilitado=true,padron_confirmado=true,reservas_revisadas=true,
      cobertura_desde='${day}'::date-30,cobertura_hasta_exclusiva='${day}'::date+120 where id=1;`);

  const before = (await b.sql(`select id,habitacion,fecha_ingreso,noches,precio_efectivo::text precio,sena::text sena,estadia_id
    from private.reservas_anotadas where id=$1`,[ann]))[0];
  const extension = await b.llamar('recepcion_estadia_extender', {
    p_clave: CLAVE_RECEPCION,p_id:base,p_noches:2,p_monto:0,p_medio_pago:null,
    p_nota:'Extensión sintética',p_cobertura:'cubierta',p_cobrar:false,p_cobrado_en:null
  });
  const pendingRows = await b.sql(`select id,estado,extension_id,habitacion_origen from private.inventario_reubicaciones_pendientes where reserva_anotada_id=$1`,[ann]);
  const after = (await b.sql(`select id,habitacion,fecha_ingreso,noches,precio_efectivo::text precio,sena::text sena,estadia_id
    from private.reservas_anotadas where id=$1`,[ann]))[0];
  const expectedExit=(await b.sql("select ($1::date+3)::text salida",[day]))[0].salida;
  const actualExit=(await b.sql('select private.estadia_salida($1)::text salida',[base]))[0].salida;
  ok(extension.ok && actualExit===expectedExit, 'la recepción guarda la extensión y la salida prevista se amplía exactamente dos noches');
  ok(pendingRows.length===1 && pendingRows[0].estado==='pendiente' && pendingRows[0].habitacion_origen==='EP-A',
    'una reserva entrante afectada queda marcada para reubicar en su habitación original');
  ok(JSON.stringify(before)===JSON.stringify(after), 'la reserva entrante conserva habitación, fechas, identidad, tarifa y seña hasta la decisión del dueño');
  ok((await b.sql('select count(*)::int n from private.checkins where estadia_id=$1',[base]))[0].n===1,
    'la extensión no crea ni elimina el check-in existente');

  let editBlocked=false;
  try { await b.sql("update private.reservas_anotadas set habitacion='EP-C' where id=$1",[ann]); }
  catch(e) { editBlocked=String(e.message).includes('inventario_reubicacion_pendiente'); }
  ok(editBlocked && (await b.sql('select habitacion from private.reservas_anotadas where id=$1',[ann]))[0].habitacion==='EP-A',
    'el servidor bloquea cambios ordinarios de habitación mientras la anotada espera reubicación');

  const ownerList = await b.llamar('admin_inventario_reubicaciones_pendientes',{p_clave:CLAVE_ADMIN});
  const receptionList = await b.llamar('admin_inventario_reubicaciones_pendientes',{p_clave:CLAVE_RECEPCION});
  const receptionCount = await b.llamar('recepcion_extension_reubicaciones_pendientes',{p_clave:CLAVE_RECEPCION,p_estadia_id:base});
  ok(ownerList.ok && ownerList.pendientes?.length===1 && !JSON.stringify(ownerList).includes('Ficticio'),
    'el dueño ve la tarea sin datos de huéspedes');
  ok(!receptionList.ok && ['clave_incorrecta','sin_permiso'].includes(receptionList.error), 'recepción no puede listar ni reasignar pendientes de dueño');
  ok(receptionCount.ok && receptionCount.cantidad===1, 'recepción recibe solo el conteo de entradas afectadas');
  const configBeforeDisable=(await b.sql('select padron_confirmado,reservas_revisadas,cobertura_desde::text desde,cobertura_hasta_exclusiva::text hasta from private.inventario_config where id=1'))[0];
  let disableError='';
  try {
    await b.llamar('admin_inventario_config_guardar',{p_clave:CLAVE_ADMIN,p_habilitado:false,
      p_padron_confirmado:configBeforeDisable.padron_confirmado,p_reservas_revisadas:configBeforeDisable.reservas_revisadas,
      p_cobertura_desde:configBeforeDisable.desde,p_cobertura_hasta_exclusiva:configBeforeDisable.hasta,p_por_verificar_revisado:true});
  } catch(e) { disableError=String(e.message); }
  const afterDisable=(await b.sql('select habilitado from private.inventario_config where id=1'))[0];
  const ownerPendingAfterDisable=await b.llamar('admin_inventario_reubicaciones_pendientes',{p_clave:CLAVE_ADMIN});
  ok(disableError.includes('inventario_reubicaciones_pendientes')&&afterDisable.habilitado
      &&ownerPendingAfterDisable.ok&&ownerPendingAfterDisable.pendientes?.length===1,
    'el servidor rechaza apagar inventario mientras deja una reubicación y asegura que el dueño todavía la vea');

  await b.sql("select set_config('app.inventario_anotada_id',$1,false)",[String(ann)]);
  let blocked=false;
  try {
    await b.sql(`insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa)
      values ('EP-A',30000,'ARS',1,'${day}','Fixture',0,1,1,$1,'${day}'::date+2)`,[channel]);
  } catch(e) { blocked=String(e.message).includes('inventario_reubicacion_pendiente'); }
  await b.sql("select set_config('app.inventario_anotada_id','',false)");
  if (!blocked) console.log('DEBUG insert guard did not reject pending check-in');
  ok(blocked, 'el servidor bloquea check-in de la anotada pendiente sin tocarla');

  const now = new Date(`${day}T12:00:00-03:00`).toISOString();
  const remindersOff=await b.sql('select private.inventario_reubicaciones_avisar($1::timestamptz) r',[now]);
  ok(remindersOff[0].r.motivo==='apagado'&&remindersOff[0].r.avisos===0,
    'el aviso queda apagado mientras el recordatorio compartido no esté habilitado');
  await b.exec(`update private.salidas_recordatorios_config set habilitado=true where id=1;
    update private.push_config set url=null,secreto=null where id=1;`);
  const ownerSession=await b.llamar('sesion_entrar',{p_clave:CLAVE_ADMIN,p_etiqueta:'Fixture dueño'});
  const receptionSession=await b.llamar('sesion_entrar',{p_clave:CLAVE_RECEPCION,p_etiqueta:'Fixture recepción'});
  for (const s of [
    {session:ownerSession,role:'admin',endpoint:'https://fixture.invalid/owner'},
    {session:receptionSession,role:'recepcion',endpoint:'https://fixture.invalid/reception'}
  ]) {
    await b.sql(`insert into private.push_suscripciones(sesion_hash,usuario_id,alias,rol,endpoint,p256dh,auth,agente)
      values(encode(extensions.digest($1,'sha256'),'hex'),$2,$3,$4,$5,$6,$7,$8)`,
      [s.session.token,s.role==='admin'?91001:91002,s.role==='admin'?'Fixture dueño':'Fixture recepción',s.role,s.endpoint,'B'.repeat(40),'A'.repeat(16),'Fixture sintético']);
  }
  ok((await b.sql('select url,secreto from private.push_config where id=1'))[0].url===null,
    'las pruebas de aviso usan transporte de push desconectado y no envían nada real');
  const firstNotice = await b.sql('select private.inventario_reubicaciones_avisar($1::timestamptz) r',[now]);
  const sameDay = await b.sql('select private.inventario_reubicaciones_avisar($1::timestamptz) r',[now]);
  const tomorrow = await b.sql('select private.inventario_reubicaciones_avisar($1::timestamptz) r',[new Date(new Date(now).getTime()+86400000).toISOString()]);
  ok(firstNotice[0].r.avisos===1 && sameDay[0].r.avisos===0 && tomorrow[0].r.avisos===1,
    'aviso simulado al dueño deduplica por día de Buenos Aires y reintenta al día siguiente');
  const ingresoHoyAt=new Date(Date.parse(`${day}T12:00:00-03:00`)+2*86400000);
  const ingresoHoy=await b.sql('select private.inventario_reubicaciones_avisar($1::timestamptz) r',[ingresoHoyAt.toISOString()]);
  const ingresoHoyDuplicado=await b.sql('select private.inventario_reubicaciones_avisar($1::timestamptz) r',[ingresoHoyAt.toISOString()]);
  const avisosPush=await b.sql(`select titulo,cuerpo,destinos from private.push_cola
    where titulo in ('Reserva pendiente de reubicar','Reubicación pendiente · ingreso hoy') order by id`);
  ok(ingresoHoy[0].r.avisos===1 && ingresoHoyDuplicado[0].r.avisos===0,
    'el día del ingreso se genera un único aviso prioritario inmediato');
  ok((await b.sql('select count(*)::int n from private.inventario_reubicacion_avisos where reubicacion_id=$1',[pendingRows[0].id]))[0].n===3,
    'el registro de avisos conserva una única fila por día sintético');
  ok(avisosPush.length===3 && avisosPush.every(x=>x.destinos===1)
    && avisosPush.some(x=>x.titulo==='Reubicación pendiente · ingreso hoy')
    && avisosPush.every(x=>!x.cuerpo.includes('Ficticio')&&!x.cuerpo.includes('QA')),
    'la cola sintética se dirige solo al perfil owner, incluye referencia/ habitación y no contiene nombres');

  const resolved = await b.llamar('admin_inventario_reubicacion_resolver',{
    p_clave:CLAVE_ADMIN,p_solicitud:'20000000-0000-4000-8000-000000000031',
    p_reubicacion_id:pendingRows[0].id,p_habitacion_destino:'EP-B',p_motivo:'Reasignación sintética confirmada'
  });
  const resolvedAnn = (await b.sql('select habitacion,fecha_ingreso,noches,precio_efectivo::text precio,sena::text sena from private.reservas_anotadas where id=$1',[ann]))[0];
  ok(resolved.ok && resolved.habitacion==='EP-B', 'el dueño puede reubicar la entrante con confirmación y motivo');
  ok(resolvedAnn.habitacion==='EP-B' && String(resolvedAnn.fecha_ingreso)===String(before.fecha_ingreso)
    && resolvedAnn.noches===before.noches && resolvedAnn.precio===before.precio && resolvedAnn.sena===before.sena,
    'la reubicación cambia solo la habitación física, no fechas, tarifa ni seña');
  const repeat = await b.llamar('admin_inventario_reubicacion_resolver',{
    p_clave:CLAVE_ADMIN,p_solicitud:'20000000-0000-4000-8000-000000000031',
    p_reubicacion_id:pendingRows[0].id,p_habitacion_destino:'EP-B',p_motivo:'Reasignación sintética confirmada'
  });
  ok(repeat.ok && repeat.habitacion==='EP-B', 'la solicitud repetida devuelve el resultado idempotente sin mover de nuevo');
  const laterNotice = await b.sql('select private.inventario_reubicaciones_avisar($1::timestamptz) r',[new Date(new Date(now).getTime()+259200000).toISOString()]);
  ok(laterNotice[0].r.avisos===0, 'al reubicar, cesan los avisos diarios');

  // Half-day extension to 16:00 overlaps an incoming annotated booking that
  // arrives at 14:00 today. It must use the same pending owner workflow.
  stage='preparar fixture con piloto apagado';
  await b.sql('update private.inventario_config set habilitado=false where id=1');
  stage='alta habitación sintética EP-H';
  await b.exec(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por)
    values('EP-H','ocupada',now(),'Fixture');
    update private.media_jornada_config set habilitada=true where id=1;`);
  stage='alta estadía EP-H';
  const halfStay=(await b.sql(`insert into private.estadias
    (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
    values('EP-H',51000,'ARS',1,'${day}'::date-1,'Fixture',0,1,1,$1,'${day}'::date-1,('${day}'::date-1+time '14:00') at time zone 'America/Argentina/Buenos_Aires') returning id`,[channel]))[0].id;
  stage='check-in existente EP-H';
  await b.sql(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
    values(82902,'{"nombre":"Huesped sintético"}'::jsonb,'{"aceptado":true}'::jsonb,'EP-H',$1)`,[halfStay]);
  stage='alta anotada entrante fixture';
  const halfAnn=(await b.sql(`insert into private.reservas_anotadas
    (cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,huespedes_esperados,precio_efectivo,sena)
    values('Fixture','Reserva media jornada sintética','${day}'::date,1,'EP-H',$1,1,27000,3000) returning id`,[channel]))[0].id;
  stage='reactivar inventario fixture';
  await b.sql('update private.inventario_config set habilitado=true where id=1');
  const halfBefore=(await b.sql(`select id,habitacion,fecha_ingreso,noches,precio_efectivo::text precio,sena::text sena,estadia_id
    from private.reservas_anotadas where id=$1`,[halfAnn]))[0];
  stage='extensión media jornada';
  const halfExtension=await b.llamar('recepcion_media_jornada',{
    p_clave:CLAVE_RECEPCION,p_id:halfStay,p_hora:'16:00',p_monto:23000,p_moneda:'ARS',p_nota:'Cruce sintético con anotada'
  });
  const halfPending=(await b.sql(`select id,estado,extension_id,habitacion_origen from private.inventario_reubicaciones_pendientes where reserva_anotada_id=$1`,[halfAnn]))[0];
  const halfAfter=(await b.sql(`select id,habitacion,fecha_ingreso,noches,precio_efectivo::text precio,sena::text sena,estadia_id
    from private.reservas_anotadas where id=$1`,[halfAnn]))[0];
  const halfState=(await b.sql(`select private.estadia_salida($1)::text salida,private.estadia_hora_salida($1)::text hora,
      e.monto::text monto,e.pago_hotel::text pago,e.noches,
      (select count(*)::int from private.checkins c where c.estadia_id=e.id) checkins
    from private.estadias e where e.id=$1`,[halfStay]))[0];
  ok(halfExtension.ok && String(halfExtension.salida_hora).startsWith('16:00') && halfPending?.estado==='pendiente'
      && Number(halfPending.extension_id)===Number(halfExtension.id) && halfPending.habitacion_origen==='EP-H',
    `media jornada guarda la extensión y crea una pendiente de reubicar para la anotada que entra hoy (${halfExtension.error ?? 'ok'})`);
  ok(JSON.stringify(halfBefore)===JSON.stringify(halfAfter),
    'la media jornada no cambia habitación, fecha, noches, precio, seña ni vínculo de la reserva entrante');
  ok(halfState.salida===day && halfState.hora==='16:00:00' && halfState.noches===1
      && Number(halfState.monto)===51000 && Number(halfState.pago)===0 && halfState.checkins===1,
    'media jornada conserva identidad, tarifa original, check-in y fecha operativa, solo cambia la hora efectiva prevista');
  const halfCheckout=await b.llamar('recepcion_salida_marcar',{p_clave:CLAVE_RECEPCION,p_id:halfStay,p_salio:true});
  const halfClean=await b.llamar('operacion_habitacion_limpieza_confirmar',{p_clave:CLAVE_RECEPCION,p_estadia_id:halfStay,p_nota:'Limpieza sintética de recambio'});
  ok(halfCheckout.ok && halfClean.ok,'se prueba el guard de reubicación después de registrar salida y limpieza de fixture');
  let halfCheckinError='';
  try {
    await b.sql('update private.checkin_config set activo=true where id=1');
    const halfCategory=(await b.sql("select id from private.catalogo where tipo='categoria' and nombre='Doble' limit 1"))[0].id;
    const halfCheckin=await b.llamar('recepcion_llegada_iniciar',{
      p_clave:CLAVE_RECEPCION,p_id:halfAnn,p_habitacion:'EP-H',p_monto:27000,p_moneda:'ARS',p_medio_pago:1,
      p_fecha:day,p_pago_hotel:0,p_fecha_sena:null,p_noches:1,p_canal:channel,p_categoria:halfCategory,p_huespedes:1
    });
    halfCheckinError=String(halfCheckin?.error ?? '');
  } catch(e) { halfCheckinError=String(e.message); }
  ok(halfCheckinError.includes('inventario_reubicacion_pendiente')
      && (await b.sql('select estadia_id from private.reservas_anotadas where id=$1',[halfAnn]))[0].estadia_id==null,
    'el check-in de la entrante sigue bloqueado hasta que el dueño la reubique');
  const halfNow=await b.sql('select private.inventario_reubicaciones_avisar($1::timestamptz) r',[now]);
  const halfSameDay=await b.sql('select private.inventario_reubicaciones_avisar($1::timestamptz) r',[now]);
  const halfPendingNotice=(await b.sql(`select titulo,cuerpo,destinos from private.push_cola where titulo='Reubicación pendiente · ingreso hoy' order by id desc limit 1`))[0];
  ok(halfNow[0].r.avisos===1 && halfSameDay[0].r.avisos===0
      && halfPendingNotice?.destinos===1 && !halfPendingNotice.cuerpo.includes('sintético'),
    'media jornada reutiliza el aviso prioritario inmediato, deduplicado por día y sin PII');
  const halfResolved=await b.llamar('admin_inventario_reubicacion_resolver',{
    p_clave:CLAVE_ADMIN,p_solicitud:'20000000-0000-4000-8000-000000000032',
    p_reubicacion_id:halfPending.id,p_habitacion_destino:'EP-C',p_motivo:'Reubicación sintética por media jornada'
  });
  const halfAfterMove=(await b.sql('select habitacion,fecha_ingreso,noches,precio_efectivo::text precio,sena::text sena,estadia_id from private.reservas_anotadas where id=$1',[halfAnn]))[0];
  const halfResolvedNotice=await b.sql('select private.inventario_reubicaciones_avisar($1::timestamptz) r',[new Date(new Date(now).getTime()+86400000).toISOString()]);
  ok(halfResolved.ok && halfAfterMove.habitacion==='EP-C' && String(halfAfterMove.fecha_ingreso)===String(halfBefore.fecha_ingreso)
      && halfAfterMove.noches===halfBefore.noches && halfAfterMove.precio===halfBefore.precio && halfAfterMove.sena===halfBefore.sena
      && halfAfterMove.estadia_id==null && halfResolvedNotice[0].r.avisos===0,
    'al reubicarla, cesan avisos y se conserva la reserva entrante sin iniciar check-in');

  stage='preparar dos extensiones superpuestas y tarea reversible';
  await b.sql('update private.inventario_config set habilitado=false where id=1');
  await b.exec(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por)
    values('EP-X','ocupada',now(),'Fixture'),('EP-Z','lista',now(),'Fixture');`);
  const cancelStay=(await b.sql(`insert into private.estadias
    (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
    values('EP-X',72000,'ARS',1,'${day}'::date-1,'Fixture',0,1,1,$1,'${day}'::date-1,('${day}'::date-1+time '14:00') at time zone 'America/Argentina/Buenos_Aires') returning id`,[channel]))[0].id;
  await b.sql(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
    values(82903,'{"nombre":"Prueba ficticia"}'::jsonb,'{"aceptado":true}'::jsonb,'EP-X',$1)`,[cancelStay]);
  const cancelAnn=(await b.sql(`insert into private.reservas_anotadas
    (cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,huespedes_esperados,precio_efectivo,sena)
    values('Fixture','Reserva reubicable sintética','${day}'::date+1,2,'EP-X',$1,1,41000,2000) returning id`,[channel]))[0].id;
  await b.sql('update private.inventario_config set habilitado=true where id=1');
  const extOne=await b.llamar('recepcion_estadia_extender',{p_clave:CLAVE_RECEPCION,p_id:cancelStay,p_noches:2,p_monto:0,
    p_medio_pago:null,p_nota:'Primera extensión sintética',p_cobertura:'cubierta',p_cobrar:false,p_cobrado_en:null});
  const extTwo=await b.llamar('recepcion_estadia_extender',{p_clave:CLAVE_RECEPCION,p_id:cancelStay,p_noches:1,p_monto:0,
    p_medio_pago:null,p_nota:'Segunda extensión sintética',p_cobertura:'cubierta',p_cobrar:false,p_cobrado_en:null});
  const pendingTwo=(await b.sql('select id,extension_id,estado from private.inventario_reubicaciones_pendientes where reserva_anotada_id=$1',[cancelAnn]))[0];
  const annBeforeTwo=(await b.sql('select id,habitacion,fecha_ingreso,noches,precio_efectivo::text precio,sena::text sena,estadia_id from private.reservas_anotadas where id=$1',[cancelAnn]))[0];
  ok(extOne.ok&&extTwo.ok&&pendingTwo?.estado==='pendiente'&&Number(pendingTwo.extension_id)===Number(extTwo.id),
    'dos extensiones válidas conservan la tarea pendiente asociada a la última extensión activa');
  const cancelTwo=await b.llamar('admin_extension_anular',{p_clave:CLAVE_ADMIN,p_id:extTwo.id,p_anular:true});
  const stillPendingOne=(await b.sql('select estado,extension_id from private.inventario_reubicaciones_pendientes where id=$1',[pendingTwo.id]))[0];
  ok(cancelTwo.ok&&stillPendingOne.estado==='pendiente'&&Number(stillPendingOne.extension_id)===Number(extOne.id),
    'anular la segunda extensión no desbloquea la entrante mientras la primera todavía la cruza');
  const cancelOne=await b.llamar('admin_extension_anular',{p_clave:CLAVE_ADMIN,p_id:extOne.id,p_anular:true});
  const noOverlap=(await b.sql('select estado from private.inventario_reubicaciones_pendientes where id=$1',[pendingTwo.id]))[0];
  const noActive=await b.llamar('admin_inventario_reubicaciones_pendientes',{p_clave:CLAVE_ADMIN});
  ok(cancelOne.ok&&noOverlap.estado==='cancelada'&&noActive.pendientes?.length===0,
    'al anular la última extensión que cruzaba, la tarea deja de bloquear y el dueño ya no la ve pendiente');
  const restoreOne=await b.llamar('admin_extension_anular',{p_clave:CLAVE_ADMIN,p_id:extOne.id,p_anular:false});
  const restoredPending=(await b.sql('select estado,extension_id from private.inventario_reubicaciones_pendientes where id=$1',[pendingTwo.id]))[0];
  ok(restoreOne.ok&&restoredPending.estado==='pendiente'&&Number(restoredPending.extension_id)===Number(extOne.id),
    'restaurar una extensión vuelve a marcar pendiente la reserva si el cruce reaparece');
  const movedAfterRestore=await b.llamar('admin_inventario_reubicacion_resolver',{p_clave:CLAVE_ADMIN,
    p_solicitud:'20000000-0000-4000-8000-000000000033',p_reubicacion_id:pendingTwo.id,p_habitacion_destino:'EP-Z',p_motivo:'Reubicación sintética antes de restaurar otra extensión'});
  const movedRow=(await b.sql('select estado from private.inventario_reubicaciones_pendientes where id=$1',[pendingTwo.id]))[0];
  const movedAnn=(await b.sql('select id,habitacion,fecha_ingreso,noches,precio_efectivo::text precio,sena::text sena,estadia_id from private.reservas_anotadas where id=$1',[cancelAnn]))[0];
  const restoreTwo=await b.llamar('admin_extension_anular',{p_clave:CLAVE_ADMIN,p_id:extTwo.id,p_anular:false});
  const afterRestoreMoved=(await b.sql('select estado,habitacion_destino from private.inventario_reubicaciones_pendientes where id=$1',[pendingTwo.id]))[0];
  ok(movedAfterRestore.ok&&movedRow.estado==='reubicada'&&movedAnn.habitacion==='EP-Z'
      &&String(movedAnn.fecha_ingreso)===String(annBeforeTwo.fecha_ingreso)&&movedAnn.noches===annBeforeTwo.noches
      &&movedAnn.precio===annBeforeTwo.precio&&movedAnn.sena===annBeforeTwo.sena&&movedAnn.estadia_id==null,
    'resolver la reubicación cambia solo habitación, conserva datos y deja estado final reubicada');
  ok(restoreTwo.ok&&afterRestoreMoved.estado==='reubicada'&&afterRestoreMoved.habitacion_destino==='EP-Z',
    'restaurar otra extensión después de confirmar la reubicación nunca la revierte');

} catch (e) {
  console.error('ERROR prueba extensión pendiente:', stage, e?.message ?? e);
  fallas++;
} finally { await b.cerrar(); }
if (fallas) process.exit(1);
console.log('Pruebas sintéticas de extensión pendiente y reubicación: OK');
