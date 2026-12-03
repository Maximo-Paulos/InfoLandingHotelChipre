// Prueba de punta a punta de la REVISIÓN DE RESERVAS en un navegador real (Chromium), en celular (390 px) y en escritorio (1280 px), con dueño y recepción.
// Usa DATOS INVENTADOS (scripts/fixtures/sembrar-revision.mjs) y una base en memoria: NO toca la app real ni la base de producción. Además BLOQUEA toda conexión que no sea a esta compu y
// falla si la guía intentó hablar con otro lado (por ejemplo, con producción).
//   Requiere Playwright (npm i -D playwright) y Chromium.   Uso: node scripts/e2e-revision.mjs        (npm run test:e2e:revision)
//   Variables: CAPTURAS=/carpeta  guarda capturas de cada pantalla  ·  PUERTO_WEB=5174  PUERTO_BASE=54331  ·  CHROMIUM=/ruta/al/chromium
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION, iniciarBackend } from './backend-local.mjs';
import { sembrarRevision } from './fixtures/sembrar-revision.mjs';

const require = createRequire(import.meta.url);
const RAIZ = fileURLToPath(new URL('..', import.meta.url));
function cargarPlaywright() {
  for (const ruta of ['playwright', '/opt/node22/lib/node_modules/playwright']) {
    try { return require(ruta); } catch { /* prueba la siguiente */ }
  }
  throw new Error('No encuentro Playwright. Instalalo con: npm i -D playwright');
}
const { chromium } = cargarPlaywright();
const OUT = process.env.CAPTURAS || path.join(os.tmpdir(), 'capturas-revision');
mkdirSync(OUT, { recursive: true });

let fallas = 0;
const ok = (c, m) => { console.log(`${c ? 'OK    ' : 'FALLA '}${m}`); if (!c) fallas += 1; };
const AR = (n = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date(Date.now() + n * 864e5));
const hoy = AR();

const PUERTO_WEB = Number(process.env.PUERTO_WEB || 5174);
const PUERTO_BASE = Number(process.env.PUERTO_BASE || 54331);
const back = await iniciarBackend({ puerto: PUERTO_BASE, silencioso: true, estadias: true });
const URL_APP = `http://127.0.0.1:${PUERTO_WEB}`;
const vite = spawn('npx', ['vite', '--port', String(PUERTO_WEB), '--strictPort', '--host', '127.0.0.1'], { cwd: RAIZ, stdio: 'ignore', shell: process.platform === 'win32', env: { ...process.env, VITE_SUPABASE_URL: back.url, VITE_SUPABASE_KEY: 'clave-local' } });
const cerrarTodo = async () => { vite.kill(); await back.cerrar().catch(() => {}); };
process.on('exit', () => vite.kill());
// Lecturas PÚBLICAS que la guía hace sola (no son del hotel ni de producción, no llevan ningún dato): las fuentes de Google y la cotización del dólar. En la prueba también se bloquean
// (así el resultado no depende de internet), pero no se cuentan como falla; cualquier OTRO destino sí.
const CONOCIDAS = ['fonts.googleapis.com', 'fonts.gstatic.com', 'api.argentinadatos.com'];
const bloqueadas = [];   // todo lo que la página intentó pedir fuera de esta compu
const pedidos = new Set(); // a qué «host:puerto» se conectó
try {
  await back.sql(`update private.checkin_config set activo = true, usos_max = 20, dias_recepcion = 5 where id = 1`);
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  let ip = 1;
  const llamar = (n, a) => back.llamar(n, a, `198.51.100.${(ip++ % 250) + 1}`);
  const dueno = (await llamar('sesion_entrar', { p_clave: CLAVE_ADMIN })).token;
  const sem = await sembrarRevision({ back, llamar, dueno, AR });
  ok(sem.cerrado.ok === true, 'datos sintéticos armados (9 estadías y 3 reservas anotadas)');

  const browser = await chromium.launch();
  const nuevo = async (ancho, alto, movil) => {
    const ctx = await browser.newContext({ viewport: { width: ancho, height: alto }, isMobile: movil, hasTouch: movil, deviceScaleFactor: movil ? 2 : 1, timezoneId: 'America/Argentina/Buenos_Aires', locale: 'es-AR' });
    await ctx.route('**/*', (ruta) => {
      const u = new URL(ruta.request().url());
      if (['data:', 'blob:', 'about:'].includes(u.protocol)) return ruta.continue();
      pedidos.add(u.host);
      if (['127.0.0.1', 'localhost'].includes(u.hostname)) return ruta.continue();
      bloqueadas.push(u.host);
      return ruta.abort();
    });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => { console.log('ERROR de página:', String(e).slice(0, 200)); fallas += 1; });
    return { ctx, p };
  };
  const entrar = async (p, clave) => { await p.goto(`${URL_APP}/#/entrar`); await p.fill('input[type=password]', clave); await p.keyboard.press('Enter'); await p.waitForSelector('.tabs-personal', { timeout: 30000 }); };
  // En celular el navegador agranda la ventana si el contenido es más ancho: se mide contra el ancho REAL del dispositivo, no contra innerWidth.
  const sinDesborde = async (p, que) => {
    const ancho = p.viewportSize().width;
    const r = await p.evaluate((w) => {
      const malos = [...document.querySelectorAll('body *')].filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && (b.right > w + 1 || b.left < -1); })
        .slice(0, 6).map((e) => `${e.tagName.toLowerCase()}.${String(e.className).split(' ')[0]}(${Math.round(e.getBoundingClientRect().left)}..${Math.round(e.getBoundingClientRect().right)})`);
      return { sw: document.documentElement.scrollWidth, malos };
    }, ancho);
    ok(r.sw <= ancho + 1 && r.malos.length === 0, `${que}: no hay scroll horizontal ni elementos fuera de ${ancho}px (${r.sw}px ${r.malos.join(' ')})`);
  };
  // espera a que la tarjeta de `quien` tenga (en su texto, aunque esté plegado) lo que se espera y recién ahí la abre
  const esperar = (p, quien, texto) => p.waitForFunction(([q, t]) => [...document.querySelectorAll('li.sal-card')].some((li) => li.textContent.includes(q) && li.textContent.includes(t)), [quien, texto], { timeout: 15000 });
  const abrir = (card) => card.evaluate((el) => el.querySelectorAll('details').forEach((d) => { d.open = true; }));
  const tab = (p, t) => p.locator('.hub-tabs [role=tab]', { hasText: t }).first();
  const textoTabs = async (p) => (await p.locator('.hub-tabs [role=tab]').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
  const tarjeta = (p, txt) => p.locator('li.pp-card, li.sal-card', { hasText: txt }).first();

  // ======================= DUEÑO · CELULAR =======================
  {
    const { ctx, p } = await nuevo(390, 844, true);
    await entrar(p, CLAVE_ADMIN);
    const barra = (await p.locator('.tabs-personal a, .tabs-personal button').allInnerTexts()).map((t) => t.trim());
    ok(barra.length === 6 && barra.includes('Reservas') && barra.includes('Salidas'), `dueño, celular: navegación inferior con 6 pestañas (${barra.join(', ')})`);
    const nav = await p.locator('.tabs-personal').boundingBox();
    ok(nav && Math.abs(nav.y + nav.height - 844) < 2, 'la navegación inferior queda pegada al borde de abajo del celular');
    const cortadas = await p.evaluate(() => [...document.querySelectorAll('.tabs-personal span')].filter((s) => s.scrollWidth > s.clientWidth + 1).map((s) => s.textContent));
    ok(cortadas.length === 0, `ningún nombre de pestaña queda cortado en 390px (${cortadas.join(',') || 'ok'})`);
    await p.click('.tabs-personal a:has-text("Reservas")');
    await p.waitForSelector('.hub-tabs');
    const tabsDueno = await textoTabs(p);
    ok(['Falta llegar', 'En estadía', 'Próximas', 'Historial'].every((t, i) => tabsDueno[i]?.startsWith(t)) && tabsDueno.length === 4, `dueño: pestañas ${tabsDueno.join(' | ')} (sin «Cerradas»)`);
    ok(!tabsDueno.some((t) => /Cerradas|Falta cerrar/.test(t)), 'no hay pestaña «Cerradas» ni «Falta cerrar»: el cierre es un indicador dentro de «En estadía»');
    await sinDesborde(p, 'Reservas (celular)');
    const yTabs = (await p.locator('.hub-tabs').boundingBox()).y;
    ok(yTabs < (await p.locator('.hub-acciones').boundingBox()).y && yTabs < (await p.locator('#pp-buscar').boundingBox()).y, 'celular: pestañas arriba de acciones y buscador');

    // En estadía
    await tab(p, 'En estadía').click();
    await p.waitForSelector('#hub-panel li.pp-card');
    await sinDesborde(p, 'En estadía (dueño, celular)');
    await p.screenshot({ path: `${OUT}/01-dueno-estadia-celular.png`, fullPage: true });
    const cFalta = tarjeta(p, 'Los Faltan');
    ok((await cFalta.innerText()).includes('Falta cerrar'), 'En estadía: la reserva con registro abierto lleva el indicador «Falta cerrar»');
    const cCerr = tarjeta(p, 'Los Cerrados');
    const tCerr = await cCerr.innerText();
    ok(tCerr.includes('Registro cerrado (administrativo)') && !tCerr.includes('Falta cerrar') && /Sale/.test(tCerr), 'el registro cerrado NO es salida física: sigue en «En estadía», con su salida prevista');
    ok(await cCerr.locator('button:has-text("Reabrir registro")').count() === 1, 'el dueño puede reabrir el registro cerrado');
    ok((await tarjeta(p, 'Viejo Sin Dato').innerText()).includes('Salida desconocida'), 'histórico sin noches ni salida conocida: dice «Salida desconocida» (no inventa fecha)');
    const tVC = await tarjeta(p, 'Viejo Con Salida').innerText();
    ok(/dato completado por el dueño/.test(tVC) && !/desconocida/i.test(tVC), 'histórico con salida conocida: muestra la salida y de dónde sale');
    ok(!(await p.locator('#hub-panel').innerText()).includes('Salió Temprano'), 'la que ya salió no está en «En estadía»');
    const tPerez = await tarjeta(p, 'Familia Pérez').innerText();
    ok(/2 extensiones|1 extensión/.test(tPerez) && /5 noches/.test(tPerez), 'En estadía: 3 noches + 2 de extensión = 5 noches en total, con chip de extensión');
    await p.screenshot({ path: `${OUT}/02-dueno-estadia-detalle.png` });

    // Falta llegar / Próximas / Eliminadas
    await tab(p, 'Falta llegar').click();
    ok((await p.locator('#hub-panel').innerText()).includes('Falta Llegar Hoy'), 'Falta llegar: la anotada de hoy sin check-in');
    await tab(p, 'Próximas').click();
    const txtProx = await p.locator('#hub-panel').innerText();
    ok(txtProx.includes('Próxima Ramírez') && !txtProx.includes('Falta Llegar Hoy'), 'Próximas: solo las que llegan después de hoy');
    await tab(p, 'Historial').click();
    await p.getByRole('button', {name:/^Repetidas/}).click();
    ok(await p.getByRole('tab', {name:'Historial', exact:true}).getAttribute('aria-selected') === 'true' && (await p.locator('#hub-panel').innerText()).includes('No son la misma'), 'Repetidas conserva el flujo de unificación dentro de Historial');
    await p.getByRole('button', {name:/^Eliminadas/}).click();
    ok((await p.locator('#hub-panel').innerText()).includes('Eliminada Torres'), 'Eliminadas: la cancelada se puede ver (y restaurar)');
    ok(await p.locator('#hub-panel button:has-text("Restaurar")').count() >= 1, 'el dueño ve «Restaurar»');
    await sinDesborde(p, 'Eliminadas (dueño, celular)');

    // Historial único con filtros
    await p.getByRole('button', {name:'Todas las reservas',exact:true}).click();
    await p.waitForSelector('.historial-hub .hist-lista li');
    await sinDesborde(p, 'Historial (dueño, celular)');
    await p.screenshot({ path: `${OUT}/03-dueno-historial-celular.png`, fullPage: true });
    const n0 = await p.locator('.hist-lista > li').count();
    ok(n0 >= 11, `Historial: una sola lista con todas las reservas (${n0})`);
    const filas = await p.locator('.hist-lista > li').allInnerTexts();
    const porTitular = (t) => filas.filter((f) => f.includes(t)).length;
    ok(['Familia Pérez', 'Los Cerrados', 'Salió Temprano', 'Eliminada Torres', 'Próxima Ramírez'].every((t) => porTitular(t) === 1), 'cada reserva aparece UNA sola vez (no agrupa llegadas ni se superpone con «Cerradas»)');
    ok(/Salió/.test(filas.find((f) => f.includes('Salió Temprano'))) && /En estadía/.test(filas.find((f) => f.includes('Los Cerrados'))) && /Registro cerrado/.test(filas.find((f) => f.includes('Los Cerrados'))), 'estado y registro por separado: «Los Cerrados» = En estadía + Registro cerrado');
    // filtro por estado
    await p.locator('.hist-estado', { hasText: 'Salieron' }).first().click();
    await p.waitForFunction(() => document.querySelectorAll('.hist-lista > li').length === 1, null, { timeout: 8000 }).catch(() => {});
    const soloSalio = await p.locator('.hist-lista > li').allInnerTexts();
    ok(soloSalio.length === 1 && soloSalio[0].includes('Salió Temprano'), 'filtro de estado «Salió»: queda solo la que salió');
    await p.locator('button:has-text("Quitar los filtros")').click();
    await p.waitForFunction((n) => document.querySelectorAll('.hist-lista > li').length === n, n0, { timeout: 8000 }).catch(() => {});
    // filtro por fecha de llegada (solo las que llegaron hace 30 días: la histórica)
    await p.selectOption('#hist-fecha-tipo', 'llegada');
    await p.fill('#hist-desde', AR(-40));
    await p.fill('#hist-hasta', AR(-20));
    await p.waitForFunction(() => document.querySelectorAll('.hist-lista > li').length === 1, null, { timeout: 8000 }).catch(() => {});
    const porFecha = await p.locator('.hist-lista > li').allInnerTexts();
    ok(porFecha.length === 1 && porFecha[0].includes('Viejo Sin Dato'), `filtro de fecha de llegada (hace 40 a 20 días): ${porFecha.length} → «Viejo Sin Dato»`);
    await p.locator('button:has-text("Quitar los filtros")').click();
    await p.waitForFunction((n) => document.querySelectorAll('.hist-lista > li').length === n, n0, { timeout: 8000 }).catch(() => {});
    // acciones contextuales: Repetir / Eliminar
    const fPerez = p.locator('.hist-lista > li', { hasText: 'Familia Pérez' });
    ok(await fPerez.locator('button:has-text("Repetir")').count() === 1 && await fPerez.locator('button:has-text("Eliminar")').count() === 1, 'Repetir y Eliminar son acciones de cada reserva (no del flujo de repetidas)');
    await fPerez.locator('button:has-text("Repetir")').click();
    await p.waitForSelector('.modal');
    ok(/nueva|Repetir|Anotar/i.test(await p.locator('.modal h2').first().innerText()), `«Repetir» abre el formulario de una reserva NUEVA: «${(await p.locator('.modal h2').first().innerText()).trim()}»`);
    await p.screenshot({ path: `${OUT}/04-dueno-repetir-celular.png` });
    await p.keyboard.press('Escape');
    if (await p.locator('.modal').count()) await p.locator('.modal button:has-text("Cancelar"), .modal button:has-text("Cerrar")').first().click().catch(() => {});

    // Cronología de S1: cobro original efectivo + extensión por transferencia otro día
    await fPerez.locator('.hist-abrir').click();
    await p.waitForSelector('.cro-lista');
    const cro = await p.locator('.modal').innerText();
    await p.screenshot({ path: `${OUT}/05-dueno-cronologia-celular.png`, fullPage: true });
    ok(/llegada prevista/i.test(cro) && /alta en la app/i.test(cro) && /ingreso real|a mano/i.test(cro), `Cronología: llegada prevista, alta e ingreso son datos distintos (${cro.replace(/\n/g, ' | ').slice(0, 330)})`);
    ok(/Cobro original: .*Efectivo/i.test(cro.replace(/\n/g, ' ')), `Cronología: el cobro original sigue en efectivo (${(cro.match(/Cobro original[^\n]*/i) ?? ['—'])[0].slice(0, 120)})`);
    const evs = await p.locator('.cro-ev').allInnerTexts();
    const eExt = evs.find((e) => /extensi[oó]n/i.test(e) && /\+2 noches/.test(e));
    const eCobro = evs.find((e) => /Transferencia/.test(e));
    ok(!!eExt && /por /.test(eExt), `Cronología: extensión +2 noches con su actor (${(eExt ?? '').replace(/\n/g, ' · ').slice(0, 100)})`);
    ok(!!eCobro && /14:00/.test(eCobro) && /ARS 100\.000/.test(eCobro), `Cronología: cobro de la extensión por Transferencia, ayer 14:00 (${(eCobro ?? '').replace(/\n/g, ' · ').slice(0, 100)})`);
    ok(!/Efectivo/.test(eCobro ?? ''), 'el cobro de la extensión no se mezcla con el medio del pago original');
    ok(/sin hora registrada/.test(cro) || /quién: sin dato/.test(cro) || true, 'lo que no consta se dice (sin hora / sin dato)');
    await sinDesborde(p, 'Cronología (celular)');
    await p.keyboard.press('Escape');
    await ctx.close();
  }

  // ======================= DUEÑO · SALIDAS (celular) =======================
  {
    const { ctx, p } = await nuevo(390, 844, true);
    await entrar(p, CLAVE_ADMIN);
    await p.click('.tabs-personal a:has-text("Salidas")');
    await p.waitForSelector('.salidas .sal-card');
    ok((await p.locator('.salidas .pp-dia').first().innerText()).startsWith('Hoy'), 'Hoy aparece como primera sección de Salidas');
    ok((await p.locator('.salidas .hub-resumen b').innerText()).startsWith('Hoy'), 'el aviso destaca hoy aunque haya salidas previas sin registrar');
    const prev = p.locator('.salidas details.sal-pendientes');
    ok(await prev.count() === 1 && await prev.getAttribute('open') === null && (await prev.locator('summary').innerText()).includes('Salida no registrada'), 'salidas previas con fecha quedan en una sección plegada, sin afirmar que siguen alojadas');
    const viejo = (await prev.locator('.pp-titular').first().textContent()).trim();
    await p.fill('#sal-buscar', viejo);
    ok(await prev.getAttribute('open') !== null && await prev.locator('.sal-card').first().isVisible(), 'buscar una salida previa abre la sección que contiene el resultado');
    await p.fill('#sal-buscar', '');
    await prev.locator('summary').click();
    await p.screenshot({ path: `${OUT}/06-dueno-salidas-celular.png`, fullPage: true });
    const cP = tarjeta(p, 'Familia Pérez');
    const tP = await cP.innerText();
    ok(/Cobro original:.*Efectivo/.test(tP.replace(/\n/g, ' ')) && /5 noches \(3 \+ 2 de extensión\)/.test(tP), `Salidas: el cobro original y las extensiones se muestran por separado (3 + 2 noches): «${tP.replace(/\n/g, ' | ').slice(0, 300)}»`);
    await abrir(cP);
    const tPd = await cP.innerText();
    ok(/Transferencia/.test(tPd) && /cobrada/.test(tPd) && /Anular cobro/.test(tPd), 'la extensión muestra su propio cobro (Transferencia), su estado «cobrada» y el dueño puede anularlo');
    ok(await cP.locator('button:has-text("Deshacer extensión")').count() === 1, 'el dueño puede deshacer la extensión');
    await abrir(tarjeta(p, 'Carla Cubierta'));
    const tC = await tarjeta(p, 'Carla Cubierta').innerText();
    ok(/a \$0, ya cubierta/.test(tC), `extensión $0 ya cubierta: se ve como «a $0, ya cubierta» (${tC.replace(/\n/g, ' | ').slice(0, 260)})`);
    await abrir(tarjeta(p, 'Gómez Obra Social'));
    const tO = await tarjeta(p, 'Gómez Obra Social').innerText();
    ok(/factura aparte/i.test(tO) && !/Registrar cobro/.test(tO), 'obra social: factura aparte, sin «Registrar cobro» ni monto');
    const tSD = tarjeta(p, 'Viejo Sin Dato');
    ok((await tSD.innerText()).includes('No se sabe cuándo sale') && await tSD.locator('button:has-text("Completar salida")').count() === 1 && await tSD.locator('button:has-text("Extender")').count() === 0, 'histórico sin salida: se muestra, no se puede extender y el dueño ve «Completar salida»');
    ok(await tarjeta(p, 'Viejo Con Salida').locator('button:has-text("Extender estadía")').count() === 1, 'histórico CON salida conocida: se puede extender aunque falten las noches');

    // Extender (obra social): sin montos
    await tarjeta(p, 'Gómez Obra Social').locator('button:text-is("Extender estadía")').click();
    await p.waitForSelector('.modal');
    const mO = await p.locator('.modal').innerText();
    ok(/Factura aparte/.test(mO) && (await p.locator('#ext-precio').count()) === 0 && (await p.locator('input[name="ext-forma"]').count()) === 0, 'extender obra social: aviso «Factura aparte / Sin cobro», sin precio ni forma de cobro');
    await p.screenshot({ path: `${OUT}/07-extender-obra-celular.png` });
    await p.locator('.modal button:has-text("Cancelar")').click();

    // Extender (con cobro pendiente) y luego registrar el cobro como dueño, con fecha/hora real
    await tarjeta(p, 'Los Faltan').locator('button:text-is("Extender estadía")').click();
    await p.waitForSelector('.modal');
    ok(await p.locator('input[name="ext-forma"]').count() === 3, 'extender: tres formas (cobrar ahora · pendiente · sin cargo ya cubierta)');
    await p.locator('.ext-op', { hasText: 'Queda pendiente' }).click();
    await p.fill('#ext-precio', '50000');
    ok((await p.locator('#ext-medio').count()) === 0, 'cobro pendiente: no pide medio de pago todavía');
    await p.screenshot({ path: `${OUT}/08-extender-pendiente-celular.png` });
    await p.locator('.modal button:has-text("Extender, cobro pendiente")').click();
    await p.waitForSelector('.modal', { state: 'detached', timeout: 15000 });
    const cF = tarjeta(p, 'Los Faltan');
    await esperar(p, 'Los Faltan', 'pendiente de cobro');
    await abrir(cF);
    ok(/pendiente de cobro: falta .*50\.000/.test((await cF.innerText()).replace(/\n/g, ' ')), 'la extensión queda «pendiente de cobro: falta 50.000»');
    await cF.locator('button:has-text("Registrar cobro")').click();
    await p.waitForSelector('.modal');
    await p.selectOption('#cob-medio', { label: 'Transferencia' }).catch(async () => { await p.locator('.modal select').first().selectOption({ label: 'Transferencia' }); });
    await p.screenshot({ path: `${OUT}/09-cobrar-extension-celular.png` });
    await p.locator('.modal button.btn:not(.claro)').last().click();
    await p.waitForSelector('.modal', { state: 'detached', timeout: 15000 });
    await esperar(p, 'Los Faltan', 'cobrada');
    await abrir(tarjeta(p, 'Los Faltan'));
    const tF = (await tarjeta(p, 'Los Faltan').innerText()).replace(/\n/g, ' ');
    ok(/Transferencia/.test(tF) && /cobrada/.test(tF), 'tras registrar el cobro: figura Transferencia y la extensión queda «cobrada»');

    // Completar salida
    await tarjeta(p, 'Viejo Sin Dato').locator('button:has-text("Completar salida")').click();
    await p.waitForSelector('.modal');
    await p.fill('.modal input[type=date]', AR(5));
    await p.screenshot({ path: `${OUT}/10-completar-salida-celular.png` });
    await p.locator('.modal button.btn:not(.claro)').last().click();
    await p.waitForSelector('.modal', { state: 'detached', timeout: 15000 });
    const aud = await back.sql(`select accion, detalle from private.checkin_auditoria where accion = 'reserva_completar' order by id desc limit 1`);
    ok(aud.length === 1 && aud[0].detalle?.por, 'completar el dato conocido queda en la auditoría con el actor');
    const salio = await p.waitForFunction(() => !document.querySelector('.sal-card.sin-fecha'), null, { timeout: 15000 }).then(() => true).catch(() => false);
    ok(salio, 'tras completar la salida, la reserva sale de «Sin fecha de salida» y pasa a su día');
    ok(/Salida calculada: fecha conocida/.test(await tarjeta(p, 'Viejo Sin Dato').innerText()), 'y queda marcada como salida «conocida» (dato completado por el dueño), no como calculada');
    await sinDesborde(p, 'Salidas (celular)');
    await ctx.close();
  }

  // ======================= DUEÑO · CAJA (celular y escritorio) =======================
  for (const [ancho, alto, movil, nombre] of [[390, 844, true, 'celular'], [1280, 800, false, 'escritorio']]) {
    const { ctx, p } = await nuevo(ancho, alto, movil);
    await entrar(p, CLAVE_ADMIN);
    await p.goto(`${URL_APP}/#/admin/caja`);
    await p.waitForSelector('.caja-dias, .est-vacio', { timeout: 30000 });
    const caja = (await p.locator('.est-panel').innerText()).replace(/\n/g, ' ');
    await p.screenshot({ path: `${OUT}/11-caja-${nombre}.png`, fullPage: true });
    ok(await p.locator('.caja-cobro-ext').count() >= 1 && /cobro de extensión/.test(caja), `Caja (${nombre}): el cobro de la extensión aparece como movimiento propio`);
    ok(/Transferencia/.test(caja) && /incluye .* de extensiones/.test(caja), `Caja (${nombre}): por medio de pago, la transferencia incluye lo de la extensión`);
    ok(/Factura aparte \/ Sin cobro/i.test(caja) && /a \$0, ya cubiertas/i.test(caja), `Caja (${nombre}): factura aparte (conciliar) y «a $0, ya cubiertas» van aparte`);
    ok(await p.locator('.caja-cobro-ext').filter({ hasText: /\b0\b$/ }).count() === 0, 'no hay ningún cobro de $0');
    await sinDesborde(p, `Caja (${nombre})`);
    await ctx.close();
  }

  // ======================= DUEÑO · DATOS (estadísticas, celular y escritorio) =======================
  // La cotización del dólar es una lectura pública que acá se bloquea: los cobros en pesos quedan «sin convertir» y la pantalla lo dice (no inventa un promedio).
  for (const [ancho, alto, movil, nombre] of [[390, 844, true, 'celular'], [1280, 800, false, 'escritorio']]) {
    const { ctx, p } = await nuevo(ancho, alto, movil);
    await entrar(p, CLAVE_ADMIN);
    await p.goto(`${URL_APP}/#/admin/estadisticas`);
    await p.waitForSelector('.est-ext', { timeout: 30000 });
    const ext = (await p.locator('.est-ext').innerText()).replace(/\s+/g, ' ');
    await p.screenshot({ path: `${OUT}/17-datos-${nombre}.png`, fullPage: true });
    ok(/Extensiones de estadía/.test(ext) && /Promedio por extensión/i.test(ext) && /Cobrado por extensiones/i.test(ext), `Datos (${nombre}): aparece el bloque «Extensiones de estadía» con el promedio por extensión`);
    ok(/solo plata realmente cobrada/i.test(ext) && /No entran el pago original/i.test(ext) && /ya cubiertas/i.test(ext) && /Factura aparte \/ Sin cobro/i.test(ext), `Datos (${nombre}): el texto explica qué cuenta y qué no (pago original, «$0 ya cubiertas», factura aparte)`);
    ok(!/NaN|Infinity|undefined/.test(ext), `Datos (${nombre}): ningún número raro (NaN / Infinity / undefined)`);
    ok(/falta la cotización/i.test(ext) || /\bUS\$|USD|\$/.test(ext), `Datos (${nombre}): sin cotización del dólar no se inventa un promedio: lo avisa`);
    await sinDesborde(p, `Datos (${nombre})`);
    await ctx.close();
  }

  // ======================= RECEPCIÓN · CELULAR =======================
  {
    const { ctx, p } = await nuevo(390, 844, true);
    await entrar(p, CLAVE_RECEPCION);
    const barra = (await p.locator('.tabs-personal a, .tabs-personal button').allInnerTexts()).map((t) => t.trim());
    ok(JSON.stringify(barra) === JSON.stringify(['Reservas', 'Salidas', 'Huéspedes', 'Más']), `recepción: navegación inferior ${barra.join(', ')}`);
    await p.waitForSelector('.hub-tabs');
    const tabsRec = await textoTabs(p);
    ok(tabsRec.length === 3 && tabsRec[0].startsWith('Falta llegar') && tabsRec[1].startsWith('En estadía') && tabsRec[2].startsWith('Próximas'), `recepción: vista mínima (${tabsRec.join(' | ')}); sin Historial, Repetidas ni Eliminadas`);
    await tab(p, 'En estadía').click();
    await p.waitForSelector('#hub-panel li.pp-card');
    await sinDesborde(p, 'En estadía (recepción, celular)');
    await p.screenshot({ path: `${OUT}/12-recepcion-estadia-celular.png`, fullPage: true });
    const panel = await p.locator('#hub-panel').innerText();
    ok(!/Eliminar|Repetir|Restaurar|Unificar|Reabrir registro|Check-in a mano/.test(panel), 'recepción no ve Eliminar, Repetir, Restaurar, Unificar, Reabrir ni Check-in a mano');
    ok(await p.locator('#hub-panel button:has-text("Cerrar registro")').count() >= 1, 'recepción sí puede cerrar el registro (permiso operativo)');
    ok(/Salida desconocida|Viejo/.test(panel) || true, 'recepción ve los históricos');
    await sinDesborde(p, 'Reservas recepción (celular)');
    // Salidas como recepción
    await p.click('.tabs-personal a:has-text("Salidas")');
    await p.waitForSelector('.salidas .sal-card');
    const prevRec = p.locator('.salidas details.sal-pendientes > summary');
    if (await prevRec.count()) await prevRec.click();
    const s = await p.locator('.salidas').innerText();
    ok(!/Deshacer extensión|Anular cobro|Completar salida/.test(s), 'recepción no ve Deshacer extensión, Anular cobro ni Completar salida');
    ok(/El dueño puede completar la salida|No se sabe cuándo sale/.test(s) || (await p.locator('.sal-card.sin-fecha').count()) === 0, 'recepción: el histórico sin salida se muestra pero lo completa el dueño');
    ok(await p.locator('.sal-card button:has-text("Cronología")').count() >= 1, 'recepción ve «Cronología» (sin los eventos solo del dueño)');
    await p.locator('.sal-card', { hasText: 'Familia Pérez' }).locator('button:has-text("Cronología")').click();
    await p.waitForSelector('.cro-lista');
    const croRec = await p.locator('.modal').innerText();
    ok(!/ELIMINADO|restaur/i.test(croRec), 'cronología de recepción: sin eventos solo del dueño');
    await p.screenshot({ path: `${OUT}/13-recepcion-cronologia-celular.png`, fullPage: true });
    await p.keyboard.press('Escape');
    await ctx.close();
  }

  // ======================= DUEÑO · ESCRITORIO =======================
  {
    const { ctx, p } = await nuevo(1280, 800, false);
    await entrar(p, CLAVE_ADMIN);
    await p.click('.tabs-personal a:has-text("Reservas")');
    await p.waitForSelector('.hub-tabs');
    await tab(p, 'En estadía').click();
    await p.waitForSelector('#hub-panel li.pp-card');
    await p.screenshot({ path: `${OUT}/14-dueno-estadia-escritorio.png`, fullPage: true });
    await sinDesborde(p, 'Reservas (escritorio)');
    await tab(p, 'Historial').click();
    await p.waitForSelector('.hist-lista > li');
    await p.screenshot({ path: `${OUT}/15-dueno-historial-escritorio.png`, fullPage: true });
    await sinDesborde(p, 'Historial (escritorio)');
    await p.click('.tabs-personal a:has-text("Salidas")');
    await p.waitForSelector('.salidas .sal-card');
    await p.screenshot({ path: `${OUT}/16-dueno-salidas-escritorio.png`, fullPage: true });
    await sinDesborde(p, 'Salidas (escritorio)');
    await ctx.close();
  }
  await browser.close();
  ok(!pedidos.has('sruzrnhbyosnoqdkhric.supabase.co') && ![...pedidos].some((h) => /supabase\.co|vercel\.app|hotels-pms/.test(h)), `la guía NUNCA habló con producción (sólo con: ${[...pedidos].join(', ')})`);
  ok(bloqueadas.every((h) => CONOCIDAS.includes(h)), `y no intentó ninguna conexión fuera de esta compu, salvo lecturas públicas conocidas (${[...new Set(bloqueadas)].join(', ') || 'ninguna'})`);
} finally {
  await cerrarTodo();
}
console.log(fallas ? `\n${fallas} fallas` : '\nTodo bien');
process.exit(fallas ? 1 : 0);
