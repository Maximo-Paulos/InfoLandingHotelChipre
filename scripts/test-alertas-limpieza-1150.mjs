// Prueba sintética de avisos de recambio y 11:50 en PGlite desechable.
process.env.INVENTARIO_PREVIEW = '1';
const { iniciarBackend, SQL_RECEPCION, CLAVE_RECEPCION } = await import('./backend-local.mjs');
import fs from 'node:fs';
const b = await iniciarBackend({ puerto: 0, estadias: true });
let failures = 0;
const ok = (c, m) => { console.log(`${c ? 'OK    ' : 'FALLA '}${m}`); if (!c) failures++; };
const scalar = async (q, p=[]) => (await b.sql(q,p))[0];
try {
  const migration=fs.readFileSync(new URL('../supabase/migrations/20261217040000_alertas_limpieza_y_checkout_1150.sql', import.meta.url),'utf8');
  await b.exec(migration);
  await b.exec(migration);
  ok(!(await scalar("select (select habilitado from private.salidas_recordatorios_config where id=1) or (select habilitado from private.inventario_config where id=1) as apagado")).apagado,
    'la migration no prende notificaciones ni inventario por sí sola');
  const hoy = new Date((await scalar("select (now() at time zone 'America/Argentina/Buenos_Aires')::date d")).d).toISOString().slice(0,10);
  const manana = new Date((await scalar("select ((now() at time zone 'America/Argentina/Buenos_Aires')::date+1) d")).d).toISOString().slice(0,10);
  await b.sql(SQL_RECEPCION,[CLAVE_RECEPCION]);
  const roomId=(await scalar(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por)
    values('FX-1150','falta_limpiar',now(),'fixture') returning id`)).id;
  await b.exec(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por)
      values('FX-AYER','falta_limpiar',now(),'fixture');`);
  const uid=(await scalar("select id from private.usuarios where lower(alias)=lower('Recepción') limit 1")).id;
  await b.sql("insert into private.sesiones(token_hash,rol,vence,usuario_id) values($1,'recepcion',now()+interval '1 day',$2)",['f'.repeat(64),uid]);
  await b.sql("insert into private.push_suscripciones(sesion_hash,usuario_id,alias,rol,endpoint,p256dh,auth,agente) values($1,$2,'Recepción','recepcion','https://push.invalid/synthetic',repeat('a',48),repeat('b',16),'fixture')",['f'.repeat(64),uid]);
  await b.exec(`update private.salidas_recordatorios_config set habilitado=true where id=1;
    update private.push_config set url=null,secreto=null where id=1;
    insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
      values('FX-1150',0,'ARS',1,current_date,'fixture',0,1,1,1,current_date-1,now()-interval '1 day');
    update private.estadias set salio_en=((now() at time zone 'America/Argentina/Buenos_Aires')::date+time '10:00') at time zone 'America/Argentina/Buenos_Aires'
      where habitacion='FX-1150';
    insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
      values('FX-AYER',0,'ARS',1,current_date-2,'fixture',0,1,1,1,current_date-2,now()-interval '2 days');
    update private.estadias set salio_en=(((now() at time zone 'America/Argentina/Buenos_Aires')::date-1)+time '10:00') at time zone 'America/Argentina/Buenos_Aires'
      where habitacion='FX-AYER';`);
  await b.exec(`update private.inventario_config set padron_confirmado=true,reservas_revisadas=true,
      cobertura_desde=current_date-1,cobertura_hasta_exclusiva=current_date+10 where id=1;
    update private.inventario_config set habilitado=true where id=1;`);
  const prev=(await scalar("select id from private.estadias where habitacion='FX-1150' order by id desc limit 1")).id;
  await b.exec(`insert into private.reservas_anotadas(cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,huespedes_esperados,precio_efectivo,sena)
    values('fixture','Synthetic',date '${hoy}',1,'FX-1150',1,1,0,0);`);
  ok((await scalar("select count(*)::int n from private.alertas_operativas_enviadas where tipo='reserva_limpieza'")).n===1,
    'guardado exitoso hoy en cuarto sucio de recambio crea aviso deduplicado');
  await b.exec(`update private.reservas_anotadas set fecha_ingreso=date '${manana}' where habitacion='FX-1150';`);
  ok((await scalar("select count(*)::int n from private.alertas_operativas_enviadas where tipo='reserva_limpieza'")).n===1,
    'la fecha futura no genera aviso por suciedad actual');
  await b.exec(`insert into private.reservas_anotadas(cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,huespedes_esperados,precio_efectivo,sena)
    values('fixture','Synthetic ayer',date '${hoy}',1,'FX-AYER',1,1,0,0);`);
  ok((await scalar("select count(*)::int n from private.alertas_operativas_enviadas where tipo='reserva_limpieza'")).n===2,
    'también avisa hoy si el cuarto sigue sucio desde un checkout de ayer');

  // Check-in de salida prevista a las 10:00 hoy; reclama responsable activo.
  await b.exec(`update private.estadias set salio_en=null where id=${prev};
    insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
      values(1,'{}'::jsonb,'{"aceptado":true}'::jsonb,'FX-1150',${prev});
    insert into private.salidas_responsables(estadia_id,salida_prevista,usuario_id,alias,rol)
      values(${prev},(private.salidas_checkout_local(${prev}) at time zone 'America/Argentina/Buenos_Aires'),1,'Fixture','recepcion');`);
  const at1150=(await b.sql("select private.push_salidas_recordatorios(($1::date+time '11:50') at time zone 'America/Argentina/Buenos_Aires') r",[hoy]))[0].r;
  const retry=(await b.sql("select private.push_salidas_recordatorios(($1::date+time '11:50') at time zone 'America/Argentina/Buenos_Aires') r",[hoy]))[0].r;
  ok(at1150.ok&&retry.ok&&at1150.motivo==='procesado'&&retry.motivo==='procesado'
    &&(await scalar("select count(*)::int n from private.alertas_operativas_enviadas where tipo='salida_1150' and fecha_local=$1",[hoy])).n===1,
    'scheduler cada minuto alerta a toda recepción a las 11:50 incluso con responsable y reintento no duplica');
  ok((await scalar("select count(*)::int n from private.alertas_operativas_enviadas where tipo='salida_1150' and referencia_id=$1",[prev])).n===1,
    'el dedupe se conserva por salida y fecha local');
  ok((await scalar("select salio_en is null ok from private.estadias where id=$1",[prev])).ok,
    'la notificación nunca ejecuta checkout');
  ok((await scalar("select habilitado from private.inventario_config where id=1")).habilitado===true,
    'el flag de inventario se habilita solo en la base sintética de la prueba');
  const push=await b.sql("select titulo,cuerpo,enviado,destinos from private.push_cola where titulo in ('Limpieza pendiente','Salida pendiente de registrar')");
  ok(push.filter(x=>x.titulo==='Limpieza pendiente').length===2&&push.filter(x=>x.titulo==='Salida pendiente de registrar').length===1
    &&push.every(x=>x.destinos===1&&x.enviado===false&&!/Synthetic|fixture|documento|titular/i.test(x.cuerpo)),
    'los avisos se encolan solo para recepción, sin PII ni transporte externo');
  ok((await scalar("select pg_get_functiondef('private.push_enviar(text,text,text,text,text[],bigint,bigint)'::regprocedure) like '%#/recepcion/habitaciones%' ok")).ok,
    'el push de limpieza lleva a la sección operativa de habitaciones, no a Salidas');
} catch(e) { console.error(e.stack||e); failures++; }
finally { await b.cerrar(); }
console.log(`\nAlertas de limpieza/11:50: ${failures?'FALLA':'OK'}`);
process.exit(failures?1:0);
