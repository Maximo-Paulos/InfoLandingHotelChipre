// Avisos 30/15/0, reaviso, idempotencia y «Yo me ocupo» sobre Postgres sintético.
import { CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION, iniciarBackend } from './backend-local.mjs';
process.env.INVENTARIO_PREVIEW='1';
let fallas=0;
const ok=(c,m)=>{console.log(`${c?'OK    ':'FALLA '}${m}`);if(!c)fallas++;};
const b=await iniciarBackend({puerto:0,estadias:true});
const llamar=(n,a)=>b.llamar(n,a);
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

  const h2=await alta('R-REPROG',sumar(hoy,-1));
  await llamar('recepcion_salida_ocupar',{p_clave:CLAVE_RECEPCION,p_estadia_id:h2,p_reasignar:false});
  // Simula que la salida se mueve y luego vuelve al horario anterior. El reclamo no debe revivir.
  await b.sql('update private.estadias set noches=2 where id=$1',[h2]);
  const liberadoPorCambio=(await b.sql('select liberado_en is not null ok from private.salidas_responsables where estadia_id=$1',[h2]))[0].ok;
  await b.sql('update private.estadias set noches=1 where id=$1',[h2]);
  const listaTrasRegreso=await llamar('recepcion_salidas_responsables',{p_clave:CLAVE_RECEPCION});
  ok(liberadoPorCambio&&listaTrasRegreso.ok&&!listaTrasRegreso.responsables.some(x=>x.estadia_id===h2), 'un reclamo se invalida de forma permanente cuando cambia la salida, aunque luego vuelva a la hora anterior');
  await b.sql('update private.estadias set noches=2 where id=$1',[h2]);
  const oldWindow=await etapa(hoy,'09:30');
  ok(oldWindow.ok&&(await b.sql("select count(*)::int n from private.salidas_recordatorios_enviados where fecha_local=$1 and etapa='30'",[hoy]))[0].n===1,'cambio de salida evita reutilizar la ventana vieja del recordatorio');
  await etapa(sumar(hoy,1),'09:30');
  ok((await b.sql("select count(*)::int n from private.salidas_recordatorios_enviados where fecha_local=$1 and etapa='30'",[sumar(hoy,1)]))[0].n===1,'la salida reprogramada produce aviso en su nuevo horario previsto');
}catch(e){console.error('ERROR:',e.stack||e);fallas++;}
finally{await b.cerrar();}
console.log(`\nPruebas sintéticas de avisos y responsables: ${fallas?'FALLA':'OK'}`);
process.exit(fallas?1:0);
