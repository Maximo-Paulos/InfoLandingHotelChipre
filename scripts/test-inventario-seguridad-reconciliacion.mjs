// Regresión sobre base PGlite desechable; nunca usa credenciales ni datos reales.
import {iniciarBackend,CLAVE_ADMIN,CLAVE_RECEPCION,SQL_RECEPCION} from './backend-local.mjs';
process.env.INVENTARIO_PREVIEW='1';
const b=await iniciarBackend({puerto:0,estadias:true});
let failures=0;
const ok=(value,label)=>{console.log((value?'OK    ':'FALLA ')+label); if(!value) failures++};
try {
 await b.sql(SQL_RECEPCION,[CLAVE_RECEPCION]);
 await b.exec(`insert into private.habitaciones_fisicas(habitacion) values ('QA-BLOCK'),('QA-HIST'),('QA-TURN');
 update private.inventario_config set inspeccion_inicial_desde=now()-interval '1 day',
 padron_confirmado=true,reservas_revisadas=true,cobertura_desde=current_date-20,cobertura_hasta_exclusiva=current_date+20 where id=1;
 insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real,salio_en,salio_por)
 values ('QA-BLOCK',0,'ARS',1,current_date,'Fixture',0,1,1,1,current_date-1,now()-interval '12 hours',now()-interval '1 hour','Fixture'),
 ('QA-HIST',0,'ARS',1,current_date-7,'Fixture',0,1,1,1,current_date-7,now()-interval '7 days',now()-interval '6 days','Fixture'),
 ('QA-TURN',0,'ARS',1,current_date-5,'Fixture',0,1,1,1,current_date-5,now()-interval '5 days',now()-interval '4 days','Fixture'),
 ('QA-TURN',0,'ARS',1,current_date-1,'Fixture',0,1,1,1,current_date-1,now()-interval '1 day',now()-interval '2 hours','Fixture');`);
 const ids=Object.fromEntries((await b.sql("select habitacion,id from private.habitaciones_fisicas")).map(x=>[x.habitacion,x.id]));
 const hist=await b.llamar('admin_inventario_habitacion_estado',{p_clave:CLAVE_ADMIN,p_id:ids['QA-HIST'],p_estado:'lista',p_motivo:'Inspección verificada del dueño'});
 const block=await b.llamar('admin_inventario_habitacion_estado',{p_clave:CLAVE_ADMIN,p_id:ids['QA-BLOCK'],p_estado:'fuera_servicio',p_motivo:'Bloqueo explícito del dueño'});
 const before=await b.llamar('operaciones_habitaciones',{p_clave:CLAVE_RECEPCION});
 ok(hist.ok&&!before.limpiezas_pendientes.some(x=>x.habitacion==='QA-HIST'),'inspección inicial excluye salida histórica de la cola');
 ok(before.limpiezas_pendientes.filter(x=>x.habitacion==='QA-TURN').length===1,'solo el último recambio aparece en cola de limpieza');
 const day=(await b.sql("select current_date::text d,(current_date+20)::text f"))[0];
 const activation=await b.llamar('admin_inventario_config_guardar',{p_clave:CLAVE_ADMIN,p_habilitado:true,p_padron_confirmado:true,p_reservas_revisadas:true,p_cobertura_desde:day.d,p_cobertura_hasta_exclusiva:day.f,p_por_verificar_revisado:true});
 ok(activation.ok,'activación real del RPC funciona sólo sobre base de prueba');
 const stay=(await b.sql("select id from private.estadias where habitacion='QA-BLOCK'"))[0].id;
 const clean=await b.llamar('operacion_habitacion_limpieza_confirmar',{p_clave:CLAVE_RECEPCION,p_estadia_id:stay,p_nota:'Limpieza ficticia'});
 const after=(await b.sql("select estado_operativo,estado_origen from private.habitaciones_fisicas where habitacion='QA-BLOCK'"))[0];
 ok(block.ok&&clean.ok&&after.estado_operativo==='fuera_servicio'&&after.estado_origen==='bloqueo_dueno','limpieza registra tarea sin liberar bloqueo administrativo');
 const issue=await b.llamar('operacion_habitacion_mantenimiento_guardar',{p_clave:CLAVE_RECEPCION,p_solicitud:'00000000-0000-4000-8000-000000000191',p_habitacion_id:ids['QA-BLOCK'],p_gravedad:'grave',p_dias:5,p_detalle:'Problema ficticio'});
 const issueId=(await b.sql("select id from private.habitaciones_mantenimiento where habitacion_id=$1",[ids['QA-BLOCK']]))[0]?.id;
 const resolved=await b.llamar('admin_habitacion_mantenimiento_resolver',{p_clave:CLAVE_ADMIN,p_id:issueId,p_resolucion:'Reparación ficticia'});
 const afterMaintenance=(await b.sql("select estado_operativo,estado_origen from private.habitaciones_fisicas where habitacion='QA-BLOCK'"))[0];
 ok(issue.ok&&resolved.ok&&afterMaintenance.estado_operativo==='fuera_servicio'&&afterMaintenance.estado_origen==='bloqueo_dueno','resolver un mantenimiento no libera bloqueo administrativo independiente');
 const post=await b.llamar('operaciones_habitaciones',{p_clave:CLAVE_RECEPCION});
 ok(!post.limpiezas_pendientes.some(x=>x.habitacion==='QA-BLOCK'),'limpieza guardada deja de estar pendiente');
} catch(error){console.error(error);failures++} finally {await b.cerrar()}
if(failures)process.exit(1);
