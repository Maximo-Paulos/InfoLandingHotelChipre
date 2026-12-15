// Coexistencia sintética de los pilotos media jornada + inventario sobre PGlite desechable.
import { CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION, iniciarBackend } from './backend-local.mjs';
process.env.INVENTARIO_PREVIEW = '1';
const back = await iniciarBackend({ puerto: 0, estadias: true });
let failures = 0;
const ok = (condition, message) => { console.log(`${condition ? 'OK    ' : 'FALLA '}${message}`); if (!condition) failures++; };
const call = (name, args) => back.llamar(name, args);
try {
  await back.sql(`update private.checkin_config set activo=true,usos_max=20 where id=1`);
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const day = (await back.sql("select to_char((now() at time zone 'America/Argentina/Buenos_Aires')::date,'YYYY-MM-DD') d"))[0].d;
  const prev = (await back.sql("select to_char((now() at time zone 'America/Argentina/Buenos_Aires')::date - 1,'YYYY-MM-DD') d"))[0].d;
  const ch = (await back.sql("select id from private.catalogo where tipo='canal' and nombre='Directo'"))[0].id;
  const cat = (await back.sql("select id from private.catalogo where tipo='categoria' and nombre='Doble'"))[0].id;
  const stay = await call('recepcion_reserva_nueva', {
    p_clave: CLAVE_RECEPCION,p_habitacion:'708',p_monto:50000,p_pago_hotel:50000,p_moneda:'ARS',p_medio_pago:2,
    p_fecha:prev,p_fecha_sena:null,p_noches:1,p_canal:ch,p_categoria:cat,p_huespedes:1,p_llegada_real:`${prev}T14:00:00-03:00`
  });
  ok(stay?.id, 'crea fixture aislado antes de activar el padrón');
  await back.sql(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
    values(1,'{}'::jsonb,'{"aceptado":true}'::jsonb,'708',$1)`, [stay.id]);
  let r = await call('admin_media_jornada_config', {p_clave:CLAVE_ADMIN,p_habilitada:true});
  ok(r.ok, 'activa el piloto media jornada únicamente dentro del fixture');
  await back.exec(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por)
    values('708','ocupada',now(),'Fixture');
    update private.inventario_config set padron_confirmado=true,reservas_revisadas=true,
      cobertura_desde=(now() at time zone 'America/Argentina/Buenos_Aires')::date-1,
      cobertura_hasta_exclusiva=(now() at time zone 'America/Argentina/Buenos_Aires')::date+30,habilitado=true where id=1`);
  ok((await back.sql('select habilitado from private.inventario_config where id=1'))[0].habilitado,
    'habilita inventario tras completar padrón, revisión y cobertura sintéticos');
  const half = await call('recepcion_media_jornada', {p_clave:CLAVE_RECEPCION,p_id:stay.id,p_hora:'16:00',p_monto:20000,p_moneda:'ARS'});
  ok(half.ok, `ambos pilotos aceptan la primera media jornada con habitación ocupada y conocida (${half.error ?? 'ok'})`);
  const overnight = await call('recepcion_media_jornada_noche', {p_clave:CLAVE_RECEPCION,p_jornada_id:half.id,p_precio_noche:40000,p_moneda:'ARS',p_nota:'fixture combinado'});
  ok(overnight.ok && overnight.salida_hora==='10:00', `ambos pilotos aceptan convertir a noche completa hasta las 10 (${overnight.error ?? 'ok'})`);
  await back.sql(`create or replace function private.media_jornada_hoy() returns date language sql stable security definer set search_path='' as $$ select ('${day}'::date + 1) $$`);
  const nextHalf = await call('recepcion_media_jornada', {p_clave:CLAVE_RECEPCION,p_id:stay.id,p_hora:'16:00',p_monto:20000,p_moneda:'ARS'});
  ok(nextHalf.ok && nextHalf.salida===new Date(Date.parse(`${day}T12:00:00Z`)+86400000).toISOString().slice(0,10),
    'ambos pilotos aceptan media jornada siguiente después del upgrade, sin cambiar noches base');
  ok((await back.sql('select noches from private.estadias where id=$1',[stay.id]))[0].noches===1,
    'la secuencia no modifica las noches originalmente pactadas');
} catch (e) {
  console.error('ERROR prueba combinada sintética:', e.message); failures++;
} finally { await back.cerrar(); }
if (failures) process.exit(1);
console.log('Coexistencia sintética media jornada + inventario: OK');
