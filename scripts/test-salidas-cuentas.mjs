// Las cuentas de «Salidas» y «Extender estadía» (qué salida va en cada sección, el cartel de arriba, el precio por noche de arranque y lo que muestra la ventana al extender). Sin pantalla ni red.
//   node scripts/test-salidas-cuentas.mjs
import { SECCIONES, clasificarSalidas, cuentaExtension, extensionesTexto, precioNocheSugerido, resumenSalidas, salidaRealEnArgentina, vigentes } from '../src/checkin/salidas.js';

let fallas = 0;
const ok = (c, m) => { console.log(`${c ? 'OK    ' : 'FALLA '}${m}`); if (!c) fallas += 1; };
const ids = (x) => x.map((s) => s.id);
const plata = (m, mon) => `${mon} ${Number(m).toLocaleString('es-AR')}`;
const S = (id, dias, extra = {}) => ({
  id, numero: id + 100, habitacion: String(200 + id), titular: `Titular ${id}`, llegada: '2026-12-01', noches: 2, noches_extra: 0, noches_total: 2, salida: '2026-12-03', salida_fuente: 'noches', dias_para: dias,
  ingresaron: [`Huésped${id} Prueba`], con_checkin: 2, esperados: 2, monto: 100000, moneda: 'ARS', pago_hotel: 100000, canal: 'Directo', categoria: 'Doble', canal_cobra: true,
  monto_extensiones: 0, cobrado_extensiones: 0, saldo_extensiones: 0, extensiones: [], salio_en: null, salio_por: null, ...extra
});
const ext = (id, noches, monto, extra = {}) => ({ id, noches, monto, cobertura: 'cobro', precio_noche: noches ? monto / noches : null, anulada: false, cobros: [], ...extra });
const datos = { hoy: '2026-12-03', salidas: [S(1, -3), S(2, -1), S(3, 0), S(4, 0), S(5, 1), S(6, 2), S(7, 3), S(8, 5), S(9, 0, { salio_en: '2026-12-03T10:00:00Z' }), S(10, -2, { salio_en: '2026-12-01T10:00:00Z' })],
  sin_fecha: [S(20, null, { noches: null, noches_total: null, salida: null, salida_fuente: null, titular: 'Vieja' })] };

console.log('\n== 1. Qué va en cada sección');
ok(SECCIONES.map((x) => x.id).join() === 'hoy,salidasHoy,manana,pasado,proximas,atrasadas,sinfecha,salieron', 'pendientes y salidas confirmadas de hoy son las dos primeras secciones; el histórico queda disponible');
const c = clasificarSalidas(datos);
ok(JSON.stringify(ids(c.atrasadas)) === '[2,1]', 'atrasadas: la salida prevista más cercana a hoy primero; la fecha más antigua después');
ok(JSON.stringify(ids(c.hoy)) === '[3,4]' && JSON.stringify(ids(c.manana)) === '[5]' && JSON.stringify(ids(c.pasado)) === '[6]' && JSON.stringify(ids(c.proximas)) === '[7,8]', 'hoy, mañana, pasado mañana y más adelante (3 días o más)');
ok(JSON.stringify(ids(c.salidasHoy)) === '[9]' && JSON.stringify(ids(c.salieron)) === '[10]', 'las salidas con fecha real de hoy aparecen aparte; las anteriores quedan en histórico');
ok(c.conteo.atrasadas === 2 && c.conteo.hoy === 2 && c.conteo.salidasHoy === 1 && c.conteo.salieron === 1 && c.conteo.proximas === 2 && c.conteo.sinfecha === 1 && JSON.stringify(ids(c.sinfecha)) === '[20]', 'las cantidades de cada sección; la reserva vieja sin salida conocida está aparte (no se inventa su salida)');
ok(clasificarSalidas(null).conteo.hoy === 0 && clasificarSalidas({}).atrasadas.length === 0, 'sin datos no falla');

console.log('\n== 2. Buscar');
ok(JSON.stringify(ids(clasificarSalidas(datos, 'titular 3').hoy)) === '[3]', 'por nombre del titular');
ok(JSON.stringify(ids(clasificarSalidas(datos, '205').manana)) === '[5]', 'por habitación');
ok(JSON.stringify(ids(clasificarSalidas(datos, '106').pasado)) === '[6]', 'por número de reserva');
ok(JSON.stringify(ids(clasificarSalidas(datos, 'huésped7').proximas)) === '[7]', 'por quien está alojado (sin importar tildes ni mayúsculas)');
ok(clasificarSalidas(datos, 'zzz').conteo.hoy === 0, 'lo que no coincide no aparece');

console.log('\n== 3. El cartel de arriba');
let r = resumenSalidas(datos);
ok(r.estado === 'hoy' && r.atrasadas === 2 && r.hoy === 2 && r.huespedesHoy === 4 && r.manana === 1 && r.salieronHoy >= 1, 'el aviso principal es de hoy aunque existan salidas previas sin registrar');
ok(JSON.stringify(r.quienes) === '["Hab. 203","Hab. 204"]', 'el aviso de hoy enumera solo las habitaciones que salen hoy');
r = resumenSalidas({ salidas: [S(3, 0), S(5, 1)] });
ok(r.estado === 'hoy' && r.hoy === 1 && r.atrasadas === 0, 'sin atrasadas, con salidas hoy: «hoy»');
r = resumenSalidas({ hoy: '2026-12-03', salidas: [S(5, 1), S(9, 0, { salio_en: '2026-12-03T10:00:00Z' })] });
ok(r.estado === 'tranquilo' && r.hoy === 0 && r.salieronHoy === 1, 'si ya salieron todos los de hoy: tranquilo');
ok(resumenSalidas({ salidas: [S(2, -1)] }).estado === 'tranquilo', 'si solo hay salidas previas sin registrar no se muestra una salida pendiente de hoy');
ok(resumenSalidas(null).estado === 'tranquilo', 'sin datos, tranquilo');

console.log('\n== 3b. Fecha local de salidas registradas');
ok(salidaRealEnArgentina('2026-12-04T02:59:59Z')?.fecha === '2026-12-03', 'un segundo antes de medianoche AR sigue siendo el día previo');
ok(salidaRealEnArgentina('2026-12-04T03:00:00Z')?.fecha === '2026-12-04', 'medianoche AR abre el día nuevo');
ok(salidaRealEnArgentina('2026-12-04T03:00:00Z')?.hora === '00:00', 'la hora real se presenta en la zona Buenos Aires');
ok(salidaRealEnArgentina('fecha-inválida') === null && salidaRealEnArgentina(null) === null, 'fecha faltante o inválida no se presenta como una hora inventada');
const hoyAR = { hoy: '2026-12-03', salidas: [
  S(31, 3, { salio_en: '2026-12-04T02:59:59Z', extensiones: [ext(310, 1, 30000), ext(311, 1, 25000)] }),
  S(32, -2, { salio_en: '2026-12-04T02:00:00Z' }),
  S(33, 0, { salio_en: '2026-12-04T03:00:00Z' }),
  S(34, 0, { salio_en: '2026-12-03T02:59:59Z' }),
  S(35, 0, { salio_en: 'fecha-inválida' }),
  S(36, 0)
] };
const hc = clasificarSalidas(hoyAR);
ok(JSON.stringify(ids(hc.salidasHoy)) === '[31,32]', 'clasifica por fecha real local, aunque el día previsto sea anterior o posterior, ordenadas de más reciente a más antigua');
ok(JSON.stringify(ids(hc.salieron)) === '[33,34,35]', 'una salida de otra fecha o con fecha real desconocida queda en histórico');
ok(JSON.stringify(ids(hc.hoy)) === '[36]' && hc.salidasHoy.length === 2, 'lo pendiente usa el criterio existente y no duplica salidas ya registradas');
ok(resumenSalidas(hoyAR).salieronHoy === 2, 'el conteo de hoy se basa en fecha real y cada reserva cuenta una vez aunque tenga extensiones');

console.log('\n== 4. El precio por noche de arranque');
ok(precioNocheSugerido(S(1, 0)) === 50000, 'sin extensiones: el de la reserva ORIGINAL (100.000 por 2 noches = 50.000 por noche)');
const conExt = S(1, 0, { noches_extra: 1, noches_total: 3, monto_extensiones: 60000, extensiones: [ext(1, 1, 60000)] });
ok(precioNocheSugerido(conExt) === 60000, 'con una extensión cobrada: el de la última (60.000), por si sigue igual');
const extUsd = { ...ext(11, 1, 44), moneda: 'USD' };
const mixtas = S(11, 0, { extensiones: [ext(10, 1, 60000), extUsd], monto_extensiones: 60044, saldo_extensiones: 12000 });
ok(precioNocheSugerido(mixtas, 'ARS') === 60000 && precioNocheSugerido(mixtas, 'USD') === 44, 'el precio sugerido toma la extensión previa solo si coincide la moneda; original USD/ARS no se deriva');
ok(precioNocheSugerido(S(12, 0), 'USD') === null, 'una reserva ARS no sugiere ni convierte precio al elegir USD');
ok(precioNocheSugerido(S(1, 0, { extensiones: [ext(1, 1, 60000, { anulada: true })] })) === 50000 && vigentes(S(1, 0, { extensiones: [ext(1, 1, 60000, { anulada: true })] })).length === 0, 'una extensión deshecha no cuenta');
ok(precioNocheSugerido(S(1, 0, { extensiones: [ext(1, 1, 0, { cobertura: 'cubierta', precio_noche: null })] })) === 50000, 'una extensión a $0 ya cubierta no cambia el precio de arranque');
ok(precioNocheSugerido(S(1, 0, { canal_cobra: false, monto: 0 })) === null && precioNocheSugerido(S(1, 0, { monto: 0 })) === null && precioNocheSugerido(S(1, 0, { noches: null })) === null, 'una reserva que no cobra (obra social), sin monto o sin noches no sugiere nada');
ok(precioNocheSugerido(S(1, 0, { noches: 3 })) === 33333.33, 'redondea a centavos (100.000 ÷ 3)');

console.log('\n== 5. Lo que muestra la ventana al extender');
const s = S(1, 0); // sale 3/12, 2 noches, 100.000
let x = cuentaExtension(s, 1, 60000);
ok(x.valida && x.total === 60000 && x.salidaNueva === '2026-12-04' && x.nochesNuevas === 3 && x.totalReserva === 160000 && x.precioNoche === 60000, '1 noche a 60.000: sale el 4/12, 3 noches en total, la reserva pasa a 160.000 (100.000 originales + 60.000)');
x = cuentaExtension(s, 3, 45000);
ok(x.total === 135000 && x.salidaNueva === '2026-12-06' && x.totalReserva === 235000, '3 noches a 45.000 (un precio de semana, distinto del de antes): 135.000 más; sale el 6/12; total 235.000');
x = cuentaExtension(conExt, 1, 40000);
ok(x.nochesNuevas === 4 && x.totalReserva === 200000, 'con una extensión ya hecha, el total suma original + la anterior + la nueva (100.000 + 60.000 + 40.000)');
x = cuentaExtension(s, 2, 50000, 95000);
ok(x.total === 95000 && x.totalReserva === 195000 && x.precioNoche === 47500, 'con un total propio (con descuento) se usa ese total: 95.000 por 2 noches = 47.500 por noche');
x = cuentaExtension(s, 1, 33333.333);
ok(x.total === 33333.33, 'el total se redondea a centavos');
x = cuentaExtension(mixtas, 1, 50, 45, false, 'USD');
ok(x.total === 45 && x.totalReserva === null && x.precioNoche === 45, 'total manual con descuento y moneda cruzada conserva el original separado, sin sumar nominalmente ARS + USD');
ok(!cuentaExtension(s, 0, 1).valida && !cuentaExtension(s, -2, 1).valida && !cuentaExtension(s, 'x', 1).valida && !cuentaExtension(s, 61, 1).valida && cuentaExtension(s, 1.5, 1).valida, 'noches inválidas (0, negativas, texto, más de 60) no valen; 1,5 se toma como 1');
ok(!cuentaExtension({ ...s, noches_total: 364 }, 2, 1).valida && cuentaExtension({ ...s, noches_total: 364 }, 1, 1).valida, 'no se pasa de 365 noches en total');
x = cuentaExtension(S(1, 0, { canal_cobra: false, monto: 0 }), 2, 80000);
ok(x.valida && x.total === 0 && x.totalReserva === 0 && x.nochesNuevas === 4, 'una reserva que no cobra (obra social, factura aparte) suma noches pero no monto');
x = cuentaExtension(s, 2, 80000, null, true);
ok(x.valida && x.total === 0 && x.totalReserva === 100000 && x.nochesNuevas === 4 && x.salidaNueva === '2026-12-05', 'una extensión a $0 «ya cubierta» suma las noches y el total de la reserva no cambia');
x = cuentaExtension(s, 1, null);
ok(x.valida && x.total === null && x.totalReserva === null, 'sin precio todavía: se ve la salida nueva pero no el total');
x = cuentaExtension(s, 1, 0);
ok(x.valida && x.total === 0 && x.totalReserva === 100000, 'con precio 0 también se calcula (pero la base lo rechaza como cobro: para $0 hay que elegir «ya cubierta»)');
x = cuentaExtension(S(1, 0, { noches: null, noches_total: null, salida: '2026-12-03', salida_fuente: 'conocida' }), 2, 40000);
ok(x.valida && x.salidaNueva === '2026-12-05' && x.nochesNuevas === null && x.totalReserva === 180000, 'una reserva vieja con salida conocida y sin noches se puede extender: la salida se corre, las noches siguen sin saberse (no se inventan)');

console.log('\n== 6. El texto de las extensiones');
ok(extensionesTexto(S(1, 0), plata) === '', 'sin extensiones, no dice nada');
ok(extensionesTexto(conExt, plata) === '1 extensión (+1 noche, ARS 60.000)', 'una extensión: «1 extensión (+1 noche, ARS 60.000)»');
const dos = S(1, 0, { extensiones: [ext(1, 1, 60000), ext(2, 2, 90000), ext(3, 5, 1, { anulada: true })] });
ok(extensionesTexto(dos, plata) === '2 extensiones (+3 noches, ARS 150.000)', 'varias: suma las vigentes y no cuenta la deshecha');
ok(extensionesTexto(mixtas, plata).includes('ARS 60.000') && extensionesTexto(mixtas, plata).includes('USD 44') && !extensionesTexto(mixtas, plata).includes('ARS 60.044'), 'el resumen separa extensiones y saldos por moneda sin sumar importes nominales');
ok(extensionesTexto(S(1, 0, { extensiones: [ext(1, 1, 60000)], saldo_extensiones: 20000 }), plata) === '1 extensión (+1 noche, ARS 60.000) · falta cobrar ARS 20.000', 'y dice cuánto falta cobrar');
ok(extensionesTexto(S(1, 0, { extensiones: [ext(1, 1, 0, { cobertura: 'cubierta' })] }), plata) === '1 extensión (+1 noche, una a $0 ya cubierta)', 'una a $0 ya cubierta se dice como tal (no «ARS 0»)');
ok(extensionesTexto(S(1, 0, { canal_cobra: false, extensiones: [ext(1, 2, 0, { cobertura: 'factura_aparte' })] }), plata) === '1 extensión (+2 noches, factura aparte)', 'una de obra social se dice «factura aparte»: no es un cobro en cero');

if (fallas) { console.log(`\n${fallas} FALLA(S)`); process.exit(1); }
console.log('\nTodo bien.');
