// Activation revalidates and derives only states supported by check-in/out/cleaning evidence.
import {iniciarBackend,CLAVE_ADMIN,CLAVE_RECEPCION,SQL_RECEPCION} from './backend-local.mjs';
process.env.INVENTARIO_PREVIEW='1';const b=await iniciarBackend({puerto:0,estadias:true});let errors=0;
const ok=(v,m)=>{console.log(`${v?'OK    ':'FALLA '}${m}`);if(!v)errors++};
try{
 await b.sql(SQL_RECEPCION,[CLAVE_RECEPCION]);const owner=(await b.llamar('sesion_entrar',{p_clave:CLAVE_ADMIN})).token;
 const day=(await b.sql("select to_char((now() at time zone 'America/Argentina/Buenos_Aires')::date,'YYYY-MM-DD') d"))[0].d;
 const prev=(await b.sql(`select to_char('${day}'::date-1,'YYYY-MM-DD') d`))[0].d;
 const next=(await b.sql(`select to_char('${day}'::date+30,'YYYY-MM-DD') d`))[0].d;
 const cat=(await b.sql("select min(id) id from private.catalogo where tipo='categoria'"))[0].id;
 await b.exec(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por) values
 ('SYNC-ACT','por_verificar',now(),'Fixture'),('SYNC-DIRTY','lista',now(),'Fixture'),('SYNC-CLEAN','por_verificar',now(),'Fixture'),('SYNC-UNKNOWN','por_verificar',now(),'Fixture'),('SYNC-BLOCK','fuera_servicio',now(),'Owner');
 update private.inventario_config set padron_confirmado=true,reservas_revisadas=true,cobertura_desde='${prev}'::date,cobertura_hasta_exclusiva='${next}' where id=1;
 insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
 values('SYNC-ACT',60000,'ARS',1,current_date,'Fixture',60000,1,1,1,'${prev}',now()-interval '1 day'),
       ('SYNC-DIRTY',60000,'ARS',1,current_date,'Fixture',60000,1,1,1,'${prev}',now()-interval '1 day'),
       ('SYNC-CLEAN',60000,'ARS',1,current_date,'Fixture',60000,1,1,1,'${prev}',now()-interval '1 day');
 insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
 select 62020+row_number() over(order by e.id),'{}'::jsonb,'{"aceptado":true}'::jsonb,e.habitacion,e.id from private.estadias e where e.habitacion like 'SYNC-%';
 update private.estadias set salio_en=clock_timestamp(),salio_por='Fixture' where habitacion in ('SYNC-DIRTY','SYNC-CLEAN');
 insert into private.habitaciones_limpiezas(habitacion_id,estadia_id,salida_verificada_en,limpiada_en,limpiada_por,nota)
 select h.id,e.id,e.salio_en,e.salio_en+interval '1 minute','Limpieza fixture','OK' from private.estadias e join private.habitaciones_fisicas h on h.habitacion=e.habitacion where e.habitacion='SYNC-CLEAN';`);
 const before=(await b.llamar('admin_inventario_reconciliar',{p_clave:owner}));
 const beforeStates=Object.fromEntries((await b.sql("select habitacion,estado_operativo from private.habitaciones_fisicas where habitacion like 'SYNC-%'")).map(x=>[x.habitacion,x.estado_operativo]));
 ok(before.ok&&!before.habilitado&&beforeStates['SYNC-ACT']==='por_verificar'&&beforeStates['SYNC-DIRTY']==='lista','el preview apagado deriva sin guardar ni cambiar estados');
 const blocked=await b.llamar('admin_inventario_config_guardar',{p_clave:owner,p_habilitado:true,p_padron_confirmado:true,p_reservas_revisadas:true,p_cobertura_desde:prev,p_cobertura_hasta_exclusiva:next,p_por_verificar_revisado:false});
 ok(!blocked.ok&&blocked.error==='inventario_pendientes_sin_confirmar','no permite activar con Por verificar sin reconocimiento explícito del dueño');
 const stillOff=(await b.sql("select habilitado from private.inventario_config where id=1"))[0].habilitado;
 ok(!stillOff,'la activación rechazada deja el piloto apagado');
 const active=await b.llamar('admin_inventario_config_guardar',{p_clave:owner,p_habilitado:true,p_padron_confirmado:true,p_reservas_revisadas:true,p_cobertura_desde:prev,p_cobertura_hasta_exclusiva:next,p_por_verificar_revisado:true});
 const after=Object.fromEntries((await b.sql("select habitacion,estado_operativo from private.habitaciones_fisicas where habitacion like 'SYNC-%'")).map(x=>[x.habitacion,x.estado_operativo]));
 ok(active.ok&&active.habilitado,'dueño activa manualmente después de revalidar padrón/reservas/cobertura');
 ok(after['SYNC-ACT']==='ocupada'&&after['SYNC-DIRTY']==='falta_limpiar'&&after['SYNC-CLEAN']==='lista','activación deriva ocupada, salida sucia y limpieza verificada');
 ok(after['SYNC-UNKNOWN']==='por_verificar'&&after['SYNC-BLOCK']==='fuera_servicio','evidencia insuficiente queda bloqueada por verificar y no pisa bloqueo del dueño');
 const exits=(await b.sql("select count(*)::int n from private.estadias where habitacion in ('SYNC-DIRTY','SYNC-CLEAN') and salio_en is not null"))[0].n;
 ok(exits===2,'la reconciliación no crea ni cambia checkouts');
 const off=await b.llamar('admin_inventario_config_guardar',{p_clave:owner,p_habilitado:false,p_padron_confirmado:true,p_reservas_revisadas:true,p_cobertura_desde:prev,p_cobertura_hasta_exclusiva:next,p_por_verificar_revisado:true});
 const afterOff=(await b.sql("select estado_operativo from private.habitaciones_fisicas where habitacion='SYNC-ACT'"))[0].estado_operativo;
 ok(off.ok&&!off.habilitado&&afterOff==='ocupada','apagar deja intactos estados y registros');
}catch(e){console.error('ERROR activación estados:',e.message);errors++}finally{await b.cerrar()}
if(errors)process.exit(1);console.log('Pruebas sintéticas activar/derivar: OK');
