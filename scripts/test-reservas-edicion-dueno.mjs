// Pruebas aisladas de edición de reservas por rol; no usa datos del hotel.
import fs from 'node:fs';
import { iniciarBackend, CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION } from './backend-local.mjs';
process.env.INVENTARIO_PREVIEW = '1';
const b = await iniciarBackend({ puerto: 0, estadias: true });
let failures=0;
const ok=(v,m)=>{ console.log((v?'OK    ':'FALLA ')+m); if(!v) failures++; };
const one=async(q,p=[]) => (await b.sql(q,p))[0];
const owner='admin-equipo-test-123';
try {
  await b.exec(fs.readFileSync(new URL('../supabase/migrations/20261223040000_reservas_edicion_solo_dueno.sql',import.meta.url),'utf8'));
  await b.exec(fs.readFileSync(new URL('../supabase/migrations/20261223050000_reservas_correccion_historica.sql',import.meta.url),'utf8'));
  await b.exec(fs.readFileSync(new URL('../supabase/migrations/20261223030000_inventario_tablero_historial_checkins.sql',import.meta.url),'utf8'));
  await b.exec(fs.readFileSync(new URL('../supabase/migrations/20261223060000_inventario_corregir_vinculo_activo.sql',import.meta.url),'utf8'));
  await b.sql(SQL_RECEPCION,[CLAVE_RECEPCION]);
  await b.sql("insert into private.usuarios(alias,rol,hash_clave) values('Dueño alternativo','admin',extensions.crypt($1,extensions.gen_salt('bf')))",[owner]);
  const token='sd_'+'a'.repeat(64);
  await b.sql("insert into private.sesiones(token_hash,rol,usuario_id,vence) select encode(extensions.digest($1,'sha256'),'hex'),'admin',id,now()+interval '1 day' from private.usuarios where alias='Dueño alternativo'",[token]);
  const hoy=(await one("select to_char((now() at time zone 'America/Argentina/Buenos_Aires')::date,'YYYY-MM-DD') d")).d;
  const canal=(await one("select id from private.catalogo where tipo='canal' and nombre='Directo' limit 1")).id;
  const categoria=(await one("select id from private.catalogo where tipo='categoria' and nombre='Doble' limit 1")).id;
  const crear=async(hab,salio) => (await one(`insert into private.estadias
    (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,categoria_id,noche_operativa,llegada_real,salio_en)
    values ($1,1000,'ARS',2,$2::date,'Fixture',1000,1,2,$3,$4,$2::date-1,now()-interval '1 day',
      case when $5 then now() else null end) returning id`,[hab,hoy,canal,categoria,salio])).id;
  const activa=await crear('Q51',false),cerrada=await crear('Q52',true);
  const antigua=(await one("select to_char(current_date-500,'YYYY-MM-DD') d")).d;
  await b.sql('update private.estadias set fecha_cobro=$1::date where id=$2',[antigua,cerrada]);
  const args=(id,clave,monto=1000) => ({p_clave:clave,p_id:id,p_habitacion:id===activa?'Q53':'Q52',
    p_monto:monto,p_moneda:'ARS',p_medio_pago:2,p_fecha:id===cerrada?antigua:hoy,p_pago_hotel:1000,p_fecha_sena:null,
    p_noches:2,p_canal:canal,p_categoria:categoria,p_huespedes:1});
  await b.sql("insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id) values (87521,'{}'::jsonb,'{}'::jsonb,'Q52',$1)",[cerrada]);
  const linkedCheckin=(await one('select id from private.checkins where estadia_id=$1',[cerrada])).id;
  const guestRoomDenied=await b.llamar('recepcion_editar',{p_clave:CLAVE_RECEPCION,p_id:linkedCheckin,p_datos:{},p_habitacion:'Q59'});
  ok(guestRoomDenied.error==='sin_permiso' && (await one('select habitacion from private.checkins where id=$1',[linkedCheckin])).habitacion==='Q52',
    'Recepción no cambia el cuarto de una reserva mediante edición de huésped');
  const otherMedium=(await one('select id from private.medios_pago where id<>2 and activo order by id limit 1')).id;
  const guest={nombre:'Prueba',apellido:'Sintetica',email:'prueba@example.test',telefono:'+5491112345678',
    nacionalidad:'Argentina',localidad:'Buenos Aires',domicilio:'Calle 123',doc_tipo:'DNI',doc_numero:'12345678'};
  const legacy=(await one("insert into private.checkins(grupo,datos,consentimiento,habitacion,medio_pago_id) values (87525,'{}'::jsonb,'{}'::jsonb,'Q60',2) returning id")).id;
  const legacyRoomDenied=await b.llamar('recepcion_editar',{p_clave:CLAVE_RECEPCION,p_id:legacy,p_datos:guest,p_habitacion:'Q61'});
  const legacyPaymentDenied=await b.llamar('recepcion_editar',{p_clave:CLAVE_RECEPCION,p_id:legacy,p_datos:{...guest,medio_pago:otherMedium},p_habitacion:'Q60'});
  const linkedPaymentDenied=await b.llamar('recepcion_editar',{p_clave:CLAVE_RECEPCION,p_id:linkedCheckin,p_datos:{...guest,medio_pago:otherMedium},p_habitacion:'Q52'});
  const guestEdit=await b.llamar('recepcion_editar',{p_clave:CLAVE_RECEPCION,p_id:legacy,p_datos:guest,p_habitacion:'Q60'});
  const legacyAfter=await one('select habitacion,medio_pago_id,datos from private.checkins where id=$1',[legacy]);
  ok(legacyRoomDenied.error==='sin_permiso' && legacyPaymentDenied.error==='sin_permiso' && linkedPaymentDenied.error==='sin_permiso'
    && guestEdit.ok && legacyAfter.habitacion==='Q60' && Number(legacyAfter.medio_pago_id)===2 && legacyAfter.datos.nombre==='Prueba',
    'Recepción no cambia cuarto o medio de check-in legado ni vinculado, pero corrige datos de huésped');
  const ownerLegacy=await b.llamar('admin_huesped_editar',{p_clave:token,p_id:legacy,p_datos:guest,p_habitacion:'Q61'});
  ok(ownerLegacy.error==='usar_corregir_habitacion' && (await one('select habitacion from private.checkins where id=$1',[legacy])).habitacion==='Q60',
    'el editor genérico exige usar la corrección auditada para el cuarto legado');
  const room=(await one("insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por,creado_por,actualizado_por) values ('Q52','lista',now(),'Fixture','Fixture','Fixture') returning id")).id;
  await b.sql(`insert into private.inventario_vinculaciones_iniciales(solicitud,estadia_id,habitacion_id,habitacion_anterior,habitacion_nueva,actor,motivo)
    values ('a56b2fb3-f0c3-4822-9a3e-000000000052',$1,$2,'Q52','Q52','Fixture','Vínculo sintético')`,[cerrada,room]);
  await b.sql(`insert into private.habitaciones_limpiezas(habitacion_id,estadia_id,salida_verificada_en,limpiada_en,limpiada_por)
    select $1,id,salio_en,now(),'Fixture' from private.estadias where id=$2`,[room,cerrada]);
  const activeRoom=(await one("insert into private.habitaciones_fisicas(habitacion,estado_operativo,creado_por,actualizado_por) values ('Q51','por_verificar','Fixture','Fixture') returning id")).id;
  await b.sql(`insert into private.inventario_vinculaciones_iniciales(solicitud,estadia_id,habitacion_id,habitacion_anterior,habitacion_nueva,actor,motivo)
    values ('a56b2fb3-f0c3-4822-9a3e-000000000051',$1,$2,'Q51','Q51','Fixture','Vínculo sintético')`,[activa,activeRoom]);
  const linkedMove=await b.llamar('recepcion_estadia_habitacion_corregir',{p_clave:owner,p_id:activa,p_habitacion:'Q53'});
  ok(linkedMove.error==='inventario_vinculo_activo_revisar'
    && (await one('select habitacion from private.estadias where id=$1',[activa])).habitacion==='Q51',
    'la corrección ordinaria no cambia silenciosamente un vínculo físico activo');
  await b.sql("insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id) values (87522,'{}'::jsonb,'{}'::jsonb,'Q51',$1)",[activa]);
  await b.exec("insert into private.habitaciones_fisicas(habitacion,estado_operativo,creado_por,actualizado_por) values ('Q53','por_verificar','Fixture','Fixture')");
  await b.sql("update private.estadias set habitacion='Q99' where id=$1",[activa]);
  const mismatchBoard=await b.llamar('admin_inventario_tablero_datos',{p_clave:CLAVE_ADMIN});
  const mismatch=mismatchBoard.vinculadas?.find(x=>Number(x.estadia_id)===Number(activa));
  const activeRoomSnapshot=await one('select actualizado,estado_operativo from private.habitaciones_fisicas where id=$1',[activeRoom]);
  const blockedState=await b.llamar('admin_inventario_tablero_estado_guardar',{
    p_clave:CLAVE_ADMIN,p_habitacion_id:activeRoom,p_estado:'lista',p_motivo:'Intento sintético'});
  const blockedBatch=await b.llamar('admin_inventario_tablero_config_guardar_checkins',{
    p_clave:CLAVE_ADMIN,p_cambios:[{habitacion_id:activeRoom,estado:'lista',
      actualizado:activeRoomSnapshot.actualizado,motivo:'Intento sintético'}]});
  ok(blockedState.error==='inventario_checkin_real_requiere_salida'
    && blockedBatch.error==='inventario_checkin_real_requiere_salida'
    && (await one('select estado_operativo from private.habitaciones_fisicas where id=$1',[activeRoom])).estado_operativo===activeRoomSnapshot.estado_operativo,
    'el vínculo físico contradictorio impide marcar Libre tanto individualmente como en lote');
  const reconcile=await b.llamar('admin_inventario_vinculo_corregir',{
    p_clave:token,p_solicitud:'a56b2fb3-f0c3-4822-9a3e-000000000055',p_estadia_id:activa,
    p_habitacion_origen:'Q51',p_habitacion_registrada:'Q99',p_habitacion_destino:'Q51',p_motivo:'Corregir dato inconsistente'});
  ok(mismatch?.habitacion==='Q51' && mismatch?.habitacion_reserva==='Q99' && reconcile.ok
    && (await one('select habitacion from private.estadias where id=$1',[activa])).habitacion==='Q51',
    'el tablero muestra el vínculo físico y permite corregir explícitamente un texto contradictorio');
  const moveArgs={p_clave:token,p_solicitud:'a56b2fb3-f0c3-4822-9a3e-000000000053',
    p_estadia_id:activa,p_habitacion_origen:'Q51',p_habitacion_registrada:'Q51',p_habitacion_destino:'Q53',p_motivo:'Corregir vínculo verificado'};
  const deniedMove=await b.llamar('admin_inventario_vinculo_corregir',{...moveArgs,p_clave:CLAVE_RECEPCION});
  const beforeMove=await one('select monto,pago_hotel,salio_en,noches from private.estadias where id=$1',[activa]);
  const moved=await b.llamar('admin_inventario_vinculo_corregir',moveArgs);
  const retried=await b.llamar('admin_inventario_vinculo_corregir',moveArgs);
  const afterMove=await one('select habitacion,monto,pago_hotel,salio_en,noches from private.estadias where id=$1',[activa]);
  const ledger=await one('select h.habitacion from private.inventario_vinculaciones_iniciales v join private.habitaciones_fisicas h on h.id=v.habitacion_id where v.estadia_id=$1',[activa]);
  ok(!deniedMove.ok && moved.ok && retried.ok && retried.idempotente && afterMove.habitacion==='Q53' && ledger.habitacion==='Q53'
    && ['monto','pago_hotel','salio_en','noches'].every(k=>String(beforeMove[k])===String(afterMove[k])),
    'corrección explícita de vínculo es auditada, idempotente y no inventa checkout ni cambia pagos');
  const staleMove=await b.llamar('admin_inventario_vinculo_corregir',{...moveArgs,p_solicitud:'a56b2fb3-f0c3-4822-9a3e-000000000054',p_habitacion_destino:'Q52'});
  ok(!staleMove.ok && (await one('select habitacion from private.estadias where id=$1',[activa])).habitacion==='Q53',
    'una revisión obsoleta no pisa el vínculo ya corregido');
  const denied=await b.llamar('recepcion_estadia_editar',args(activa,CLAVE_RECEPCION,1100));
  const roomDenied=await b.llamar('recepcion_estadia_habitacion_corregir',{p_clave:CLAVE_RECEPCION,p_id:activa,p_habitacion:'Q53'});
  ok(denied.error==='sin_permiso' && roomDenied.error==='sin_permiso',
    'Recepción no edita ni corrige cuarto de reserva existente por RPC');
  const historicalDifferent=(await one("insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id) values (87524,'{}'::jsonb,'{}'::jsonb,'Q58',$1) returning id",[cerrada])).id;
  await b.sql('update private.checkins set medio_pago_id=$1 where id=$2',[otherMedium,historicalDifferent]);
  const openEdit=await b.llamar('recepcion_estadia_editar',args(activa,owner,1100));
  const before=await one('select salio_en,reabierta_en,habitacion from private.estadias where id=$1',[cerrada]);
  const closedEdit=await b.llamar('recepcion_estadia_editar',{...args(cerrada,owner,1100),p_huespedes:2});
  const after=await one('select salio_en,reabierta_en,habitacion,monto from private.estadias where id=$1',[cerrada]);
  const checkinAfterEdit=await one('select habitacion,medio_pago_id from private.checkins where id=$1',[historicalDifferent]);
  ok(checkinAfterEdit.habitacion==='Q58' && Number(checkinAfterEdit.medio_pago_id)===Number(otherMedium),
    'editar otro campo conserva habitación y medio de pago de cada check-in histórico');
  ok(openEdit.ok && closedEdit.ok && Number(after.monto)===1100,
    'otro usuario con rol Dueño edita reservas abierta y con salida');
  ok(String(before.salio_en)===String(after.salio_en) && String(before.reabierta_en)===String(after.reabierta_en)
    && before.habitacion===after.habitacion,'editar reserva histórica conserva salida y no reabre');
  const histDenied=await b.llamar('admin_reserva_habitacion_historica_corregir',
    {p_clave:CLAVE_RECEPCION,p_id:cerrada,p_habitacion:'Q59',p_motivo:'Corrección sintética'});
  const histBefore=await one(`select e.habitacion,e.salio_en,e.pago_hotel,e.monto,
    (select habitacion from private.checkins where estadia_id=e.id limit 1) checkin,
    (select habitacion_id from private.habitaciones_limpiezas where estadia_id=e.id limit 1) limpieza
    from private.estadias e where e.id=$1`,[cerrada]);
  const corrected=await b.llamar('admin_reserva_habitacion_historica_corregir',
    {p_clave:token,p_id:cerrada,p_habitacion:'Q59',p_motivo:'Corrección sintética'});
  const histAfter=await one(`select e.habitacion,e.salio_en,e.pago_hotel,e.monto,
    (select habitacion from private.checkins where estadia_id=e.id limit 1) checkin,
    (select habitacion_id from private.habitaciones_limpiezas where estadia_id=e.id limit 1) limpieza
    from private.estadias e where e.id=$1`,[cerrada]);
  const history=await b.llamar('admin_reservas_historial',{p_clave:token,p_buscar:'Q59'});
  const row=history.reservas?.find(x=>Number(x.id)===Number(cerrada) && x.tipo==='estadia');
  ok(!histDenied.ok && corrected.ok && row?.habitacion==='Q59' && row?.habitacion_operativa==='Q52',
    'Dueño alternativo corrige y consulta etiqueta histórica; Recepción queda rechazada');
  ok(['habitacion','salio_en','pago_hotel','monto','checkin','limpieza'].every(k=>String(histBefore[k])===String(histAfter[k])),
    'corrección histórica preserva cuarto operativo, checkout, pagos, check-in y evidencia de limpieza');
  const correctedBlank=(await one("insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id) values (87523,'{}'::jsonb,'{}'::jsonb,null,$1) returning id",[cerrada])).id;
  const picker=await b.llamar('admin_inventario_tablero_historial_buscar',
    {p_clave:CLAVE_ADMIN,p_habitacion_id:room,p_buscar:'Q59',p_offset:0,p_limit:25});
  const pickerRow=picker.rows?.find(x=>Number(x.checkin_id)===Number(linkedCheckin));
  const board=await b.llamar('admin_inventario_tablero_datos',{p_clave:CLAVE_ADMIN});
  const physical=board.vinculadas?.find(x=>Number(x.estadia_id)===Number(cerrada));
  ok(picker.rows?.some(x=>Number(x.checkin_id)===Number(correctedBlank) && x.habitacion_origen==='Q59' && x.habitacion_operativa==null)
    && pickerRow?.habitacion_origen==='Q59' && pickerRow?.habitacion_operativa==='Q52'
    && pickerRow?.motivo_no_vinculable==='salida_real'
    && physical?.habitacion==='Q52' && physical?.limpiada_en,
    'búsqueda muestra corrección histórica y cuarto operativo; tablero conserva evidencia de limpieza');
  await b.sql("update private.checkins set quitado_en=now() where id=$1",[legacy]);
  const legacyBeforeHist=await one('select row_to_json(c)::text as snapshot from private.checkins c where id=$1',[legacy]);
  const legacySearch=await b.llamar('admin_checkins_historicos_buscar',{p_clave:token,p_buscar:String(legacy),p_offset:0,p_limit:25});
  const legacyRow=legacySearch.rows?.find(x=>Number(x.checkin_id)===Number(legacy));
  const legacyDenied=await b.llamar('admin_checkin_habitacion_historica_corregir',{p_clave:CLAVE_RECEPCION,p_checkin_id:legacy,p_anterior:'Q60',p_habitacion:'Q62',p_motivo:'Corregir dato legado'});
  const legacyCorrected=await b.llamar('admin_checkin_habitacion_historica_corregir',{p_clave:token,p_checkin_id:legacy,p_anterior:'Q60',p_habitacion:'Q62',p_motivo:'Corregir dato legado'});
  const legacyStale=await b.llamar('admin_checkin_habitacion_historica_corregir',{p_clave:token,p_checkin_id:legacy,p_anterior:'Q60',p_habitacion:'Q63',p_motivo:'Corrección obsoleta'});
  const legacyAfterHist=await one('select row_to_json(c)::text as snapshot from private.checkins c where id=$1',[legacy]);
  const auditLegacy=await one('select habitacion_anterior,habitacion_nueva,actor,motivo,corregido_en from private.checkin_habitacion_historica where checkin_id=$1 order by id desc limit 1',[legacy]);
  const noStayPicker=await b.llamar('admin_inventario_tablero_historial_buscar',{p_clave:CLAVE_ADMIN,p_habitacion_id:room,p_buscar:'Q62',p_offset:0,p_limit:25});
  ok(legacyRow?.quitado_en && !legacyRow?.salio_en && !legacyDenied.ok && legacyCorrected.ok && legacyStale.error==='revision_obsoleta'
    && legacyBeforeHist.snapshot===legacyAfterHist.snapshot && auditLegacy.habitacion_anterior==='Q60' && auditLegacy.habitacion_nueva==='Q62'
    && auditLegacy.actor==='Dueño alternativo' && auditLegacy.motivo==='Corregir dato legado' && !!auditLegacy.corregido_en
    && noStayPicker.rows?.some(x=>Number(x.checkin_id)===Number(legacy) && x.habitacion_origen==='Q62'),
    'Dueño corrige etiqueta de legado retirado sin reactivarlo ni inventar salida; audita antes, después, alias, motivo y fecha');
  const closedBeforeLabel=await one(`select row_to_json(e)::text stay,
    (select row_to_json(c)::text from private.checkins c where c.id=$2) checkin,
    (select row_to_json(l)::text from private.habitaciones_limpiezas l where l.estadia_id=e.id limit 1) limpieza
    from private.estadias e where e.id=$1`,[cerrada,linkedCheckin]);
  const beforePhysical=await one('select row_to_json(h)::text habitacion from private.habitaciones_fisicas h where id=$1',[room]);
  const alternateClosed=await b.llamar('admin_huesped_editar',{p_clave:token,p_id:linkedCheckin,p_datos:guest,p_habitacion:'Q64'});
  const afterAlternate=await one(`select row_to_json(e)::text stay,
    (select row_to_json(c)::text from private.checkins c where c.id=$2) checkin,
    (select row_to_json(l)::text from private.habitaciones_limpiezas l where l.estadia_id=e.id limit 1) limpieza,
    (select row_to_json(h)::text from private.habitaciones_fisicas h where h.id=$3) habitacion
    from private.estadias e where e.id=$1`,[cerrada,linkedCheckin,room]);
  ok(alternateClosed.error==='usar_corregir_habitacion' && ['stay','checkin','limpieza'].every(k=>closedBeforeLabel[k]===afterAlternate[k])
    && afterAlternate.habitacion===beforePhysical.habitacion,
    'la vía genérica no cambia cuarto histórico, salida, pagos, fechas, limpieza u ocupación');
  const closedLabel=await b.llamar('admin_checkin_habitacion_historica_corregir',{p_clave:token,p_checkin_id:linkedCheckin,p_anterior:'Q52',p_habitacion:'Q64',p_motivo:'Corregir etiqueta histórica'});
  const closedAfterLabel=await one(`select row_to_json(e)::text stay,
    (select row_to_json(c)::text from private.checkins c where c.id=$2) checkin,
    (select row_to_json(l)::text from private.habitaciones_limpiezas l where l.estadia_id=e.id limit 1) limpieza
    from private.estadias e where e.id=$1`,[cerrada,linkedCheckin]);
  const activeCheckin=(await one('select id from private.checkins where estadia_id=$1 limit 1',[activa])).id;
  const activeRejected=await b.llamar('admin_checkin_habitacion_historica_corregir',{p_clave:token,p_checkin_id:activeCheckin,p_anterior:'Q53',p_habitacion:'Q64',p_motivo:'No cambiar ocupación'});
  ok(closedLabel.ok && ['stay','checkin','limpieza'].every(k=>closedBeforeLabel[k]===closedAfterLabel[k])
    && activeRejected.error==='estadia_activa',
    'etiqueta histórica conserva salida, fechas, pagos, cuarto operativo y limpieza; no permite corregir ocupación activa');
  const unknownLegacy=(await one("insert into private.checkins(grupo,datos,consentimiento,habitacion,medio_pago_id) values (87526,'{}'::jsonb,'{}'::jsonb,'Q80',2) returning id")).id;
  const unknownBefore=await one('select row_to_json(c)::text snapshot from private.checkins c where id=$1',[unknownLegacy]);
  const unknownList=await b.llamar('admin_checkins_historicos_buscar',{p_clave:token,p_buscar:String(unknownLegacy),p_offset:0,p_limit:25});
  const unknownRow=unknownList.rows?.find(x=>Number(x.checkin_id)===Number(unknownLegacy));
  const unknownChange=await b.llamar('admin_checkin_habitacion_historica_corregir',{p_clave:token,p_checkin_id:unknownLegacy,p_anterior:'Q80',p_habitacion:'Q82',p_motivo:'Dato sin estadía'});
  const unknownAfter=await one('select row_to_json(c)::text snapshot from private.checkins c where id=$1',[unknownLegacy]);
  ok(unknownRow && !unknownRow.estadia_id && !unknownRow.salio_en && !unknownRow.quitado_en && unknownChange.ok
    && unknownBefore.snapshot===unknownAfter.snapshot,
    'otro Dueño corrige legado sin estadía ni retiro sin inventar salida ni modificar el registro');
  const anotada={p_titular:'Sintético',p_ingreso:hoy,p_habitacion:'Q54',p_noches:1,p_categoria:categoria,p_canal:canal,
    p_huespedes:1,p_efectivo:5000,p_transferencia:null,p_usd:null,p_sena:0,p_fecha_sena:null,p_nota:null};
  const creada=await b.llamar('recepcion_anotada_guardar',{p_clave:CLAVE_RECEPCION,p_id:null,...anotada});
  await b.sql('update private.reservas_anotadas set fecha_ingreso=$1::date where id=$2',[antigua,creada.id]);
  const recepEdit=await b.llamar('recepcion_anotada_guardar',{p_clave:CLAVE_RECEPCION,p_id:creada.id,...anotada,p_ingreso:antigua});
  const ownerEdit=await b.llamar('recepcion_anotada_guardar',{p_clave:owner,p_id:creada.id,...anotada,p_ingreso:antigua,p_nota:'Corregida'});
  ok(creada.ok && recepEdit.error==='sin_permiso' && ownerEdit.ok,
    'Recepción crea anotada y solo un Dueño corrige la existente');
} finally { await b.cerrar(); }
console.log(`Edición por rol: ${failures?'FALLA':'OK'}`);
if(failures) process.exitCode=1;
