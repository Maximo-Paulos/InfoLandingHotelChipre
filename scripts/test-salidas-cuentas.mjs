// Las cuentas de «Salidas» y «Extender estadía» (qué salida va en cada sección, el cartel de arriba, el precio por noche de arranque y lo que muestra la ventana al extender). Sin pantalla ni red.
//   node scripts/test-salidas-cuentas.mjs
import { SECCIONES, clasificarSalidas, cuentaExtension, extensionesTexto, precioNocheSugerido, resumenSalidas, vigentes } from '../src/checkin/salidas.js';

let fallas = 0;
const ok = (c, m) => { console.log(`${c ? 'OK    ' : 'FALLA '}${m}`); if (!c) fallas += 1; };
const ids = (x) => x.map((s) => s.id);
const plata = (m, mon) => `${mon} ${Number(m).toLocaleString('es-AR')}`;
const S = (id, dias, extra = {}) => ({
  id, numero: id + 100, habitacion: String(200 + id), titular: `Titular ${id}`, llegada: '2026-12-01', noches: 2, salida: '2026-12-03', dias_para: dias, ingresaron: [`Huésped${id} Prueba`], con_checkin: 2, esperados: 2,
  monto: 100000, moneda: 'ARS', pago_hotel: 100000, canal: 'Directo', categoria: 'Doble', canal_cobra: true, noches_base: 2, monto_base: 100000, extensiones: [], salio_en: null, salio_por: null, ...extra
});
const datos = { hoy: '2026-12-03', salidas: [S(1, -3), S(2, -1), S(3, 0), S(4, 0), S(5, 1), S(6, 2), S(7, 3), S(8, 5), S(9, 0, { salio_en: '2026-12-03T10:00:00Z' }), S(10, -2, { salio_en: '2026-12-01T10:00:00Z' })] };

console.log('\n== 1. Qué va en cada sección');
ok(SECCIONES.map((x) => x.id).join() === 'atrasadas,hoy,manana,pasado,proximas,salieron', 'las secciones, en orden: atrasadas, hoy, mañana, pasado, más adelante y ya salieron');
const c = clasificarSalidas(datos);
ok(JSON.stringify(ids(c.atrasadas)) === '[1,2]', 'atrasadas: las que tenían que salir antes de hoy, la más atrasada primero');
ok(JSON.stringify(ids(c.hoy)) === '[3,4]' && JSON.stringify(ids(c.manana)) === '[5]' && JSON.stringify(ids(c.pasado)) === '[6]' && JSON.stringify(ids(c.proximas)) === '[7,8]', 'hoy, mañana, pasado mañana y más adelante (3 días o más)');
ok(JSON.stringify(ids(c.salieron)) === '[9,10]', 'las tildadas como salidas van aparte (la más reciente primero), aunque fueran de hoy o atrasadas');
ok(c.conteo.atrasadas === 2 && c.conteo.hoy === 2 && c.conteo.salieron === 2 && c.conteo.proximas === 2, 'las cantidades de cada sección');
ok(clasificarSalidas(null).conteo.hoy === 0 && clasificarSalidas({}).atrasadas.length === 0, 'sin datos no falla');

console.log('\n== 2. Buscar');
ok(JSON.stringify(ids(clasificarSalidas(datos, 'titular 3').hoy)) === '[3]', 'por nombre del titular');
ok(JSON.stringify(ids(clasificarSalidas(datos, '205').manana)) === '[5]', 'por habitación');
ok(JSON.stringify(ids(clasificarSalidas(datos, '106').pasado)) === '[6]', 'por número de reserva');
ok(JSON.stringify(ids(clasificarSalidas(datos, 'huésped7').proximas)) === '[7]', 'por quien está alojado (sin importar tildes ni mayúsculas)');
ok(clasificarSalidas(datos, 'zzz').conteo.hoy === 0, 'lo que no coincide no aparece');

console.log('\n== 3. El cartel de arriba');
let r = resumenSalidas(datos);
ok(r.estado === 'atrasadas' && r.atrasadas === 2 && r.hoy === 2 && r.huespedesHoy === 4 && r.manana === 1 && r.salieronHoy >= 1, 'con atrasadas manda el aviso de atrasadas; hoy salen 2 reservas (4 huéspedes), mañana 1');
ok(JSON.stringify(r.quienes) === '["Hab. 201","Hab. 202","Hab. 203","Hab. 204"]', 'dice de qué habitaciones: primero las atrasadas, después las de hoy');
r = resumenSalidas({ salidas: [S(3, 0), S(5, 1)] });
ok(r.estado === 'hoy' && r.hoy === 1 && r.atrasadas === 0, 'sin atrasadas, con salidas hoy: «hoy»');
r = resumenSalidas({ salidas: [S(5, 1), S(9, 0, { salio_en: 'x' })] });
ok(r.estado === 'tranquilo' && r.hoy === 0 && r.salieronHoy === 1, 'si ya salieron todos los de hoy: tranquilo');
ok(resumenSalidas(null).estado === 'tranquilo', 'sin datos, tranquilo');

console.log('\n== 4. El precio por noche de arranque');
ok(precioNocheSugerido(S(1, 0)) === 50000, 'sin extensiones: el de la reserva (100.000 por 2 noches = 50.000 por noche)');
const conExt = S(1, 0, { noches: 3, monto: 160000, noches_base: 2, monto_base: 100000, extensiones: [{ id: 1, noches: 1, monto: 60000, precio_noche: 60000, anulada: false }] });
ok(precioNocheSugerido(conExt) === 60000, 'con una extensión: el de la última (60.000), por si sigue igual');
const deshecha = S(1, 0, { extensiones: [{ id: 1, noches: 1, monto: 60000, precio_noche: 60000, anulada: true }] });
ok(precioNocheSugerido(deshecha) === 50000 && vigentes(deshecha).length === 0, 'una extensión deshecha no cuenta');
ok(precioNocheSugerido(S(1, 0, { canal_cobra: false, monto_base: 0 })) === null && precioNocheSugerido(S(1, 0, { monto_base: 0 })) === null, 'una reserva que no cobra (obra social) o sin monto no sugiere nada');
ok(precioNocheSugerido(S(1, 0, { noches_base: 3, monto_base: 100000 })) === 33333.33, 'redondea a centavos (100.000 ÷ 3)');

console.log('\n== 5. Lo que muestra la ventana al extender');
const s = S(1, 0); // sale 3/12, 2 noches, 100.000
let x = cuentaExtension(s, 1, 60000);
ok(x.valida && x.total === 60000 && x.salidaNueva === '2026-12-04' && x.nochesNuevas === 3 && x.totalReserva === 160000 && x.precioNoche === 60000, '1 noche a 60.000: sale el 4/12, 3 noches, la reserva pasa a 160.000');
x = cuentaExtension(s, 3, 45000);
ok(x.total === 135000 && x.salidaNueva === '2026-12-06' && x.totalReserva === 235000, '3 noches a 45.000 (un precio de semana, distinto del de antes): 135.000 más; sale el 6/12; total 235.000');
x = cuentaExtension(s, 2, 50000, 95000);
ok(x.total === 95000 && x.totalReserva === 195000 && x.precioNoche === 47500, 'con un total propio (con descuento) se usa ese total: 95.000 por 2 noches = 47.500 por noche');
x = cuentaExtension(s, 1, 33333.333);
ok(x.total === 33333.33, 'el total se redondea a centavos');
ok(!cuentaExtension(s, 0, 1).valida && !cuentaExtension(s, -2, 1).valida && !cuentaExtension(s, 'x', 1).valida && !cuentaExtension(s, 61, 1).valida && !cuentaExtension(s, 1.5, 1).valida === false, 'noches inválidas (0, negativas, texto, más de 60) no valen; 1,5 se toma como 1');
ok(!cuentaExtension({ ...s, noches: 364 }, 2, 1).valida && cuentaExtension({ ...s, noches: 364 }, 1, 1).valida, 'no se pasa de 365 noches en total');
x = cuentaExtension(S(1, 0, { canal_cobra: false, monto: 0 }), 2, 80000);
ok(x.valida && x.total === 0 && x.totalReserva === 0 && x.nochesNuevas === 4, 'una reserva que no cobra suma noches pero no monto');
x = cuentaExtension(s, 1, null);
ok(x.valida && x.total === null && x.totalReserva === null, 'sin precio todavía: se ve la salida nueva pero no el total');
x = cuentaExtension(s, 1, 0);
ok(x.valida && x.total === 0 && x.totalReserva === 100000, 'con precio 0 (cortesía) también se puede');

console.log('\n== 6. El texto de las extensiones');
ok(extensionesTexto(S(1, 0), plata) === '', 'sin extensiones, no dice nada');
ok(extensionesTexto(conExt, plata) === '1 extensión (+1 noche, ARS 60.000)', 'una extensión: «1 extensión (+1 noche, ARS 60.000)»');
const dos = S(1, 0, { extensiones: [{ id: 1, noches: 1, monto: 60000, precio_noche: 60000, anulada: false }, { id: 2, noches: 2, monto: 90000, precio_noche: 45000, anulada: false }, { id: 3, noches: 5, monto: 1, precio_noche: 1, anulada: true }] });
ok(extensionesTexto(dos, plata) === '2 extensiones (+3 noches, ARS 150.000)', 'varias: suma las vigentes y no cuenta la deshecha');
ok(extensionesTexto(S(1, 0, { canal_cobra: false, extensiones: [{ id: 1, noches: 2, monto: 0, precio_noche: 0, anulada: false }] }), plata) === '1 extensión (+2 noches)', 'en obra social no habla de plata');

if (fallas) { console.log(`\n${fallas} FALLA(S)`); process.exit(1); }
console.log('\nTodo bien.');
