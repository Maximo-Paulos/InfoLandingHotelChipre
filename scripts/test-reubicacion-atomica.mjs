// Pruebas sintéticas de la operación dueña «mover reserva entrante + extender».
import fs from 'node:fs';
import { CLAVE_RECEPCION, SQL_RECEPCION, iniciarBackend } from './backend-local.mjs';
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const b = await iniciarBackend({ puerto: 0, estadias: true });
let failures = 0;
const ok = (condition, message) => { console.log(`${condition ? 'OK    ' : 'FALLA '}${message}`); if (!condition) failures += 1; };
const fails = async (fn, contains) => { try { await fn(); return false; } catch (e) { return String(e.message).includes(contains); } };
try {
  await b.exec(read('../supabase/migrations/20261213235000_inventario_base_apagado.sql'));
  await b.exec(read('../supabase/migrations/20261214000100_extender_y_reubicar_atomico.sql'));
  await b.exec(read('../supabase/migrations/20261214000200_inventario_dueno_rpc.sql'));
  await b.exec(read('../supabase/migrations/20261214000300_extension_contexto_resolucion.sql'));
  await b.exec(`update private.admin set hash=extensions.crypt('qa-owner-fixture',extensions.gen_salt('bf')) where id=1;
    insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por)
      values ('201','lista',now(),'fixture'),('202','lista',now(),'fixture'),('203','lista',now(),'fixture'),('204','lista',now(),'fixture');
    insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa)
      values ('201',27000,'ARS',1,date '2026-12-14','fixture',9000,1,1,1,date '2026-12-20'),
             ('203',31000,'ARS',1,date '2026-12-14','fixture',31000,1,1,1,date '2026-12-20');
    insert into private.reservas_anotadas(cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,huespedes_esperados,precio_efectivo,sena)
      values ('fixture','Anotada sintética A',date '2026-12-21',2,'201',1,1,18000,0),
             ('fixture','Anotada sintética B',date '2026-12-21',2,'203',1,1,18000,0);
    insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
      select id,'{}'::jsonb,'{}'::jsonb,habitacion,id from private.estadias where habitacion in ('201','203');
    update private.habitaciones_fisicas set estado_operativo=case when habitacion in ('201','203') then 'ocupada' else 'lista' end,estado_desde=now(),estado_por='fixture';
    update private.inventario_config set padron_confirmado=true,reservas_revisadas=true,cobertura_desde=date '2026-12-01',cobertura_hasta_exclusiva=date '2027-02-01',habilitado=true where id=1;`);
  await b.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const stays = await b.sql(`select id,habitacion from private.estadias where habitacion in ('201','203') order by habitacion`);
  const ann = await b.sql(`select id,habitacion from private.reservas_anotadas where titular like 'Anotada sintética%' order by habitacion`);
  const ids = Object.fromEntries(stays.map(x => [x.habitacion, x.id]));
  const annIds = Object.fromEntries(ann.map(x => [x.habitacion, x.id]));
  const request = 'd9aa2140-67a7-43e7-982b-0f0ae7fbf0e1';
  const call = (stayId, annId, dest, requestId) => b.sql(`select public.admin_estadia_extender_reubicar(
    'qa-owner-fixture','${requestId}',${stayId},${annId},'${dest}',1,12000,2,null,'cobro',true,null,'Resolver cruce de reserva confirmado','USD') r`);
  await b.exec(`update private.checkin_config set activo=true where id=1;`);
  ok(await fails(() => b.sql(`select public.recepcion_estadia_extender_moneda(
    '${CLAVE_RECEPCION}',${ids['201']},1,12000,'ARS',1,null,'cobro',true,null)`), 'inventario_reserva_conflicto'),
    'la ruta normal de extensión activa el bloqueo server-side al cruzar una reserva entrante');
  ok((await b.sql(`select count(*)::int n from private.estadia_extensiones where estadia_id=${ids['201']}`))[0].n === 0,
    'la extensión bloqueada por conflicto no deja movimiento ni cobro parcial');
  const [contexto] = await b.sql(`select public.admin_inventario_extension_contexto('qa-owner-fixture',${ids['201']},1) r`);
  ok(contexto.r.ok === true && contexto.r.multiple === false && contexto.r.conflictos.length === 1,
    'el dueño recibe el único cruce con reserva y habitación, sin nombres de huéspedes');
  ok(!JSON.stringify(contexto.r).includes('Anotada sintética A') && contexto.r.destinos.some(x => x.habitacion === '202'),
    'el contexto no devuelve titulares y propone una habitación verificada para todo el tramo');
  const receptionToken = `sd_${'b'.repeat(64)}`;
  await b.exec(`insert into private.sesiones(token_hash,rol,etiqueta,vence)
    values(encode(extensions.digest('${receptionToken}','sha256'),'hex'),'recepcion','Fixture sintético',now()+interval '1 day');`);
  const [deniedContext] = await b.sql(`select public.admin_inventario_extension_contexto('${receptionToken}',${ids['201']},1) r`);
  ok(deniedContext.r.ok === false && ['sin_permiso','clave_incorrecta'].includes(deniedContext.r.error),
    'recepción no puede consultar conflictos ni destinos alternativos');
  await b.exec(`update private.inventario_config set habilitado=false where id=1;
    insert into private.reservas_anotadas(cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,huespedes_esperados,precio_efectivo,sena)
    values ('fixture','Cruce adicional sintético',date '2026-12-21',1,'201',1,1,18000,0);`);
  await b.exec(`update private.inventario_config set habilitado=true where id=1;`);
  const [multipleContext] = await b.sql(`select public.admin_inventario_extension_contexto('qa-owner-fixture',${ids['201']},1) r`);
  ok(multipleContext.r.ok === true && multipleContext.r.multiple === true && multipleContext.r.destinos.length === 0,
    'varios cruces se bloquean y no se ofrece una resolución parcial');
  await b.exec(`update private.reservas_anotadas set cancelada_en=now(),cancelada_por='fixture' where titular='Cruce adicional sintético';`);
  await b.exec(`create or replace function private.qa_deadlock_trigger() returns trigger language plpgsql as $$ begin
      if new.id=${annIds['201']} and new.habitacion is distinct from old.habitacion then
        raise exception using errcode='40P01',message='synthetic_deadlock'; end if; return new; end $$;
    create trigger qa_deadlock before update of habitacion on private.reservas_anotadas for each row execute function private.qa_deadlock_trigger();`);
  ok(await fails(() => call(ids['201'],annIds['201'],'202',request), 'synthetic_deadlock'),
    'un deadlock transitorio se propaga en vez de cachear un rechazo permanente');
  ok((await b.sql(`select count(*)::int n from private.inventario_operaciones where solicitud_id='${request}'`))[0].n === 0,
    'un intento abortado por deadlock no deja clave idempotente consumida');
  await b.exec(`drop trigger qa_deadlock on private.reservas_anotadas; drop function private.qa_deadlock_trigger();`);
  const [first] = await call(ids['201'],annIds['201'],'202',request);
  const result = first.r;
  ok(result.ok === true, 'Dueño mueve reserva entrante y extiende dentro de una sola RPC');
  ok((await b.sql(`select habitacion from private.reservas_anotadas where id=${annIds['201']}`))[0].habitacion === '202',
    'la identidad de la reserva anotada permanece y solo cambia su habitación');
  ok((await b.sql(`select count(*)::int n from private.estadia_extensiones where estadia_id=${ids['201']} and anulada_en is null`))[0].n === 1
    && (await b.sql(`select count(*)::int n from private.estadia_cobros where estadia_id=${ids['201']} and anulado_en is null`))[0].n === 1,
    'la extensión crea un movimiento/cobro propio una sola vez');
  ok((await b.sql(`select monto,pago_hotel from private.estadias where id=${ids['201']}`))[0].monto === '27000.00'
    && (await b.sql(`select pago_hotel from private.estadias where id=${ids['201']}`))[0].pago_hotel === '9000.00',
    'el pago original permanece intacto');
  ok((await b.sql(`select moneda,monto from private.estadia_extensiones where estadia_id=${ids['201']} and anulada_en is null`))[0].moneda === 'USD'
    && (await b.sql(`select moneda,medio_pago_id,monto from private.estadia_cobros where estadia_id=${ids['201']} and anulado_en is null`))[0].moneda === 'USD'
    && (await b.sql(`select moneda,medio_pago_id from private.estadias where id=${ids['201']}`))[0].moneda === 'ARS',
    'la moneda y transferencia de la extensión son independientes de la reserva original en ARS');
  const [replay] = await call(ids['201'],annIds['201'],'202',request);
  ok(replay.r.ok === true && (await b.sql(`select count(*)::int n from private.estadia_extensiones where estadia_id=${ids['201']} and anulada_en is null`))[0].n === 1,
    'reintento con la misma clave idempotente devuelve el resultado sin duplicar extensión');
  const [reuse] = await call(ids['203'],annIds['203'],'202',request);
  ok(reuse.r.error === 'solicitud_reutilizada', 'la misma clave idempotente no acepta otro payload');
  const [noPerm] = await b.sql(`select public.admin_estadia_extender_reubicar('clave inválida','c9c0893c-496e-48d2-bdf6-6f58d62a9e62',${ids['203']},${annIds['203']},'204',1,12000,1,null,'cobro',true,null,'Motivo de fixture no autorizado') r`);
  ok(noPerm.r.ok === false && noPerm.r.error === 'clave_incorrecta', 'credencial no propietaria no puede ejecutar la RPC');
  await b.exec(`insert into private.reservas_anotadas(cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,huespedes_esperados,precio_efectivo,sena)
    values ('fixture','Bloqueo sintético destino',date '2026-12-21',2,'204',1,1,18000,0);`);
  const [blocked] = await call(ids['203'],annIds['203'],'204','bb9f75d1-8845-4d65-8e2a-7deeb179824c');
  ok(blocked.r.ok === false && blocked.r.error === 'inventario_reserva_conflicto', 'destino con colisión se bloquea con error explícito');
  ok((await b.sql(`select habitacion from private.reservas_anotadas where id=${annIds['203']}`))[0].habitacion === '203'
    && (await b.sql(`select count(*)::int n from private.estadia_extensiones where estadia_id=${ids['203']}`))[0].n === 0,
    'si falla el destino no cambia habitación ni se crea extensión parcial');
  ok((await b.sql(`select count(*)::int n from private.habitaciones_eventos where tipo='reserva' and actor='Dueño'`))[0].n === 2
    && (await b.sql(`select count(*)::int n from private.checkin_auditoria where accion='inventario_reubicar_extender'`))[0].n === 1,
    'la operación exitosa deja eventos en ambas habitaciones y auditoría de acción');
  ok((await b.sql(`select not has_function_privilege('anon','private.inventario_estadia_extender_reubicar(text,bigint,bigint,text,int,numeric,int,text,text,boolean,timestamp with time zone,text,text)','execute') ok`))[0].ok,
    'la función interna no queda expuesta a anon');
} catch (e) { console.error(`ERROR DE PRUEBA SINTÉTICA: ${e.message}`); failures++; }
finally { await b.cerrar(); }
if (failures) process.exit(1);
console.log('Pruebas sintéticas de reubicación+extensión atómica: todo bien.');
