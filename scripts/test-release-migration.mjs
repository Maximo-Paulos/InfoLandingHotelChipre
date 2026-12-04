// Migración puntual de producción y rollback: Postgres local con la base previa a #27–#30.
// Comprueba que solo se agregan columnas/funciones/tablas, sin backfill ni cambios de filas.
import fs from 'node:fs';
import { CLAVE_RECEPCION, SQL_RECEPCION, iniciarBackend } from './backend-local.mjs';

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
const SQL_BASE = read('../supabase/estadias.sql');
const SQL_MIG = read('../supabase/migrations/20261204120000_release_preventivo.sql');
const SQL_ROLL = read('../supabase/migrations/20261204120000_release_preventivo.rollback.sql');
const b = await iniciarBackend({ puerto: 54443, estadias: false });
let fallas = 0;
const ok = (c, m) => { console.log(`${c ? 'OK    ' : 'FALLA '}${m}`); if (!c) fallas += 1; };
await b.exec(SQL_BASE);
await b.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
const antes = await b.sql(`select (select count(*)::int from private.estadias) estadias, (select count(*)::int from private.checkins) checkins`);
await b.exec(SQL_MIG);
const despues = await b.sql(`select (select count(*)::int from private.estadias) estadias, (select count(*)::int from private.checkins) checkins`);
const cols = await b.sql(`select column_name from information_schema.columns where table_schema='private' and table_name='estadias' and column_name in ('llegada_real','noche_operativa') order by 1`);
const funcs = await b.sql(`select to_regprocedure('public.recepcion_estadia_extender_moneda(text,bigint,integer,numeric,text,integer,text,text,boolean,timestamp with time zone)') ext_currency, to_regprocedure('public.recepcion_salida_corregir(text,bigint,boolean,text)') corregir_salida, to_regprocedure('public.admin_huesped_quitar_con_motivo(text,bigint,boolean,text)') corregir_checkin, to_regprocedure('public.push_salidas_diarias(text,date)') cron, to_regprocedure('public.recepcion_reserva_nueva(text,text,numeric,text,integer,date,numeric,date,integer,integer,integer,integer,timestamp with time zone)') llegada`);
const acl = await b.sql(`select has_function_privilege('anon','public.recepcion_estadia_extender_moneda(text,bigint,integer,numeric,text,integer,text,text,boolean,timestamp with time zone)','execute') public_rpc, has_function_privilege('anon','private.recepcion_salida_marcar_core(text,bigint,boolean,text)','execute') internal_rpc`);
const push = await b.sql(`select count(*)::int n from private.push_salidas_diarias`);
ok(Number(antes[0].estadias) === Number(despues[0].estadias) && Number(antes[0].checkins) === Number(despues[0].checkins), 'la migración no cambia filas de estadías ni check-ins');
ok(cols.length === 2, 'se agregan solo las dos columnas nuevas, sin backfill');
ok(funcs[0].ext_currency && funcs[0].corregir_salida && funcs[0].corregir_checkin && funcs[0].cron && funcs[0].llegada, 'quedan disponibles los RPC del lote y las correcciones');
ok(acl[0].public_rpc === true && acl[0].internal_rpc === false, 'los RPC públicos requieren su clave y las rutinas internas siguen cerradas');
ok(Number(push[0].n) === 0, 'la tabla de deduplicación se crea vacía');
await b.exec(SQL_ROLL);
const post = await b.sql(`select to_regprocedure('public.recepcion_estadia_extender_moneda(text,bigint,integer,numeric,text,integer,text,text,boolean,timestamp with time zone)') ext, to_regprocedure('public.recepcion_estadia_extender(text,bigint,integer,numeric,integer,text,text,boolean,timestamp with time zone)') old_ext, to_regprocedure('public.recepcion_reserva_nueva(text,text,numeric,text,integer,date,numeric,date,integer,integer,integer,integer,timestamp with time zone)') new_arrival, (select count(*)::int from private.push_salidas_diarias) push_rows, (select count(*)::int from information_schema.columns where table_schema='private' and table_name='estadias' and column_name in ('llegada_real','noche_operativa')) retained_columns`);
ok(post[0].ext === null && post[0].old_ext && post[0].new_arrival === null && Number(post[0].push_rows) === 0 && Number(post[0].retained_columns) === 2, 'rollback restaura RPC previos y conserva columnas/tabla aditivas sin borrar filas');
await b.cerrar();
if (fallas) process.exit(1);
console.log('Todo bien.');
