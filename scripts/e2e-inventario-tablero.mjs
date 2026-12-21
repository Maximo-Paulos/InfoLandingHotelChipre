// E2E móvil del tablero de habitaciones. Usa fixtures efímeros y una base PGlite local.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION, iniciarBackend } from './backend-local.mjs';

process.env.INVENTARIO_PREVIEW = '1';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const raiz = fileURLToPath(new URL('..', import.meta.url));
const frontendAnterior = process.env.INVENTARIO_FRONTEND_ANTERIOR;
let checks = 0;
let fallas = 0;
const comprobar = (valor, texto) => {
  checks += 1;
  console.log((valor ? 'OK    ' : 'FALLA ') + texto);
  if (!valor) fallas += 1;
};
const espera = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function sql1(back, sql, params = []) { return (await back.sql(sql, params))[0]; }
async function crearEstadia(back, habitacion, grupo, canal, categoria, dia) {
  const id = (await sql1(back, `insert into private.estadias
      (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,
       noches,canal_id,categoria_id,noche_operativa,llegada_real)
    values ($1,125000,'ARS',2,$2::date-1,'Fixture',81000,1,3,$3,$4,$2::date-1,
      ($2::date-1+time '15:00') at time zone 'America/Argentina/Buenos_Aires') returning id`,
  [habitacion, dia, canal, categoria])).id;
  await back.sql(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
    values ($1,'{"nombre":"Fixture","apellido":"Sintético"}'::jsonb,
      '{"aceptado":true}'::jsonb,$2,$3)`, [grupo, habitacion, id]);
  return id;
}
async function entrarInventario(page, base) {
  await page.goto(base + '#/admin');
  await page.locator('input[name=clave]').fill(CLAVE_ADMIN);
  await page.getByRole('button', { name: 'Entrar', exact: true }).tap();
  await page.getByRole('heading', { name: 'Inicio', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Más' }).tap();
  const menu = page.getByRole('dialog', { name: 'Más' });
  await menu.getByRole('link', { name: /Inventario/ }).tap();
  await page.getByRole('heading', { name: 'Habitaciones', exact: true }).waitFor();
}
const back = await iniciarBackend({ puerto: 0, estadias: true });
await back.exec(fs.readFileSync(path.join(raiz, 'supabase/migrations/20261223030000_inventario_tablero_historial_checkins.sql'), 'utf8'));
await back.exec(fs.readFileSync(path.join(raiz, 'supabase/migrations/20261223050000_reservas_correccion_historica.sql'), 'utf8'));
await back.exec(fs.readFileSync(path.join(raiz, 'supabase/migrations/20261223060000_inventario_corregir_vinculo_activo.sql'), 'utf8'));
await back.exec(fs.readFileSync(path.join(raiz, 'supabase/migrations/20261224010000_inventario_ocupaciones_fechadas.sql'), 'utf8'));
let web;
let browser;
let trabajo;
try {
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const hoy = (await sql1(back, "select to_char((now() at time zone 'America/Argentina/Buenos_Aires')::date,'YYYY-MM-DD') d")).d;
  const canal = (await sql1(back, "select id from private.catalogo where tipo='canal' and nombre='Directo' limit 1")).id;
  const categoria = (await sql1(back, "select id from private.catalogo where tipo='categoria' and nombre='Doble' limit 1")).id;
  await back.exec(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,creado_por,actualizado_por)
      values ('1','por_verificar','Fixture','Fixture'),('2','por_verificar','Fixture','Fixture'),
        ('3','por_verificar','Fixture','Fixture'),('4','por_verificar','Fixture','Fixture'),
        ('5','por_verificar','Fixture','Fixture'),('6','por_verificar','Fixture','Fixture'),('9','por_verificar','Fixture','Fixture'),
        ('104','por_verificar','Fixture','Fixture'),('600','por_verificar','Fixture','Fixture');
    insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por,creado_por,actualizado_por)
      values ('11','fuera_servicio',now(),'Fixture','Fixture','Fixture');
    update private.inventario_config set habilitado=false,padron_confirmado=false,
      reservas_revisadas=false,vinculacion_inicial_cerrada=false where id=1;`);
  const stay1 = await crearEstadia(back, '1', 95101, canal, categoria, hoy);
  const stay2 = await crearEstadia(back, '2', 95102, canal, categoria, hoy);
  const stay3 = await crearEstadia(back, '3', 95103, canal, categoria, hoy);
  const stay9 = await crearEstadia(back, '9', 95109, canal, categoria, hoy);
  const checkin9 = (await sql1(back, 'select id from private.checkins where estadia_id=$1', [stay9])).id;
  const room6=(await sql1(back,"select id from private.habitaciones_fisicas where habitacion='6'")).id;
  await back.sql(`insert into private.habitaciones_mantenimiento(habitacion_id,inicia,termina,gravedad,bloquea_oferta,detalle,creado_por)
    values ($1,now()-interval '2 days',now()-interval '1 day','grave',true,'Pendiente sintético','Fixture')`,[room6]);
  const blockedSearch=await back.llamar('admin_inventario_tablero_historial_buscar',
    {p_clave:CLAVE_ADMIN,p_habitacion_id:room6,p_buscar:String(checkin9),p_offset:0,p_limit:25});
  comprobar(blockedSearch.rows?.some(x=>Number(x.checkin_id)===Number(checkin9) && x.motivo_no_vinculable==='mantenimiento'),
    'mantenimiento bloqueante sin resolver no vence automáticamente');

  const cross = await crearEstadia(back, '104', 95111, canal, categoria, hoy);
  const crossCheckin = (await sql1(back, 'select id from private.checkins where estadia_id=$1', [cross])).id;
  const crossBefore = await sql1(back, 'select monto,pago_hotel,fecha_cobro,noches from private.estadias where id=$1', [cross]);
  const hist = await crearEstadia(back, '104', 95110, canal, categoria, hoy);
  await back.sql("update private.estadias set salio_en=now() where id=$1", [hist]);
  const histCheckin = (await sql1(back, 'select id from private.checkins where estadia_id=$1', [hist])).id;
  for (let i=0; i<27; i++) await back.sql(
    "insert into private.checkins(grupo,datos,consentimiento,habitacion) values ($1,'{}'::jsonb,'{}'::jsonb,'777')", [96000+i]);
  const staleCheckin=(await sql1(back,`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id,quitado_en)
    values (97998,'{}'::jsonb,'{}'::jsonb,'1',$1,now()) returning id`,[stay1])).id;
  const room4=(await sql1(back,"select id,actualizado,estado_operativo from private.habitaciones_fisicas where habitacion='4'"));
  const staleBatch=await back.llamar('admin_inventario_tablero_config_guardar_checkins',{
    p_clave:CLAVE_ADMIN,p_cambios:[{habitacion_id:room4.id,actualizado:room4.actualizado,estado:'ocupada',
      estadia_id:stay1,checkin_id:staleCheckin,solicitud:'3ee03d52-0d8f-4fca-9a34-000000000004',motivo:'Check-in sintético retirado'}]});
  const staleSingle=await back.llamar('admin_inventario_vincular_checkin_inicial',{
    p_clave:CLAVE_ADMIN,p_solicitud:'3ee03d52-0d8f-4fca-9a34-000000000005',p_estadia_id:stay1,
    p_checkin_id:staleCheckin,p_habitacion_destino:'4',p_motivo:'Check-in sintético retirado'});
  comprobar(!staleBatch.ok && !staleSingle.ok
    && (await sql1(back,"select estado_operativo from private.habitaciones_fisicas where id=$1",[room4.id])).estado_operativo==='por_verificar'
    && !(await sql1(back,"select vinculacion_inicial_cerrada from private.inventario_config where id=1")).vinculacion_inicial_cerrada,
    'un check-in retirado no se sustituye silenciosamente por otro de la misma reserva');
  const noRoom = (await sql1(back, "insert into private.checkins(grupo,datos,consentimiento,habitacion) values (97999,'{}'::jsonb,'{}'::jsonb,null) returning id")).id;
  const room4id = (await sql1(back, "select id from private.habitaciones_fisicas where habitacion='4'")).id;
  const buscarHistorial = (offset, buscar = '', clave = CLAVE_ADMIN) => back.llamar('admin_inventario_tablero_historial_buscar',
    { p_clave: clave, p_habitacion_id: room4id, p_buscar: buscar, p_offset: offset, p_limit: 25 });
  const firstPage = await buscarHistorial(0);
  const secondPage = await buscarHistorial(25);
  const allCheckins = [...firstPage.rows, ...secondPage.rows];
  const historyRow = allCheckins.find((x) => Number(x.checkin_id) === Number(histCheckin));
  comprobar(firstPage.ok && firstPage.has_more && secondPage.ok && allCheckins.length === firstPage.total
    && !allCheckins.some((x) => Number(x.checkin_id) === Number(noRoom)),
    'historial recorre todas las páginas y excluye check-ins sin habitación');
  comprobar(historyRow?.habitacion_origen === '104' && historyRow.salio_en
    && !historyRow.puede_vincular && historyRow.motivo_no_vinculable === 'salida_real',
    'salida histórica de otro cuarto es visible y no permite ocupar');
  const searchByCheckin = await buscarHistorial(0, String(histCheckin));
  comprobar(searchByCheckin.rows.some((x) => Number(x.checkin_id) === Number(histCheckin)),
    'búsqueda por número recupera el check-in exacto');
  const forbiddenHistory = await buscarHistorial(0, '', CLAVE_RECEPCION);
  comprobar(!forbiddenHistory.ok, 'recepción no consulta el historial privado del dueño');
  await back.sql(`insert into private.estadia_extensiones
      (estadia_id,noches,monto,moneda,cobertura,cargado_por,nota,tipo)
    values ($1,4,15000,'ARS','cobro','Fixture','Extensión preservada','noche')`, [stay9]);
  const antes9 = await sql1(back, `select e.habitacion,e.monto::numeric monto,e.pago_hotel::numeric pago,e.moneda,
      e.fecha_cobro,e.noche_operativa,e.noches,e.llegada_real,
      (select count(*)::int from private.checkins c where c.estadia_id=e.id and c.quitado_en is null) checkins,
      (select count(*)::int from private.estadia_extensiones x where x.estadia_id=e.id) extensiones
    from private.estadias e where e.id=$1`, [stay9]);

  trabajo = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-inventario-tablero-'));
  const dist = path.join(trabajo, 'dist');
  execFileSync('npx', ['vite', 'build', '--outDir', dist, '--emptyOutDir'], {
    cwd: frontendAnterior || raiz, stdio: 'ignore',
    env: { ...process.env, VITE_SUPABASE_URL: back.url, VITE_SUPABASE_KEY: 'local-key' }
  });
  const tipoMime = {
    '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
    '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png',
    '.webmanifest': 'application/manifest+json'
  };
  web = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1/');
    let archivo = path.resolve(dist, '.' + decodeURIComponent(url.pathname));
    if (!archivo.startsWith(dist + path.sep) || !fs.existsSync(archivo) || fs.statSync(archivo).isDirectory()) {
      archivo = path.join(dist, 'index.html');
    }
    res.writeHead(200, { 'content-type': tipoMime[path.extname(archivo)] || 'application/octet-stream' });
    fs.createReadStream(archivo).pipe(res);
  });
  await new Promise((resolve) => web.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + web.address().port + '/';
  const launchOptions = { args: ['--no-sandbox'] };
  if (process.env.CHROMIUM) launchOptions.executablePath = process.env.CHROMIUM;
  browser = await chromium.launch(launchOptions);
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'es-AR'
  });
  await context.route(/fonts[.]g(oogleapis|static)[.]com|translate[.]google/, (route) => route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(15000);

  await entrarInventario(page, base);

  if (!frontendAnterior) {
    const programada = await sql1(back,`select (d+3)::text desde,(d+4)::text hasta
      from (select (now() at time zone 'America/Argentina/Buenos_Aires')::date d) q`);
    const inicial600=page.locator('.inv-tablero-room[aria-label="Habitación 600"]');
    await inicial600.getByRole('button',{name:'Ocupada por fechas (sin check-in)'}).tap();
    const inicialDialog=page.getByRole('dialog',{name:/Hab[.] 600/});
    await inicialDialog.getByLabel('Desde',{exact:true}).fill(programada.desde);
    await inicialDialog.getByLabel('Hasta (fecha de salida)',{exact:true}).fill(programada.hasta);
    await inicialDialog.getByLabel('Motivo',{exact:true}).fill('Ocupación futura de planilla');
    await inicialDialog.getByRole('button',{name:'Guardar',exact:true}).tap();
    await inicial600.getByText('Ocupación programada · sin check-in',{exact:true}).waitFor();
    comprobar(await page.getByRole('button',{name:'Guardar estado de habitaciones',exact:true}).isVisible()
      && await inicial600.getByLabel('Estado Hab. 600',{exact:true}).inputValue()==='',
      'el Dueño puede programar durante la carga inicial y la habitación sigue Por verificar hoy');
  }
  const estado4 = page.getByLabel('Estado Hab. 4', { exact: true });
  comprobar(await estado4.locator('option[value="ocupada"]').isEnabled(),
    'Ocupada está disponible durante la configuración');
  await estado4.selectOption('ocupada');
  const seccion4 = page.getByRole('region', { name: 'Vincular check-in existente a Hab. 4' });
  await seccion4.getByRole('button', { name: /Check-in #/ }).first().waitFor();
  comprobar(await seccion4.getByRole('button', { name: new RegExp('Check-in #' + histCheckin + ' ') }).isDisabled(),
    'el historial incluye una salida real y no permite marcarla ocupada');
  const firstId = firstPage.rows[0].checkin_id;
  const secondId = secondPage.rows[0].checkin_id;
  const pageTwoResponse = page.waitForResponse((response) => {
    if (!response.url().includes('/rpc/admin_inventario_tablero_historial_buscar')) return false;
    return response.request().postDataJSON()?.p_offset === 25;
  });
  await seccion4.getByRole('button', { name: 'Siguiente', exact: true }).click();
  const pageTwo = await pageTwoResponse;
  const pageTwoBody = await pageTwo.json();
  const secondRow = seccion4.getByRole('button', { name: new RegExp('Check-in #' + secondId + ' ') });
  await secondRow.waitFor();
  comprobar(pageTwo.ok() && pageTwoBody.offset === 25
    && pageTwoBody.rows.some((row) => Number(row.checkin_id) === Number(secondId))
    && await secondRow.isVisible()
    && await seccion4.getByRole('button', { name: new RegExp('Check-in #' + firstId + ' ') }).count() === 0
    && await seccion4.getByText(new RegExp('26–' + Math.min(50, firstPage.total))).isVisible(),
    'la página siguiente carga sus propios check-ins y retira los de la anterior');

  let liberarAnterior;
  let avisarAnteriorListo;
  const anteriorListo = new Promise((resolve) => { avisarAnteriorListo = resolve; });
  const esperaAnterior = new Promise((resolve) => { liberarAnterior = resolve; });
  const demorarBusqueda = async (route) => {
    const body = route.request().postDataJSON();
    if (body?.p_buscar !== '777') { await route.continue(); return; }
    const respuesta = await route.fetch();
    avisarAnteriorListo();
    await esperaAnterior;
    await route.fulfill({ response: respuesta });
  };
  await page.route('**/rpc/admin_inventario_tablero_historial_buscar', demorarBusqueda);
  const campoBusqueda = seccion4.getByLabel('Buscar check-in para Hab. 4');
  await campoBusqueda.fill('777');
  await anteriorListo;
  await campoBusqueda.fill('104');
  const resultadoNuevo = seccion4.getByRole('button', { name: new RegExp('Check-in #' + histCheckin + ' ') });
  await resultadoNuevo.waitFor();
  const respuestaAnterior = page.waitForResponse((response) =>
    response.url().includes('/rpc/admin_inventario_tablero_historial_buscar')
      && response.request().postDataJSON()?.p_buscar === '777');
  liberarAnterior();
  await respuestaAnterior;
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  comprobar(await resultadoNuevo.isVisible()
    && await seccion4.getByRole('button', { name: /Hab[.] 777/ }).count() === 0,
    'una búsqueda anterior que responde tarde no reemplaza los resultados nuevos');
  await page.unroute('**/rpc/admin_inventario_tablero_historial_buscar', demorarBusqueda);
  await page.reload();
  await page.getByRole('heading', { name: 'Habitaciones', exact: true }).waitFor();
  const estado11 = page.getByLabel('Estado Hab. 11', { exact: true });
  comprobar(await estado11.locator('option[value="ocupada"]').isEnabled(),
    'Hab. 11 previamente bloqueada permite elegir Ocupada durante la configuración');
  await estado11.selectOption('ocupada');
  await estado11.selectOption('fuera_servicio');
  await page.getByLabel('Motivo para Hab. 11', { exact: true }).fill('Bloqueo confirmado');
  await page.getByLabel('Estado Hab. 5', { exact: true }).selectOption('ocupada');
  const seccion5 = page.getByRole('region', { name: 'Vincular check-in existente a Hab. 5' });
  await seccion5.getByLabel('Buscar check-in para Hab. 5').fill(String(crossCheckin));
  await seccion5.getByRole('button', { name: new RegExp('Check-in #' + crossCheckin + ' ') }).click();
  await page.getByLabel('Motivo para Hab. 5', { exact: true }).fill('Vínculo cruzado verificado');
  await page.getByLabel('Estado Hab. 9', { exact: true }).selectOption('ocupada');
  await page.getByRole('region', { name: 'Vincular check-in existente a Hab. 9' })
    .getByRole('button', { name: new RegExp('Check-in #' + checkin9 + ' ') }).click();
  const confirmacion = await page.getByRole('region', { name: 'Vincular check-in existente a Hab. 9' }).innerText();
  comprobar(confirmacion.includes('Hab. 9') && confirmacion.includes('reserva #') && !confirmacion.includes('Fixture'),
    'Ocupada muestra el check-in por reserva y habitación de origen, sin datos del huésped');
  await page.getByLabel('Estado Hab. 1', { exact: true }).selectOption('lista');
  await page.getByLabel('Motivo para Hab. 1', { exact: true }).fill('Libre verificada');
  await page.getByLabel('Estado Hab. 2', { exact: true }).selectOption('falta_limpiar');
  await page.getByLabel('Motivo para Hab. 2', { exact: true }).fill('Limpieza pendiente');
  await page.getByLabel('Estado Hab. 3', { exact: true }).selectOption('fuera_servicio');
  await page.getByLabel('Motivo para Hab. 3', { exact: true }).fill('Bloqueo verificado');
  await page.getByLabel('Motivo para Hab. 9', { exact: true }).fill('Vínculo verificado');
  const anchura = await page.evaluate(() => ({ ancho: innerWidth, documento: document.documentElement.scrollWidth }));
  comprobar(anchura.documento <= anchura.ancho + 1, 'el tablero móvil no produce desborde horizontal');
  await page.getByRole('button', { name: 'Guardar estado de habitaciones', exact: true }).tap();
  await page.getByText('Estado de habitaciones guardado. Las que no configuraste siguen Por verificar.', { exact: true }).waitFor();

  const estados = Object.fromEntries((await back.sql(
    "select habitacion,estado_operativo from private.habitaciones_fisicas order by habitacion_key"
  )).map((row) => [row.habitacion, row.estado_operativo]));
  const cfg = await sql1(back, 'select habilitado,vinculacion_inicial_cerrada from private.inventario_config where id=1');
  const despues9 = await sql1(back, `select e.habitacion,e.monto::numeric monto,e.pago_hotel::numeric pago,e.moneda,
      e.fecha_cobro,e.noche_operativa,e.noches,e.llegada_real,
      (select count(*)::int from private.checkins c where c.estadia_id=e.id and c.quitado_en is null) checkins,
      (select count(*)::int from private.estadia_extensiones x where x.estadia_id=e.id) extensiones,
      (select count(*)::int from private.inventario_vinculaciones_iniciales v where v.estadia_id=e.id) vinculos
    from private.estadias e where e.id=$1`, [stay9]);
  const crossAfter=await sql1(back,'select habitacion,monto,pago_hotel,fecha_cobro,noches from private.estadias where id=$1',[cross]);
  comprobar(crossAfter.habitacion==='5' && ['monto','pago_hotel','fecha_cobro','noches'].every(k=>String(crossBefore[k])===String(crossAfter[k])),
    'Hab. 5 vincula explícitamente check-in abierto de 104 y conserva fechas y pagos');
  comprobar(estados['1'] === 'lista' && estados['2'] === 'falta_limpiar'
    && estados['3'] === 'fuera_servicio' && estados['4'] === 'por_verificar'
    && estados['9'] === 'por_verificar' && cfg.vinculacion_inicial_cerrada && !cfg.habilitado,
    'los estados manuales ignoran check-ins legados no vinculados y la configuración queda cerrada sin activar el piloto');
  comprobar(['habitacion','monto','pago','moneda','fecha_cobro','noche_operativa','noches','llegada_real','checkins','extensiones']
    .every((key) => String(antes9[key]) === String(despues9[key])) && despues9.vinculos === 1,
    'el vínculo conserva reserva, fechas, check-in, extensión y cobros');
  comprobar(despues9.llegada_real && antes9.llegada_real && antes9.noches === despues9.noches
    && despues9.vinculos === 1 && despues9.checkins === 1,
    'las fechas previstas no registran salida ni crean filas de reserva');
  await context.close();

  const context2 = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'es-AR'
  });
  await context2.route(/fonts\\.g(oogleapis|static)\\.com|translate\\.google/, (route) => route.abort());
  const page2 = await context2.newPage();
  page2.setDefaultTimeout(15000);
  await entrarInventario(page2, base);
  if (!frontendAnterior) await page2.getByText('Ocupación programada · sin check-in',{exact:true}).waitFor();
  comprobar(await page2.getByLabel('Estado Hab. 1', { exact: true }).inputValue() === 'lista'
    && await page2.getByLabel('Estado Hab. 2', { exact: true }).inputValue() === 'falta_limpiar'
    && await page2.getByLabel('Estado Hab. 3', { exact: true }).inputValue() === 'fuera_servicio'
    && await page2.getByLabel('Estado Hab. 9', { exact: true }).inputValue() === 'ocupada',
    'un inicio de sesión móvil nuevo conserva estados y deriva Ocupada del vínculo activo');
  comprobar((await page2.getByLabel('Estado Hab. 4', { exact: true }).locator('option').first().innerText()) === 'Por verificar'
    && !(await page2.getByRole('button', { name: 'Guardar estado de habitaciones', exact: true }).count()),
    'Por verificar queda visible y el asistente no se abre otra vez');
  const tarjeta9 = page2.locator('.inv-tablero-room[aria-label="Habitación 9"] .inv-tablero-reserva');
  const textoTarjeta9 = await tarjeta9.innerText();
  comprobar(textoTarjeta9.includes('Reserva #' + stay9) && textoTarjeta9.includes('Ingreso')
    && textoTarjeta9.includes('salida prevista'),
    'el inventario diario presenta la tarjeta de la reserva vinculada con sus fechas');

  const linked5=page2.locator('.inv-tablero-room[aria-label="Habitación 5"]');
  let dialogs=0;
  const responderVinculo = async (dialog) => {
    dialogs++;
    if (dialogs===1) await dialog.accept('104');
    else if (dialogs===2) await dialog.accept('Corrección verificada en persona');
    else await dialog.accept();
  };
  page2.on('dialog', responderVinculo);
  await linked5.getByRole('button', { name: 'Revisar y corregir vínculo' }).tap();
  await page2.getByText('Vínculo corregido a Hab. 104. No se registró una salida.', { exact: true }).waitFor();
  page2.off('dialog', responderVinculo);
  const correctedCross=await sql1(back,'select habitacion,salio_en,monto,pago_hotel,noches from private.estadias where id=$1',[cross]);
  const cleanedCross=await sql1(back,'select count(*)::int n from private.habitaciones_limpiezas where estadia_id=$1',[cross]);
  comprobar(dialogs===3 && correctedCross.habitacion==='104' && correctedCross.salio_en===null && cleanedCross.n===0
    && ['monto','pago_hotel','noches'].every(k=>String(crossBefore[k])===String(correctedCross[k])),
    'móvil revisa y corrige vínculo activo explícitamente sin inventar checkout ni cambiar pagos');

  await page2.getByRole('button', { name: 'Agregar habitación', exact: true }).tap();
  await page2.getByLabel('Número o código de habitación', { exact: true }).fill('999');
  await page2.getByRole('button', { name: 'Agregar Por verificar', exact: true }).tap();
  await page2.getByText('Hab. 999: agregada Por verificar. Configurá solo esta tarjeta cuando corresponda.', { exact: true }).waitFor();
  const stay999 = await crearEstadia(back, 'LEGACY-X', 95999, canal, categoria, hoy);
  await page2.getByRole('button', { name: 'Actualizar', exact: true }).click();
  await page2.getByLabel('Estado Hab. 999', { exact: true }).selectOption('ocupada');
  const checkin999 = (await sql1(back, 'select id from private.checkins where estadia_id=$1', [stay999])).id;
  const region999 = page2.getByRole('region', { name: 'Vincular check-in existente a Hab. 999' });
  await region999.getByLabel('Buscar check-in para Hab. 999').fill(String(checkin999));
  await region999.getByRole('button', { name: new RegExp('Check-in #' + checkin999 + ' ') }).click();
  await page2.getByLabel('Motivo para Hab. 999', { exact: true }).fill('Vínculo de cuarto nuevo');
  await page2.getByRole('button', { name: 'Guardar Ocupada', exact: true }).click();
  await page2.getByText('Hab. 999: check-in existente vinculado, sin crear otra reserva.', { exact: true }).waitFor();
  const links999 = await sql1(back, 'select count(*)::int n from private.inventario_vinculaciones_iniciales where estadia_id=$1', [stay999]);
  comprobar(links999.n === 1, 'una habitación nueva se configura por separado y vincula su check-in con el asistente cerrado');

  const checkout = await back.llamar('recepcion_salida_marcar', {
    p_clave: CLAVE_RECEPCION, p_id: stay9, p_salio: true
  });
  comprobar(checkout.ok, 'una salida registrada por Recepción se refleja con el piloto apagado');
  await page2.getByRole('button', { name: 'Actualizar', exact: true }).click();
  comprobar(await page2.getByLabel('Estado Hab. 9', { exact: true }).inputValue() === 'falta_limpiar',
    'el checkout real pasa a En limpieza aunque la salida prevista no habría cambiado el estado');
  await page2.getByLabel('Estado Hab. 9', { exact: true }).selectOption('fuera_servicio');
  await page2.getByLabel('Motivo para Hab. 9', { exact: true }).fill('Bloqueo con limpieza pendiente');
  await page2.getByRole('button', { name: 'Guardar Bloqueada', exact: true }).click();
  await page2.getByText('Hab. 9: estado guardado como Bloqueada.', { exact: true }).waitFor();
  await page2.getByRole('button', { name: 'Actualizar', exact: true }).click();
  comprobar(await page2.getByLabel('Estado Hab. 9', { exact: true }).inputValue() === 'fuera_servicio',
    'un checkout pendiente no tapa un bloqueo confirmado por el dueño');
  await page2.getByLabel('Estado Hab. 9', { exact: true }).selectOption('lista');
  await page2.getByLabel('Motivo para Hab. 9', { exact: true }).fill('Limpieza sintética confirmada');
  await page2.getByRole('button', { name: 'Guardar Libre', exact: true }).click();
  await page2.getByText('Hab. 9: limpieza confirmada para la salida real registrada.', { exact: true }).waitFor();
  const limpieza = await sql1(back, 'select count(*)::int n from private.habitaciones_limpiezas where estadia_id=$1', [stay9]);
  const libreTrasLimpieza = await page2.getByLabel('Estado Hab. 9', { exact: true }).inputValue();
  const estadoPersistidoTrasLimpieza = await sql1(back, "select estado_operativo from private.habitaciones_fisicas where habitacion='9'");
  comprobar(limpieza.n === 1 && libreTrasLimpieza === 'lista' && estadoPersistidoTrasLimpieza.estado_operativo === 'lista'
    && (await sql1(back, 'select habilitado from private.inventario_config where id=1')).habilitado === false,
    'confirmar la limpieza deja Libre y mantiene apagado el piloto');
  await page2.getByLabel('Estado Hab. 9', { exact: true }).selectOption('fuera_servicio');
  await page2.getByLabel('Motivo para Hab. 9', { exact: true }).fill('Bloqueo posterior a limpieza');
  await page2.getByRole('button', { name: 'Guardar Bloqueada', exact: true }).click();
  await page2.getByText('Hab. 9: estado guardado como Bloqueada.', { exact: true }).waitFor();
  await page2.getByRole('button', { name: 'Actualizar', exact: true }).click();
  comprobar(await page2.getByLabel('Estado Hab. 9', { exact: true }).inputValue() === 'fuera_servicio',
    'una limpieza histórica no vuelve a mostrar como Libre una habitación bloqueada');

  if (!frontendAnterior) {
    await back.exec("insert into private.habitaciones_fisicas(habitacion) values ('601'),('602'),('603'),('604'),('605')");
    const fechas = await sql1(back, `select d::text hoy,(d+1)::text manana,(d+2)::text pasado,(d+3)::text siguiente,(d+4)::text posterior
      from (select (now() at time zone 'America/Argentina/Buenos_Aires')::date d) q`);
    const ids = {};
    for (const hab of ['601', '602', '603', '604', '605']) ids[hab] = (await sql1(back,
      'select id from private.habitaciones_fisicas where habitacion=$1',[hab])).id;
    const ocupacion = (params = {}) => back.llamar('admin_inventario_ocupacion_guardar', {
      p_clave:CLAVE_ADMIN,p_habitacion_id:ids['601'],p_accion:'crear',p_id:null,p_version:null,
      p_desde:fechas.hoy,p_hasta:fechas.manana,p_checkin_id:null,p_motivo:'Ocupación de planilla',...params
    });
    await page2.getByRole('button', { name:'Actualizar', exact:true }).click();
    const card601 = page2.locator('.inv-tablero-room[aria-label="Habitación 601"]');
    await card601.getByRole('button',{name:'Ocupada por fechas (sin check-in)'}).tap();
    const fechasDialog = page2.getByRole('dialog',{name:/Hab[.] 601/});
    comprobar(await fechasDialog.getByLabel('Desde',{exact:true}).inputValue()===fechas.hoy,
      'el formulario móvil empieza hoy en Buenos Aires');
    await fechasDialog.getByLabel('Hasta (fecha de salida)',{exact:true}).fill(fechas.manana);
    await fechasDialog.getByLabel('Motivo',{exact:true}).fill('Ocupación de planilla');
    await fechasDialog.getByRole('button',{name:'Guardar',exact:true}).tap();
    await card601.getByText('Ocupada · sin check-in',{exact:true}).waitFor();
    const fila601=await sql1(back,'select id,version from private.inventario_ocupaciones_fechadas where habitacion_id=$1',[ids['601']]);
    const limites=await sql1(back,`select
      private.inventario_ocupacion_fin($1::date) = ($1::date + time '10:00') at time zone 'America/Argentina/Buenos_Aires' salida,
      private.inventario_ocupacion_impedimento($2,$1::date,$1::date+1,true,($1::date+time '00:00') at time zone 'America/Argentina/Buenos_Aires') bloqueo_medianoche,
      private.inventario_ocupacion_impedimento($2,$1::date,$1::date+1,false,($1::date+time '10:00') at time zone 'America/Argentina/Buenos_Aires') noche_siguiente,
      private.inventario_ocupacion_estado($1::date-1,$1::date,($1::date+time '09:59') at time zone 'America/Argentina/Buenos_Aires') antes_salida,
      private.inventario_ocupacion_estado($1::date-1,$1::date,($1::date+time '10:00') at time zone 'America/Argentina/Buenos_Aires') al_vencer`,
      [fechas.manana,ids['601']]);
    comprobar(limites.salida && limites.bloqueo_medianoche==='inventario_ocupacion_limpieza_pendiente' && limites.noche_siguiente===null
      && limites.antes_salida==='ocupada' && limites.al_vencer==='falta_limpiar',
      'la noche se cuenta una vez y el ingreso sigue bloqueado hasta limpieza, incluso al cruzar medianoche');
    const ocupadoFuturo=await ocupacion({p_habitacion_id:ids['602'],p_desde:fechas.pasado,p_hasta:fechas.siguiente});
    const extens=await ocupacion({p_accion:'extender',p_id:fila601.id,p_version:fila601.version,p_hasta:fechas.pasado});
    const rechazo=await ocupacion({p_clave:CLAVE_RECEPCION,p_habitacion_id:ids['603']});
    comprobar(ocupadoFuturo.ok && extens.ok && !rechazo.ok,
      'Dueño registra un período futuro y extiende el mismo registro; Recepción queda rechazada');
    const anotada=await back.llamar('recepcion_anotada_guardar',{
      p_clave:CLAVE_RECEPCION,p_id:null,p_titular:'Fixture',p_ingreso:fechas.pasado,p_habitacion:'601',p_noches:1,
      p_categoria:categoria,p_canal:canal,p_huespedes:1,p_efectivo:5000,p_transferencia:null,p_usd:null,p_sena:0,p_fecha_sena:null,p_nota:null});
    const conflicto=await ocupacion({p_accion:'extender',p_id:fila601.id,p_version:extens.version,p_hasta:fechas.siguiente});
    comprobar(anotada.ok && conflicto.error==='inventario_ocupacion_reserva_conflicto'
      && (await sql1(back,'select hasta::text from private.inventario_ocupaciones_fechadas where id=$1',[fila601.id])).hasta===fechas.pasado,
      'extensión avisa el cruce con reserva futura y no modifica el período');

    const reserva602=await back.llamar('recepcion_anotada_guardar',{
      p_clave:CLAVE_RECEPCION,p_id:null,p_titular:'Fixture',p_ingreso:fechas.siguiente,p_habitacion:'602',p_noches:1,
      p_categoria:categoria,p_canal:canal,p_huespedes:1,p_efectivo:5000,p_transferencia:null,p_usd:null,p_sena:0,p_fecha_sena:null,p_nota:null});
    const solapada=await ocupacion({p_habitacion_id:ids['602'],p_accion:'corregir',p_id:ocupadoFuturo.id,p_version:ocupadoFuturo.version,
      p_desde:fechas.siguiente,p_hasta:fechas.posterior});
    comprobar(reserva602.ok && solapada.error==='inventario_ocupacion_reserva_conflicto',
      'corregir las fechas programadas rechaza el cruce con una reserva existente');
    await page2.reload();
    const card602=page2.locator('.inv-tablero-room[aria-label="Habitación 602"]');
    await card602.getByRole('button',{name:'Corregir fechas',exact:true}).tap();
    const correccionDialog=page2.getByRole('dialog',{name:/Hab[.] 602/});
    await correccionDialog.getByLabel('Desde',{exact:true}).fill(fechas.manana);
    await correccionDialog.getByLabel('Hasta (fecha de salida)',{exact:true}).fill(fechas.pasado);
    await correccionDialog.getByLabel('Motivo',{exact:true}).fill('Corregir fecha de planilla');
    await correccionDialog.getByRole('button',{name:'Guardar',exact:true}).tap();
    await correccionDialog.waitFor({state:'detached'});
    const revisada602=await sql1(back,'select desde::text,hasta::text,version from private.inventario_ocupaciones_fechadas where id=$1',[ocupadoFuturo.id]);
    const obsoleta=await ocupacion({p_habitacion_id:ids['602'],p_accion:'anular',p_id:ocupadoFuturo.id,p_version:ocupadoFuturo.version});
    comprobar(revisada602.desde===fechas.manana && revisada602.hasta===fechas.pasado
      && obsoleta.error==='inventario_config_cambio_concurrente','la corrección móvil conserva el ID y rechaza una versión obsoleta');
    await card602.getByRole('button',{name:'Anular ocupación programada',exact:true}).tap();
    const anulacionDialog=page2.getByRole('dialog',{name:/Hab[.] 602/});
    await anulacionDialog.getByLabel('Motivo',{exact:true}).fill('Retirar rango ingresado por error');
    await anulacionDialog.getByRole('button',{name:'Guardar',exact:true}).tap();
    await anulacionDialog.waitFor({state:'detached'});
    await card602.getByRole('button',{name:'Ocupada por fechas (sin check-in)',exact:true}).waitFor();
    const retirada=await sql1(back,`select anulada_en,limpiada_en,
      private.inventario_ocupacion_impedimento(habitacion_id,desde,hasta,false,now()) impedimento
      from private.inventario_ocupaciones_fechadas where id=$1`,[ocupadoFuturo.id]);
    comprobar(!!retirada.anulada_en && !retirada.limpiada_en && !retirada.impedimento
      && await card602.getByLabel('Estado Hab. 602',{exact:true}).inputValue()==='',
      'anular la fecha futura retira solo ese rango y deja el estado físico Por verificar');
    const salidaRecepcion=await ocupacion({p_accion:'terminar',p_id:fila601.id,p_version:extens.version,p_clave:CLAVE_RECEPCION});
    comprobar(!salidaRecepcion.ok,'Recepción no puede terminar una ocupación temporal');
    await card601.getByRole('button',{name:'Confirmar fin de ocupación temporal',exact:true}).tap();
    const salidaTemporal=page2.getByRole('dialog',{name:/Hab[.] 601/});
    await salidaTemporal.getByLabel('Motivo',{exact:true}).fill('Habitación desocupada antes de la fecha');
    await salidaTemporal.getByRole('button',{name:'Guardar',exact:true}).tap();
    await salidaTemporal.waitFor({state:'detached'});
    await card601.getByText('En limpieza · sin check-in',{exact:true}).waitFor();
    const finAnticipado=await sql1(back,`select terminada_en,limpiada_en,
       private.inventario_ocupacion_impedimento(habitacion_id,desde,hasta,true,now()) ingreso,
       private.inventario_ocupacion_impedimento(habitacion_id,desde,hasta,false,now()) stock,
       exists(select 1 from private.estadias where habitacion='601') reserva
       from private.inventario_ocupaciones_fechadas where id=$1`,[fila601.id]);
    comprobar(!!finAnticipado.terminada_en && !finAnticipado.limpiada_en && !finAnticipado.reserva
      && finAnticipado.ingreso==='inventario_ocupacion_limpieza_pendiente' && !finAnticipado.stock,
      'el fin anticipado libera las noches futuras y manda a limpieza sin crear un checkout ni admitir un ingreso');
    await card601.getByRole('button',{name:'Confirmar limpieza',exact:true}).tap();
    const limpiezaAnticipada=page2.getByRole('dialog',{name:/Hab[.] 601/});
    await limpiezaAnticipada.getByLabel('Motivo',{exact:true}).fill('Limpieza anticipada verificada');
    await limpiezaAnticipada.getByRole('button',{name:'Guardar',exact:true}).tap();
    await limpiezaAnticipada.waitFor({state:'detached'});
    await card601.getByRole('button',{name:'Ocupada por fechas (sin check-in)',exact:true}).waitFor();
    comprobar(await card601.getByLabel('Estado Hab. 601',{exact:true}).inputValue()==='lista',
      'la limpieza explícita confirma Libre antes de la fecha de salida original');
    await back.sql(`insert into private.inventario_ocupaciones_fechadas(habitacion_id,desde,hasta)
      values ($1,$2::date-2,$2::date-1)`,[ids['603'],fechas.hoy]);
    await page2.reload();
    const card603=page2.locator('.inv-tablero-room[aria-label="Habitación 603"]');
    await card603.getByText('En limpieza · sin check-in',{exact:true}).waitFor();
    await card603.getByRole('button',{name:'Confirmar limpieza',exact:true}).tap();
    const limpiezaDialog=page2.getByRole('dialog',{name:/Hab[.] 603/});
    await limpiezaDialog.getByLabel('Motivo',{exact:true}).fill('Limpieza verificada');
    await limpiezaDialog.getByRole('button',{name:'Guardar',exact:true}).tap();
    await limpiezaDialog.waitFor({state:'detached'});
    await card603.getByLabel('Estado Hab. 603',{exact:true}).waitFor();
    comprobar(await card603.getByLabel('Estado Hab. 603',{exact:true}).inputValue()==='lista',
      'período vencido pasa a En limpieza y solo queda Libre al confirmar');
    const manual=await ocupacion({p_habitacion_id:ids['604']});
    const digital=await crearEstadia(back,'998',98001,canal,categoria,fechas.hoy);
    const digitalCid=(await sql1(back,'select id from private.checkins where estadia_id=$1',[digital])).id;
    const antesConversion=await sql1(back,'select monto,pago_hotel,fecha_cobro,noches,salio_en from private.estadias where id=$1',[digital]);
    const vinculo=await ocupacion({p_habitacion_id:ids['604'],p_accion:'vincular',p_id:manual.id,p_version:manual.version,p_checkin_id:digitalCid});
    const finVinculada=await ocupacion({p_habitacion_id:ids['604'],p_accion:'terminar',p_id:manual.id,p_version:vinculo.version});
    const despuesConversion=await sql1(back,'select monto,pago_hotel,fecha_cobro,noches,salio_en from private.estadias where id=$1',[digital]);
    const replace=await sql1(back,`select
      (select count(*)::int from private.inventario_ocupaciones_fechadas where habitacion_id=$1 and estadia_id is null) provisoria,
      (select count(*)::int from private.inventario_vinculaciones_iniciales where habitacion_id=$1 and estadia_id=$2) real`,[ids['604'],digital]);
    comprobar(vinculo.ok && !finVinculada.ok && replace.provisoria===0 && replace.real===1 && JSON.stringify(antesConversion)===JSON.stringify(despuesConversion)
      && !(await sql1(back,'select habilitado from private.inventario_config where id=1')).habilitado,
      'la conversión conserva una sola ocupación y el fin temporal no puede alterar una reserva ya vinculada');

    await back.exec('update private.checkin_config set activo=true where id=1');
    const preparePeriod=await ocupacion({p_habitacion_id:ids['605']});
    await page2.reload();
    const card605=page2.locator('.inv-tablero-room[aria-label="Habitación 605"]');
    await card605.getByRole('button',{name:'Cargar reserva de esta ocupación',exact:true}).tap();
    const prepararDialog=page2.getByRole('dialog',{name:/Hab[.] 605/});
    await prepararDialog.getByLabel('Cantidad de huéspedes',{exact:true}).fill('1');
    await prepararDialog.getByRole('radiogroup',{name:'Categoría comercial vendida'}).getByRole('radio',{name:'Doble',exact:true}).tap();
    await prepararDialog.getByLabel('Valor total de la habitación',{exact:true}).fill('5000');
    const respuestaReserva=page2.waitForResponse((r)=>r.url().endsWith('/rpc/admin_inventario_ocupacion_preparar_reserva'));
    await prepararDialog.getByRole('button',{name:'Cargar reserva',exact:true}).tap();
    const resultadoReserva=await (await respuestaReserva).json();
    if (!resultadoReserva.ok) throw new Error(`La reserva preparada fue rechazada: ${resultadoReserva.error ?? resultadoReserva.code}`);
    await prepararDialog.waitFor({state:'detached'});
    const pendiente=await sql1(back,'select reserva_preparada_id,version from private.inventario_ocupaciones_fechadas where id=$1',[preparePeriod.id]);

    const eventos=await back.sql(`select accion, en, detalle from private.checkin_auditoria
      where accion in ('inventario_ocupacion_corregir','inventario_ocupacion_anular','inventario_ocupacion_terminar')
      order by id`);
    comprobar(eventos.length===3 && eventos.every((evento)=>evento.en && evento.detalle.por && evento.detalle.motivo
      && evento.detalle.anterior.id===evento.detalle.nuevo.id)
      && eventos[0].detalle.nuevo.desde===fechas.manana && !!eventos[1].detalle.nuevo.anulada_en && !!eventos[2].detalle.nuevo.terminada_en,
      'corrección, anulación y fin anticipado conservan ID y registran actor, motivo, fecha y cambios');
    const preparadaAntes=await sql1(back,'select row_to_json(e)::text reserva from private.estadias e where id=$1',[pendiente.reserva_preparada_id]);
    const finPreparada=await ocupacion({p_habitacion_id:ids['605'],p_accion:'terminar',p_id:preparePeriod.id,p_version:pendiente.version});
    const preparadaDespues=await sql1(back,'select row_to_json(e)::text reserva from private.estadias e where id=$1',[pendiente.reserva_preparada_id]);
    comprobar(finPreparada.error==='inventario_ocupacion_reserva_conservar' && preparadaAntes.reserva===preparadaDespues.reserva,
      'el fin temporal exige revisar la reserva preparada y deja la reserva intacta');
    const codigoFixture=await sql1(back,'select codigo from private.codigos_usuario where estadia_id=$1',[pendiente.reserva_preparada_id]);
    const sesionFixture=await back.llamar('checkin_canjear',{p_codigo:codigoFixture.codigo});
    if (!sesionFixture.ok) throw new Error(`No se pudo canjear el código de la reserva sintética: ${sesionFixture.error}`);
    const registroFixture={
      p_token:sesionFixture.token,p_idioma:'es',p_acepta:true,
      p_datos:{nombre:'Huesped',apellido:'Sintetico',email:'qa-ocupacion@example.test',telefono:'+541155551234',
        nacionalidad:'Argentina',localidad:'Ciudad de prueba',domicilio:'Dirección de prueba',
        doc_tipo:'DNI',doc_numero:'30123456',anio_nac:1990}
    };
    await back.sql("update private.habitaciones_fisicas set estado_operativo='fuera_servicio',estado_desde=now(),estado_por='Fixture' where id=$1",[ids['605']]);
    let rechazoIngreso;
    try { await back.llamar('checkin_enviar',registroFixture); } catch (e) { rechazoIngreso=e.message; }
    const rechazados=await sql1(back,'select count(*)::int total from private.checkins where estadia_id=$1',[pendiente.reserva_preparada_id]);
    comprobar(rechazoIngreso==='inventario_ocupacion_ingreso_bloqueado' && rechazados.total===0,
      'una reserva preparada no puede hacer check-in si después se bloquea su habitación');
    await back.sql("update private.habitaciones_fisicas set estado_operativo='por_verificar',estado_desde=null,estado_por=null where id=$1",[ids['605']]);
    const ingresoPreparado=await back.llamar('checkin_enviar',registroFixture);
    if (!ingresoPreparado.ok) throw new Error(`No se registró el check-in sintético: ${ingresoPreparado.error}`);
    const checkinPreparado=await sql1(back,'select id from private.checkins where estadia_id=$1',[pendiente.reserva_preparada_id]);
    await card605.getByRole('button',{name:'Vincular check-in real',exact:true}).tap();
    const vincularDialog=page2.getByRole('dialog',{name:/Hab[.] 605/});
    await vincularDialog.getByLabel('Buscar check-in para Hab. 605').fill(String(checkinPreparado.id));
    await vincularDialog.getByRole('button',{name:new RegExp('Check-in #'+checkinPreparado.id+' ·')}).tap();
    await vincularDialog.getByLabel('Motivo',{exact:true}).fill('Check-in real del ocupante');
    await vincularDialog.getByRole('button',{name:'Guardar',exact:true}).tap();
    await vincularDialog.waitFor({state:'detached'});
    await card605.getByLabel('Reserva vinculada a Hab. 605',{exact:true}).waitFor();
    comprobar((await sql1(back,`select count(*)::int total from private.inventario_vinculaciones_iniciales where estadia_id=$1`,[pendiente.reserva_preparada_id])).total===1,
      'la reserva real cargada después desde Inventario admite su check-in y reemplaza la ocupación provisoria');
  }
  if (frontendAnterior) comprobar((await sql1(back,'select count(*)::int total from private.inventario_ocupaciones_fechadas')).total===0,
    'el frontend anterior funciona contra la nueva migración con cero ocupaciones fechadas');
  await context2.close();
} finally {
  if (browser) await browser.close();
  if (web) await new Promise((resolve) => web.close(resolve));
  await back.cerrar();
  if (trabajo) fs.rmSync(trabajo, { recursive: true, force: true });
}
console.log('E2E móvil de inventario: ' + (checks - fallas) + '/' + checks);
if (fallas) process.exitCode = 1;
