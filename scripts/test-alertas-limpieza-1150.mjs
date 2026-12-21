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
      values('FX-1150',0,'ARS',1,(now() at time zone 'America/Argentina/Buenos_Aires')::date,'fixture',0,1,1,1,(now() at time zone 'America/Argentina/Buenos_Aires')::date-1,now()-interval '1 day');
    update private.estadias set salio_en=((now() at time zone 'America/Argentina/Buenos_Aires')::date+time '10:00') at time zone 'America/Argentina/Buenos_Aires'
      where habitacion='FX-1150';
    insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
      values('FX-AYER',0,'ARS',1,(now() at time zone 'America/Argentina/Buenos_Aires')::date-2,'fixture',0,1,1,1,(now() at time zone 'America/Argentina/Buenos_Aires')::date-2,now()-interval '2 days');
    update private.estadias set salio_en=(((now() at time zone 'America/Argentina/Buenos_Aires')::date-1)+time '10:00') at time zone 'America/Argentina/Buenos_Aires'
      where habitacion='FX-AYER';`);
  await b.exec(`update private.inventario_config set padron_confirmado=true,reservas_revisadas=true,
      cobertura_desde=(now() at time zone 'America/Argentina/Buenos_Aires')::date-1,cobertura_hasta_exclusiva=(now() at time zone 'America/Argentina/Buenos_Aires')::date+10 where id=1;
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

  // Una estadía distinta sigue alojada y tiene checkout previsto hoy; no se
  // revierte el checkout ya confirmado de FX-1150 para fabricar el recordatorio.
  await b.exec(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por)
      values('FX-PEND','lista',now(),'fixture');
    insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
      values('FX-PEND',0,'ARS',1,(now() at time zone 'America/Argentina/Buenos_Aires')::date,'fixture',0,1,1,1,(now() at time zone 'America/Argentina/Buenos_Aires')::date-1,now()-interval '1 day');
    insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
      select 1,'{}'::jsonb,'{"aceptado":true}'::jsonb,'FX-PEND',id from private.estadias where habitacion='FX-PEND';
    insert into private.salidas_responsables(estadia_id,salida_prevista,usuario_id,alias,rol)
      select id,(private.salidas_checkout_local(id) at time zone 'America/Argentina/Buenos_Aires'),1,'Fixture','recepcion'
        from private.estadias where habitacion='FX-PEND';`);
  const pending=(await scalar("select id from private.estadias where habitacion='FX-PEND'")).id;
  // First call is late on purpose: no 11:50 tick happened. The next minute must catch up once.
  const at1151=(await b.sql("select private.push_salidas_recordatorios(($1::date+time '11:51') at time zone 'America/Argentina/Buenos_Aires') r",[hoy]))[0].r;
  const retry=(await b.sql("select private.push_salidas_recordatorios(($1::date+time '11:52') at time zone 'America/Argentina/Buenos_Aires') r",[hoy]))[0].r;
  ok(at1151.ok&&retry.ok&&at1151.motivo==='procesado'&&retry.motivo==='procesado'
    &&(await scalar("select count(*)::int n from private.alertas_operativas_enviadas where tipo='salida_1150' and fecha_local=$1",[hoy])).n===1,
    'si se pierde el minuto 11:50, el siguiente tick alerta a toda recepción incluso con responsable; el reintento no duplica');
  ok((await scalar("select count(*)::int n from private.alertas_operativas_enviadas where tipo='salida_1150' and referencia_id=$1",[pending])).n===1,
    'el dedupe se conserva por salida y fecha local');
  ok((await scalar("select salio_en is null ok from private.estadias where id=$1",[pending])).ok,
    'la notificación nunca ejecuta checkout');
  ok((await scalar("select habilitado from private.inventario_config where id=1")).habilitado===true,
    'el flag de inventario se habilita solo en la base sintética de la prueba');
  const push=await b.sql("select titulo,cuerpo,enviado,destinos from private.push_cola where titulo in ('Limpieza pendiente','Salida pendiente de registrar')");
  ok(push.filter(x=>x.titulo==='Limpieza pendiente').length===2&&push.filter(x=>x.titulo==='Salida pendiente de registrar').length===1
    &&push.every(x=>x.destinos===1&&x.enviado===false&&!/Synthetic|fixture|documento|titular/i.test(x.cuerpo)),
    'los avisos se encolan solo para recepción, sin PII ni transporte externo');
  ok((await scalar("select pg_get_functiondef('private.push_enviar(text,text,text,text,text[],bigint,bigint)'::regprocedure) like '%#/recepcion/habitaciones%' ok")).ok,
    'el push de limpieza lleva a la sección operativa de habitaciones, no a Salidas');

  // A failing 11:50 branch must not roll back a different stay's 30-minute reminder.
  const halfRoom=(await scalar(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por)
    values('FX-HALF','lista',now(),'fixture') returning id`)).id;
  await b.exec(`insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
    values('FX-HALF',0,'ARS',1,(now() at time zone 'America/Argentina/Buenos_Aires')::date,'fixture',0,1,1,1,date '${hoy}'::date-1,now()-interval '1 day');
    insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
      select 2,'{}'::jsonb,'{"aceptado":true}'::jsonb,'FX-HALF',id from private.estadias where habitacion='FX-HALF';
    insert into private.estadia_extensiones(estadia_id,noches,monto,moneda,cobertura,cargado_por,salida_anterior,tipo,salida_hora)
      select id,0,0,'ARS','cubierta','fixture',date '${hoy}','media_jornada',time '12:20' from private.estadias where habitacion='FX-HALF';
    create function private.test_falla_aviso_1150() returns trigger language plpgsql as $$ begin
      if new.tipo='salida_1150' then raise exception 'falla sintética de 11:50'; end if; return new; end $$;
    create trigger test_falla_aviso_1150 before insert on private.alertas_operativas_enviadas
      for each row execute function private.test_falla_aviso_1150();`);
  const isolated=(await b.sql("select private.push_salidas_recordatorios(($1::date+time '11:50') at time zone 'America/Argentina/Buenos_Aires') r",[hoy]))[0].r;
  await b.exec('drop trigger test_falla_aviso_1150 on private.alertas_operativas_enviadas; drop function private.test_falla_aviso_1150();');
  ok(isolated.ok&&isolated.fallo_1150_aislado===true
    &&(await scalar("select count(*)::int n from private.salidas_recordatorios_enviados where etapa='30' and minuto_local=time '11:50'")).n===1,
    'una falla sintética del subsistema 11:50 no revierte el recordatorio 30 minutos ya procesado');
} catch(e) { console.error(e.stack||e); failures++; }
finally { await b.cerrar(); }
console.log(`\nAlertas de limpieza/11:50: ${failures?'FALLA':'OK'}`);
process.exit(failures?1:0);
