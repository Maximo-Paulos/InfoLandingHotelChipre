// Migración desde la base PUBLICADA (la de `main`) a esta versión, con datos sintéticos de la época de main.
// scripts/fixtures/estadias-v10.sql es, byte por byte, el supabase/estadias.sql de origin/main (se comprueba con `cmp` al armar el PR). Acá se arma una base así,
// se le cargan reservas "de antes", se saca una foto de todo, se aplica supabase/estadias.sql nuevo (adentro de UNA transacción y después otra vez) y se verifica:
//   · nada de lo que había cambió (misma huella por tabla en las columnas viejas), y las funciones viejas siguen con la misma firma y los mismos permisos;
//   · lo que la guía publicada lee sigue devolviendo las mismas claves (el front viejo no se rompe en el rato entre aplicar el SQL y publicar la pantalla nueva);
//   · permisos: lo del esquema privado sigue cerrado, las funciones nuevas piden clave y las tablas nuevas no se pueden leer sin pasar por ellas;
//   · las reservas viejas se muestran bien (cierre del registro ≠ salida, sin noches ni salida no se inventan) y sobre ellas se puede extender, cobrar y completar con auditoría;
//   · aplicar el archivo una vez más no cambia nada.
//   node scripts/test-migracion-main.mjs        (no toca ninguna base real: Postgres en memoria)
import fs from 'node:fs';
import { CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION, iniciarBackend } from './backend-local.mjs';

let fallas = 0;
const ok = (c, m) => { console.log(`${c ? 'OK    ' : 'FALLA '}${m}`); if (!c) fallas += 1; };
const leer = (ruta) => fs.readFileSync(new URL(ruta, import.meta.url), 'utf8');
const SQL_MAIN = leer('./fixtures/estadias-v10.sql');
const SQL_NUEVO = leer('../supabase/estadias.sql');

const AR = (n = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date(Date.now() + n * 864e5));
const dia = (x) => (x instanceof Date ? x.toISOString().slice(0, 10) : String(x).slice(0, 10));
const num = (x) => Number(x);

console.log('\n== 1. Una base como la de main, con reservas «de antes»');
const b = await iniciarBackend({ puerto: 54441, estadias: false });
await b.exec(SQL_MAIN);
await b.sql(`update private.checkin_config set activo = true, usos_max = 20, dias_recepcion = 5 where id = 1`);
await b.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
let ipN = 1;
const llamar = (n, a) => b.llamar(n, a, `198.51.100.${(ipN++ % 250) + 1}`);
const dueno = (await llamar('sesion_entrar', { p_clave: CLAVE_ADMIN })).token;
const rec = (await llamar('sesion_entrar', { p_clave: CLAVE_RECEPCION })).token;
const idDe = async (tipo, nombre) => (await b.sql(`select id from private.catalogo where tipo = $1 and nombre = $2`, [tipo, nombre]))[0].id;
const DIRECTO = await idDe('canal', 'Directo');
const DOBLE = await idDe('categoria', 'Doble');
const OBRA = (await b.sql(`select id from private.catalogo where tipo = 'canal' and not cobra limit 1`))[0].id;
const medio = async (nombre) => (await b.sql(`select id from private.medios_pago where nombre = $1`, [nombre]))[0].id;
const EFECTIVO = await medio('Efectivo');
const TRANSFER = await medio('Transferencia');
const n = async (sql, p = []) => (await b.sql(sql, p))[0].n;

let habN = 500;
const armar = async ({ ingreso = AR(-1), noches = 3, efectivo = 90000, sena = 10000, canal = DIRECTO, titular = 'Titular', huespedes = [{ nombre: 'Ana', apellido: 'Gómez' }] } = {}) => {
  habN += 1;
  const a = await llamar('admin_anotada_guardar', {
    p_clave: dueno, p_id: null, p_titular: titular, p_ingreso: ingreso, p_habitacion: String(habN), p_noches: noches, p_categoria: DOBLE, p_canal: canal, p_huespedes: huespedes.length,
    p_efectivo: efectivo, p_transferencia: null, p_usd: null, p_sena: sena, p_fecha_sena: sena ? AR(-5) : null, p_nota: null
  });
  if (!a.ok) throw new Error(`anotada: ${JSON.stringify(a)}`);
  const r = await llamar('admin_checkin_manual_anotada', { p_clave: dueno, p_anotada: a.id, p_huespedes: huespedes, p_forma: 'efectivo', p_medio_pago: EFECTIVO });
  if (!r.ok) throw new Error(`manual: ${JSON.stringify(r)}`);
  return { id: r.estadia, anotada: a.id, hab: String(habN) };
};
const viejaDeVerdad = async (id, anotada, dias) => { // como las de antes: sin noches, sin reserva anotada de la que salir, con el alta hace `dias` días
  await b.sql(`update private.estadias set noches = null, creado = now() - make_interval(days => $2) where id = $1`, [id, dias]);
  await b.sql(`update private.checkins set creado = now() - make_interval(days => $2) where estadia_id = $1`, [id, dias]);
  await b.sql(`delete from private.reservas_anotadas where id = $1`, [anotada]);
};

const rA = await armar({ titular: 'Pérez (original en efectivo)', ingreso: AR(-1), noches: 3, efectivo: 90000, sena: 10000 });
const rB = await armar({ titular: 'Registro cerrado', ingreso: AR(-2), noches: 4, efectivo: 120000, sena: 0, huespedes: [{ nombre: 'Uno', apellido: 'Solo' }] });
await b.sql(`update private.estadias set huespedes_esperados = 3 where id = $1`, [rB.id]);
const cerrado = await llamar('recepcion_estadia_cerrar', { p_clave: rec, p_id: rB.id });
const rC = await armar({ titular: 'Vieja sin salida', ingreso: AR(-3), noches: 3, efectivo: 60000, sena: 0 });
await viejaDeVerdad(rC.id, rC.anotada, 3);
const rD = await armar({ titular: 'Vieja que el dueño completa', ingreso: AR(-3), noches: 3, efectivo: 60000, sena: 0 });
await viejaDeVerdad(rD.id, rD.anotada, 3);
const rE = await armar({ titular: 'Eliminada', ingreso: AR(-2), noches: 2, efectivo: 50000, sena: 0 });
await llamar('admin_reserva_anular', { p_clave: dueno, p_id: rE.id, p_anular: true });
const rG = await armar({ titular: 'Obra social', ingreso: AR(-1), noches: 2, canal: OBRA, efectivo: 0, sena: 0 });
const rF = await llamar('admin_anotada_guardar', {
  p_clave: dueno, p_id: null, p_titular: 'Todavía no llegó', p_ingreso: AR(3), p_habitacion: '590', p_noches: 2, p_categoria: DOBLE, p_canal: DIRECTO, p_huespedes: 1,
  p_efectivo: 80000, p_transferencia: null, p_usd: null, p_sena: 0, p_fecha_sena: null, p_nota: null
});
// un huésped que hizo SU check-in con el código (origen «huésped»): en la base de main el código está atado a una reserva que recepción abrió
const rapida = await llamar('recepcion_reserva_nueva', { p_clave: rec, p_habitacion: '580', p_monto: 70000, p_moneda: 'ARS', p_medio_pago: EFECTIVO, p_fecha: AR(0), p_pago_hotel: 70000, p_fecha_sena: null, p_noches: 2, p_canal: DIRECTO, p_categoria: DOBLE, p_huespedes: 1 });
const codigo = (await llamar('recepcion_estado', { p_clave: rec })).codigo?.valor;
const ses = await llamar('checkin_canjear', { p_codigo: String(codigo) });
const env = ses.ok ? await llamar('checkin_enviar', { p_token: ses.token, p_datos: { nombre: 'Propio', apellido: 'Checkin', email: 'propio@correo.com', telefono: '+541155551234', nacionalidad: 'Argentina', localidad: 'Rosario', domicilio: 'Calle 1 123', doc_tipo: 'DNI', doc_numero: '30111222', anio_nac: 1985 }, p_idioma: 'es', p_acepta: true }) : ses;
ok(cerrado.ok === true && rF.ok === true && env.ok === true, 'se cargaron en la base de main: normal con seña, registro cerrado, dos viejas sin noches, una eliminada, obra social, una que no llegó y un check-in propio');
ok(await n(`select count(*)::int n from private.estadias where cerrada_en is not null and id = $1`, [rB.id]) === 1 && await n(`select count(*)::int n from private.estadias where noches is null`) >= 2, 'y quedaron «cerradas» y «sin noches» como en la base publicada');
ok(await n(`select count(*)::int n from information_schema.columns where table_schema = 'private' and table_name = 'estadias' and column_name in ('salio_en','salida_conocida','completado_en')`) === 0, '(la base de partida NO tiene las columnas nuevas: es de verdad la de antes)');

console.log('\n== 2. Foto de antes: tablas, funciones, permisos y lo que lee la guía publicada');
const tablas = await b.sql(`select t.table_schema || '.' || t.table_name as t, array_agg(c.column_name order by c.ordinal_position) as cols
  from information_schema.tables t join information_schema.columns c using (table_schema, table_name)
  where t.table_schema in ('private', 'public') and t.table_type = 'BASE TABLE' group by 1 order by 1`);
const huellaTablas = async () => {
  const out = {};
  for (const { t, cols } of tablas) out[t] = (await b.sql(`select count(*)::int n, md5(coalesce(string_agg(r::text, '|' order by r::text), '')) h from (select ${cols.map((c) => `"${c}"`).join(', ')} from ${t}) r`))[0];
  return out;
};
const funciones = () => b.sql(`select p.oid::regprocedure::text as sig, n.nspname as esq, coalesce(p.proacl::text, '') as acl, pg_get_functiondef(p.oid) as def
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private') order by 1`);
const estructura = () => b.sql(`select md5(string_agg(x, '|' order by x)) as h, count(*)::int as n from (
    select 'col:' || table_schema || '.' || table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '') as x from information_schema.columns where table_schema in ('private', 'public')
    union all select 'con:' || conrelid::regclass::text || ':' || conname || ':' || pg_get_constraintdef(oid) from pg_constraint where connamespace in (select oid from pg_namespace where nspname in ('private', 'public'))
    union all select 'idx:' || schemaname || '.' || indexname || ':' || indexdef from pg_indexes where schemaname in ('private', 'public')
    union all select 'rls:' || c.oid::regclass::text || ':' || c.relrowsecurity::text || ':' || coalesce(c.relacl::text, '') from pg_class c join pg_namespace s on s.oid = c.relnamespace where s.nspname in ('private', 'public') and c.relkind = 'r'
    union all select 'trg:' || tgrelid::regclass::text || ':' || tgname from pg_trigger where not tgisinternal
    union all select 'pol:' || schemaname || '.' || tablename || ':' || policyname from pg_policies where schemaname in ('private', 'public')
  ) q`).then((r) => r[0]);
const antesT = await huellaTablas();
const antesF = await funciones();
const antesE = await estructura();
// Lo que lee la guía publicada hoy (los dos roles). Se guarda la FORMA (las claves), no los valores.
const LECTURAS = [
  ['recepcion_estado', { p_clave: rec }], ['recepcion_proximas', { p_clave: rec }], ['recepcion_proximas', { p_clave: dueno }], ['admin_estadisticas', { p_clave: dueno }],
  ['admin_huespedes', { p_clave: dueno, p_buscar: null, p_limite: 50, p_antes: null }], ['admin_anotadas', { p_clave: dueno }], ['admin_catalogos', { p_clave: dueno }],
  ['admin_checkin_config', { p_clave: dueno }], ['admin_huespedes_quitados', { p_clave: dueno }]
];
const forma = (v) => {
  if (Array.isArray(v)) { const u = {}; for (const x of v.slice(0, 20)) Object.assign(u, forma(x)); return { '[]': u }; }
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, forma(x)]));
  return typeof v;
};
const faltan = (viejo, nuevo, ruta = '') => { // claves que tenía lo viejo y ya no están en lo nuevo
  if (viejo && typeof viejo === 'object') {
    if (!nuevo || typeof nuevo !== 'object') return [ruta || '(raíz)'];
    return Object.keys(viejo).flatMap((k) => (k in nuevo ? faltan(viejo[k], nuevo[k], `${ruta}/${k}`) : [`${ruta}/${k}`]));
  }
  return [];
};
const formasAntes = [];
for (const [nombre, args] of LECTURAS) formasAntes.push([nombre, forma(await llamar(nombre, args))]);
ok(formasAntes.every(([, f]) => f.ok === 'boolean') && formasAntes.length === LECTURAS.length, `lecturas de la guía publicada: ${LECTURAS.length} respuestas guardadas (todas con ok)`);
ok(antesF.length > 100 && Object.keys(antesT).length > 10, `foto de antes: ${antesF.length} funciones y ${Object.keys(antesT).length} tablas`);

console.log('\n== 3. Aplicar supabase/estadias.sql nuevo: una vez, adentro de UNA transacción, y otra vez');
let errAplicar = null;
try { await b.exec(`begin;\n${SQL_NUEVO}\ncommit;`); } catch (e) { errAplicar = e; try { await b.exec('rollback'); } catch { /* ya está */ } }
ok(errAplicar === null, `se aplica entero adentro de una transacción (si algo fallara, no quedaría a medias)${errAplicar ? `: ${String(errAplicar.message).slice(0, 160)}` : ''}`);
ok((await b.sql(`select count(*)::int n from private.estadias where llegada_real is not null or noche_operativa is not null`))[0].n === 0, 'migrar no completa llegada real ni noche operativa de reservas anteriores');
const despuesT = await huellaTablas();
const cambiadas = Object.keys(antesT).filter((t) => antesT[t].n !== despuesT[t].n || antesT[t].h !== despuesT[t].h);
ok(cambiadas.length === 0, `ninguna fila de ninguna tabla cambió (misma cantidad y misma huella en las columnas de antes)${cambiadas.length ? `: ${cambiadas.join(', ')}` : ''}`);
const despuesF = await funciones();
const mapaF = new Map(despuesF.map((f) => [f.sig, f]));
const perdidas = antesF.filter((f) => !mapaF.has(f.sig)).map((f) => f.sig);
ok(perdidas.length === 0, `todas las funciones de antes siguen con la MISMA firma (${antesF.length})${perdidas.length ? `: faltan ${perdidas.slice(0, 5).join(', ')}` : ''}`);
const permisosCambiados = antesF.filter((f) => mapaF.has(f.sig) && mapaF.get(f.sig).acl !== f.acl).map((f) => f.sig);
ok(permisosCambiados.length === 0, `y con los MISMOS permisos de ejecución${permisosCambiados.length ? `: cambian ${permisosCambiados.slice(0, 5).join(', ')}` : ''}`);
const nuevas = despuesF.filter((f) => !antesF.some((x) => x.sig === f.sig));
const nuevasPublicas = nuevas.filter((f) => f.esq === 'public');
const sinPrefijoPublic = (f) => f.sig.startsWith('public.') ? f.sig.slice('public.'.length) : f.sig;
const publicasPidenClave = nuevasPublicas.filter((f) => !sinPrefijoPublic(f).startsWith('push_salidas_diarias('));
const publicasConSecreto = nuevasPublicas.filter((f) => sinPrefijoPublic(f).startsWith('push_salidas_diarias(text,'));
ok(nuevasPublicas.length >= 8 && publicasConSecreto.length === 1 && publicasPidenClave.every((f) => (sinPrefijoPublic(f).startsWith('admin_') || sinPrefijoPublic(f).startsWith('recepcion_')) && sinPrefijoPublic(f).includes('(text')), 'las nuevas funciones públicas exigen clave de usuario, salvo el RPC de cron protegido por secreto');
const formasDespues = [];
for (const [nombre, args] of LECTURAS) formasDespues.push([nombre, forma(await llamar(nombre, args))]);
const roturas = LECTURAS.flatMap(([nombre], i) => faltan(formasAntes[i][1], formasDespues[i][1]).map((r) => `${nombre}${r}`));
ok(roturas.length === 0, `lo que lee la guía publicada sigue trayendo TODAS sus claves de antes (solo se agregaron)${roturas.length ? `: ${roturas.slice(0, 6).join(', ')}` : ''}`);
const e1 = await estructura();
await b.exec(SQL_NUEVO);
const e2 = await estructura();
const f2 = await funciones();
ok(e1.h === e2.h && e1.n === e2.n, 'aplicarlo OTRA vez no cambia la estructura (columnas, restricciones, índices, permisos de tablas, triggers)');
ok(f2.length === despuesF.length && f2.every((f, i) => f.def === despuesF[i].def && f.acl === despuesF[i].acl), 'ni una sola función (ni sus permisos)');
const despuesT2 = await huellaTablas();
ok(Object.keys(antesT).every((t) => despuesT2[t].h === antesT[t].h && despuesT2[t].n === antesT[t].n), 'ni los datos de antes');
ok(!(await estructura().then((x) => x.n < antesE.n)), `la estructura nueva solo suma (${antesE.n} → ${e2.n} elementos)`);

console.log('\n== 4. Permisos: lo privado sigue cerrado y lo nuevo pide clave');
const sinAcceso = await b.sql(`select c.oid::regclass::text as t from pg_class c join pg_namespace s on s.oid = c.relnamespace
  where s.nspname = 'private' and c.relkind in ('r', 'v', 'S') and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('authenticated', c.oid, 'select') or has_table_privilege('anon', c.oid, 'insert') or has_table_privilege('authenticated', c.oid, 'update'))`);
ok(sinAcceso.length === 0 && !(await b.sql(`select has_schema_privilege('anon', 'private', 'usage') as u, has_schema_privilege('authenticated', 'private', 'usage') as v`))[0].u, 'ninguna tabla del esquema privado (ni las nuevas de extensiones y cobros) se puede leer ni escribir con las claves públicas, y el esquema tampoco se puede usar');
const privAbiertas = await b.sql(`select p.oid::regprocedure::text as f from pg_proc p join pg_namespace s on s.oid = p.pronamespace
  where s.nspname = 'private' and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`);
ok(privAbiertas.length === 0, `ninguna de las ${despuesF.filter((f) => f.esq === 'private').length} funciones del esquema privado se puede ejecutar desde afuera${privAbiertas.length ? `: ${privAbiertas.slice(0, 4).map((x) => x.f).join(', ')}` : ''}`);
let negado = false;
try { await b.exec('set role anon'); await b.sql('select count(*) from private.estadia_cobros'); } catch (e) { negado = /permission denied/i.test(String(e.message)); } finally { await b.exec('reset role'); }
ok(negado, 'y leer la tabla de cobros de extensiones como «anon» da «permission denied»');
const respuestas = [];
for (const f of publicasPidenClave) {
  const nombre = f.sig.match(/^(?:public\.)?([a-z_]+)\(/)[1];
  const args = (await b.sql(`select proargnames as a from pg_proc where oid = $1::regprocedure`, [f.sig]))[0].a;
  const mal = await llamar(nombre, Object.fromEntries(args.map((x) => [x, x === 'p_clave' ? 'clave-que-no-es' : null])));
  const sin = await llamar(nombre, Object.fromEntries(args.map((x) => [x, null])));
  respuestas.push([nombre, mal, sin]);
}
ok(respuestas.every(([, mal, sin]) => mal.ok === false && mal.error === 'clave_incorrecta' && sin.ok === false && ['clave_incorrecta', 'datos_invalidos'].includes(sin.error)), `las ${respuestas.length} funciones públicas nuevas rechazan una clave mala o ausente sin devolver ningún dato (${respuestas.filter(([, m]) => m.ok === false).length}/${respuestas.length})`);
await b.sql(`update private.push_config set secreto = 'secreto-cron-sintetico' where id = 1`);
const pushCronMalo = await llamar('push_salidas_diarias', { p_secreto: 'secreto-incorrecto', p_fecha: null });
const pushCronBueno = await llamar('push_salidas_diarias', { p_secreto: 'secreto-cron-sintetico', p_fecha: null });
ok(pushCronMalo.ok === false && pushCronMalo.motivo === 'no_autorizado' && pushCronBueno.ok === true && pushCronBueno.motivo === 'sin_configurar', 'el RPC de cron rechaza secretos incorrectos y permanece inactivo si el transporte no está configurado');
const soloDueno = ['admin_reservas_historial', 'admin_estadia_completar', 'admin_cobro_anular', 'admin_extension_anular'];
const delDueno = [];
for (const nombre of soloDueno) {
  const args = (await b.sql(`select proargnames as a from pg_proc where proname = $1 and pronamespace = 'public'::regnamespace`, [nombre]))[0].a;
  const r = await llamar(nombre, Object.fromEntries(args.map((x) => [x, x === 'p_clave' ? rec : (x === 'p_id' ? 1 : null)])));
  delDueno.push([nombre, r]);
}
ok(delDueno.every(([, r]) => r.ok === false && ['clave_incorrecta', 'sin_permiso'].includes(r.error)), 'con la sesión de RECEPCIÓN, el historial, completar datos y anular cobros o extensiones (solo del dueño) se rechazan en el servidor');

console.log('\n== 5. Las reservas «de antes» se muestran bien en la versión nueva');
const hist = await llamar('admin_reservas_historial', { p_clave: dueno, p_estados: null, p_fecha_tipo: 'alta', p_desde: null, p_hasta: null, p_buscar: null, p_registro_abierto: false, p_limite: 100, p_desplazar: 0 });
const fila = (id) => hist.reservas.find((x) => x.id === id && x.tipo === 'estadia');
ok(hist.ok === true && hist.reservas.length >= 7, `el historial único trae las ${hist.reservas.length} reservas de antes, una fila cada una`);
const fB = fila(rB.id);
ok(fB && fB.estado === 'en_estadia' && fB.registro === 'cerrado' && fB.cerrada_en && fB.salio_en === null, 'la del registro cerrado a mano figura «en estadía» con registro «cerrado»: cerrar el registro NO se toma como salida física');
const fC = fila(rC.id);
ok(fC && fC.salida === null && fC.salida_fuente === null && fC.noches === null && fC.salio_en === null && fC.llegada_prevista === null, 'una vieja sin noches ni anotada: sin salida, sin fuente, sin llegada prevista (no se inventa nada)');
ok(fC.alta && fC.ingreso_a_mano && fC.ingreso_real === null, 'pero sí conserva su alta y su check-in (aquí cargado a mano: lo que sí se sabe, sin confundirlo con un ingreso real del huésped)');
const fR = fila(rapida.id);
ok(fR && fR.llegada_prevista === null && fR.alta && fR.ingreso_real && fR.ingreso_a_mano === null && fR.estado === 'en_estadia', 'la reserva rápida con check-in propio: sin llegada prevista (nunca se anotó), con alta e ingreso REAL del huésped — tres cosas distintas, ninguna inventada');
const fA = fila(rA.id);
ok(fA && fA.estado === 'en_estadia' && dia(fA.llegada_prevista) === AR(-1) && fA.alta && !!fA.ingreso_a_mano && fA.salio_en === null && num(fA.monto) === 90000 && num(fA.pago_hotel) === 80000, 'la normal conserva monto 90.000 / pagó en el hotel 80.000 y distingue llegada prevista, alta e ingreso (cargado a mano)');
ok(hist.reservas.some((x) => x.id === rE.id && x.estado === 'eliminada') && hist.reservas.some((x) => x.tipo === 'anotada' && x.id === rF.id && x.estado === 'pendiente'), 'la eliminada figura «eliminada» y la que no llegó «pendiente de llegar»');
const sal = await llamar('recepcion_salidas', { p_clave: dueno });
ok(sal.ok === true && sal.sin_fecha.some((x) => x.id === rC.id) && sal.sin_fecha.some((x) => x.id === rD.id) && !sal.salidas.some((x) => x.id === rC.id), 'las dos viejas sin noches aparecen en «sin fecha de salida» (se muestran, no se esconden)');
ok((await llamar('recepcion_estadia_extender', { p_clave: dueno, p_id: rC.id, p_noches: 1, p_monto: 30000, p_medio_pago: null, p_nota: null, p_cobertura: 'cobro', p_cobrar: false, p_cobrado_en: null })).error === 'salida_desconocida', 'y no se puede extender una cuya salida se desconoce');
const cr = await llamar('recepcion_cronologia', { p_clave: dueno, p_tipo: 'e', p_id: rA.id });
ok(cr.ok === true && cr.eventos.some((e) => e.tipo === 'ingreso_a_mano') && cr.eventos.every((e) => e.tipo && e.etiqueta && e.actor !== undefined), 'la cronología de una reserva de antes trae sus eventos con tipo, etiqueta y actor (null si no consta)');

console.log('\n== 6. Sobre lo migrado: original en efectivo, extensión por transferencia otro día, $0 vs factura aparte, completar con auditoría');
const original = async (id) => (await b.sql(`select md5(concat_ws('|', monto, pago_hotel, noches, fecha_cobro::text, medio_pago_id, moneda, habitacion, numero)) h from private.estadias where id = $1`, [id]))[0].h;
const hOrigA = await original(rA.id);
const xA = await llamar('recepcion_estadia_extender', { p_clave: rec, p_id: rA.id, p_noches: 2, p_monto: 100000, p_medio_pago: null, p_nota: null, p_cobertura: 'cobro', p_cobrar: false, p_cobrado_en: null });
ok(xA.ok === true && xA.noches_total === 5 && dia(xA.salida) === AR(4), 'se extiende la reserva de antes 2 noches (5 en total; sale en 4 días: llegó ayer + 5 noches)');
const rUsd = await armar({ titular: 'Moneda de extensión independiente', ingreso: AR(-1), noches: 1, efectivo: 44000, sena: 0 });
const hUsdOriginal = await original(rUsd.id);
const badCurrency = await llamar('recepcion_estadia_extender_moneda', { p_clave: rec, p_id: rUsd.id, p_noches: 1, p_monto: 44, p_moneda: 'EUR', p_medio_pago: EFECTIVO, p_nota: null, p_cobertura: 'cobro', p_cobrar: true, p_cobrado_en: null });
ok(badCurrency.error === 'datos_invalidos' && badCurrency.campos.includes('moneda'), 'el servidor rechaza monedas fuera de ARS/USD');
const xUsd = await llamar('recepcion_estadia_extender_moneda', { p_clave: rec, p_id: rUsd.id, p_noches: 1, p_monto: 44, p_moneda: 'USD', p_medio_pago: TRANSFER, p_nota: 'extensión sintética USD', p_cobertura: 'cobro', p_cobrar: true, p_cobrado_en: null });
const usdRows = await b.sql(`select x.moneda extension, c.moneda cobro, c.medio_pago_id from private.estadia_extensiones x join private.estadia_cobros c on c.extension_id = x.id where x.estadia_id = $1`, [rUsd.id]);
ok(xUsd.ok === true && xUsd.moneda === 'USD' && usdRows.length === 1 && usdRows[0].extension === 'USD' && usdRows[0].cobro === 'USD' && Number(usdRows[0].medio_pago_id) === TRANSFER, 'la extensión USD y su cobro por transferencia persisten con moneda y medio independientes del original ARS');
ok(await original(rUsd.id) === hUsdOriginal, 'la extensión en USD deja intactos monto, moneda y medio originales ARS');
const extA = (await b.sql(`select id from private.estadia_extensiones where estadia_id = $1`, [rA.id]))[0].id;
const ayer = new Date(Date.now() - 864e5).toISOString();
const c1 = await llamar('recepcion_extension_cobrar', { p_clave: dueno, p_extension: extA, p_monto: 70000, p_medio_pago: TRANSFER, p_cobrado_en: ayer, p_nota: 'por transferencia, ayer' });
const c2 = await llamar('recepcion_extension_cobrar', { p_clave: rec, p_extension: extA, p_monto: 30000, p_medio_pago: EFECTIVO, p_cobrado_en: null, p_nota: 'en efectivo, hoy' });
ok(c1.ok === true && c2.ok === true && num(c2.saldo) === 0, 'dos cobros propios de la extensión: 70.000 por transferencia (fechado ayer por el dueño) y 30.000 en efectivo ahora (recepción)');
ok((await llamar('recepcion_extension_cobrar', { p_clave: rec, p_extension: extA, p_monto: 1, p_medio_pago: EFECTIVO, p_cobrado_en: null, p_nota: null })).error === 'excede_saldo', 'no se puede cobrar de más que el saldo');
ok((await llamar('recepcion_extension_cobrar', { p_clave: rec, p_extension: extA, p_monto: 1, p_medio_pago: EFECTIVO, p_cobrado_en: ayer, p_nota: null })).error === 'sin_permiso', 'y recepción no puede fechar un cobro en otro día');
ok(await original(rA.id) === hOrigA, 'el pago original de la reserva (monto, pago en el hotel, noches, fecha de cobro, medio) quedó EXACTAMENTE igual');
const est = await llamar('admin_estadisticas', { p_clave: dueno });
const cobA = est.cobros.filter((x) => x.estadia_id === rA.id);
const cTransf = cobA.find((x) => x.medio_pago === 'Transferencia');
const cEfec = cobA.find((x) => x.medio_pago === 'Efectivo');
ok(cobA.length === 2 && num(cTransf.monto) === 70000 && dia(cTransf.fecha) === AR(-1) && num(cEfec.monto) === 30000 && dia(cEfec.fecha) === AR(0), 'en caja y estadísticas, cada movimiento cuenta en SU día y SU medio: transferencia ayer, efectivo hoy');
const rOrigA = est.reservas.find((x) => x.id === rA.id);
ok(rOrigA && rOrigA.medio_pago === 'Efectivo' && num(rOrigA.monto) === 90000 && dia(rOrigA.fecha_cobro) === AR(0), 'y el original sigue en efectivo con su monto de antes (90.000)');
const xCub = await llamar('recepcion_estadia_extender', { p_clave: rec, p_id: rB.id, p_noches: 1, p_monto: 0, p_medio_pago: null, p_nota: null, p_cobertura: 'cubierta', p_cobrar: false, p_cobrado_en: null });
const xObra = await llamar('recepcion_estadia_extender', { p_clave: rec, p_id: rG.id, p_noches: 2, p_monto: 50000, p_medio_pago: null, p_nota: null, p_cobertura: 'cobro', p_cobrar: true, p_cobrado_en: null });
const est2 = await llamar('admin_estadisticas', { p_clave: dueno });
ok(xCub.ok && xCub.cobertura === 'cubierta' && est2.extensiones.some((x) => x.estadia_id === rB.id && x.cobertura === 'cubierta') && !est2.cobros.some((x) => x.estadia_id === rB.id), 'extensión a $0 ya cubierta: figura como «cubierta» y no genera ningún cobro');
ok(xObra.ok && xObra.cobertura === 'factura_aparte' && est2.extensiones.some((x) => x.estadia_id === rG.id && x.cobertura === 'factura_aparte' && x.noches === 2) && !est2.cobros.some((x) => x.estadia_id === rG.id), 'obra social: queda «factura aparte» (con sus noches, para conciliar) y no genera ningún cobro, ni uno de $0');
ok(await n(`select count(*)::int n from private.estadia_cobros where monto <= 0`) === 0 && await n(`select count(*)::int n from private.estadia_cobros where estadia_id = $1`, [rG.id]) === 0, '(en la base no hay ningún cobro de $0 ni cobros de la obra social)');
// Reserva vieja con salida conocida completada por el dueño, con auditoría
const comp = await llamar('admin_estadia_completar', { p_clave: dueno, p_id: rD.id, p_noches: null, p_salida: AR(2) });
ok(comp.ok === true && dia(comp.salida) === AR(2), 'el dueño completa la salida que conoce de la vieja sin noches');
const fD = (await b.sql(`select noches, salida_conocida::text sc, completado_por, completado_en from private.estadias where id = $1`, [rD.id]))[0];
ok(fD.noches === null && fD.sc === AR(2) && fD.completado_por && fD.completado_en, 'queda la fecha conocida, quién y cuándo; las noches siguen sin saberse');
ok(await n(`select count(*)::int n from private.checkin_auditoria where accion = 'reserva_completar' and detalle ->> 'estadia' = $1`, [String(rD.id)]) === 1, 'y queda registrada en la auditoría');
const xD = await llamar('recepcion_estadia_extender', { p_clave: rec, p_id: rD.id, p_noches: 1, p_monto: 25000, p_medio_pago: null, p_nota: null, p_cobertura: 'cobro', p_cobrar: false, p_cobrado_en: null });
ok(xD.ok === true && dia(xD.salida) === AR(3) && xD.noches_total === null, 'ahora SÍ se puede extender aunque falten las noches (salida conocida + 1 día)');
ok((await llamar('admin_estadia_completar', { p_clave: rec, p_id: rC.id, p_noches: 3, p_salida: null })).ok === false && await n(`select count(*)::int n from private.estadias where id = $1 and salida_conocida is null and completado_en is null`, [rC.id]) === 1, 'recepción no puede completar el dato de la otra vieja (sigue sin salida conocida, mostrada en «sin fecha»)');
const crD = await llamar('recepcion_cronologia', { p_clave: dueno, p_tipo: 'e', p_id: rD.id });
ok(crD.eventos.filter((e) => e.tipo === 'completado').length === 1 && crD.eventos.some((e) => e.tipo === 'extension'), 'la cronología de la vieja muestra «dato completado» y su extensión');

console.log('\n== 7. Permisos por rol sobre la base migrada');
const rEli = await llamar('recepcion_cronologia', { p_clave: rec, p_tipo: 'e', p_id: rE.id });
ok(rEli.ok === false && rEli.error === 'no_existe', 'recepción no ve nada de una reserva eliminada (responde «no_existe»)');
const pr = await llamar('recepcion_proximas', { p_clave: rec });
ok(pr.ok === true && !pr.estadias.some((x) => x.id === rE.id) && (await llamar('recepcion_proximas', { p_clave: dueno })).eliminadas.some((x) => x.id === rE.id), 'recepción no recibe las eliminadas; el dueño sí (y puede restaurarlas)');
const ex2 = await llamar('admin_extension_anular', { p_clave: rec, p_id: extA, p_anular: true });
const cobId = (await b.sql(`select id from private.estadia_cobros where estadia_id = $1 limit 1`, [rA.id]))[0].id;
const co2 = await llamar('admin_cobro_anular', { p_clave: rec, p_id: cobId, p_anular: true });
ok(ex2.ok === false && co2.ok === false && await n(`select count(*)::int n from private.estadia_cobros where anulado_en is not null`) === 0, 'recepción no puede anular cobros ni deshacer extensiones, y no quedó nada anulado');
const an = await llamar('admin_cobro_anular', { p_clave: dueno, p_id: cobId, p_anular: true });
const hechoA = (await llamar('admin_estadisticas', { p_clave: dueno })).cobros.filter((x) => x.estadia_id === rA.id).length;
const vuelta = await llamar('admin_cobro_anular', { p_clave: dueno, p_id: cobId, p_anular: false });
ok(an.ok === true && hechoA === 1 && vuelta.ok === true && (await llamar('admin_estadisticas', { p_clave: dueno })).cobros.filter((x) => x.estadia_id === rA.id).length === 2, 'el dueño sí puede anular un cobro (deja de contar) y volver a ponerlo; no se borra nada');
ok(await n(`select count(*)::int n from private.estadia_cobros where estadia_id = $1 and anulado_en is null`, [rA.id]) === 2 && await n(`select count(*)::int n from private.estadia_cobros where estadia_id = $1`, [rA.id]) === 2, '(los cobros de la reserva ARS siguen siendo los mismos 2 registros)');
ok(await n(`select count(*)::int n from private.checkin_auditoria where accion in ('extension_cobrar', 'cobro_anular', 'cobro_restaurar', 'reserva_completar') `) >= 5, 'cada cobro, anulación y completado dejó su renglón en la auditoría');

console.log('\n== 8. Rollback de funciones del lote');
const SQL_ROLLBACK = leer('../supabase/migrations/20261204120000_release_preventivo.rollback.sql');
await b.exec(SQL_ROLLBACK);
const rolledBack = (await b.sql(`select to_regprocedure('public.recepcion_estadia_extender_moneda(text,bigint,integer,numeric,text,integer,text,text,boolean,timestamp with time zone)') is null as ext_gone, to_regprocedure('public.recepcion_estadia_extender(text,bigint,integer,numeric,integer,text,text,boolean,timestamp with time zone)') is not null as old_ext, to_regprocedure('public.recepcion_salida_corregir(text,bigint,boolean,text)') is null as salida_gone, to_regprocedure('public.recepcion_reserva_nueva(text,text,numeric,text,integer,date,numeric,date,integer,integer,integer,integer,timestamp with time zone)') is null as llegada_gone, (select count(*)::int from information_schema.columns where table_schema='private' and table_name='estadias' and column_name in ('llegada_real','noche_operativa')) as cols`))[0];
ok(rolledBack.ext_gone && rolledBack.old_ext && rolledBack.salida_gone && rolledBack.llegada_gone && Number(rolledBack.cols) === 2 && await n(`select count(*)::int n from private.estadia_extensiones where estadia_id = $1`, [rUsd.id]) === 1, 'el rollback restaura RPC previos, retira variantes nuevas y conserva filas y columnas aditivas');

await b.cerrar();
if (fallas) { console.log(`\n${fallas} FALLA(S)`); process.exit(1); }
console.log('\nTodo bien.');
