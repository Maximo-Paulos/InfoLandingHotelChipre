// Pruebas aisladas de edición de reservas por rol; no usa datos del hotel.
import fs from 'node:fs';
import { iniciarBackend, CLAVE_RECEPCION, SQL_RECEPCION } from './backend-local.mjs';
process.env.INVENTARIO_PREVIEW = '1';
const b = await iniciarBackend({ puerto: 0, estadias: true });
let failures=0;
const ok=(v,m)=>{ console.log((v?'OK    ':'FALLA ')+m); if(!v) failures++; };
const one=async(q,p=[]) => (await b.sql(q,p))[0];
const owner='admin-equipo-test-123';
try {
  await b.exec(fs.readFileSync(new URL('../supabase/migrations/20261223040000_reservas_edicion_solo_dueno.sql',import.meta.url),'utf8'));
  await b.sql(SQL_RECEPCION,[CLAVE_RECEPCION]);
  await b.sql("insert into private.usuarios(alias,rol,hash_clave) values('Dueño alternativo','admin',extensions.crypt($1,extensions.gen_salt('bf')))",[owner]);
  const hoy=(await one("select to_char((now() at time zone 'America/Argentina/Buenos_Aires')::date,'YYYY-MM-DD') d")).d;
  const canal=(await one("select id from private.catalogo where tipo='canal' and nombre='Directo' limit 1")).id;
  const categoria=(await one("select id from private.catalogo where tipo='categoria' and nombre='Doble' limit 1")).id;
  const crear=async(hab,salio) => (await one(`insert into private.estadias
    (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,categoria_id,noche_operativa,llegada_real,salio_en)
    values ($1,1000,'ARS',2,$2::date,'Fixture',1000,1,2,$3,$4,$2::date-1,now()-interval '1 day',
      case when $5 then now() else null end) returning id`,[hab,hoy,canal,categoria,salio])).id;
  const activa=await crear('Q51',false),cerrada=await crear('Q52',true);
  const args=(id,clave,monto=1000) => ({p_clave:clave,p_id:id,p_habitacion:id===activa?'Q51':'Q52',
    p_monto:monto,p_moneda:'ARS',p_medio_pago:2,p_fecha:hoy,p_pago_hotel:1000,p_fecha_sena:null,
    p_noches:2,p_canal:canal,p_categoria:categoria,p_huespedes:1});
  const denied=await b.llamar('recepcion_estadia_editar',args(activa,CLAVE_RECEPCION,1100));
  const roomDenied=await b.llamar('recepcion_estadia_habitacion_corregir',{p_clave:CLAVE_RECEPCION,p_id:activa,p_habitacion:'Q53'});
  ok(denied.error==='sin_permiso' && roomDenied.error==='sin_permiso',
    'Recepción no edita ni corrige cuarto de reserva existente por RPC');
  const openEdit=await b.llamar('recepcion_estadia_editar',args(activa,owner,1100));
  const before=await one('select salio_en,reabierta_en,habitacion from private.estadias where id=$1',[cerrada]);
  const closedEdit=await b.llamar('recepcion_estadia_editar',args(cerrada,owner,1100));
  const after=await one('select salio_en,reabierta_en,habitacion,monto from private.estadias where id=$1',[cerrada]);
  ok(openEdit.ok && closedEdit.ok && Number(after.monto)===1100,
    'otro usuario con rol Dueño edita reservas abierta y con salida');
  ok(String(before.salio_en)===String(after.salio_en) && String(before.reabierta_en)===String(after.reabierta_en)
    && before.habitacion===after.habitacion,'editar reserva histórica conserva salida y no reabre');
  const anotada={p_titular:'Sintético',p_ingreso:hoy,p_habitacion:'Q54',p_noches:1,p_categoria:categoria,p_canal:canal,
    p_huespedes:1,p_efectivo:5000,p_transferencia:null,p_usd:null,p_sena:0,p_fecha_sena:null,p_nota:null};
  const creada=await b.llamar('recepcion_anotada_guardar',{p_clave:CLAVE_RECEPCION,p_id:null,...anotada});
  const recepEdit=await b.llamar('recepcion_anotada_guardar',{p_clave:CLAVE_RECEPCION,p_id:creada.id,...anotada});
  const ownerEdit=await b.llamar('recepcion_anotada_guardar',{p_clave:owner,p_id:creada.id,...anotada,p_nota:'Corregida'});
  ok(creada.ok && recepEdit.error==='sin_permiso' && ownerEdit.ok,
    'Recepción crea anotada y solo un Dueño corrige la existente');
} finally { await b.cerrar(); }
console.log(`Edición por rol: ${failures?'FALLA':'OK'}`);
if(failures) process.exitCode=1;
