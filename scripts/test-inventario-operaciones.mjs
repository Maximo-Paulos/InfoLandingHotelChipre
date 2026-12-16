// Pruebas de operaciones complementarias sobre PGlite desechable.
import {iniciarBackend,CLAVE_ADMIN,CLAVE_RECEPCION,SQL_RECEPCION} from './backend-local.mjs';
process.env.INVENTARIO_PREVIEW='1';
const b=await iniciarBackend({puerto:0,estadias:true});
let errors=0;
const ok=(v,m)=>{console.log((v?'OK    ':'FALLA ')+m);if(!v)errors++};
try{
  await b.sql(SQL_RECEPCION,[CLAVE_RECEPCION]);
  const off=await b.llamar('operaciones_habitaciones',{p_clave:CLAVE_ADMIN});
  const blocked=await b.llamar('operacion_habitacion_limpieza_confirmar',{p_clave:CLAVE_ADMIN,p_estadia_id:999,p_nota:null});
  ok(off.ok&&!off.habilitado&&blocked.error==='inventario_apagado','piloto apagado es informativo y rechaza mutaciones');
  await b.exec("insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por) values ('T-OPS','lista',now(),'fixture'),('T-MNT','lista',now(),'fixture'),('T-PRI','lista',now(),'fixture'),('T-PRE','lista',now(),'fixture');"+
    "update private.inventario_config set padron_confirmado=true,reservas_revisadas=true,cobertura_desde=(now() at time zone 'America/Argentina/Buenos_Aires')::date-1,cobertura_hasta_exclusiva=(now() at time zone 'America/Argentina/Buenos_Aires')::date+90,habilitado=true where id=1;"+
    "insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,salio_en,salio_por) values('T-OPS',0,'ARS',1,current_date,'fixture',0,1,1,1,(now() at time zone 'America/Argentina/Buenos_Aires')::date-1,now()-interval '3 hours','fixture')");
  const stay=(await b.sql("select id from private.estadias where habitacion='T-OPS'"))[0].id;
  const day=(await b.sql("select to_char((now() at time zone 'America/Argentina/Buenos_Aires')::date,'YYYY-MM-DD') d"))[0].d;
  await b.exec("insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa) values('T-PRI',0,'ARS',1,current_date,'fixture',0,1,1,1,date '"+day+"' - 1);"+
    "insert into private.reservas_anotadas(cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,huespedes_esperados,precio_efectivo,sena) values('fixture','Llegada ficticia',date '"+day+"',1,'T-PRI',1,1,0,0);"+
    "insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa) values('T-PRE',0,'ARS',1,current_date,'fixture',0,1,1,1,date '"+day+"');");
  const stillOccupied=(await b.sql("select id from private.estadias where habitacion='T-PRI'"))[0].id;
  const pending=await b.llamar('operaciones_habitaciones',{p_clave:CLAVE_RECEPCION});
  if(!pending.ok) console.log('Respuesta sintética de lectura:',pending.error);
  ok(pending.limpiezas_pendientes.some(x=>x.estadia_id===stay),'checkout aparece en tarea de limpieza independiente');
  const priority=pending.prioridades.find(x=>x.habitacion==='T-PRI');
  ok(priority&&!priority.salida_registrada&&priority.hora_llegada===null,'entrada prevista con habitación aún ocupada figura como prioridad prevista sin inventar hora');
  const premature=await b.llamar('operacion_habitacion_limpieza_confirmar',{p_clave:CLAVE_RECEPCION,p_estadia_id:stillOccupied,p_nota:null});
  ok(premature.error==='limpieza_salida_no_confirmada','la entrada que sigue ocupada no puede marcarse limpia');
  await b.exec("update private.estadias set salio_en=now(),salio_por='fixture' where id="+stillOccupied);
  const afterCheckout=await b.llamar('operaciones_habitaciones',{p_clave:CLAVE_RECEPCION});
  ok(afterCheckout.prioridades.find(x=>x.habitacion==='T-PRI')?.salida_registrada,'al registrar salida pasa a salida registrada/falta limpiar');
  const clean=await b.llamar('operacion_habitacion_limpieza_confirmar',{p_clave:CLAVE_RECEPCION,p_estadia_id:stay,p_nota:'Fixture'});
  ok(clean.ok,'recepción registra limpieza posterior al checkout');
  const audit=(await b.sql("select actor,rol from private.habitaciones_eventos where tipo='limpieza' order by id desc limit 1"))[0];
  ok(audit.actor==='Recepción'&&audit.rol==='recepcion','limpieza audita actor y rol reales');
  const duplicateClean=await b.llamar('operacion_habitacion_limpieza_confirmar',{p_clave:CLAVE_RECEPCION,p_estadia_id:stay,p_nota:null});
  ok(duplicateClean.error==='limpieza_ya_registrada','checkout no admite una limpieza duplicada');
  const room=(await b.sql("select id from private.habitaciones_fisicas where habitacion='T-MNT'"))[0].id;
  const args={p_clave:CLAVE_RECEPCION,p_solicitud:'00000000-0000-4000-8000-000000000001',p_habitacion_id:room,p_gravedad:'grave',p_dias:5,p_detalle:'Sin agua fixture'};
  const issue=await b.llamar('operacion_habitacion_mantenimiento_guardar',args);
  const retry=await b.llamar('operacion_habitacion_mantenimiento_guardar',args);
  ok(issue.ok&&retry.duplicado,'reintento con mismo id no duplica incidente');
  const reused=await b.llamar('operacion_habitacion_mantenimiento_guardar',{...args,p_detalle:'Payload distinto'});
  ok(!reused.ok&&reused.error==='solicitud_reutilizada','idempotencia rechaza reusar UUID con datos distintos');
  ok((await b.sql("select estado_operativo from private.habitaciones_fisicas where habitacion='T-MNT'"))[0].estado_operativo==='fuera_servicio','incidente grave activo bloquea oferta');
  const mid=(await b.sql("select id from private.habitaciones_mantenimiento where solicitud_id='00000000-0000-4000-8000-000000000001'"))[0].id;
  const auditM=(await b.sql("select actor,rol from private.habitaciones_eventos where tipo='mantenimiento' order by id desc limit 1"))[0];
  ok(auditM.actor==='Recepción'&&auditM.rol==='recepcion','incidente registra actor y rol sin usar un rol no configurado');
  const args2={...args,p_solicitud:'00000000-0000-4000-8000-000000000002',p_detalle:'Cama inutilizable fixture'};
  const issue2=await b.llamar('operacion_habitacion_mantenimiento_guardar',args2);
  ok(issue2.ok,'segundo bloqueo puede registrarse como incidente independiente');
  await b.exec("update private.habitaciones_mantenimiento set inicia=now()-interval '2 minutes',termina=now()-interval '1 minute' where solicitud_id in ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002')");
  const expiredState=(await b.sql("select estado_operativo from private.habitaciones_fisicas where habitacion='T-MNT'"))[0].estado_operativo;
  const expiredStillBlocked=await b.exec("update private.habitaciones_fisicas set estado_operativo='lista' where id="+room).then(()=>false).catch(e=>e.message.includes('inventario_mantenimiento_abierto'));
  ok(expiredState==='fuera_servicio'&&expiredStillBlocked,'vencer el plazo no demuestra reparación ni permite reofertar');
  const listWhileBlocked=await b.exec("update private.habitaciones_fisicas set estado_operativo='lista',estado_desde=now(),estado_por='fixture' where id="+room).then(()=>false).catch(e=>e.message.includes('inventario_mantenimiento_abierto'));
  ok(listWhileBlocked,'ni el cambio manual de estado permite ofertar con un bloqueo grave abierto');
  const rec=await b.llamar('admin_habitacion_mantenimiento_resolver',{p_clave:CLAVE_RECEPCION,p_id:mid,p_resolucion:'Reparado fixture'});
  const deniedUnchanged=(await b.sql('select resuelto_en is null ok from private.habitaciones_mantenimiento where id=$1',[mid]))[0].ok;
  const owner=await b.llamar('admin_habitacion_mantenimiento_resolver',{p_clave:CLAVE_ADMIN,p_id:mid,p_resolucion:'Reparación verificada'});
  const stateAfterFirst=(await b.sql("select estado_operativo from private.habitaciones_fisicas where habitacion='T-MNT'"))[0].estado_operativo;
  const mid2=(await b.sql("select id from private.habitaciones_mantenimiento where solicitud_id='00000000-0000-4000-8000-000000000002'"))[0].id;
  const owner2=await b.llamar('admin_habitacion_mantenimiento_resolver',{p_clave:CLAVE_ADMIN,p_id:mid2,p_resolucion:'Segunda reparación verificada'});
  ok(rec.error==='sin_permiso'&&deniedUnchanged&&owner.ok&&owner2.ok&&stateAfterFirst==='fuera_servicio','recepción denegada no altera el incidente; solo dueño resuelve y el primer cierre no libera si queda otro bloqueo grave');
  ok((await b.sql("select estado_operativo from private.habitaciones_fisicas where habitacion='T-MNT'"))[0].estado_operativo==='falta_limpiar','resolver no convierte habitación en lista');
  const resolvedAudit=(await b.sql("select actor,rol from private.habitaciones_eventos where tipo='mantenimiento' and nuevo->>'bloqueo'='resuelto' order by id desc limit 1"))[0];
  ok(resolvedAudit.actor==='Dueño'&&resolvedAudit.rol==='admin','la resolución conserva actor y rol dueño en Cronología');
  await b.exec("insert into private.reservas_anotadas(cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,huespedes_esperados,precio_efectivo,sena) values('fixture','Reserva sintética',date '"+day+"' + 7,2,'T-OPS',1,1,0,0)");
  const hid=(await b.sql("select id from private.habitaciones_fisicas where habitacion='T-OPS'"))[0].id;
  const p5=await b.llamar('admin_mantenimiento_previsualizar',{p_clave:CLAVE_ADMIN,p_habitacion_id:hid,p_dias:5});
  const p15=await b.llamar('admin_mantenimiento_previsualizar',{p_clave:CLAVE_ADMIN,p_habitacion_id:hid,p_dias:15});
  const inf=await b.llamar('admin_mantenimiento_previsualizar',{p_clave:CLAVE_ADMIN,p_habitacion_id:hid,p_dias:0});
  ok(p5.ok&&p5.reservas.length===0,'plazo de 5 días no muestra reserva que ingresa el día 7');
  ok(p15.ok&&p15.reservas.length===1&&inf.reservas.length===1,'15 días e indefinido incluyen el intervalo coincidente');
  ok(!p15.reservas[0].titular,'preview no devuelve nombre de huésped/titular');
}catch(e){console.error('ERROR prueba:',e.message);errors++}
finally{await b.cerrar()}
if(errors)process.exit(1);
const rb=await iniciarBackend({puerto:0,estadias:true});
try{
  await rb.exec("insert into private.habitaciones_fisicas(habitacion) values('T-RB')");
  await rb.exec("insert into private.habitaciones_mantenimiento(habitacion_id,inicia,gravedad,bloquea_oferta,detalle,creado_por,solicitud_id,solicitud_hash) select id,now(),'menor',false,'Fixture rollback','fixture','00000000-0000-4000-8000-000000000099','fixture-hash' from private.habitaciones_fisicas where habitacion='T-RB'");
  await rb.exec(await (await import('node:fs/promises')).readFile(new URL('../supabase/migrations/20261214000400_limpieza_mantenimiento.rollback.sql',import.meta.url),'utf8'));
  const saved=(await rb.sql("select count(*)::int n from private.habitaciones_mantenimiento where solicitud_id='00000000-0000-4000-8000-000000000099'"))[0].n;
  const removed=(await rb.sql("select to_regprocedure('public.operaciones_habitaciones(text)') is null ok"))[0].ok;
  const authHelperRemoved=(await rb.sql("select to_regprocedure('private.actor_operaciones(text)') is null ok"))[0].ok;
  const retained=(await rb.sql("select exists(select 1 from information_schema.columns where table_schema='private' and table_name='habitaciones_mantenimiento' and column_name='solicitud_hash') ok"))[0].ok;
  ok(saved===1&&removed&&authHelperRemoved&&retained,'rollback desactiva RPCs y retira el helper sin borrar incidentes ni metadatos idempotentes');
}catch(e){console.error('ERROR rollback:',e.message);errors++}
finally{await rb.cerrar()}
if(errors)process.exit(1);
console.log('Pruebas sintéticas de limpieza y mantenimiento: OK');
