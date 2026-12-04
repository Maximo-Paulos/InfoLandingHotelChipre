// Estadísticas del dueño: la función de la base (solo admin, sin datos personales) y las cuentas de la pantalla.
//   node scripts/test-estadisticas.mjs
import { CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION, iniciarBackend } from './backend-local.mjs';
import { cargarDemo } from './datos-demo.mjs';
import { aDolares, caja, calcular, partesUsd, cortes, diasEntre, rangoAnterior, rangoDe, recortar, sumarDias, variacion, ventaEn } from '../src/admin/estadisticas.js';

let fallas = 0;
const ok = (c, m) => { console.log(`${c ? 'OK    ' : 'FALLA '}${m}`); if (!c) fallas += 1; };

console.log('\n== 1. Las cuentas sueltas');
const cot = [{ fecha: '2026-01-02', venta: 1000 }, { fecha: '2026-01-05', venta: 1100 }, { fecha: '2026-01-06', venta: 1200 }];
ok(ventaEn(cot, '2026-01-01') === null, 'antes de la primera cotización no hay dólar');
ok(ventaEn(cot, '2026-01-02') === 1000 && ventaEn(cot, '2026-01-04') === 1000, 'un fin de semana usa el último dólar que hubo');
ok(ventaEn(cot, '2026-01-05') === 1100 && ventaEn(cot, '2030-01-01') === 1200, 'el día exacto, y más allá de la última usa la última');
ok(aDolares({ monto: '55000', moneda: 'ARS', fecha_cobro: '2026-01-05' }, cot) === 50, 'pesos -> dólares con el dólar del día del cobro');
ok(aDolares({ monto: '60', moneda: 'USD', fecha_cobro: '2026-01-05' }, null) === 60, 'lo cobrado en dólares queda igual, haya o no cotización');
ok(aDolares({ monto: '60', moneda: 'ARS', fecha_cobro: '2026-01-05' }, null) === null, 'pesos sin cotización: no se inventa un valor');
ok(sumarDias('2026-02-27', 2) === '2026-03-01' && diasEntre('2026-01-01', '2026-01-31') === 30, 'las fechas se suman bien');
ok(JSON.stringify(rangoDe('30', '2026-11-18')) === '{"desde":"2026-10-20","hasta":"2026-11-18"}', '30 días incluye hoy');
ok(rangoDe('mes', '2026-11-18').desde === '2026-11-01' && rangoDe('anio', '2026-11-18').desde === '2026-01-01', 'este mes y este año');
const ant = rangoAnterior({ desde: '2026-10-20', hasta: '2026-11-18' }, '30');
ok(ant.hasta === '2026-10-19' && diasEntre(ant.desde, ant.hasta) === 29, 'el período anterior tiene el mismo largo y termina justo antes');
ok(rangoAnterior({ desde: '2026-03-01', hasta: '2026-03-30' }, 'mes').hasta === '2026-02-28', 'el mes anterior más corto no se pasa de su fin');
ok(rangoAnterior({ desde: '2026-01-01', hasta: '2026-11-18' }, 'todo') === null, '«Todo» no tiene anterior');
ok(variacion(120, 100) === 20 && variacion(5, 0) === null && variacion(null, 3) === null, 'variación en %, sin dividir por cero');
ok(cortes('2026-11-01', '2026-11-18') === 'dia' && cortes('2026-08-20', '2026-11-18') === 'semana' && cortes('2025-11-20', '2026-11-18') === 'mes', 'cada cuánto se corta la serie');

const cot2 = [{ fecha: '2026-01-01', venta: 1000 }, { fecha: '2026-01-10', venta: 1200 }];
const cerca = (a, b) => Math.abs(a - b) < 0.001;
let pu = partesUsd({ monto: '100000', pago_hotel: '70000', moneda: 'ARS', fecha_cobro: '2026-01-10', fecha_sena: '2026-01-01' }, cot2);
ok(cerca(pu.sena, 30) && cerca(pu.hotel, 70000 / 1200) && cerca(pu.total, 30 + 70000 / 1200), 'una reserva de 100.000 con seña de 30.000: la seña con el dólar de SU fecha y el resto con el del hotel');
pu = partesUsd({ monto: '100000', pago_hotel: '70000', moneda: 'ARS', fecha_cobro: '2026-01-10', fecha_sena: null }, cot2);
ok(cerca(pu.total, 100000 / 1200), 'sin fecha de la seña, todo con el dólar del día del cobro');
pu = partesUsd({ monto: '100', pago_hotel: '60', moneda: 'USD', fecha_cobro: '2026-01-10' }, null);
ok(pu.total === 100 && pu.hotel === 60 && pu.sena === 40, 'en dólares no hace falta cotización: total 100, hotel 60, seña 40');
pu = partesUsd({ monto: '100000', pago_hotel: '0', moneda: 'ARS', fecha_cobro: '2026-01-10', fecha_sena: '2026-01-01' }, [{ fecha: '2026-01-01', venta: 1000 }]);
ok(pu && cerca(pu.total, 100) && pu.hotel === 0, 'si todo se pagó de seña, no hace falta el dólar del día del hotel');
ok(partesUsd({ monto: '100000', pago_hotel: '70000', moneda: 'ARS', fecha_cobro: '2026-01-10', fecha_sena: '2025-06-01' }, cot2) === null, 'si no hay dólar para la fecha de la seña no se inventa nada');
ok(aDolares({ monto: '55000', moneda: 'ARS', fecha_cobro: '2026-01-10' }, cot2) === 55000 / 1200, 'una reserva de antes de las señas (sin pago_hotel) cuenta como cobrada entera en el hotel');

console.log('\n== 2. La base: solo el dueño, sin datos personales');
const back = await iniciarBackend({ puerto: 54398, estadias: true });
await back.sql(`update private.checkin_config set activo = true where id = 1`);
await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
const demo = await cargarDemo(back, { log: () => {} });
const llamar = (n, a) => back.llamar(n, a, '203.0.113.9');
const rec = (await llamar('sesion_entrar', { p_clave: CLAVE_RECEPCION })).token;
const dueno = (await llamar('sesion_entrar', { p_clave: CLAVE_ADMIN })).token;
ok((await llamar('admin_estadisticas', { p_clave: 'mala' })).ok === false, 'sin clave no se ve nada');
ok((await llamar('admin_estadisticas', { p_clave: rec })).ok === false, 'recepción no ve las estadísticas');
const e = await llamar('admin_estadisticas', { p_clave: dueno });
ok(e.ok === true && e.reservas.length === demo.reservas && e.huespedes.length === demo.huespedes, `el dueño recibe todo: ${e.reservas?.length} reservas y ${e.huespedes?.length} huéspedes`);
const claves = new Set(e.huespedes.flatMap((h) => Object.keys(h)));
ok(!['nombre', 'apellido', 'email', 'telefono', 'doc_numero', 'domicilio', 'datos'].some((k) => claves.has(k)), 'ningún huésped trae nombre, documento, email, teléfono ni domicilio');
ok([...claves].sort().join() === 'a_mano,anio_nac,con_documento,con_domicilio,con_email,con_nombre,con_telefono,doc_tipo,estadia_id,fecha,habilito,hora,id,localidad,nacionalidad,visitas', 'solo las columnas pensadas para estadísticas (de cada dato, solo si se dejó o no)');
ok(e.reservas.every((r) => ['id', 'habitacion', 'monto', 'moneda', 'medio_pago', 'fecha_cobro', 'cargado_por', 'huespedes', 'noches', 'canal', 'canal_cobra', 'categoria'].every((k) => k in r)), 'cada reserva trae habitación, monto, moneda, medio, fecha, quién, huéspedes, noches, canal y categoría');
const corto = await llamar('admin_estadisticas', { p_clave: dueno, p_desde: sumarDias(e.hoy, -6), p_hasta: e.hoy });
ok(corto.ok && corto.reservas.length > 0 && corto.reservas.length < e.reservas.length && corto.reservas.every((r) => r.fecha_cobro >= sumarDias(e.hoy, -6)), 'se puede pedir solo una semana');
ok((await llamar('admin_estadisticas', { p_clave: dueno, p_desde: '2026-12-31', p_hasta: '2026-01-01' })).ok === false, 'fechas al revés se rechazan');
ok(e.huespedes.some((h) => h.visitas > 1) && e.huespedes.every((h) => h.visitas >= 1), 'se marca a quien ya se alojó antes');
ok(e.huespedes.every((h) => h.estadia_id != null && h.hora >= 0 && h.hora <= 23), 'cada huésped tiene reserva y hora del check-in');

console.log('\n== 3. Lo que se dibuja, con los datos de demostración');
// Un dólar parejo (1500) para que las cuentas se puedan verificar a mano.
const dolar = Array.from({ length: 500 }, (_, i) => ({ fecha: sumarDias(sumarDias(e.hoy, -450), i), venta: 1500 }));
const rango = rangoDe('365', e.hoy);
const r = calcular(e, dolar, rango, rangoAnterior(rango, '365'));
const { reservas, huespedes } = recortar(e, rango);
const suma = (xs) => xs.reduce((a, b) => a + b, 0);
const aMano = reservas.reduce((s, x) => s + (x.moneda === 'USD' ? Number(x.monto) : Number(x.monto) / 1500), 0); // con un dólar parejo, seña y hotel dan lo mismo que el total
ok(r.actual.ingresosUsd > 0 && Math.abs(r.actual.ingresosUsd - aMano) < 0.01, `ingresos del año: US$ ${Math.round(r.actual.ingresosUsd)}`);
ok(r.actual.reservas === reservas.length && r.actual.huespedes === huespedes.length, 'habitaciones y huéspedes del período');
ok(r.serie.reduce((s, x) => s + x.reservas, 0) === r.actual.reservas && Math.abs(r.serie.reduce((s, x) => s + x.ingresosUsd, 0) - r.actual.ingresosUsd) < 0.01, 'la serie por mes suma lo mismo que el total');
ok(r.corte === 'mes' && r.serie.length >= 12 && r.serie.length <= 13, `12 meses = ${r.serie.length} columnas`);
ok(r.paises.reduce((s, p) => s + p.n, 0) === huespedes.length && r.paises.length <= 6 && r.paises[0].texto === 'Argentina', 'la torta de países suma todos los huéspedes, con «Otros» al final');
ok(r.porEdad.reduce((s, x) => s + x.n, 0) === r.edadesN && r.edadProm > 25 && r.edadProm < 55, `edad promedio razonable: ${r.edadProm?.toFixed(1)}`);
ok(r.porDia.reduce((s, x) => s + x.n, 0) === reservas.length && r.porHora.reduce((s, x) => s + x.n, 0) === huespedes.length, 'día de la semana y hora suman todo');
ok(r.tamanos.reduce((s, x) => s + x.n, 0) === reservas.filter((x) => x.huespedes >= 1).length, 'tamaño de grupo');
const cobr = reservas.filter((x) => x.canal_cobra !== false);
ok(r.porHabitacion.reduce((s, x) => s + x.n, 0) === reservas.length && r.medios.reduce((s, x) => s + x.n, 0) === cobr.length && r.equipo.reduce((s, x) => s + x.n, 0) === cobr.length, 'las habitaciones suman todas las reservas; medios de pago y equipo, solo las que cobran (la obra social no)');
ok(r.pctRecurrentes > 0 && r.pctRecurrentes < 40 && r.pctEmail > 80 && r.pctExtranjeros > 20 && r.pctExtranjeros < 70, `recurrentes ${r.pctRecurrentes?.toFixed(1)}% · con email ${r.pctEmail?.toFixed(0)}% · extranjeros ${r.pctExtranjeros?.toFixed(0)}%`);
ok(cerca(r.actual.hotelUsd + r.actual.senasUsd, r.actual.ingresosUsd), `el total se reparte en hotel + seña: US$ ${Math.round(r.actual.hotelUsd)} + US$ ${Math.round(r.actual.senasUsd)}`);
ok(r.pctConSena > 25 && r.pctConSena < 55 && r.senaPromedioPct > 15 && r.senaPromedioPct < 55, `reservas con seña ${r.pctConSena?.toFixed(0)}% · dejan ${r.senaPromedioPct?.toFixed(0)}% del total`);
ok(cerca(r.medios.reduce((x, m) => x + m.usd, 0), r.actual.hotelUsd) && cerca(r.equipo.reduce((x, m) => x + m.usd, 0), r.actual.hotelUsd), 'medios de pago y equipo suman lo cobrado en el hotel (no el total)');
ok(r.actual.tarifaUsd > r.actual.hotelUsd / r.actual.reservas, 'la tarifa promedio usa el total: es mayor que lo cobrado en el hotel por habitación');
ok(r.previo && r.previo.reservas === 0, 'los datos de demostración no llegan a dos años: el año anterior está vacío (no hay con qué comparar)');
const r90 = calcular(e, dolar, rangoDe('90', e.hoy), rangoAnterior(rangoDe('90', e.hoy), '90'));
ok(r90.previo.reservas > 0 && variacion(r90.actual.reservas, r90.previo.reservas) !== null, 'tres meses sí se pueden comparar con los tres anteriores');
const sinDolar = calcular(e, null, rango, null);
ok(sinDolar.sinCotizacion === cobr.filter((x) => x.moneda === 'ARS').length && sinDolar.actual.ingresosUsd < r.actual.ingresosUsd, 'sin cotización los cobros en pesos no suman (y se cuentan aparte)');
const semana = calcular(e, dolar, rangoDe('90', e.hoy), null);
ok(semana.corte === 'semana' && semana.serie.length >= 13 && semana.serie.length <= 14, `3 meses = ${semana.serie.length} semanas`);
const mes = calcular(e, dolar, rangoDe('mes', e.hoy), null);
ok(mes.corte === 'dia' && mes.serie.length === Number(e.hoy.slice(8)), 'este mes = un punto por día');
const vacio = calcular({ reservas: [], huespedes: [] }, dolar, rango, null);
ok(vacio.vacio && vacio.actual.tarifaUsd === null && vacio.edadProm === null, 'sin datos no se rompe nada');

console.log('\n== 4. Noches, canal, categoría y obra social');
const obra = reservas.filter((x) => x.canal_cobra === false);
ok(obra.length > 0 && obra.every((x) => Number(x.monto) === 0 && x.canal === 'Obra social'), `hay ${obra.length} reservas de obra social, sin monto`);
ok(r.sinCobro.reservas === obra.length && r.sinCobro.noches === suma(obra.map((x) => x.noches)), 'se cuentan aparte, con sus noches (para facturarlas)');
ok(cerca(r.actual.tarifaUsd, r.actual.ingresosUsd / cobr.length) && r.actual.tarifaUsd > r.actual.ingresosUsd / reservas.length, 'la tarifa promedio es de las reservas que cobran: la obra social no la baja');
const nochesTodas = suma(reservas.map((x) => x.noches ?? 0));
ok(r.actual.noches === nochesTodas && cerca(r.actual.nochesProm, nochesTodas / reservas.length), `noches: ${nochesTodas} en total, ${r.actual.nochesProm?.toFixed(1)} por reserva (la obra social también cuenta)`);
const usdDe = (x) => (x.moneda === 'USD' ? Number(x.monto) : Number(x.monto) / 1500);
ok(cerca(r.actual.tarifaNocheUsd, suma(cobr.map(usdDe)) / suma(cobr.map((x) => x.noches))) && r.actual.tarifaNocheUsd > 20 && r.actual.tarifaNocheUsd < 120, `tarifa por noche: US$ ${r.actual.tarifaNocheUsd?.toFixed(0)}`);
ok(cerca(r.actual.tarifaUsd, r.actual.tarifaNocheUsd * suma(cobr.map((x) => x.noches)) / cobr.length), 'el ticket promedio es la tarifa por noche por las noches de cada reserva');
ok(r.porNoches.reduce((s, x) => s + x.n, 0) === reservas.filter((x) => x.noches).length && r.porNoches[0].texto === '1', 'cuántas noches se quedan: todas las reservas con noches');
ok(r.porCategoria.reduce((s, x) => s + x.n, 0) === reservas.length && ['Single', 'Doble', 'Triple', 'Cuádruple'].every((c) => r.porCategoria.some((x) => x.texto === c)), 'las categorías suman todas las reservas');
const cs = r.porCategoria.find((x) => x.texto === 'Single');
const cc = r.porCategoria.find((x) => x.texto === 'Cuádruple');
ok(cc.tarifaNoche > cs.tarifaNoche && cs.tarifaNoche > 15, `una cuádruple sale más por noche que una single (US$ ${cc.tarifaNoche?.toFixed(0)} y US$ ${cs.tarifaNoche?.toFixed(0)})`);
const co = r.porCanal.find((x) => x.texto === 'Obra social');
ok(r.porCanal.reduce((s, x) => s + x.n, 0) === reservas.length && co.n === obra.length && co.usd === 0 && co.tarifa === null && co.sinCobro === co.n, 'los canales suman todas las reservas; la obra social no tiene ingresos ni tarifa');
const idsObra = new Set(obra.map((x) => x.id));
const edadDe = (h) => Number(h.fecha.slice(0, 4)) - h.anio_nac;
const eObra = huespedes.filter((h) => idsObra.has(h.estadia_id) && h.anio_nac).map(edadDe);
const eResto = huespedes.filter((h) => !idsObra.has(h.estadia_id) && h.anio_nac).map(edadDe);
ok(eObra.length > 50 && suma(eObra) / eObra.length > suma(eResto) / eResto.length + 10, 'los huéspedes de obra social SÍ cuentan en edades y países (en la demo son más grandes)');
ok(cerca(r.paises.reduce((x, p) => x + p.n, 0), huespedes.length), 'y están dentro de la torta de países');
const vacioNoches = calcular({ reservas: [{ id: 1, habitacion: '1', monto: '1000', moneda: 'ARS', pago_hotel: '1000', fecha_sena: null, medio_pago: 'Efectivo', fecha_cobro: e.hoy, cargado_por: 'X', huespedes: 1, noches: null, canal: 'Directo', canal_cobra: true, categoria: null }], huespedes: [] }, [{ fecha: '2020-01-01', venta: 1000 }], { desde: e.hoy, hasta: e.hoy }, null);
ok(vacioNoches.actual.tarifaNocheUsd === null && vacioNoches.actual.tarifaUsd === 1 && vacioNoches.sinNoches === 1 && vacioNoches.porCategoria[0].texto === 'Sin categoría', 'una reserva de antes (sin noches ni categoría) no rompe nada: cuenta para el ticket pero no para la tarifa por noche');

console.log('\n== 5. La caja');
const c = caja(e, rango);
const pesos = c.monedas.find((m) => m.moneda === 'ARS');
const dolares = c.monedas.find((m) => m.moneda === 'USD');
ok(c.reservas === reservas.length && c.sinCobro.reservas === obra.length && c.monedas[0].moneda === 'ARS', 'la caja tiene todas las reservas del período; pesos primero');
ok(cerca(pesos.facturado, suma(cobr.filter((x) => x.moneda === 'ARS').map((x) => Number(x.monto)))) && cerca(pesos.hotel + pesos.sena, pesos.facturado) && pesos.sena > 0, 'facturado = lo que entró en el hotel + las señas, en pesos reales (sin pasar a dólares)');
ok(cerca(dolares.facturado, suma(cobr.filter((x) => x.moneda === 'USD').map((x) => Number(x.monto)))) && cerca(dolares.hotel + dolares.sena, dolares.facturado), 'y los dólares aparte');
ok(cerca(c.medios.filter((m) => m.moneda === 'ARS').reduce((x, m) => x + m.monto, 0), pesos.hotel) && c.medios.every((m, i, a) => i === 0 || a[i - 1].moneda !== m.moneda || a[i - 1].monto >= m.monto), 'por medio de pago suma lo que entró en el hotel, de mayor a menor');
ok(c.dias.reduce((x, d) => x + d.filas.length, 0) === reservas.length && c.dias.every((d, i) => i === 0 || c.dias[i - 1].fecha > d.fecha) && c.dias.every((d) => d.filas.every((f) => f.fecha_cobro === d.fecha)), 'por día, del más nuevo al más viejo, sin perder ninguna reserva');
const conSenaFila = c.dias.flatMap((d) => d.filas).find((f) => f.sena > 0);
ok(conSenaFila && cerca(conSenaFila.total, conSenaFila.hotel + conSenaFila.sena) && conSenaFila.habitacion, 'cada fila trae habitación, total, lo pagado en el hotel y la seña');
ok(caja(e, rangoDe('30', e.hoy)).reservas < c.reservas && caja({ reservas: [], huespedes: [] }, rango).monedas.length === 0, 'un período más corto trae menos, y sin datos no se rompe');

console.log('\n== 6. Extensiones: cada cobro con SU día y SU medio; «$0 ya cubierta» vs «factura aparte»');
// Datos sintéticos: pago original en efectivo el 1/3 (dólar a 1000); extensión de 2 noches cobrada por transferencia el 5/3 (dólar a 1250); otra extensión a $0 ya cubierta;
// y una obra social (canal sin cobro) con 3 noches de extensión como factura aparte.
const cotX = [{ fecha: '2026-03-01', venta: 1000 }, { fecha: '2026-03-05', venta: 1250 }];
const base = { moneda: 'ARS', fecha_sena: null, esperados: 2, huespedes: 2, categoria: 'Doble', creado: '2026-03-01T15:00:00Z', anulada_en: null };
const datosX = {
  reservas: [
    { ...base, id: 901, numero: 41, habitacion: '5', titular: 'Pérez', monto: '300000', pago_hotel: '300000', fecha_cobro: '2026-03-01', medio_pago: 'Efectivo', cargado_por: 'Ana', noches: 3, canal: 'Directo', canal_cobra: true },
    { ...base, id: 902, numero: 42, habitacion: '6', titular: 'Gómez', monto: '0', pago_hotel: '0', fecha_cobro: '2026-03-01', medio_pago: 'Efectivo', cargado_por: 'Ana', noches: 2, canal: 'Obra social', canal_cobra: false }
  ],
  huespedes: [],
  cobros: [{ id: 1, extension_id: 11, estadia_id: 901, numero: 41, habitacion: '5', titular: 'Pérez', monto: '125000', moneda: 'ARS', medio_pago: 'Transferencia', cobrado_en: '2026-03-05T15:00:00Z', fecha: '2026-03-05', cargado_por: 'Luz', noches_extension: 2 }],
  extensiones: [
    { id: 11, estadia_id: 901, numero: 41, habitacion: '5', noches: 2, monto: '125000', moneda: 'ARS', cobertura: 'cobro', fecha: '2026-03-04', cobrado: '125000', canal: 'Directo' },
    { id: 12, estadia_id: 901, numero: 41, habitacion: '5', noches: 1, monto: '0', moneda: 'ARS', cobertura: 'cubierta', fecha: '2026-03-06', cobrado: '0', canal: 'Directo' },
    { id: 13, estadia_id: 902, numero: 42, habitacion: '6', titular: 'Gómez', noches: 3, monto: '0', moneda: 'ARS', cobertura: 'factura_aparte', fecha: '2026-03-06', cobrado: '0', canal: 'Obra social' }
  ]
};
const rX = { desde: '2026-03-01', hasta: '2026-03-10' };
const cx = caja(datosX, rX);
const arsX = cx.monedas.find((m) => m.moneda === 'ARS');
ok(cerca(arsX.hotel, 425000) && cerca(arsX.extensiones, 125000) && arsX.reservas === 1, 'en caja: lo que entró = original en efectivo + cobro de la extensión; la extensión se muestra aparte y no suma una reserva más');
const efec = cx.medios.find((m) => m.medio === 'Efectivo');
const trans = cx.medios.find((m) => m.medio === 'Transferencia');
ok(cerca(efec.monto, 300000) && !efec.extension && cerca(trans.monto, 125000) && cerca(trans.extension, 125000), 'cada movimiento va a SU medio de pago: el original sigue en efectivo, la extensión en transferencia');
const d5 = cx.dias.find((d) => d.fecha === '2026-03-05');
const d1 = cx.dias.find((d) => d.fecha === '2026-03-01');
ok(d5 && d5.cobros.length === 1 && cerca(d5.hotel.ARS, 125000) && d5.filas.length === 0, 'el cobro de la extensión cae en SU día (5/3), aunque la reserva sea del 1/3');
ok(d1 && d1.filas.length === 2 && cerca(d1.hotel.ARS, 300000) && d1.cobros.length === 0, 'y el 1/3 conserva solo el pago original (no se mueve ni se pisa)');
ok(cx.dias.every((d, i) => i === 0 || cx.dias[i - 1].fecha > d.fecha), 'los días siguen del más nuevo al más viejo aunque haya uno solo con cobros de extensión');
ok(cx.sinCobro.extensiones === 1 && cx.sinCobro.nochesExtensiones === 3 && cx.sinCobro.extensionesFilas[0].canal === 'Obra social' && cx.sinCobro.extensionesFilas[0].habitacion === '6', 'factura aparte: queda listada para conciliar (habitación, noches, canal)');
ok(cx.extensiones.cubiertas === 1 && cx.cobrosExtension === 1, 'la extensión a $0 ya cubierta se cuenta aparte de la factura aparte');
const cxMixta = caja({ ...datosX, cobros: [...datosX.cobros, { ...datosX.cobros[0], id: 2, extension_id: 14, monto: '44', moneda: 'USD', medio_pago: 'Efectivo' }], extensiones: [...datosX.extensiones, { ...datosX.extensiones[0], id: 14, monto: '44', moneda: 'USD' }] }, rX);
ok(cerca(cxMixta.monedas.find((m) => m.moneda === 'ARS').hotel, 425000) && cerca(cxMixta.monedas.find((m) => m.moneda === 'USD').hotel, 44), 'Caja conserva ARS y USD de extensiones en renglones separados, aunque la reserva original esté en ARS');
ok(!cx.medios.some((m) => cerca(m.monto, 0)) && !cx.dias.some((d) => d.cobros.some((x) => Number(x.monto) === 0)), 'ni la cubierta ni la factura aparte generan un cobro de $0');
const cxAntes = caja(datosX, { desde: '2026-03-01', hasta: '2026-03-04' });
ok(cerca(cxAntes.monedas.find((m) => m.moneda === 'ARS').hotel, 300000) && cxAntes.cobrosExtension === 0, 'un período que termina antes del cobro de la extensión cuenta solo el pago original');
const cxSolo = caja(datosX, { desde: '2026-03-05', hasta: '2026-03-05' });
ok(cxSolo.reservas === 0 && cerca(cxSolo.monedas.find((m) => m.moneda === 'ARS').hotel, 125000) && cxSolo.dias.length === 1, 'un período con solo ese día muestra el cobro de la extensión aunque no haya reservas ese día');

const rx = calcular(datosX, cotX, rX);
ok(rx.extensiones.ingresosUsd === 0 && rx.extensiones.ingresosPorMoneda.ARS === 125000 && rx.extensiones.nCobros === 1, 'estadísticas: el cobro ARS de la extensión se conserva en ARS porque no hay tasa guardada en el movimiento');
ok(cerca(rx.actual.ingresosUsd, 300) && cerca(rx.ingresosTotalUsd, 300), 'el original se convierte con el dólar del día (300000 / 1000 = 300); el total USD excluye el cobro ARS separado');
ok(rx.extensiones.extensionesConCobroPorMoneda.ARS === 1 && rx.extensiones.promedioPorMoneda.ARS === 125000 && rx.extensiones.cubiertas === 1, 'promedio por extensión: ARS 125000 en su moneda; la de $0 ya cubierta NO entra');
ok(rx.extensiones.facturaAparte.extensiones === 1 && rx.extensiones.facturaAparte.noches === 3 && !rx.extensiones.facturaAparte.filas.some((x) => x.cobertura !== 'factura_aparte'), 'factura aparte: se informa aparte, con sus noches, sin entrar en el promedio');
ok(cerca(rx.actual.tarifaUsd, 300) && rx.actual.sinCobro === 1, 'el ticket promedio de las reservas no se ensucia con las extensiones ni con la obra social');
ok(rx.medios.find((m) => m.texto === 'Transferencia')?.n === 1 && rx.medios.find((m) => m.texto === 'Transferencia').usd === 0 && cerca(rx.medios.find((m) => m.texto === 'Efectivo').usd, 300), 'el resumen USD por medio excluye el cobro ARS sin convertirlo; el original en efectivo suma USD 300');
ok(rx.equipo.find((m) => m.texto === 'Luz')?.n === 1, 'y a quien cobró la extensión (Luz) se le anota ese cobro');
ok(!rx.vacio && calcular({ reservas: [], huespedes: [], cobros: datosX.cobros, extensiones: [] }, cotX, rX).vacio === false, 'un período con solo un cobro de extensión no se muestra como vacío');
const sinCotX = calcular(datosX, [{ fecha: '2026-03-01', venta: 1000 }].filter(() => false), rX);
ok(sinCotX.extensiones.sinCotizacion === 0 && sinCotX.extensiones.ingresosPorMoneda.ARS === 125000 && sinCotX.extensiones.ingresosUsd === 0, 'los cobros ARS quedan en su moneda y no dependen de cotizaciones externas');
const rUsd = calcular({ ...datosX, cobros: [{ ...datosX.cobros[0], moneda: 'USD', monto: '80' }] }, null, rX);
ok(cerca(rUsd.extensiones.ingresosUsd, 80) && rUsd.extensiones.sinCotizacion === 0, 'un cobro de extensión en dólares queda igual, haya o no cotización');
ok(calcular({ reservas: datosX.reservas, huespedes: [] }, cotX, rX).extensiones.nCobros === 0, 'datos de antes (sin cobros ni extensiones) siguen andando');

console.log('\n== 6b. Promedio por extensión: solo cobros reales vigentes, una vez por extensión (fixture mixto, resultado explícito)');
// Cotización del dólar: 1/3 → 1000, 5/3 → 1250, 6/3 → 1200. Período 1/3 al 10/3.
//   Ext. 21 (ARS): DOS cobros reales suman ARS 125.050 y cuentan una vez dentro de su moneda.
//   Ext. 22 (USD): un cobro US$50, más uno anulado de US$999 (excluido).
//   Ext. 23 (cubierta, $0): un «cobro» de $0 mal cargado + sin movimiento propio → NO entra. Ext. 24 (factura aparte): NO entra.
//   Ext. 25 (cobro, pendiente): sin ningún cobro en el período → NO entra. Ext. 26: su único cobro es del 20/3 (fuera del período) → NO entra.
//   Un cobro anulado de la ext. 22 (US$999) → NO entra. El pago original (300.000 ARS = US$300 el 1/3) NO entra en el promedio de extensiones.
// Esperado: ARS 125.050 y USD 50, con promedio separado por moneda y sin conversiones.
// (Con las definiciones viejas daría 200 ÷ 3 = 66,67 sumando la cubierta, o 200 ÷ 3 contando cobros en vez de extensiones.)
const cotM = [{ fecha: '2026-03-01', venta: 1000 }, { fecha: '2026-03-05', venta: 1250 }, { fecha: '2026-03-06', venta: 1200 }];
const cb = (id, ext, monto, moneda, fecha, extra = {}) => ({ id, extension_id: ext, estadia_id: 901, numero: 41, habitacion: '5', titular: 'Pérez', monto, moneda, medio_pago: moneda === 'USD' ? 'Efectivo' : 'Transferencia', cobrado_en: `${fecha}T15:00:00Z`, fecha, cargado_por: 'Luz', ...extra });
const ex = (id, cobertura, fecha, extra = {}) => ({ id, estadia_id: 901, numero: 41, habitacion: '5', noches: 1, monto: '0', moneda: 'ARS', cobertura, fecha, cobrado: '0', canal: 'Directo', ...extra });
const datosM = {
  reservas: [{ ...base, id: 901, numero: 41, habitacion: '5', titular: 'Pérez', monto: '300000', pago_hotel: '300000', fecha_cobro: '2026-03-01', medio_pago: 'Efectivo', cargado_por: 'Ana', noches: 3, canal: 'Directo', canal_cobra: true }],
  huespedes: [],
  cobros: [
    cb(1, 21, '125000', 'ARS', '2026-03-05'), cb(2, 21, '50', 'ARS', '2026-03-06'),
    cb(3, 22, '50', 'USD', '2026-03-06'), cb(4, 22, '999', 'USD', '2026-03-06', { anulado_en: '2026-03-07T10:00:00Z' }),
    cb(5, 23, '0', 'ARS', '2026-03-06'),
    cb(6, 26, '500', 'USD', '2026-03-20')
  ],
  extensiones: [
    ex(21, 'cobro', '2026-03-04', { noches: 2, monto: '125050', cobrado: '125050' }), ex(22, 'cobro', '2026-03-06', { noches: 1, monto: '50', moneda: 'USD', cobrado: '50' }),
    ex(23, 'cubierta', '2026-03-06'), ex(24, 'factura_aparte', '2026-03-06', { noches: 3, canal: 'Obra social' }),
    ex(25, 'cobro', '2026-03-07', { monto: '40000', cobrado: '0' }), ex(26, 'cobro', '2026-03-19', { monto: '500', moneda: 'USD', cobrado: '500' })
  ]
};
const rM = { desde: '2026-03-01', hasta: '2026-03-10' };
const mx = calcular(datosM, cotM, rM);
ok(mx.extensiones.nCobros === 3 && mx.extensiones.ingresosPorMoneda.ARS === 125050 && mx.extensiones.ingresosUsd === 50, 'solo cuentan 3 cobros reales vigentes y se separan los subtotales: ARS 125050 y USD 50');
ok(mx.extensiones.extensionesConCobroPorMoneda.ARS === 1 && mx.extensiones.promedioPorMoneda.ARS === 125050 && mx.extensiones.cuentan === 1 && mx.extensiones.promedioUsd === 50, 'promedio separado: ARS 125050 y USD 50; dos cobros de la extensión ARS cuentan una vez');
ok(mx.extensiones.cubiertas === 1 && mx.extensiones.facturaAparte.extensiones === 1 && mx.extensiones.pendientes === 1, 'la cubierta, la factura aparte y la pendiente se informan aparte, sin entrar en el promedio');
ok(cerca(mx.actual.ingresosUsd, 300) && cerca(mx.ingresosTotalUsd, 350), 'ingresos USD: reserva 300 + extensión USD 50; extensión ARS queda aparte');
// Quitar la cubierta, la factura aparte y la pendiente no cambia nada; quitar un cobro real sí.
const sinSueltas = calcular({ ...datosM, extensiones: datosM.extensiones.filter((x) => ![23, 24, 25].includes(x.id)) }, cotM, rM);
ok(cerca(sinSueltas.extensiones.promedioUsd, 50) && sinSueltas.extensiones.cuentan === 1, 'sacar la cubierta, la factura aparte y la pendiente deja el promedio USD igual (US$50)');
const sin21b = calcular({ ...datosM, cobros: datosM.cobros.filter((x) => x.id !== 2) }, cotM, rM);
ok(sin21b.extensiones.cuentan === 1 && cerca(sin21b.extensiones.promedioUsd, 50) && sin21b.extensiones.promedioPorMoneda.ARS === 125000, 'quitar un cobro ARS solo cambia el promedio ARS; el USD permanece igual');
// Solo extensiones sin cobro en el período (una cubierta y una factura aparte el 8/3): no hay promedio.
const soloSin = calcular({ ...datosM, cobros: [], extensiones: [ex(31, 'cubierta', '2026-03-08'), ex(32, 'factura_aparte', '2026-03-08', { noches: 2, canal: 'Obra social' })] }, cotM, { desde: '2026-03-08', hasta: '2026-03-08' });
ok(soloSin.extensiones.cuentan === 0 && soloSin.extensiones.promedioUsd === null && soloSin.extensiones.ingresosUsd === 0 && soloSin.extensiones.cubiertas === 1 && soloSin.extensiones.facturaAparte.extensiones === 1, 'un período con solo extensiones cubiertas y factura aparte: sin promedio (no se muestra 0 ni NaN) y se siguen informando');
// Período vacío (sin cobros ni extensiones).
const vacioM = calcular(datosM, cotM, { desde: '2026-04-01', hasta: '2026-04-10' });
ok(vacioM.extensiones.cuentan === 0 && vacioM.extensiones.promedioUsd === null && vacioM.extensiones.nCobros === 0 && vacioM.extensiones.ingresosUsd === 0 && vacioM.extensiones.extensiones === 0, 'período vacío: sin cobros ni extensiones, el promedio es null (no se divide por cero)');
ok(Number.isFinite(vacioM.ingresosTotalUsd) && !Object.values(vacioM.extensiones).some((v) => typeof v === 'number' && Number.isNaN(v)), 'y ningún número del período vacío es NaN');
// Un cobro en pesos sin cotización de su día no entra al numerador NI al denominador (se cuenta aparte).
const sinCotM = calcular({ ...datosM, cobros: [cb(1, 21, '125000', 'ARS', '2026-03-05'), cb(3, 22, '50', 'USD', '2026-03-06')] }, [], rM);
ok(sinCotM.extensiones.sinCotizacion === 0 && sinCotM.extensiones.promedioUsd === 50 && sinCotM.extensiones.promedioPorMoneda.ARS === 125000, 'ARS se conserva aunque falte cotización; el promedio USD solo usa cobros USD');
const cajaM = caja(datosM, rM);
ok(cajaM.cobrosExtension === 3 && cajaM.dias.every((d) => d.cobros.every((x) => Number(x.monto) > 0)), 'la caja tampoco lista el cobro de $0 ni el anulado: 3 movimientos reales');

await back.cerrar();
console.log(fallas ? `\n${fallas} fallas` : '\nTodo bien');
process.exit(fallas ? 1 : 0);
