// Avisos 30/15/0, reaviso, idempotencia y «Yo me ocupo» sobre Postgres sintético.
import { CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION, iniciarBackend } from './backend-local.mjs';
import { actorAuditoria } from '../src/admin/actorAuditoria.js';
process.env.INVENTARIO_PREVIEW='1';
let fallas=0;
const ok=(c,m)=>{console.log(`${c?'OK    ':'FALLA '}${m}`);if(!c)fallas++;};
const b=await iniciarBackend({puerto:0,estadias:true});
const llamar=(n,a,ip)=>b.llamar(n,a,ip);
const hoy=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Argentina/Buenos_Aires'}).format(new Date());
const sumar=(d,n)=>{const x=new Date(`${d}T12:00:00Z`);x.setUTCDate(x.getUTCDate()+n);return x.toISOString().slice(0,10);};
const idCanal=(await b.sql("select id from private.catalogo where tipo='canal' and nombre='Directo'"))[0].id;
const idCategoria=(await b.sql("select id from private.catalogo where tipo='categoria' and nombre='Doble'"))[0].id;
await b.sql('update private.checkin_config set activo=true,dias_recepcion=60,usos_max=20 where id=1');
await b.sql(SQL_RECEPCION,[CLAVE_RECEPCION]);
const alta=async(hab,llegada,noches=1)=>{
  const r=await llamar('recepcion_reserva_nueva',{p_clave:CLAVE_RECEPCION,p_habitacion:hab,p_monto:50000,p_pago_hotel:50000,p_moneda:'ARS',p_medio_pago:2,p_fecha:hoy,p_fecha_sena:null,p_noches:noches,p_canal:idCanal,p_categoria:idCategoria,p_huespedes:1,p_llegada_real:`${llegada}T14:00:00-03:00`});
  if(!r.ok)throw new Error(`fixture: ${r.error}`);
  await b.sql(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id) values(1,'{}'::jsonb,'{"aceptado":true}'::jsonb,$1,$2)`,[hab,r.id]);
  return r.id;
};
const etapa=async(fecha,hora)=>b.sql('select private.push_salidas_recordatorios($1::timestamptz) r',[`${fecha}T${hora}:00-03:00`]).then(x=>x[0].r);
try{
  const ipAuth='203.0.113.201';
  const denied=[];
  for(let i=0;i<8;i++) denied.push(await llamar('operaciones_habitaciones',{p_clave:`invalid-${i}`},ipAuth));
  const blockedGuess=await llamar('operaciones_habitaciones',{p_clave:'invalid-9'},ipAuth);
  const blockedValidRaw=await llamar('operaciones_habitaciones',{p_clave:CLAVE_ADMIN},ipAuth);
  ok(denied.every(x=>x.error==='clave_incorrecta')&&blockedGuess.error==='demasiados_intentos'&&blockedValidRaw.error==='demasiados_intentos',
    'RPC de operaciones comparte rate limit por IP para claves inválidas sin impedir registrar el bloqueo');
  const securedCalls=[
    ['operaciones_habitaciones',{p_clave:'wrong'}],
    ['operacion_habitacion_limpieza_confirmar',{p_clave:'wrong',p_estadia_id:999,p_nota:null}],
    ['operacion_habitacion_mantenimiento_guardar',{p_clave:'wrong',p_solicitud:'00000000-0000-4000-8000-000000000010',p_habitacion_id:999,p_gravedad:'grave',p_dias:5,p_detalle:'Fixture inválido'}],
    ['admin_habitacion_mantenimiento_resolver',{p_clave:'wrong',p_id:999,p_resolucion:'Fixture inválido'}]
  ];
  for (let n=0;n<securedCalls.length;n++) {
    const [rpc,args]=securedCalls[n]; const ip=`203.0.113.${210+n}`;
    const attempts=[];
    for(let i=0;i<8;i++) attempts.push(await llamar(rpc,args,ip));
    const lockedRpc=await llamar(rpc,args,ip);
    ok(attempts.every(x=>x.error==='clave_incorrecta')&&lockedRpc.error==='demasiados_intentos',
      `${rpc} persiste intentos fallidos y bloquea al superar ocho en un minuto`);
  }
  const sharedIp='203.0.113.205';
  const mix=[
    ['operaciones_habitaciones',{p_clave:'bad-a'}],
    ['operacion_habitacion_limpieza_confirmar',{p_clave:'bad-b',p_estadia_id:999,p_nota:null}],
    ['operacion_habitacion_mantenimiento_guardar',{p_clave:'bad-c',p_solicitud:'00000000-0000-4000-8000-000000000020',p_habitacion_id:999,p_gravedad:'grave',p_dias:5,p_detalle:'Fixture inválido'}],
    ['admin_habitacion_mantenimiento_resolver',{p_clave:'bad-d',p_id:999,p_resolucion:'Fixture inválido'}]
  ];
  for(let i=0;i<2;i++) for(const [rpc,args] of mix) await llamar(rpc,args,sharedIp);
  const sharedLock=await llamar('operacion_habitacion_limpieza_confirmar',{p_clave:'bad-e',p_estadia_id:999,p_nota:null},sharedIp);
  const writesOnDenied=(await b.sql("select count(*)::int n from private.habitaciones_mantenimiento where solicitud_id='00000000-0000-4000-8000-000000000020'"))[0].n;
  ok(sharedLock.error==='demasiados_intentos'&&writesOnDenied===0,
    'los cuatro endpoints comparten el mismo límite por IP y los rechazos no dejan escritura parcial');
  const sessionKey=`sd_${'f'.repeat(64)}`;
  const sessionHash=(await b.sql("select encode(extensions.digest($1,'sha256'),'hex') hash",[sessionKey]))[0].hash;
  await b.sql("insert into private.sesiones(token_hash,rol,vence,usuario_id) values($1,'admin',now()+interval '1 day',null)",[sessionHash]);
  const sessionOk=await llamar('operaciones_habitaciones',{p_clave:sessionKey},ipAuth);
  const beforeTokenGuess=(await b.sql("select count(*)::int n from private.intentos where ip='rec|'||$1",[ipAuth]))[0].n;
  const badSession=await llamar('operaciones_habitaciones',{p_clave:`sd_${'0'.repeat(64)}`},ipAuth);
  const afterTokenGuess=(await b.sql("select count(*)::int n from private.intentos where ip='rec|'||$1",[ipAuth]))[0].n;
  ok(sessionOk.ok&&badSession.error==='clave_incorrecta'&&afterTokenGuess===beforeTokenGuess,
    'sesiones de alta entropía siguen el bypass ya usado en comprobar_recepcion, sin sumar falsos intentos de clave');

  const noOwner=await llamar('admin_salidas_recordatorios_config',{p_clave:CLAVE_RECEPCION,p_habilitado:true});
  ok(noOwner?.ok!==true,'recepción no puede activar el scheduler');
  const apagada=await llamar('admin_salidas_recordatorios_config',{p_clave:CLAVE_ADMIN,p_habilitado:true});
  ok(apagada.error==='programador_no_disponible'&&(await b.sql('select habilitado from private.salidas_recordatorios_config where id=1'))[0].habilitado===false,'la activación exige programador y permanece apagada si no está disponible');
  const h1=await alta('R-ALERTA',sumar(hoy,-1));
  await b.sql('update private.salidas_recordatorios_config set habilitado=true where id=1');
  const uid=(await b.sql("select id from private.usuarios where lower(alias)=lower('Recepción')"))[0].id;
  const sess='a'.repeat(64);
  await b.sql("insert into private.sesiones(token_hash,rol,vence) values($1,'recepcion',now()+interval '1 day')",[sess]);
  await b.sql("insert into private.push_suscripciones(sesion_hash,usuario_id,alias,rol,endpoint,p256dh,auth,agente) values($1,$2,'Recepción','recepcion','https://push.invalid/synthetic',repeat('a',48),repeat('b',16),'fixture')",[sess,uid]);
  await b.sql("update private.push_config set url=null,secreto=null where id=1");
  const a30=await etapa(hoy,'09:30');
  const dup=await etapa(hoy,'09:30');
  ok(a30.ok&&dup.ok&&(await b.sql("select count(*)::int n from private.salidas_recordatorios_enviados where fecha_local=$1 and etapa='30'",[hoy]))[0].n===1,'30 minutos genera una sola ejecución idempotente por minuto');
  await etapa(hoy,'09:45'); await etapa(hoy,'10:00');
  ok((await b.sql("select count(distinct etapa)::int n from private.salidas_recordatorios_enviados where fecha_local=$1 and etapa in ('30','15','0')",[hoy]))[0].n===3,'separan los umbrales de 30, 15 y 0 minutos en hora local Buenos Aires');
  await etapa(hoy,'10:15'); const dup15=await etapa(hoy,'10:15');
  ok((await b.sql("select count(*)::int n from private.salidas_recordatorios_enviados where fecha_local=$1 and etapa='reaviso'",[hoy]))[0].n===1&&dup15.ok,'reavisa cada 15 minutos sin duplicar el mismo minuto');
  const push=await b.sql("select tipo,titulo,cuerpo,enviado,destinos from private.push_cola where tipo='salidas_diarias' order by id");
  ok(push.length===4&&push.every(x=>!/(R-ALERTA|titular|nombre|documento)/i.test(x.cuerpo))&&push.every(x=>x.enviado===false&&x.destinos===1),'push queda en cola sintética, agregado sin PII y sin transporte real');
  const claim=await llamar('recepcion_salida_ocupar',{p_clave:CLAVE_RECEPCION,p_estadia_id:h1,p_reasignar:false});
  ok(claim.ok&&claim.alias==='Recepción','recepción puede tomar una salida pendiente como responsable');
  const locked=await llamar('recepcion_salida_ocupar',{p_clave:CLAVE_RECEPCION,p_estadia_id:h1,p_reasignar:false});
  ok(locked.ok&&locked.duplicado,'reintentar la propia asignación es idempotente');
  const ownerKey=`sd_${'c'.repeat(64)}`;
  const ownerHash=(await b.sql("select encode(extensions.digest($1,'sha256'),'hex') hash",[ownerKey]))[0].hash;
  await b.sql("insert into private.sesiones(token_hash,rol,vence,usuario_id) values($1,'admin',now()+interval '1 day',null)",[ownerHash]);
  const taken=await llamar('recepcion_salida_ocupar',{p_clave:ownerKey,p_estadia_id:h1,p_reasignar:true});
  ok(taken.ok&&taken.reasignada&&taken.alias==='Dueño','el dueño puede reasignar y la base registra al responsable nuevo');
  const claimAudit=await b.sql("select quien,detalle from private.checkin_auditoria where accion='salida_responsable' and checkin_id=$1 order by id desc limit 1",[h1]);
  ok(claimAudit[0]?.quien==='admin'&&claimAudit[0]?.detalle?.alias==='Dueño'&&claimAudit[0]?.detalle?.rol==='admin',
    'la auditoría de responsable separa rol canónico admin y alias visible');
  const listed=await llamar('recepcion_salidas_responsables',{p_clave:CLAVE_RECEPCION});
  ok(listed.ok&&listed.responsables.some(x=>x.estadia_id===h1&&x.alias==='Dueño'&&x.propia===false),'recepción ve quién se ocupa y que no es su propia asignación');
  const silenciado=await etapa(hoy,'10:30');
  ok(silenciado.ok&&(await b.sql("select count(*)::int n from private.salidas_recordatorios_enviados where fecha_local=$1 and etapa='reaviso'",[hoy]))[0].n===1,'al asignar responsable se silencian los reavisos posteriores');
  const oldRelease=await llamar('recepcion_salida_liberar',{p_clave:CLAVE_RECEPCION,p_estadia_id:h1});
  ok(oldRelease.error==='sin_permiso','recepción no puede liberar la tarea reasignada al dueño');
  const released=await llamar('recepcion_salida_liberar',{p_clave:ownerKey,p_estadia_id:h1});
  ok(released.ok,'dueño puede liberar con auditoría para que otro se haga cargo');
  const audit=await b.sql("select count(*)::int n from private.checkin_auditoria where accion in ('salida_responsable','salida_responsable_liberar') and checkin_id=$1",[h1]);
  ok(audit[0].n>=3,'asignación, reasignación y liberación conservan auditoría');
  const retaken=await llamar('recepcion_salida_ocupar',{p_clave:CLAVE_RECEPCION,p_estadia_id:h1,p_reasignar:false});
  const recReleased=await llamar('recepcion_salida_liberar',{p_clave:CLAVE_RECEPCION,p_estadia_id:h1});
  const releaseAudit=await b.sql("select quien,detalle from private.checkin_auditoria where accion='salida_responsable_liberar' and checkin_id=$1 order by id desc limit 1",[h1]);
  ok(retaken.ok&&recReleased.ok&&releaseAudit[0]?.quien==='recepcion'&&releaseAudit[0]?.detalle?.alias==='Recepción'&&releaseAudit[0]?.detalle?.rol==='recepcion',
    'la liberación voluntaria de recepción queda atribuida al rol canónico y conserva su alias');

  const h2=await alta('R-REPROG',sumar(hoy,-1));
  await llamar('recepcion_salida_ocupar',{p_clave:CLAVE_RECEPCION,p_estadia_id:h2,p_reasignar:false});
  // Simula que la salida se mueve y luego vuelve al horario anterior. El reclamo no debe revivir.
  await b.sql('update private.estadias set noches=2 where id=$1',[h2]);
  const liberadoPorCambio=(await b.sql('select liberado_en is not null ok from private.salidas_responsables where estadia_id=$1',[h2]))[0].ok;
  const systemAudit=await b.sql("select quien,detalle from private.checkin_auditoria where accion='salida_responsable_liberar' and checkin_id=$1 order by id desc limit 1",[h2]);
  ok(systemAudit[0]?.quien==='sistema'&&systemAudit[0]?.detalle?.alias==='Sistema'&&systemAudit[0]?.detalle?.rol==='sistema',
    'la liberación automática se audita como Sistema, sin etiquetarla como Recepción');
  await b.sql('update private.estadias set noches=1 where id=$1',[h2]);
  const listaTrasRegreso=await llamar('recepcion_salidas_responsables',{p_clave:CLAVE_RECEPCION});
  ok(liberadoPorCambio&&listaTrasRegreso.ok&&!listaTrasRegreso.responsables.some(x=>x.estadia_id===h2), 'un reclamo se invalida de forma permanente cuando cambia la salida, aunque luego vuelva a la hora anterior');
  await b.sql('update private.estadias set noches=2 where id=$1',[h2]);
  const oldWindow=await etapa(hoy,'09:30');
  ok(oldWindow.ok&&(await b.sql("select count(*)::int n from private.salidas_recordatorios_enviados where fecha_local=$1 and etapa='30'",[hoy]))[0].n===1,'cambio de salida evita reutilizar la ventana vieja del recordatorio');
  await etapa(sumar(hoy,1),'09:30');
  ok((await b.sql("select count(*)::int n from private.salidas_recordatorios_enviados where fecha_local=$1 and etapa='30'",[sumar(hoy,1)]))[0].n===1,'la salida reprogramada produce aviso en su nuevo horario previsto');
  // Exercise the real scheduled entrypoint with a controlled Buenos Aires
  // clock and a disconnected transport. Fixtures are synthetic and only the
  // owner subscription is eligible for relocation alerts.
  const maniana= sumar(hoy,1), pasadoManiana=sumar(hoy,2), fuente='QA-REUB-01', destino='QA-REUB-02';
  await b.sql("insert into private.push_suscripciones(sesion_hash,usuario_id,alias,rol,endpoint,p256dh,auth,agente) values($1,1,'Dueño','admin','https://push.invalid/owner-only',repeat('c',48),repeat('d',16),'fixture owner')",[ownerHash]);
  await b.sql("insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por) values($1,'ocupada',now(),'Fixture'),($2,'lista',now(),'Fixture')",[fuente,destino]);
  const addPending=async(fecha,titular)=>{
    const ann=(await b.sql(`insert into private.reservas_anotadas
      (cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,huespedes_esperados,precio_efectivo,sena)
      values('Fixture',$1,$2::date,1,$3,$4,1,0,0) returning id`,[titular,fecha,fuente,idCanal]))[0].id;
    const ext=(await b.sql(`insert into private.estadia_extensiones
      (estadia_id,noches,monto,moneda,cobertura,cargado_por,salida_anterior,tipo)
      values($1,1,0,'ARS','cubierta','Fixture',$2::date,'noche') returning id`,[h1,hoy]))[0].id;
    const pending=(await b.sql(`insert into private.inventario_reubicaciones_pendientes
      (reserva_anotada_id,estadia_id,extension_id,habitacion_origen,fecha_ingreso,noches)
      values($1,$2,$3,$4,$5::date,1) returning id`,[ann,h1,ext,fuente,fecha]))[0].id;
    return {ann,ext,pending};
  };
  const dueToday=await addPending(hoy,'Reserva ficticia con ingreso hoy');
  const dueFuture=await addPending(maniana,'Reserva ficticia con ingreso futuro');
  await b.sql(`update private.inventario_config set habilitado=true,padron_confirmado=true,reservas_revisadas=true,
    cobertura_desde=$1::date-2,cobertura_hasta_exclusiva=$1::date+30 where id=1`,[hoy]);
  await b.sql('update private.salidas_recordatorios_config set habilitado=true where id=1');
  await b.sql('update private.push_config set url=null,secreto=null where id=1');
  const tickToday=await etapa(hoy,'12:30');
  await etapa(hoy,'12:35');
  const alertToday=(await b.sql("select count(*)::int n from private.inventario_reubicacion_avisos where reubicacion_id=$1",[dueToday.pending]))[0].n;
  const alertFutureDay1=(await b.sql("select count(*)::int n from private.inventario_reubicacion_avisos where reubicacion_id=$1 and fecha_local=$2::date",[dueFuture.pending,hoy]))[0].n;
  const bodyToday=(await b.sql("select cuerpo,destinos,enviado from private.push_cola where lower(titulo) like '%reubica%' and cuerpo like $1 order by id limit 1",[`%Reserva #${dueToday.ann}%`]))[0];
  const activeAudience=(await b.sql("select count(*)::int n,count(*) filter(where s.rol='admin')::int admins,count(*) filter(where s.rol='recepcion')::int recepcion from private.push_suscripciones s join private.sesiones x on x.token_hash=s.sesion_hash and x.revocada_en is null and x.vence>now() where s.rol in ('admin','recepcion')"))[0];
  ok(tickToday.ok&&alertToday===1&&alertFutureDay1===1,
    'el entrypoint real crea una sola alerta en la primera corrida del día, tanto para ingreso hoy como futuro');
  ok(bodyToday?.cuerpo?.includes(`Reserva #${dueToday.ann}`)&&bodyToday?.cuerpo?.includes(fuente)
    &&bodyToday.destinos===1&&bodyToday.enviado===false&&activeAudience.admins===1&&activeAudience.recepcion===1,
    'la cola simulada dirige la alerta solo al dueño aunque haya recepción suscripta; incluye referencia/habitación, no PII y no envía');
  await etapa(maniana,'11:50');
  const alertFutureDaily=(await b.sql("select count(*)::int n from private.inventario_reubicacion_avisos where reubicacion_id=$1",[dueFuture.pending]))[0].n;
  const futureDates=(await b.sql("select count(distinct fecha_local)::int n from private.inventario_reubicacion_avisos where reubicacion_id=$1",[dueFuture.pending]))[0].n;
  ok(alertFutureDaily===2&&futureDates===2,
    'el ingreso futuro recibe un aviso por día de Buenos Aires y el segundo tick del mismo día queda deduplicado');
  const todayBeforeResolution=(await b.sql("select count(*)::int n from private.inventario_reubicacion_avisos where reubicacion_id=$1",[dueToday.pending]))[0].n;
  const move=await llamar('admin_inventario_reubicacion_resolver',{p_clave:ownerKey,
    p_solicitud:'30000000-0000-4000-8000-000000000001',p_reubicacion_id:dueToday.pending,
    p_habitacion_destino:destino,p_motivo:'Reubicación sintética por scheduler'});
  await etapa(pasadoManiana,'11:50');
  const afterResolved=(await b.sql("select count(*)::int n from private.inventario_reubicacion_avisos where reubicacion_id=$1",[dueToday.pending]))[0].n;
  ok(move.ok&&afterResolved===todayBeforeResolution,
    'tras una reubicación confirmada el scheduler no agenda otro aviso para esa reserva');
  const futureBeforeCancel=(await b.sql("select count(*)::int n from private.inventario_reubicacion_avisos where reubicacion_id=$1",[dueFuture.pending]))[0].n;
  const cancelled=await llamar('admin_anotada_cancelar',{p_clave:ownerKey,p_id:dueFuture.ann,p_cancelar:true});
  await etapa(sumar(pasadoManiana,1),'11:50');
  const afterCancelled=(await b.sql("select count(*)::int n from private.inventario_reubicacion_avisos where reubicacion_id=$1",[dueFuture.pending]))[0].n;
  ok(cancelled.ok&&afterCancelled===futureBeforeCancel,
    'al cancelar la reserva futura termina el aviso diario en el tick siguiente');
  await b.sql('update private.inventario_config set habilitado=false where id=1');
  await b.sql('update private.salidas_recordatorios_config set habilitado=true where id=1');
  const flagsOff=await addPending(sumar(pasadoManiana,2),'Reserva ficticia para probar flags');
  await etapa(sumar(pasadoManiana,2),'11:50');
  const noInventoryFlag=(await b.sql("select count(*)::int n from private.inventario_reubicacion_avisos where reubicacion_id=$1",[flagsOff.pending]))[0].n;
  await b.sql('update private.inventario_config set habilitado=true where id=1');
  await b.sql('update private.salidas_recordatorios_config set habilitado=false where id=1');
  await etapa(sumar(pasadoManiana,3),'11:50');
  const noReminderFlag=(await b.sql("select count(*)::int n from private.inventario_reubicacion_avisos where reubicacion_id=$1",[flagsOff.pending]))[0].n;
  ok(noInventoryFlag===0&&noReminderFlag===0,
    'el entrypoint respeta por separado tanto el interruptor del inventario como el de recordatorios');
  const queuedRelocations=await b.sql("select count(*)::int n,bool_and(enviado=false) sin_envio from private.push_cola where lower(titulo) like '%reubica%'");
  ok(queuedRelocations[0].n>=3&&queuedRelocations[0].sin_envio,
    'todas las notificaciones de reubicación de QA quedaron en cola local sin transporte ni envío');
  await b.sql('update private.salidas_recordatorios_config set habilitado=false where id=1');
  ok(actorAuditoria({quien:'admin',detalle:{alias:'Dueño'},accion:'salida_responsable'})==='Dueño (dueño)'
    &&actorAuditoria({quien:'recepcion',detalle:{alias:'Recepción'},accion:'salida_responsable_liberar'})==='Recepción (recepción)'
    &&actorAuditoria({quien:'sistema',detalle:{alias:'Sistema'},accion:'salida_responsable_liberar'})==='Sistema (sistema)'
    &&actorAuditoria({quien:'Sistema',accion:'salida_responsable_liberar'})==='Sistema'
    &&actorAuditoria({quien:'Dueño',accion:'salida_responsable'})==='Dueño'
    &&actorAuditoria({quien:'Recepción',accion:'salida_responsable_liberar'})==='Recepción'
    &&actorAuditoria({quien:'Recepción',detalle:{alias:'Recepción'},accion:'salida_responsable_liberar'})==='Recepción (recepción)',
    'la cronología separa rol/alias y sigue mostrando correctamente los roles canónicos e históricos');
}catch(e){console.error('ERROR:',e.stack||e);fallas++;}
finally{await b.cerrar();}
console.log(`\nPruebas sintéticas de avisos y responsables: ${fallas?'FALLA':'OK'}`);
process.exit(fallas?1:0);
