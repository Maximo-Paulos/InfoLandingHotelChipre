// Prueba de punta a punta del check-in digital, con navegador real y un backend local (Postgres real en memoria
// con los mismos archivos SQL que producción). No toca la base real ni tu Drive.
//
//   Requiere Playwright instalado (npm i -D playwright) y un Chromium.   Uso: node scripts/e2e-checkin.mjs
//   Variables: CAPTURAS=/carpeta  guarda capturas de cada pantalla (celular)  ·  CHROMIUM=/ruta/al/chromium
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION, iniciarBackend } from './backend-local.mjs';
import { infoJpeg } from '../src/checkin/jpegReducido.js';
import { ESQUINAS_EXIF, conOrientacion, esquinasDe, jpegGrande } from './fotos-ayuda.mjs';

process.env.INVENTARIO_PREVIEW = '1'; // Fixtures efímeros; carga todas las migraciones opt-in sin tocar servicios externos.
const require = createRequire(import.meta.url);
const raiz = fileURLToPath(new URL('..', import.meta.url));
const PUERTO_BACK = 54321;
const PUERTO_WEB = 4174;
const PUERTO_DEV = 4175;
const BASE = `http://localhost:${PUERTO_WEB}/`;
const CAPTURAS = process.env.CAPTURAS || '';

function cargarPlaywright() {
  for (const ruta of ['playwright', '/opt/node22/lib/node_modules/playwright']) {
    try { return require(ruta); } catch { /* prueba la siguiente */ }
  }
  throw new Error('No encuentro Playwright. Instalalo con: npm i -D playwright');
}
const { chromium, webkit } = cargarPlaywright();
const MOTOR = process.env.MOTOR === 'webkit' ? 'webkit' : 'chromium';

let fallas = 0;
let pasos = 0;
const ok = (c, m) => { pasos += 1; console.log(`${c ? 'OK    ' : 'FALLA '}${m}`); if (!c) fallas += 1; };
// SOLO=7,8 corre únicamente esas secciones (la 3 necesita lo que deja la 2: correlas juntas con SOLO=2,3).
const SOLO = (process.env.SOLO || '').split(',').map((x) => x.trim()).filter(Boolean);
async function seccion(titulo, fn) {
  if (SOLO.length && !SOLO.includes(titulo.split('.')[0])) return;
  console.log(`\n== ${titulo}`);
  try { await fn(); } catch (e) { fallas += 1; console.log(`FALLA ${titulo}: ${String(e.message).split('\n')[0]}`); if (process.env.DEPURAR) console.log(e.stack); }
}
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
async function hasta(cond, ms = 8000, cada = 150) {
  const fin = Date.now() + ms;
  while (Date.now() < fin) { if (await cond()) return true; await espera(cada); }
  return false;
}
const captura = async (page, nombre, opc = {}) => { if (CAPTURAS) { fs.mkdirSync(CAPTURAS, { recursive: true }); await page.screenshot({ path: path.join(CAPTURAS, `${nombre}.png`), timeout: 60000, ...opc }); } };

// ---------- compilar la app apuntando al backend local y servirla
const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-checkin-'));
execFileSync('npx', ['vite', 'build', '--outDir', path.join(carpeta, 'dist'), '--emptyOutDir'], {
  cwd: raiz, stdio: 'ignore', env: { ...process.env, VITE_SUPABASE_URL: `http://localhost:${PUERTO_BACK}`, VITE_SUPABASE_KEY: 'local-key' }
});
const tipos = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const web = http.createServer((req, res) => {
  const url = new URL(req.url, BASE);
  let archivo = path.join(carpeta, 'dist', decodeURIComponent(url.pathname));
  if (!archivo.startsWith(path.join(carpeta, 'dist')) || !fs.existsSync(archivo) || fs.statSync(archivo).isDirectory()) archivo = path.join(carpeta, 'dist', 'index.html');
  res.writeHead(200, { 'content-type': tipos[path.extname(archivo)] ?? 'application/octet-stream' });
  fs.createReadStream(archivo).pipe(res);
});
await new Promise((r) => web.listen(PUERTO_WEB, r));

const back = await iniciarBackend({ puerto: PUERTO_BACK, estadias: true });
const reiniciar = () => fetch(`${back.url}/__test/reiniciar`, { method: 'POST' });
// La cámara es simulada: en vez de la real, el navegador "ve" un documento sobre una mesa (scripts/fixtures/camara/documento.mjpeg).
const navegador = await (MOTOR === 'webkit' ? webkit : chromium).launch(MOTOR === 'webkit' ? {} : {
  executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium',
  args: ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${path.join(raiz, 'scripts/fixtures/camara/documento.mjpeg')}`]
});

async function contexto(opciones = {}) {
  const ctx = await navegador.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'es-AR', ...opciones });
  await ctx.route(/fonts\.g(oogleapis|static)\.com|translate\.google/, (r) => r.abort());
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  const errores = [];
  page.on('pageerror', (e) => errores.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|ERR_FAILED|Failed to load resource/.test(m.text())) errores.push(m.text()); });
  return { ctx, page, errores };
}

// Una página que se ensancha más que la pantalla se ve rota en el celular (aparece un scroll horizontal de toda la página).
async function sinDesborde(page, donde) {
  const r = await page.evaluate(() => ({ ancho: window.innerWidth, scroll: document.documentElement.scrollWidth }));
  ok(r.scroll <= r.ancho + 1, `${donde}: la página no se ensancha más que la pantalla (${r.scroll} de ${r.ancho} px)`);
}
// ¿Está el cursor en el campo con ese nombre? (si se escapa, en el celular se baja el teclado)
const enfocado = (page, nombre) => page.evaluate((n) => document.activeElement?.name === n, nombre);
// Carga un huésped por la base, como si hubiera completado el formulario (para no repetir la pantalla en cada prueba).
async function huespedPorApi(datos = {}, { conFoto = false } = {}) {
  const est = await back.llamar('recepcion_estado', { p_clave: CLAVE_RECEPCION });
  const ses = await back.llamar('checkin_canjear', { p_codigo: String(est.codigo.valor) }, '198.51.100.99');
  if (conFoto) {
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7)]).toString('base64'); // lo que revisa el script es la firma del archivo
    const r = await fetch(`${back.url}/apps-script/exec`, { method: 'POST', body: JSON.stringify({ ticket: ses.foto.ticket, nombre: datos.nombre ?? 'Ana María', apellido: datos.apellido ?? 'Pérez García', imagen: jpg }) }).then((x) => x.json());
    if (!r.ok) throw new Error('no se pudo subir la foto del huésped: ' + JSON.stringify(r));
  }
  const env = await back.llamar('checkin_enviar', { p_token: ses.token, p_idioma: 'es', p_acepta: true, p_datos: { nombre: 'Ana María', apellido: 'Pérez García', email: 'ana@correo.com', telefono: '+541155551234', nacionalidad: 'Argentina', localidad: 'Capital Federal', domicilio: 'Av. Corrientes 1234 5° B', doc_tipo: 'DNI', doc_numero: '30123456', ...datos } }, '198.51.100.99');
  if (!env.ok) throw new Error('no se pudo cargar el huésped: ' + JSON.stringify(env));
}
const menuVisible = (page) => page.getByRole('link', { name: 'Realizar check-in' }).isVisible().catch(() => false);
async function entrarAdmin(page, destino = '#/admin') {
  await page.goto(BASE + destino);
  await page.locator('input[name=clave]').fill(CLAVE_ADMIN);
  await page.getByRole('button', { name: 'Entrar' }).click();
}
async function configurar(cambios) {
  const campos = Object.keys(cambios).map((k, i) => `${k} = $${i + 1}`).join(', ');
  await back.sql(`update private.checkin_config set ${campos} where id = 1`, Object.values(cambios));
}
const sql1 = async (sql, p) => (await back.sql(sql, p))[0];
const DATOS = { nombre: 'Ana María', apellido: 'Pérez García', email: 'Ana@Correo.com', telefono: '11 5555-1234', localidad: 'Capital Federal', domicilio: 'Av. Corrientes 1234 5° B', doc_numero: '30.123.456' };

async function completarFormulario(page, d = DATOS, { tipo = 'DNI', nacionalidad = 'Argentina' } = {}) {
  await page.getByLabel('Nombre', { exact: true }).fill(d.nombre);
  await page.getByLabel('Apellido', { exact: true }).fill(d.apellido);
  await page.getByLabel('Email', { exact: true }).fill(d.email);
  await page.getByLabel('Teléfono', { exact: true }).fill(d.telefono);
  await page.getByLabel('Nacionalidad', { exact: true }).selectOption({ label: nacionalidad });
  await page.getByLabel('Localidad', { exact: true }).fill(d.localidad);
  await page.getByLabel('Domicilio', { exact: true }).fill(d.domicilio);
  await page.getByLabel('Tipo de documento', { exact: true }).selectOption(tipo);
  await page.getByLabel('Número de documento', { exact: true }).fill(d.doc_numero);
}
// Recepción tiene dos pestañas: Código (#/recepcion) y Huéspedes (#/recepcion/huespedes).
const verPlanilla = (page) => page.goto(BASE + '#/recepcion/huespedes');
const verCodigo = (page) => page.goto(BASE + '#/recepcion');
async function codigoDeRecepcion(rec) {
  if (!(await rec.locator('.codigo-grande').count())) await verCodigo(rec);
  await rec.locator('.codigo-grande:not(.generando)').waitFor();
  return (await rec.locator('.codigo-grande').innerText()).replace(/\D/g, '');
}
async function ingresarCodigo(page, codigo) {
  await page.locator('#registro-codigo').fill(codigo);
}
async function recepcionLogin(page, vista = 'codigo') {
  await page.goto(BASE + (vista === 'huespedes' ? '#/recepcion/huespedes' : '#/recepcion'));
  await page.locator('input[name=clave]').fill(CLAVE_RECEPCION);
  await page.getByRole('button', { name: 'Entrar' }).click();
}
const jpegBase64 = (page) => page.evaluate(async () => {
  const c = document.createElement('canvas'); c.width = 900; c.height = 600;
  const x = c.getContext('2d'); x.fillStyle = '#d68b61'; x.fillRect(0, 0, 900, 600); x.fillStyle = '#fff'; x.font = '60px sans-serif'; x.fillText('DNI de prueba', 80, 300);
  return c.toDataURL('image/jpeg', 0.9).split(',')[1];
});

// Anotación que deja el formulario mientras se saca o se prepara la foto (para avisar si el sistema cerró la página) y el aviso.
const MARCA = 'chipre-registro-foto';
const marca = (page) => page.evaluate((k) => { try { return JSON.parse(sessionStorage.getItem(k)); } catch { return null; } }, MARCA);
const AVISO = 'La página se cerró mientras elegías la foto';
const aviso = (page) => page.getByText(AVISO);

// =====================================================================
await seccion('1. Con el check-in apagado la guía queda como estaba', async () => {
  await reiniciar();
  const { ctx, page, errores } = await contexto();
  await page.goto(BASE);
  await page.locator('.tile').first().waitFor();
  ok((await page.locator('.tile').count()) === 12, 'el menú sigue teniendo sus 12 botones');
  await espera(600);
  ok(!(await menuVisible(page)), 'el botón "Realizar check-in" NO aparece con el check-in apagado');
  ok(await page.getByRole('link', { name: 'Términos y condiciones' }).isVisible(), 'el link de Términos sigue');
  await page.goto(BASE + '#/registro');
  await page.getByText('El check-in digital no está disponible').waitFor();
  ok(true, 'entrando directo a #/registro avisa que no está disponible');
  const r = await fetch(`${back.url}/rest/v1/rpc/checkin_canjear`, { method: 'POST', body: JSON.stringify({ p_codigo: '123456' }) }).then((x) => x.json());
  ok(r.ok === false && r.error === 'no_disponible', 'la base rechaza los códigos mientras está apagado');
  await page.goto(BASE + '#/recepcion');
  await page.locator('input[name=clave]').fill('lo-que-sea');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.getByText('Clave incorrecta').waitFor();
  ok(true, 'recepción sin clave cargada no deja entrar');
  ok(errores.length === 0, 'sin errores en la consola ' + errores.join('|'));
  await ctx.close();
});

await seccion('2. Admin general: inicio, editor de la guía (sin cambios) y huéspedes', async () => {
  await reiniciar();
  const { ctx, page, errores } = await contexto();
  await page.goto(BASE + '#/admin');
  await page.locator('input[name=clave]').fill('mala-clave');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.getByText('Clave incorrecta').waitFor();
  ok(true, 'clave de admin incorrecta: no entra');
  await page.locator('input[name=clave]').fill(CLAVE_ADMIN);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.getByRole('heading', { name: 'Inicio', exact: true }).waitFor();
  ok((await page.locator('nav.tabs-personal a').count()) === 5 && await page.locator('nav.tabs-personal').getByRole('button', { name: 'Más' }).isVisible(), 'Inicio del dueño conserva sus cinco accesos y el menú Más');
  await captura(page, '20-admin-inicio');

  await page.locator('nav.tabs-personal').getByRole('button', { name: 'Más' }).click();
  await page.getByRole('dialog', { name: 'Más' }).getByRole('link', { name: 'Editar la guía' }).click();
  await page.locator('.barra-personal').waitFor();
  await page.locator('.tile-wrap').first().waitFor();
  ok(await page.locator('.tile-wrap').count() >= 12, 'el editor de la landing es el de siempre (12 botones con sus cajas)');
  const caja = page.locator('.caja textarea').first();
  await caja.fill('¿Qué necesitás hoy?');
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await hasta(async () => ((await back.sql('select data -> \'menu\' ->> \'titulo\' as t from public.contenido where id = 1'))[0].t) === '¿Qué necesitás hoy?');
  ok((await sql1(`select data -> 'menu' ->> 'titulo' as t from public.contenido where id = 1`)).t === '¿Qué necesitás hoy?', 'guardar un texto del editor sigue funcionando');
  ok(await page.getByText('Este botón les aparece a los huéspedes solo cuando el check-in digital está encendido').isVisible(), 'el editor muestra el botón nuevo con su caja de texto');
  await captura(page, '21-admin-editor-menu');
  await page.getByRole('link', { name: /Realizar check-in/ }).click();
  await page.getByText('Acá cambiás los textos del check-in').waitFor();
  ok((await page.locator('.caja').count()) >= 30, 'tocando el botón en el editor se abren los textos del check-in para editarlos');
  await page.getByRole('link', { name: /Menú/ }).first().click();
  await page.locator('.tile-wrap').first().waitFor();
  await page.locator('.barra-personal').getByRole('link', { name: 'Inicio' }).click();
  await page.getByRole('heading', { name: 'Inicio', exact: true }).waitFor();
  ok(true, 'el link "Inicio" vuelve al inicio del admin');

  await page.goto(BASE + '#/admin/wifi');
  await page.locator('.barra-personal').waitFor();
  ok((await page.locator('.caja').count()) > 3, 'los links viejos (#/admin/wifi) siguen abriendo el editor');
  await page.goto(BASE + '#/admin/editar/datos');
  await page.getByRole('heading', { name: 'Datos generales' }).waitFor();
  ok(true, 'y #/admin/editar/datos abre Datos generales');

  await page.goto(BASE + '#/admin/ajustes');
  await page.getByRole('heading', { name: 'Ajustes', exact: true }).waitFor();
  await page.getByText('Configuración del check-in').click(); // los ajustes vienen plegados dentro de Más → Ajustes
  await page.locator('#cfg-activo').waitFor();
  ok((await page.locator('#cfg-codigo_seg').inputValue()) === '15' && (await page.locator('#cfg-usos_max').inputValue()) === '3', 'configuración con los valores iniciales (15 s, 3 personas)');
  ok((await page.locator('#cfg-edicion_min').inputValue()) === '10', 'edición de recepción: 10 minutos');
  await page.locator('#cfg-codigo_seg').fill('2');
  await page.locator('#cfg-activo').selectOption('si');
  await page.getByRole('button', { name: 'Guardar configuración' }).click();
  await page.getByText(/poné un número entre 5 y 300/).waitFor();
  ok(true, 'un valor fuera de rango se avisa antes de guardar');
  await page.locator('#cfg-codigo_seg').fill('120');
  await page.locator('#cfg-usos_max').fill('3');
  await page.getByRole('button', { name: 'Guardar configuración' }).click();
  await page.getByText('Configuración guardada.').waitFor();
  const cfg = await sql1('select activo, codigo_seg, usos_max from private.checkin_config where id = 1');
  ok(cfg.activo === true && cfg.codigo_seg === 120, 'la configuración queda guardada en la base');
  await page.goto(BASE + '#/admin/equipo');
  await page.getByRole('heading', { name: 'Equipo', exact: true }).waitFor();
  await page.getByText('Todavía no cargaste a nadie').waitFor();
  await page.getByRole('button', { name: 'Agregar persona' }).click();
  await page.getByLabel('Nombre (como lo ves en la lista)').fill('Recepción');
  await page.locator('#eq-clave').fill('corta');
  await page.getByRole('button', { name: 'Agregar', exact: true }).click();
  ok(await page.locator('#eq-clave').evaluate((el) => !el.validity.valid) && (await sql1('select count(*)::int as n from private.usuarios')).n === 0, 'una clave corta no se puede guardar');
  await page.locator('#eq-clave').fill(CLAVE_RECEPCION);
  await page.getByRole('button', { name: 'Agregar', exact: true }).click();
  await page.getByText('Recepción ya puede entrar con su clave.').waitFor();
  const u = await sql1('select alias, rol, hash_clave from private.usuarios');
  ok(u.alias === 'Recepción' && u.rol === 'recepcion' && u.hash_clave.startsWith('$2'), 'la persona queda guardada con su clave encriptada');
  await captura(page, '22-admin-equipo', { fullPage: true });
  await captura(page, '22-admin-huespedes-config', { fullPage: true });
  ok(errores.length === 0, 'sin errores en la consola ' + errores.join('|'));
  await ctx.close();
});

let codigoRota = null;
await seccion('3. Check-in completo: recepción muestra el código, el huésped lo carga y recepción ve la fila', async () => {
  const rec = await contexto({ viewport: { width: 390, height: 844 } });
  const hue = await contexto();
  await recepcionLogin(rec.page);
  const codigo = await codigoDeRecepcion(rec.page);
  ok(/^\d{6}$/.test(codigo), `recepción muestra un código de 6 números (${codigo})`);
  ok(/Usado 0 de 3/.test(await rec.page.locator('.codigo-meta').innerText()), 'indica cuántas veces se usó (0 de 3)');
  await captura(rec.page, '30-recepcion-codigo');

  await hue.page.goto(BASE);
  await hue.page.getByRole('link', { name: 'Realizar check-in' }).waitFor();
  ok(true, 'con el check-in prendido el botón aparece en el menú');
  const boton = hue.page.getByRole('link', { name: 'Realizar check-in' });
  const caja = await boton.boundingBox();
  ok(caja.y < (await hue.page.locator('.tile').first().boundingBox()).y, 'el botón está ARRIBA de todo: antes del primer cuadradito (Check-in, Wi-Fi…)');
  ok(caja.y < (await hue.page.locator('.link-terminos').boundingBox()).y && caja.y + caja.height < hue.page.viewportSize().height, 'y se ve sin bajar la pantalla');
  ok((await hue.page.getByRole('link', { name: 'Realizar check-in' }).count()) === 1, 'hay un solo botón en el menú (no quedó repetido abajo)');
  await sinDesborde(hue.page, 'menú con el botón nuevo');
  await captura(hue.page, '10-menu-con-boton', { fullPage: true });
  // Si tocan «Check-in» (la información) en vez de «Realizar check-in», el botón también está ahí, arriba de todo.
  await hue.page.locator('a.tile', { hasText: /^Check-in$/ }).click();
  await hue.page.getByRole('link', { name: 'Realizar check-in' }).waitFor();
  const enInfo = await hue.page.getByRole('link', { name: 'Realizar check-in' }).boundingBox();
  ok(enInfo.y < (await hue.page.locator('.big').boundingBox()).y, 'dentro de «Check-in» también está el botón «Realizar check-in», arriba de la información');
  await captura(hue.page, '10b-checkin-info-con-boton');
  await hue.page.goto(BASE);
  await hue.page.getByRole('link', { name: 'Realizar check-in' }).waitFor();
  await hue.page.getByRole('link', { name: 'Realizar check-in' }).click();
  await hue.page.locator('#registro-codigo').waitFor();
  await sinDesborde(hue.page, 'pantalla del código');
  await captura(hue.page, '11-codigo');

  await ingresarCodigo(hue.page, '000000');
  await hue.page.getByText('El código no es correcto o ya venció').waitFor();
  ok(true, 'código equivocado: mensaje claro');
  await hasta(() => hue.page.evaluate(() => document.activeElement?.id === 'registro-codigo'), 3000);
  ok(await hue.page.evaluate(() => document.activeElement?.id === 'registro-codigo'), 'tras un código equivocado el cursor vuelve al campo para escribir de nuevo');
  await ingresarCodigo(hue.page, codigo);
  await hue.page.getByRole('heading', { name: 'Tus datos' }).waitFor();
  ok(true, 'código correcto: abre el formulario');
  ok(/Te quedan 29:|Te quedan 30:/.test(await hue.page.locator('.chip.tiempo').innerText()), 'cuenta regresiva de ~30 minutos');
  await sinDesborde(hue.page, 'formulario');
  await captura(hue.page, '12-formulario', { fullPage: true });
  // escribir despacio no pierde letras ni el foco (el formulario se redibuja cada segundo por la cuenta regresiva)
  const mail = hue.page.getByLabel('Email', { exact: true });
  await mail.click();
  await hue.page.keyboard.type('maria.lucia@correo.com', { delay: 200 });
  ok((await mail.inputValue()) === 'maria.lucia@correo.com' && await enfocado(hue.page, 'email'), 'escribiendo despacio en el formulario no se pierden letras ni el foco (5 segundos)');
  await mail.fill('');

  // datos inválidos
  await hue.page.getByRole('button', { name: 'Enviar formulario' }).click();
  await hue.page.getByText('Revisá los campos marcados en rojo').waitFor();
  ok((await hue.page.locator('.campo.error').count()) >= 7, 'formulario vacío: marca los campos con error');
  await sinDesborde(hue.page, 'formulario con errores');
  await captura(hue.page, '13-formulario-errores', { fullPage: true });
  await completarFormulario(hue.page, { ...DATOS, telefono: '12345', doc_numero: '12' });
  await hue.page.getByRole('button', { name: 'Enviar formulario' }).click();
  ok(await hue.page.getByText('Ese teléfono no parece válido').isVisible(), 'teléfono que no es válido: se rechaza');
  ok(await hue.page.getByText('El DNI tiene 7 u 8 números').isVisible(), 'DNI con pocos números: se rechaza');
  await hue.page.getByLabel('Teléfono', { exact: true }).fill('11 5555-1234');
  await hue.page.getByLabel('Número de documento', { exact: true }).fill('30.123.456');
  await hue.page.getByRole('button', { name: 'Enviar formulario' }).click();
  await hue.page.getByText('Tenés que aceptar para poder enviar').waitFor();
  ok(true, 'sin aceptar los términos no se envía');
  await hue.page.getByLabel(/Acepto que el hotel/).check();

  // cambio de tipo de documento
  await hue.page.getByLabel('Tipo de documento', { exact: true }).selectOption('Pasaporte');
  await hue.page.getByLabel('Número de documento', { exact: true }).fill('ab 123456');
  await hue.page.getByLabel('Tipo de documento', { exact: true }).selectOption('DNI');
  await hue.page.getByLabel('Número de documento', { exact: true }).fill('30.123.456');

  await hue.page.getByRole('button', { name: 'Enviar formulario' }).click();
  await hue.page.getByRole('heading', { name: '¡Check-in realizado!' }).waitFor();
  ok(true, 'envío correcto: pantalla "Check-in realizado"');
  await captura(hue.page, '14-exito');
  ok(!(await hue.page.getByText('Pérez').count()), 'la pantalla final no muestra datos personales');
  const fila = await sql1(`select datos, habitacion, idioma, consentimiento from private.checkins order by id desc limit 1`);
  ok(fila.datos.telefono === '+541155551234' && fila.datos.email === 'ana@correo.com' && fila.datos.doc_numero === '30123456' && fila.datos.doc_tipo === 'DNI', 'en la base queda normalizado (teléfono +54…, email en minúsculas, DNI sin puntos)');
  ok(fila.habitacion === null && fila.consentimiento.aceptado === true, 'sin habitación y con la aceptación registrada');
  await hue.page.waitForURL(/#\/$/, { timeout: 10000 });
  await hue.page.locator('.tile').first().waitFor();
  ok(true, 'a los pocos segundos vuelve solo al menú de la guía');
  ok(await hue.page.evaluate(() => sessionStorage.getItem('chipre-registro') === null), 'no quedan datos del huésped guardados en el navegador');

  // recepción ve la fila
  await verPlanilla(rec.page);
  await rec.page.locator('.planilla tbody tr').first().waitFor({ timeout: 8000 });
  ok(/Pérez García/.test(await rec.page.locator('.planilla tbody tr').first().innerText()), 'recepción ve al huésped en la planilla (se actualiza sola)');
  ok(await rec.page.locator('.planilla tbody tr').first().locator('.pendiente').isVisible(), 'figura "Sin asignar" en la habitación');
  await hasta(async () => /\+54 11 5555 1234/.test(await rec.page.locator('.planilla tbody tr').first().innerText()), 5000); // la librería de teléfonos carga aparte
  ok(/\+54 11 5555 1234/.test(await rec.page.locator('.planilla tbody tr').first().innerText()), 'el teléfono se muestra con formato internacional');
  await sinDesborde(rec.page, 'recepción con la planilla (celular)');
  await captura(rec.page, '31-recepcion-planilla', { fullPage: true });
  ok(await rec.page.locator('.planilla tbody tr').first().locator('.hab-boton').isVisible(), 'la habitación se puede tocar desde la columna fija (sin deslizar la planilla)');

  // recepción asigna la habitación y corrige un dato
  await rec.page.getByRole('button', { name: /Editar/ }).first().click();
  await rec.page.getByRole('dialog').waitFor();
  ok(/Podés editar durante (9|10):/.test(await rec.page.locator('.nota-tiempo').innerText()), 'muestra cuánto tiempo queda para editar (≈10 min)');
  await hasta(async () => (await rec.page.getByRole('dialog').getByLabel('Teléfono', { exact: true }).inputValue()) !== '+541155551234');
  ok((await rec.page.getByRole('dialog').getByLabel('Teléfono', { exact: true }).inputValue()) === '011 5555-1234', 'al editar el teléfono se ve en formato local (011 5555-1234), no como +541155551234');
  await captura(rec.page, '32-recepcion-edicion');
  ok(await enfocado(rec.page, 'habitacion'), 'al abrir la edición el cursor ya está en Habitación (todavía sin habitación)');
  await rec.page.keyboard.type('204', { delay: 900 });
  ok((await rec.page.getByRole('dialog').getByLabel('Habitación', { exact: true }).inputValue()) === '204' && await enfocado(rec.page, 'habitacion'), 'escribir la habitación despacio no pierde el foco ni los números (la ventana se redibuja cada segundo)');
  await rec.page.waitForTimeout(3500);
  ok(await enfocado(rec.page, 'habitacion'), 'ni cuando la pantalla de recepción se actualiza sola (consulta a la base cada 3 segundos)');
  ok((await rec.page.getByRole('button', { name: 'Guardar cambios' }).isVisible()), 'el botón "Guardar cambios" queda siempre a la vista');
  await rec.page.getByRole('dialog').getByLabel('Localidad', { exact: true }).fill('Buenos Aires');
  await rec.page.getByRole('button', { name: 'Guardar cambios' }).click();
  await rec.page.getByRole('dialog').waitFor({ state: 'hidden' });
  await hasta(() => rec.page.evaluate(() => document.activeElement?.classList.contains('hab-boton')), 3000);
  ok(await rec.page.evaluate(() => document.activeElement?.classList.contains('hab-boton')), 'al cerrarse la ventana el foco vuelve al botón que la abrió');
  await hasta(async () => /204/.test(await rec.page.locator('.planilla tbody tr').first().innerText()));
  ok(/204/.test(await rec.page.locator('.planilla tbody tr').first().innerText()), 'la habitación aparece en la planilla');
  ok((await sql1('select habitacion, datos ->> \'localidad\' as l, editado_por from private.checkins order by id desc limit 1')).l === 'Buenos Aires', 'la corrección de recepción quedó guardada');
  ok(!(await rec.page.locator('.planilla tbody tr').first().locator('.pendiente').count()), 'ya no dice "Sin asignar"');

  // habitación inválida
  await rec.page.getByRole('button', { name: /Editar/ }).first().click();
  await rec.page.getByRole('dialog').getByLabel('Habitación', { exact: true }).fill('<b>');
  await rec.page.getByRole('button', { name: 'Guardar cambios' }).click();
  await rec.page.getByText('La habitación puede tener hasta 12 letras o números').first().waitFor();
  ok(true, 'habitación inválida: se avisa');
  await rec.page.keyboard.press('Escape');
  ok(rec.errores.length === 0 && hue.errores.length === 0, 'sin errores en la consola ' + [...rec.errores, ...hue.errores].join('|'));
  await rec.ctx.close();
  await hue.ctx.close();
});

await seccion('4. Un código para varias personas (habitación triple) y límite de usos', async () => {
  await reiniciar();
  await configurar({ activo: true, codigo_seg: 120, usos_max: 3, hash_recepcion: null });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const rec = await contexto();
  await recepcionLogin(rec.page);
  const codigo = await codigoDeRecepcion(rec.page);
  const personas = ['Ana', 'Beto', 'Carla'];
  for (const [i, n] of personas.entries()) {
    const g = await contexto();
    await g.page.goto(BASE + '#/registro');
    await ingresarCodigo(g.page, codigo);
    await g.page.getByRole('heading', { name: 'Tus datos' }).waitFor();
    await completarFormulario(g.page, { ...DATOS, nombre: n, doc_numero: String(30000000 + i) });
    await g.page.getByLabel(/Acepto que el hotel/).check();
    await g.page.getByRole('button', { name: 'Enviar formulario' }).click();
    await g.page.getByRole('heading', { name: '¡Check-in realizado!' }).waitFor();
    await g.ctx.close();
  }
  ok((await sql1('select count(*)::int as n from private.checkins')).n === 3, 'las 3 personas completaron el check-in con el mismo código');
  const cuarta = await contexto();
  await cuarta.page.goto(BASE + '#/registro');
  await ingresarCodigo(cuarta.page, codigo);
  await cuarta.page.getByText('El código no es correcto o ya venció').waitFor();
  ok(true, 'la cuarta persona con el mismo código: rechazada (se gastó)');
  await cuarta.ctx.close();
  await verPlanilla(rec.page);
  await rec.page.locator('.planilla tbody tr').nth(2).waitFor({ timeout: 8000 });
  ok((await rec.page.locator('.planilla tbody tr').count()) === 3, 'recepción ve las 3 filas');
  await hasta(async () => (await codigoDeRecepcion(rec.page)) !== codigo, 8000);
  ok((await codigoDeRecepcion(rec.page)) !== codigo, 'al gastarse, recepción recibe un código nuevo sin tocar nada');
  await captura(rec.page, '33-recepcion-3-huespedes', { fullPage: true });
  // la misma pantalla en una compu
  const desk = await contexto({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  await recepcionLogin(desk.page, 'huespedes');
  await desk.page.locator('.planilla tbody tr').nth(2).waitFor();
  await sinDesborde(desk.page, 'recepción en la compu');
  await captura(desk.page, '35-recepcion-escritorio');
  ok(desk.errores.length === 0, 'sin errores en la consola ' + desk.errores.join('|'));
  await desk.ctx.close();
  await rec.ctx.close();
});

await seccion('5. El código cambia solo y recepción puede pedir uno nuevo', async () => {
  await reiniciar();
  await configurar({ activo: true, codigo_seg: 5, usos_max: 3 });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const rec = await contexto();
  await recepcionLogin(rec.page);
  const a = await codigoDeRecepcion(rec.page);
  ok(await hasta(async () => { const t = await rec.page.locator('.codigo-grande').innerText(); return /\d/.test(t) && t.replace(/\D/g, '') !== a; }, 14000), 'a los 5 segundos el código cambia solo');
  await configurar({ codigo_seg: 120 });
  const b = await codigoDeRecepcion(rec.page);
  await hasta(async () => (await rec.page.locator('.codigo-meta').innerText()).includes('s ·'));
  await rec.page.getByRole('button', { name: /Código nuevo ahora/ }).click();
  ok(await hasta(async () => { const t = (await rec.page.locator('.codigo-grande').innerText()).replace(/\D/g, ''); return t.length === 6 && t !== b; }, 8000), '"Código nuevo ahora" genera otro enseguida');
  const c = (await rec.page.locator('.codigo-grande').innerText()).replace(/\D/g, '');
  const g = await contexto();
  await g.page.goto(BASE + '#/registro');
  await ingresarCodigo(g.page, b);
  await g.page.getByText('El código no es correcto o ya venció').waitFor();
  ok(true, 'el código anterior quedó anulado');
  await ingresarCodigo(g.page, c);
  await g.page.getByRole('heading', { name: 'Tus datos' }).waitFor();
  ok(true, 'el nuevo sí sirve');
  await g.ctx.close();
  await rec.ctx.close();
});

await seccion('6. Ventana de edición: pasados los minutos, recepción ya no edita; el admin sí', async () => {
  await reiniciar();
  await configurar({ activo: true, codigo_seg: 120 });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const rec = await contexto();
  await recepcionLogin(rec.page);
  const codigo = await codigoDeRecepcion(rec.page);
  const g = await contexto();
  await g.page.goto(BASE + '#/registro');
  await ingresarCodigo(g.page, codigo);
  await g.page.getByRole('heading', { name: 'Tus datos' }).waitFor();
  await completarFormulario(g.page);
  await g.page.getByLabel(/Acepto que el hotel/).check();
  await g.page.getByRole('button', { name: 'Enviar formulario' }).click();
  await g.page.getByRole('heading', { name: '¡Check-in realizado!' }).waitFor();
  await g.ctx.close();
  await verPlanilla(rec.page);
  await rec.page.getByRole('button', { name: /Editar/ }).first().waitFor({ timeout: 8000 });
  await back.sql(`update private.checkins set creado = now() - interval '11 minutes'`);
  await rec.page.getByText('Cerrado').first().waitFor({ timeout: 8000 });
  ok(!(await rec.page.getByRole('button', { name: /Editar/ }).count()), 'pasados los 10 minutos desaparece el botón Editar en recepción');
  const r = await fetch(`${back.url}/rest/v1/rpc/recepcion_editar`, { method: 'POST', body: JSON.stringify({ p_clave: CLAVE_RECEPCION, p_id: 1, p_datos: { nombre: 'Hack' }, p_habitacion: '1' }) }).then((x) => x.json());
  ok(r.ok === false, 'y la base también lo rechaza si se intenta igual (' + r.error + ')');

  const adm = await contexto({ viewport: { width: 1280, height: 900 } });
  await entrarAdmin(adm.page, '#/admin/huespedes');
  await adm.page.locator('.planilla tbody tr').first().waitFor();
  ok(/Pérez García/.test(await adm.page.locator('.planilla tbody tr').first().innerText()), 'el admin ve al huésped');
  await adm.page.getByRole('button', { name: /Editar/ }).first().click();
  await adm.page.getByRole('dialog').waitFor();
  ok(!(await adm.page.locator('.nota-tiempo').count()), 'el admin no tiene límite de tiempo');
  const nom = adm.page.getByRole('dialog').getByLabel('Nombre', { exact: true });
  await nom.fill('');
  await nom.click();
  await adm.page.keyboard.type('Anita', { delay: 600 });
  ok((await nom.inputValue()) === 'Anita' && await enfocado(adm.page, 'nombre'), 'admin: escribir despacio en la edición tampoco pierde el foco');
  await adm.page.getByRole('dialog').getByLabel('Habitación', { exact: true }).fill('305');
  await adm.page.getByRole('button', { name: 'Guardar cambios' }).click();
  await adm.page.getByText('Cambios guardados.').waitFor();
  const f = await sql1(`select datos ->> 'nombre' as n, habitacion, editado_por from private.checkins order by id desc limit 1`);
  ok(f.n === 'Anita' && f.habitacion === '305' && f.editado_por === 'admin', 'el admin corrigió nombre y habitación fuera de la ventana');
  await rec.page.getByText('Anita').first().waitFor({ timeout: 8000 });
  ok(true, 'recepción ve el cambio del admin');
  await sinDesborde(adm.page, 'admin: huéspedes');
  // un huésped de otro país: al editar, el teléfono vuelve con el país correcto
  const sesBr = await back.llamar('checkin_canjear', { p_codigo: codigo });
  const envBr = await back.llamar('checkin_enviar', { p_token: sesBr.token, p_idioma: 'pt', p_acepta: true, p_datos: { nombre: 'João', apellido: 'Silva', email: 'joao@exemplo.com.br', telefono: '+5511987654321', nacionalidad: 'Brasil', localidad: 'São Paulo', domicilio: 'Rua Augusta 1500', doc_tipo: 'Pasaporte', doc_numero: 'FZ123456' } });
  ok(envBr.ok === true, 'se carga un huésped brasileño con pasaporte y teléfono +55');
  await adm.page.getByRole('button', { name: 'Actualizar' }).click();
  await adm.page.getByText('Silva').first().waitFor();
  await adm.page.getByRole('button', { name: /Editar a Silva João/ }).click();
  await adm.page.getByRole('dialog').waitFor();
  await hasta(async () => (await adm.page.getByRole('dialog').getByLabel('Teléfono', { exact: true }).inputValue()).startsWith('('), 4000);
  ok((await adm.page.getByRole('dialog').getByLabel('Teléfono', { exact: true }).inputValue()) === '(11) 98765-4321', 'el teléfono brasileño se muestra en su formato local: (11) 98765-4321');
  ok((await adm.page.getByRole('dialog').getByLabel('País del teléfono').inputValue()) === 'BR', 'y el selector de país del teléfono marca Brasil (+55)');
  await adm.page.keyboard.press('Escape');
  await adm.page.getByRole('dialog').waitFor({ state: 'hidden' });
  await captura(adm.page, '23-admin-huespedes', { fullPage: true });

  const buscar = adm.page.getByLabel(/Buscar por nombre/);
  await buscar.click();
  await adm.page.keyboard.type('PEREZ', { delay: 500 });
  ok((await buscar.inputValue()) === 'PEREZ' && await adm.page.evaluate(() => document.activeElement?.id === 'buscar'), 'admin: escribir despacio en el buscador no pierde letras ni el foco (aunque la lista se recargue sola)');
  await hasta(async () => (await adm.page.locator('.planilla tbody tr').count()) === 1);
  ok((await adm.page.locator('.planilla tbody tr').count()) === 1, 'la búsqueda ignora mayúsculas y tildes (PEREZ = Pérez)');
  await adm.page.getByLabel(/Buscar por nombre/).fill('zzzz');
  await adm.page.getByText('No hay huéspedes que coincidan con la búsqueda').waitFor();
  ok(true, 'búsqueda sin resultados: avisa');
  await adm.page.getByLabel(/Buscar por nombre/).fill('');
  await adm.page.getByText('Historial de cambios').click();
  await adm.page.getByText(/editó a un huésped/).first().waitFor();
  ok(true, 'el historial muestra quién cambió qué');
  await adm.ctx.close();
  await rec.ctx.close();
});

await seccion('7. Foto del documento → Drive (simulado) y asistente de conexión', async () => {
  await reiniciar();
  await configurar({ activo: true, codigo_seg: 120 });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);

  // asistente en el admin (el nombre de la foto lleva la hora del hotel: se usa la zona cargada en Datos generales)
  await back.sql(`update public.contenido set data = jsonb_set(data, '{hotel,zonaHoraria}', '"America/Montevideo"') where id = 1`);
  const adm = await contexto({ viewport: { width: 1000, height: 900 } });
  await entrarAdmin(adm.page, '#/admin/huespedes');
  await adm.page.getByText('Conectar Drive para las fotos').click();
  await adm.page.getByLabel('Link de la carpeta de Drive').fill('https://drive.google.com/drive/folders/CARPETA1234567890?usp=sharing');
  const codigo = await adm.page.getByLabel('Código del script').inputValue();
  const secreto = (await sql1('select foto_secreto from private.checkin_config where id = 1')).foto_secreto;
  ok(codigo.includes("CARPETA_ID: 'CARPETA1234567890'") && codigo.includes(`SECRETO: '${secreto}'`) && !codigo.includes('%%'), 'el asistente arma el código del script con la carpeta y la clave ya cargadas');
  ok(await hasta(async () => (await adm.page.getByLabel('Código del script').inputValue()).includes("ZONA: 'America/Montevideo'"), 6000), 'y con la zona horaria que tiene cargada el hotel (America/Montevideo en la prueba)');
  await adm.page.getByLabel('URL de la aplicación web').fill('https://malo.com/x');
  await adm.page.getByRole('button', { name: 'Guardar y probar' }).click();
  await adm.page.getByText(/tiene que terminar en \/exec/).waitFor();
  ok(true, 'una URL que no es de Google Apps Script se rechaza');
  await sinDesborde(adm.page, 'admin: asistente de Drive');
  await captura(adm.page, '24-admin-conectar-drive', { fullPage: true });
  // la base solo acepta direcciones de Google; para la prueba se apunta al script simulado
  await configurar({ foto_url: `${back.url}/apps-script/exec` });
  await adm.ctx.close();

  const rec = await contexto();
  await recepcionLogin(rec.page);
  const cod = await codigoDeRecepcion(rec.page);
  const g = await contexto();
  await g.page.goto(BASE + '#/registro');
  await ingresarCodigo(g.page, cod);
  await g.page.getByRole('heading', { name: 'Tus datos' }).waitFor();
  ok(await g.page.getByText('Foto del documento').isVisible(), 'con Drive conectado aparece el área de la foto');
  ok(await g.page.getByRole('button', { name: /Sacar foto/ }).isVisible() && await g.page.getByRole('button', { name: /Elegir de la galería/ }).isVisible(), 'con los botones "Sacar foto" y "Elegir de la galería"');
  ok((await g.page.locator('input[type=file]:visible').count()) === 0, 'los selectores de archivo del navegador quedan ocultos (solo se ven los dos botones)');
  await g.page.getByText('Foto del documento').scrollIntoViewIfNeeded();
  await captura(g.page, '15b-formulario-foto-vacia');
  await sinDesborde(g.page, 'formulario con foto');
  await completarFormulario(g.page);
  await g.page.getByLabel(/Acepto que el hotel/).check();
  // archivo que no es imagen
  await g.page.locator('input[type=file]').nth(1).setInputFiles({ name: 'cosa.txt', mimeType: 'text/plain', buffer: Buffer.from('hola') });
  await g.page.getByText(/No pudimos usar ese archivo/).waitFor();
  ok(true, 'un archivo que no es imagen se rechaza');
  const b64 = await jpegBase64(g.page);
  await g.page.locator('input[type=file]').nth(1).setInputFiles({ name: 'dni.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') });
  await g.page.locator('.foto-prev').waitFor();
  ok(true, 'la foto elegida se ve en una vista previa');
  await captura(g.page, '15-formulario-con-foto', { fullPage: true });
  await g.page.getByRole('button', { name: 'Quitar foto' }).click();
  ok(!(await g.page.locator('.foto-prev').count()), 'se puede quitar la foto');
  await g.page.locator('input[type=file]').nth(0).setInputFiles({ name: 'camara.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') });
  await g.page.locator('.foto-prev').waitFor();
  await g.page.getByRole('button', { name: 'Enviar formulario' }).click();
  await g.page.getByRole('heading', { name: '¡Check-in realizado!' }).waitFor({ timeout: 15000 });
  ok(true, 'envía el formulario con la foto');
  const drive = await fetch(`${back.url}/__test/drive`).then((x) => x.json());
  ok(drive.length === 1 && /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}_Perez-Garcia_Ana-Maria\.jpg$/.test(drive[0].nombre) && drive[0].mime === 'image/jpeg', 'la foto quedó en Drive con fecha, hora y nombre: ' + drive[0]?.nombre);
  ok(drive[0].bytes < 900 * 1024, 'y pesa poco (' + Math.round(drive[0].bytes / 1024) + ' KB)');
  const fila = await sql1('select foto_id, foto_nombre from private.checkins order by id desc limit 1');
  ok(fila.foto_id === drive[0].id && fila.foto_nombre === drive[0].nombre, `en la base solo quedó el id y el nombre del archivo (la imagen no está en la base) ${JSON.stringify(fila)} vs ${JSON.stringify(drive[0].id)}`);
  const peso = await sql1(`select pg_column_size(datos) as d from private.checkins order by id desc limit 1`);
  ok(peso.d < 1000, 'la fila del huésped pesa menos de 1 KB');
  await verPlanilla(rec.page);
  await rec.page.locator('.ver-foto').first().waitFor({ timeout: 8000 });
  ok((await rec.page.locator('.ver-foto').first().getAttribute('href')) === `https://drive.google.com/file/d/${drive[0].id}/view`, 'recepción ve el link "Ver foto" que abre Drive');
  await captura(rec.page, '34-recepcion-con-foto', { fullPage: true });
  await g.ctx.close();

  // foto obligatoria
  await configurar({ foto_modo: 'obligatoria' });
  await back.sql('update private.checkin_codigo set usos = 0 where id = 1');
  const cod2 = await codigoDeRecepcion(rec.page);
  const g2 = await contexto();
  await g2.page.goto(BASE + '#/registro');
  await ingresarCodigo(g2.page, cod2);
  await g2.page.getByRole('heading', { name: 'Tus datos' }).waitFor();
  await completarFormulario(g2.page, { ...DATOS, doc_numero: '30999888' });
  await g2.page.getByLabel(/Acepto que el hotel/).check();
  await g2.page.getByRole('button', { name: 'Enviar formulario' }).click();
  await g2.page.getByText('Falta la foto del documento').first().waitFor();
  ok(true, 'con la foto obligatoria no deja enviar sin foto');
  const r = await fetch(`${back.url}/rest/v1/rpc/checkin_enviar`, { method: 'POST', body: JSON.stringify({ p_token: 'x', p_datos: {}, p_idioma: 'es', p_acepta: true }) }).then((x) => x.json());
  ok(r.ok === false, 'y la base tampoco acepta saltearse la sesión');
  await g2.ctx.close();

  // si Drive falla: se puede reintentar o enviar sin foto (cuando es opcional)
  await configurar({ foto_modo: 'opcional', foto_url: `${back.url}/apps-script/no-existe` });
  await back.sql('update private.checkin_codigo set usos = 0 where id = 1');
  const g3 = await contexto();
  await g3.page.goto(BASE + '#/registro');
  await ingresarCodigo(g3.page, await codigoDeRecepcion(rec.page));
  await g3.page.getByRole('heading', { name: 'Tus datos' }).waitFor();
  await completarFormulario(g3.page, { ...DATOS, doc_numero: '30555444' });
  await g3.page.getByLabel(/Acepto que el hotel/).check();
  await g3.page.locator('input[type=file]').nth(1).setInputFiles({ name: 'dni.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') });
  await g3.page.getByRole('button', { name: 'Enviar formulario' }).click();
  await g3.page.getByText(/No pudimos subir la foto/).waitFor({ timeout: 20000 });
  ok(true, 'si Drive no responde se avisa claramente');
  await g3.page.getByRole('button', { name: 'Enviar sin foto' }).click();
  await g3.page.getByRole('heading', { name: '¡Check-in realizado!' }).waitFor();
  ok((await sql1('select count(*)::int as n from private.checkins')).n === 2 && (await sql1('select foto_id from private.checkins order by id desc limit 1')).foto_id === null, 'y se puede enviar el formulario sin foto');
  await g3.ctx.close();
  await rec.ctx.close();
});

await seccion('8. Sesión: se retoma al recargar y vence a los 30 minutos', async () => {
  await reiniciar();
  await configurar({ activo: true, codigo_seg: 120 });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const rec = await contexto();
  await recepcionLogin(rec.page);
  const codigo = await codigoDeRecepcion(rec.page);
  const g = await contexto();
  await g.page.goto(BASE + '#/registro');
  await ingresarCodigo(g.page, codigo);
  await g.page.getByRole('heading', { name: 'Tus datos' }).waitFor();
  await g.page.getByLabel('Nombre', { exact: true }).fill('Lucía');
  await g.page.getByLabel(/Acepto que el hotel/).check();
  await g.page.reload();
  await g.page.getByRole('heading', { name: 'Tus datos' }).waitFor();
  ok((await g.page.getByLabel('Nombre', { exact: true }).inputValue()) === 'Lucía', 'al recargar sigue en el formulario y conserva lo escrito');
  await back.sql(`update private.checkin_sesiones set vence = now() - interval '1 minute'`);
  await g.page.reload();
  await g.page.getByLabel(/Código de 6 números/).waitFor();
  ok(true, 'con la sesión vencida vuelve a pedir el código');
  // vence mientras completa
  await back.sql('update private.checkin_codigo set usos = 0 where id = 1');
  await ingresarCodigo(g.page, await codigoDeRecepcion(rec.page));
  await g.page.getByRole('heading', { name: 'Tus datos' }).waitFor();
  await back.sql(`update private.checkin_sesiones set vence = now() - interval '1 second'`);
  await completarFormulario(g.page);
  await g.page.getByLabel(/Acepto que el hotel/).check();
  await g.page.getByRole('button', { name: 'Enviar formulario' }).click();
  await g.page.getByText('Se terminó el tiempo para completar el formulario').waitFor();
  ok(true, 'si la sesión venció al enviar: avisa que pida otro código');
  ok((await sql1('select count(*)::int as n from private.checkins')).n === 0, 'y no se guardó nada');
  await g.ctx.close();
  await rec.ctx.close();
});

await seccion('9. Seguridad de la base', async () => {
  await reiniciar();
  const intento = async (sql) => { try { await back.exec(`begin; set local role anon; ${sql}; rollback;`); return null; } catch (e) { await back.exec('rollback').catch(() => {}); return String(e.message); } };
  ok(/permission denied/.test(await intento('select * from private.checkins') ?? ''), 'anónimo no puede leer los huéspedes directo');
  ok(/permission denied/.test(await intento('select * from private.checkin_config') ?? ''), 'ni la configuración (con la clave del script)');
  ok(/permission denied/.test(await intento('select private.codigo_vigente()') ?? ''), 'ni llamar a las funciones internas');
  ok(/permission denied/.test(await intento(`update private.checkins set habitacion = 'x'`) ?? ''), 'ni modificar nada');
  const publicas = await back.sql(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prosecdef and has_function_privilege('anon', p.oid, 'execute') order by 1`);
  const esperadas = ['admin_checkin_auditoria', 'admin_checkin_clave_recepcion', 'admin_checkin_config', 'admin_checkin_config_guardar', 'admin_equipo', 'admin_equipo_guardar', 'admin_foto_permiso', 'admin_foto_quitar', 'admin_fotos', 'admin_huesped_editar', 'admin_huespedes', 'admin_medios_pago', 'admin_medios_pago_guardar', 'admin_sesion_cerrar', 'admin_sesiones', 'cambiar_clave', 'checkin_canjear', 'checkin_enviar', 'checkin_estado', 'checkin_foto_registrar', 'checkin_sesion', 'guardar_contenido', 'recepcion_codigo_nuevo', 'recepcion_editar', 'recepcion_entrar', 'recepcion_estado', 'recepcion_foto_permiso', 'recepcion_fotos', 'sesion_cerrar', 'sesion_entrar', 'sesion_estado', 'verificar_clave'];
  ok(JSON.stringify(publicas.map((p) => p.proname)) === JSON.stringify(esperadas), 'las únicas funciones que puede llamar un anónimo son las previstas (' + publicas.length + ')');
  // todas las funciones expuestas rechazan claves malas
  for (const [fn, args] of [['admin_huespedes', { p_clave: 'x' }], ['admin_checkin_config', { p_clave: 'x' }], ['recepcion_estado', { p_clave: 'x' }], ['admin_checkin_auditoria', { p_clave: 'x' }]]) {
    const r = await back.llamar(fn, args, `198.51.100.${Math.floor(Math.random() * 200)}`);
    ok(r.ok === false && r.error === 'clave_incorrecta', `${fn} rechaza una clave incorrecta`);
  }
  // frenos por IP
  let ultimo;
  for (let i = 0; i < 9; i += 1) ultimo = await back.llamar('recepcion_entrar', { p_clave: 'mala' }, '198.51.100.250');
  ok(ultimo.error === 'demasiados_intentos', 'la clave de recepción se frena tras varios intentos fallidos desde la misma IP');
  const otraIp = await back.llamar('recepcion_entrar', { p_clave: 'mala' }, '198.51.100.251');
  ok(otraIp.error === 'clave_incorrecta', 'y otra IP no queda bloqueada');
  await configurar({ activo: true });
  let r;
  for (let i = 0; i < 7; i += 1) r = await back.llamar('checkin_canjear', { p_codigo: '000000' }, '198.51.100.240');
  ok(r.error === 'demasiados_intentos', 'los códigos al azar se frenan (6 intentos por minuto por IP)');
});

await seccion('10. Modo desarrollo (React en modo estricto, como con npm run dev / npm run local)', async () => {
  await reiniciar();
  await configurar({ activo: true, codigo_seg: 120 });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const est = await back.llamar('recepcion_estado', { p_clave: CLAVE_RECEPCION });
  const ses = await back.llamar('checkin_canjear', { p_codigo: String(est.codigo.valor) });
  await back.llamar('checkin_enviar', { p_token: ses.token, p_idioma: 'es', p_acepta: true, p_datos: { nombre: 'Ana María', apellido: 'Pérez García', email: 'ana@correo.com', telefono: '+541155551234', nacionalidad: 'Argentina', localidad: 'Capital Federal', domicilio: 'Av. Corrientes 1234 5° B', doc_tipo: 'DNI', doc_numero: '30123456' } });
  const dev = spawn('npx', ['vite', '--port', String(PUERTO_DEV), '--strictPort'], {
    cwd: raiz, stdio: 'ignore', env: { ...process.env, VITE_SUPABASE_URL: `http://localhost:${PUERTO_BACK}`, VITE_SUPABASE_KEY: 'local-key' }
  });
  try {
    ok(await hasta(() => fetch(`http://localhost:${PUERTO_DEV}/`).then((r) => r.ok).catch(() => false), 40000, 500), 'el servidor de desarrollo arranca');
    // un celular de verdad: toca con el dedo
    const rec = await contexto({ hasTouch: true, isMobile: true });
    rec.page.setDefaultTimeout(40000);
    await rec.page.goto(`http://localhost:${PUERTO_DEV}/#/recepcion`);
    await rec.page.locator('input[name=clave]').fill(CLAVE_RECEPCION);
    await rec.page.getByRole('button', { name: 'Entrar' }).click();
    await rec.page.getByText('Código para el huésped').first().waitFor();
    await rec.page.goto(`http://localhost:${PUERTO_DEV}/#/recepcion/huespedes`);
    await rec.page.locator('.planilla tbody tr').first().waitFor();
    await rec.page.locator('.hab-boton').first().tap();
    await rec.page.getByRole('dialog').waitFor();
    ok(await enfocado(rec.page, 'habitacion'), 'en desarrollo: al tocar "Sin asignar" se abre la ventana con el cursor en Habitación');
    await rec.page.keyboard.type('306', { delay: 800 });
    ok((await rec.page.getByRole('dialog').getByLabel('Habitación', { exact: true }).inputValue()) === '306' && await enfocado(rec.page, 'habitacion'), 'en desarrollo: se escribe la habitación despacio sin perder el foco');
    await rec.page.getByRole('button', { name: 'Guardar cambios' }).tap();
    await rec.page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 10000 });
    ok(true, 'en desarrollo: tocar "Guardar cambios" cierra la ventana (no se queda en "Guardando…")');
    await hasta(async () => /306/.test(await rec.page.locator('.planilla tbody tr').first().innerText()), 10000);
    ok(/306/.test(await rec.page.locator('.planilla tbody tr').first().innerText()), 'en desarrollo: la planilla muestra enseguida la habitación guardada');
    ok(rec.errores.filter((e) => !/Failed to load resource|ERR_FAILED/.test(e)).length === 0, 'sin errores en la consola ' + rec.errores.join('|'));
    await rec.ctx.close();
  } finally {
    dev.kill();
  }
});

await seccion('11. Medio de pago: recepción lo elige y el dueño edita la lista', async () => {
  await reiniciar();
  await configurar({ activo: true, codigo_seg: 300, usos_max: 20 });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  await huespedPorApi({ nombre: 'Ana', apellido: 'Uno', doc_numero: '30000001' });
  await huespedPorApi({ nombre: 'Beto', apellido: 'Dos', doc_numero: '30000002' });
  await huespedPorApi({ nombre: 'Carla', apellido: 'Tres', doc_numero: '30000003' });
  const medioDe = async (apellido) => (await sql1(`select m.nombre from private.checkins k join private.medios_pago m on m.id = k.medio_pago_id where k.datos ->> 'apellido' = $1`, [apellido])).nombre;

  // ---- recepción, en un celular
  const rec = await contexto({ hasTouch: true, isMobile: true });
  await recepcionLogin(rec.page, 'huespedes');
  await rec.page.locator('.planilla tbody tr').nth(2).waitFor();
  ok(await rec.page.locator('.planilla thead th', { hasText: 'Medio de pago' }).isVisible(), 'la planilla tiene la columna "Medio de pago"');
  const pagos = await rec.page.locator('.planilla tbody tr .pago').allInnerTexts();
  ok(pagos.length === 3 && pagos.every((t) => t === 'Otros'), 'los huéspedes sin medio elegido figuran como "Otros" (ninguno vacío)');
  await sinDesborde(rec.page, 'recepción con la columna nueva (celular)');
  await rec.page.locator('.planilla tbody tr').first().locator('.hab-boton').tap();
  const dlg = rec.page.getByRole('dialog');
  await dlg.waitFor();
  const selector = dlg.getByLabel('Medio de pago');
  ok(await selector.isVisible(), 'la ventana de edición tiene el selector "Medio de pago"');
  ok((await selector.locator('option').allInnerTexts()).join('|') === 'Efectivo|Transferencia|USD efectivo|PayPal|Link de pago|Otros', 'con las opciones Efectivo, Transferencia, USD efectivo, PayPal, Link de pago y Otros');
  ok((await selector.inputValue()) === '6', 'arranca en "Otros"');
  ok(await enfocado(rec.page, 'habitacion'), 'el cursor sigue abriendo en Habitación (lo primero que se carga)');
  await rec.page.keyboard.type('204', { delay: 700 });
  await selector.selectOption({ label: 'Efectivo' });
  ok((await selector.inputValue()) === '1' && (await dlg.getByLabel('Habitación', { exact: true }).inputValue()) === '204', 'se escribe la habitación y se elige "Efectivo" en el selector');
  await captura(rec.page, '40-recepcion-medio-de-pago');
  await sinDesborde(rec.page, 'ventana de edición con el selector (celular)');
  await rec.page.getByRole('button', { name: 'Guardar cambios' }).tap();
  await dlg.waitFor({ state: 'hidden' });
  await hasta(async () => /Efectivo/.test(await rec.page.locator('.planilla tbody tr').first().innerText()), 8000);
  const fila1 = (await rec.page.locator('.planilla tbody tr').first().innerText()).replace(/\s+/g, ' ');
  ok(/204/.test(fila1) && /Efectivo/.test(fila1), 'al guardar, la planilla muestra enseguida la habitación y el medio de pago: ' + fila1.slice(0, 40));
  ok(await medioDe('Tres') === 'Efectivo', 'y quedó guardado en la base');
  await captura(rec.page, '41-recepcion-planilla-medio-de-pago');

  // ---- el dueño, en un celular
  const adm = await contexto({ hasTouch: true, isMobile: true });
  await entrarAdmin(adm.page, '#/admin/huespedes');
  await adm.page.getByText('Medios de pago', { exact: false }).first().click();
  await adm.page.locator('.medios .entrada').first().waitFor();
  const nombres = () => adm.page.locator('.medios .entrada').evaluateAll((els) => els.map((e) => e.value));
  ok((await nombres()).join('|') === 'Efectivo|Transferencia|USD efectivo|PayPal|Link de pago|Otros', 'el dueño ve la lista de medios de pago para editar');
  ok(!(await adm.page.getByRole('button', { name: /Quitar Otros/ }).count()), '"Otros" no tiene botón para quitar');
  ok(await adm.page.getByRole('button', { name: 'Guardar medios de pago' }).isDisabled(), 'sin cambios, el botón de guardar está apagado');
  await sinDesborde(adm.page, 'panel de medios de pago (celular)');
  await captura(adm.page, '42-admin-medios-de-pago', { fullPage: true });
  // agregar escribiendo despacio
  const nuevoCampo = adm.page.getByLabel('Agregar un medio de pago');
  await nuevoCampo.tap();
  await adm.page.keyboard.type('Tarjeta de crédito', { delay: 250 });
  ok((await nuevoCampo.inputValue()) === 'Tarjeta de crédito', 'escribir despacio el nombre nuevo no pierde letras');
  await adm.page.getByRole('button', { name: 'Agregar', exact: true }).tap();
  ok((await nombres()).join('|') === 'Efectivo|Transferencia|USD efectivo|PayPal|Link de pago|Tarjeta de crédito|Otros', 'el nuevo aparece antes de "Otros", que sigue último');
  // un nombre repetido se avisa
  await nuevoCampo.fill('efectivo');
  await adm.page.getByRole('button', { name: 'Agregar', exact: true }).tap();
  ok(await adm.page.getByText('Ya hay un medio de pago con ese nombre').isVisible(), 'un nombre repetido se avisa (sin importar mayúsculas)');
  await nuevoCampo.fill('');
  // cambiar un nombre y quitar otro
  const paypal = adm.page.locator('.medios .entrada').nth(3);
  await paypal.fill('PayPal / MercadoPago');
  await adm.page.getByRole('button', { name: 'Quitar Link de pago' }).tap();
  ok((await nombres()).join('|') === 'Efectivo|Transferencia|USD efectivo|PayPal / MercadoPago|Tarjeta de crédito|Otros', 'cambiar un nombre y quitar "Link de pago" se ve al instante en la lista');
  ok(await adm.page.locator('.medios-quitados li', { hasText: 'Link de pago' }).isVisible(), 'lo quitado queda en "Quitados" (con "Volver a poner")');
  await paypal.fill('Efectivo');
  ok(await adm.page.getByText('Ya hay otro medio de pago con ese nombre').isVisible() && await adm.page.getByRole('button', { name: 'Guardar medios de pago' }).isDisabled(), 'un nombre repetido en la lista apaga el guardado y lo explica');
  await paypal.fill('PayPal / MercadoPago');
  await captura(adm.page, '43-admin-medios-cambios', { fullPage: true });
  if (CAPTURAS) await adm.page.locator('details.panel', { hasText: 'Agregar un medio de pago' }).screenshot({ path: path.join(CAPTURAS, '44-panel-medios-de-pago.png') });
  await adm.page.getByRole('button', { name: 'Guardar medios de pago' }).tap();
  await adm.page.getByText('Medios de pago guardados').waitFor();
  const guardados = (await back.sql('select nombre, activo from private.medios_pago order by id')).map((m) => `${m.nombre}${m.activo ? '' : ' (quitado)'}`).join('|');
  ok(guardados === 'Efectivo|Transferencia|USD efectivo|PayPal / MercadoPago|Link de pago (quitado)|Otros|Tarjeta de crédito', 'la base guarda los cambios: el quitado sigue existiendo, solo oculto: ' + guardados);
  await sinDesborde(adm.page, 'panel de medios de pago con cambios (celular)');
  ok(/Lo tiene 1 huésped\./.test(await adm.page.locator('.medios').innerText()), 'el panel informa cuántos huéspedes tiene cada medio ("Lo tiene 1 huésped.")');

  // ---- recepción ve los cambios y los huéspedes no pierden nada
  await rec.page.locator('.planilla tbody tr').nth(1).locator('.hab-boton').tap();
  await dlg.waitFor();
  await hasta(async () => (await dlg.getByLabel('Medio de pago').locator('option').allInnerTexts()).includes('Tarjeta de crédito'), 8000);
  ok((await dlg.getByLabel('Medio de pago').locator('option').allInnerTexts()).join('|') === 'Efectivo|Transferencia|USD efectivo|PayPal / MercadoPago|Tarjeta de crédito|Otros', 'recepción ve la lista nueva (sin "Link de pago", con "Tarjeta de crédito") sin recargar');
  await dlg.getByLabel('Medio de pago').selectOption({ label: 'Tarjeta de crédito' });
  await rec.page.getByRole('button', { name: 'Guardar cambios' }).tap();
  await dlg.waitFor({ state: 'hidden' });
  await hasta(async () => (await medioDe('Dos')) === 'Tarjeta de crédito', 6000);
  ok(await medioDe('Dos') === 'Tarjeta de crédito', 'recepción puede elegir el medio nuevo');

  // un huésped con un medio que después se quitó lo sigue mostrando
  await adm.page.goto(BASE + '#/admin/huespedes');
  await adm.page.reload();
  await adm.page.locator('.planilla tbody tr').first().waitFor();
  await adm.page.getByText('Medios de pago', { exact: false }).first().click();
  await back.sql(`update private.checkins set medio_pago_id = 5 where datos ->> 'apellido' = 'Uno'`);
  await adm.page.getByRole('button', { name: 'Actualizar' }).tap();
  await hasta(async () => /Link de pago/.test(await adm.page.locator('.planilla tbody').innerText()), 6000);
  ok(/Link de pago/.test(await adm.page.locator('.planilla tbody').innerText()), 'un huésped que tenía un medio ya quitado lo sigue mostrando en la planilla');
  await adm.page.locator('.planilla tbody tr', { hasText: 'Uno' }).locator('.hab-boton').tap();
  const dlgA = adm.page.getByRole('dialog');
  await dlgA.waitFor();
  ok((await dlgA.getByLabel('Medio de pago').locator('option:checked').innerText()) === 'Link de pago (ya no se ofrece)', 'y al editarlo, el selector lo conserva marcado como "ya no se ofrece"');
  await dlgA.getByLabel('Nombre', { exact: true }).fill('Anita');
  await adm.page.getByRole('button', { name: 'Guardar cambios' }).tap();
  await dlgA.waitFor({ state: 'hidden' });
  ok(await medioDe('Uno') === 'Link de pago', 'guardar otro dato no le cambia el medio de pago');

  // volver a poner
  await adm.page.getByRole('button', { name: 'Volver a poner' }).first().tap();
  await adm.page.getByRole('button', { name: 'Guardar medios de pago' }).tap();
  await adm.page.getByText('Medios de pago guardados').waitFor();
  ok((await sql1(`select activo from private.medios_pago where nombre = 'Link de pago'`)).activo === true, 'el dueño puede volver a poner un medio quitado');
  ok((await sql1('select count(*)::int as n from private.checkins')).n === 3 && (await sql1('select count(*)::int as n from private.medios_pago')).n === 7, 'ningún huésped ni medio de pago se borró en todo el recorrido');
  ok(rec.errores.length === 0 && adm.errores.length === 0, 'sin errores en la consola ' + [...rec.errores, ...adm.errores].join('|'));
  await rec.ctx.close();
  await adm.ctx.close();
});

await seccion('12. Planilla del admin: «Cargar más» muestra a todos los huéspedes, del más nuevo al más viejo', async () => {
  await reiniciar();
  await configurar({ activo: true, codigo_seg: 300, usos_max: 20 });
  // 120 huéspedes ya cargados (la planilla muestra de a 50)
  await back.sql(`insert into private.checkins (grupo, idioma, datos, consentimiento)
    select 1, 'es', jsonb_build_object('nombre', 'Nombre' || g, 'apellido', 'Apellido' || lpad(g::text, 3, '0'), 'email', 'h' || g || '@correo.com', 'telefono', '+541155551234', 'nacionalidad', 'Argentina', 'localidad', 'Capital Federal', 'domicilio', 'Calle ' || g, 'doc_tipo', 'DNI', 'doc_numero', (30000000 + g)::text), '{"aceptado":true}'::jsonb
      from generate_series(1, 120) g`);
  const adm = await contexto({ hasTouch: true, isMobile: true });
  await entrarAdmin(adm.page, '#/admin/huespedes');
  const filas = () => adm.page.locator('.planilla tbody tr');
  const apellidos = () => adm.page.evaluate(() => [...document.querySelectorAll('.planilla tbody tr')].map((tr) => tr.querySelector('.c-ape')?.innerText.trim()));
  const botonMas = adm.page.getByRole('button', { name: 'Cargar más' });
  const todos = async () => adm.page.locator('main').innerText();
  await filas().nth(49).waitFor();
  ok((await filas().count()) === 50 && await botonMas.isVisible(), 'la planilla arranca con los 50 más nuevos y el botón "Cargar más"');
  let a = await apellidos();
  ok(a[0] === 'Apellido120' && a[49] === 'Apellido071', 'del más nuevo (120) al 71');

  await botonMas.tap();
  await hasta(async () => (await filas().count()) >= 100, 8000);
  a = await apellidos();
  ok(a.length === 100 && new Set(a).size === 100, `"Cargar más" suma los 50 siguientes sin repetir a nadie (${a.length} filas, ${new Set(a).size} distintos)`);
  ok(a[50] === 'Apellido070' && a[99] === 'Apellido021', 'y sigue justo donde terminaba la lista (del 70 al 21)');
  await botonMas.scrollIntoViewIfNeeded();
  await captura(adm.page, '48-admin-cargar-mas');
  await botonMas.tap();
  await hasta(async () => (await filas().count()) >= 120, 8000);
  a = await apellidos();
  ok(a.length === 120 && new Set(a).size === 120 && a[119] === 'Apellido001', `otra vez trae los 20 que faltan: se ven los 120 y el último es el más viejo (${a.length} filas, ${new Set(a).size} distintos)`);
  ok(!(await botonMas.isVisible().catch(() => false)), 'y el botón desaparece cuando ya se ve a todos');
  ok(/Mostrando 120 huéspedes/.test(await todos()), 'la pantalla dice cuántos se ven ("Mostrando 120 huéspedes")');
  await sinDesborde(adm.page, 'admin: planilla con todos los huéspedes (celular)');

  // con una búsqueda también: filtra y "Cargar más" sigue desde donde corresponde
  await adm.page.locator('#buscar').fill('Capital');
  await hasta(async () => (await filas().count()) === 50 && await botonMas.isVisible().catch(() => false), 8000);
  ok((await filas().count()) === 50 && await botonMas.isVisible(), 'al buscar, la lista vuelve a los primeros 50 de la búsqueda');
  await botonMas.tap();
  await hasta(async () => (await filas().count()) >= 100, 8000);
  await botonMas.tap();
  await hasta(async () => (await filas().count()) >= 120, 8000);
  a = await apellidos();
  ok(a.length === 120 && new Set(a).size === 120 && a[0] === 'Apellido120' && a[119] === 'Apellido001', 'con la búsqueda, "Cargar más" también llega a los 120 sin repetir');
  await adm.page.locator('#buscar').fill('Apellido05');
  await hasta(async () => (await filas().count()) === 10, 8000);
  a = await apellidos();
  ok(a.length === 10 && a[0] === 'Apellido059' && a[9] === 'Apellido050' && !(await botonMas.isVisible().catch(() => false)), 'una búsqueda con pocos resultados no muestra "Cargar más"');
  await adm.page.locator('#buscar').fill('');
  await hasta(async () => (await filas().count()) === 50, 8000);

  // "Actualizar" y guardar un cambio no mandan al principio a quien ya cargó más
  await botonMas.tap();
  await hasta(async () => (await filas().count()) >= 100, 8000);
  // (el formulario de edición no acepta números en el nombre: se le pone uno válido a este huésped, que está en la segunda tanda)
  await back.sql(`update private.checkins set habitacion = '999', datos = datos || '{"nombre":"Beto","apellido":"Segunda Tanda"}'::jsonb where datos ->> 'apellido' = 'Apellido070'`);
  await adm.page.getByRole('button', { name: 'Actualizar' }).tap();
  const fila70 = adm.page.locator('.planilla tbody tr', { hasText: 'Segunda Tanda' });
  await hasta(async () => /999/.test(await fila70.innerText().catch(() => '')), 8000);
  a = await apellidos();
  ok(/999/.test(await fila70.innerText()) && a.length === 100 && new Set(a).size === 100, `"Actualizar" refresca lo que ya se ve y no vuelve a los primeros 50 (${a.length} filas)`);
  await fila70.locator('.hab-boton').tap();
  const dlg = adm.page.getByRole('dialog');
  await dlg.waitFor();
  await dlg.getByLabel('Habitación', { exact: true }).fill('777');
  await adm.page.getByRole('button', { name: 'Guardar cambios' }).tap();
  await dlg.waitFor({ state: 'hidden' });
  await hasta(async () => /777/.test(await fila70.innerText().catch(() => '')), 8000);
  a = await apellidos();
  ok(/777/.test(await fila70.innerText()) && a.length === 100, `al guardar un cambio de alguien de la segunda tanda, la lista no vuelve al principio (${a.length} filas)`);
  await botonMas.tap();
  await hasta(async () => (await filas().count()) >= 120, 8000);
  a = await apellidos();
  ok(a.length === 120 && new Set(a).size === 120, 'y después se puede seguir cargando hasta el final');
  ok((await sql1('select count(*)::int as n from private.checkins')).n === 120, 'no se borró ni se duplicó ningún huésped');
  ok(adm.errores.length === 0, 'sin errores en la consola ' + adm.errores.join('|'));
  await adm.ctx.close();
});

await seccion('13. Fotos del documento: el dueño las carga a mano, agrega otra y quita la que no se ve', async () => {
  await reiniciar();
  await configurar({ activo: true, codigo_seg: 300, usos_max: 20, foto_url: `${back.url}/apps-script/exec` });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  // Ana mandó su foto al hacer el check-in; Beto no (la foto era opcional y se la salteó)
  await huespedPorApi({ nombre: 'Ana', apellido: 'Uno', doc_numero: '30000001' }, { conFoto: true });
  await huespedPorApi({ nombre: 'Beto', apellido: 'Dos', doc_numero: '30000002' });
  const drive = async () => (await fetch(`${back.url}/__test/drive`).then((x) => x.json())).filter((a) => a.mime === 'image/jpeg');
  const fotosDeBeto = () => back.sql(`select f.id, f.foto_id, f.nombre, f.origen, f.activa from private.checkin_fotos f join private.checkins k on k.id = f.checkin_id where k.datos ->> 'nombre' = 'Beto' order by f.id`);
  ok((await drive()).length === 1, 'arranca con una sola foto en Drive: la que mandó Ana');

  const adm = await contexto({ hasTouch: true, isMobile: true });
  await entrarAdmin(adm.page, '#/admin/huespedes');
  await adm.page.locator('.planilla tbody tr').nth(1).waitFor();
  const filaDe = (nombre) => adm.page.locator('.planilla tbody tr', { hasText: nombre });
  ok((await filaDe('Ana').locator('.ver-foto').count()) === 1 && (await filaDe('Ana').locator('.ver-foto').innerText()).trim() === 'Ver', 'en la planilla, Ana tiene su foto ("Ver")');
  ok(await filaDe('Ana').getByRole('button', { name: 'Fotos de Uno Ana' }).isVisible(), 'y un botón "Fotos" para verlas o agregar otra');
  ok((await filaDe('Beto').locator('.ver-foto').count()) === 0 && await filaDe('Beto').getByRole('button', { name: 'Agregar foto de Dos Beto' }).isVisible(), 'Beto no tiene foto: figura sin foto y con el botón "Agregar foto"');
  await sinDesborde(adm.page, 'admin: planilla con el botón de fotos (celular)');

  // ---- agregar la foto que Beto no mandó
  await filaDe('Beto').getByRole('button', { name: 'Agregar foto de Dos Beto' }).tap();
  const dlg = adm.page.getByRole('dialog', { name: 'Fotos de Beto Dos' });
  await dlg.waitFor();
  await dlg.getByText('Este huésped no tiene ninguna foto cargada.').waitFor();
  ok(await dlg.getByRole('button', { name: /Sacar foto/ }).isEnabled() && await dlg.getByRole('button', { name: /Elegir de la galería/ }).isEnabled(), 'el dueño ve "Sacar foto" y "Elegir de la galería"');
  ok(!(await dlg.getByRole('button', { name: 'Subir esta foto' }).count()), 'y todavía no hay nada para subir');
  ok((await dlg.locator('input[type=file]:visible').count()) === 0, 'los selectores de archivo del navegador quedan ocultos');
  await captura(adm.page, '45-admin-fotos-sin-foto');
  await dlg.locator('input[type=file]').nth(1).setInputFiles({ name: 'cosa.txt', mimeType: 'text/plain', buffer: Buffer.from('hola') });
  await dlg.getByText(/No pudimos usar ese archivo/).waitFor();
  ok(true, 'un archivo que no es una imagen se rechaza');
  const b64 = await jpegBase64(adm.page);
  await dlg.locator('input[type=file]').nth(1).setInputFiles({ name: 'dni-que-saco-recepcion.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') });
  await dlg.locator('.foto-prev').waitFor();
  ok(await dlg.getByRole('button', { name: 'Subir esta foto' }).isVisible() && await dlg.getByRole('button', { name: 'Descartar' }).isVisible(), 'la foto elegida se ve en una vista previa, con "Subir esta foto" y "Descartar"');
  await captura(adm.page, '46-admin-fotos-elegida');
  await dlg.getByRole('button', { name: 'Descartar' }).tap();
  ok(!(await dlg.locator('.foto-prev').count()), '"Descartar" la saca sin subir nada');
  ok((await drive()).length === 1 && (await fotosDeBeto()).length === 0, 'y no se guardó nada');
  await dlg.locator('input[type=file]').nth(1).setInputFiles({ name: 'dni.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') });
  await dlg.locator('.foto-prev').waitFor();
  await dlg.getByRole('button', { name: 'Subir esta foto' }).tap();
  await dlg.getByText('Foto agregada.').waitFor({ timeout: 15000 });
  ok(true, 'el dueño sube la foto y la ventana avisa "Foto agregada."');
  ok(await dlg.getByText('Foto 1', { exact: true }).isVisible() && await dlg.getByText(/La cargó el dueño/).isVisible(), 'queda en la lista como "Foto 1", cargada por el dueño');
  const d1 = await drive();
  let fb = await fotosDeBeto();
  ok(d1.length === 2 && /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}_Dos_Beto\.jpg$/.test(d1[1].nombre) && d1[1].bytes < 900 * 1024, 'el archivo quedó en la carpeta de Drive con el nombre de siempre (' + d1[1]?.nombre + ', ' + Math.round(d1[1].bytes / 1024) + ' KB)');
  ok(fb.length === 1 && fb[0].origen === 'admin' && fb[0].activa === true && fb[0].foto_id === d1[1].id, 'y en la base solo quedan el id y el nombre del archivo, marcada como cargada por el dueño');
  await dlg.locator('.modal-pie').getByRole('button', { name: 'Cerrar' }).tap();
  await dlg.waitFor({ state: 'hidden' });
  await hasta(async () => (await filaDe('Beto').locator('.ver-foto').count()) === 1, 8000);
  ok((await filaDe('Beto').locator('.ver-foto').getAttribute('href')) === `https://drive.google.com/file/d/${d1[1].id}/view` && await filaDe('Beto').getByRole('button', { name: 'Fotos de Dos Beto' }).isVisible(), 'al cerrar, la planilla ya muestra el link "Ver" que abre esa foto en Drive');

  // ---- otra foto al mismo huésped (por si la primera no se ve)
  await filaDe('Beto').getByRole('button', { name: 'Fotos de Dos Beto' }).tap();
  await dlg.waitFor();
  await dlg.getByText('Foto 1', { exact: true }).waitFor();
  await dlg.getByRole('heading', { name: 'Agregar otra foto' }).waitFor();
  await dlg.locator('input[type=file]').nth(0).setInputFiles({ name: 'camara.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') });
  await dlg.locator('.foto-prev').waitFor();
  await dlg.getByRole('button', { name: 'Subir esta foto' }).tap();
  await dlg.getByText('Foto 2', { exact: true }).waitFor({ timeout: 15000 });
  fb = await fotosDeBeto();
  ok(fb.length === 2 && fb.every((f) => f.activa) && (await drive()).length === 3, 'el dueño agrega otra foto al mismo huésped: ahora tiene dos (y hay 3 archivos en Drive)');
  await sinDesborde(adm.page, 'admin: ventana de fotos (celular)');

  // ---- quitar la que no se ve: se oculta, no se borra
  const archivosAntes = (await drive()).length;
  const filasAntes = (await sql1('select count(*)::int as n from private.checkin_fotos')).n;
  await dlg.getByRole('button', { name: 'Quitar la foto 1' }).tap();
  await dlg.getByText(/¿Quitar esta foto de la lista\?/).waitFor();
  ok(true, 'al tocar "Quitar" pregunta antes: no se borra de tu Drive y se puede volver a poner');
  await dlg.getByRole('button', { name: 'No', exact: true }).tap();
  ok(!(await dlg.getByText(/¿Quitar esta foto de la lista\?/).count()) && (await fotosDeBeto()).every((f) => f.activa), 'si toca "No", no pasa nada');
  await dlg.getByRole('button', { name: 'Quitar la foto 1' }).tap();
  await dlg.getByRole('button', { name: 'Sí, quitar' }).tap();
  await dlg.getByText('Foto quitada de la lista. Sigue en tu Drive.').waitFor();
  await dlg.getByRole('heading', { name: 'Quitadas' }).waitFor();
  fb = await fotosDeBeto();
  ok(fb.length === 2 && fb[0].activa === false && fb[1].activa === true, 'la foto 1 pasa a "Quitadas" y la otra sigue activa');
  ok((await drive()).length === archivosAntes && (await sql1('select count(*)::int as n from private.checkin_fotos')).n === filasAntes, 'NO se borró nada: el archivo sigue en Drive y la fila sigue en la base');
  await captura(adm.page, '47-admin-fotos-quitada');
  await dlg.locator('.modal-pie').getByRole('button', { name: 'Cerrar' }).tap();
  await dlg.waitFor({ state: 'hidden' });
  await hasta(async () => (await filaDe('Beto').locator('.ver-foto').count()) === 1, 8000);
  ok((await filaDe('Beto').locator('.ver-foto').innerText()).trim() === 'Ver' && (await filaDe('Beto').locator('.ver-foto').getAttribute('href')).endsWith(`${fb[1].foto_id}/view`), 'la planilla muestra solo la que quedó activa');

  // ---- volver a poner
  await filaDe('Beto').getByRole('button', { name: 'Fotos de Dos Beto' }).tap();
  await dlg.waitFor();
  await dlg.getByRole('button', { name: 'Volver a poner' }).tap();
  await dlg.getByText('Foto puesta de nuevo.').waitFor();
  ok(!(await dlg.getByRole('heading', { name: 'Quitadas' }).count()) && (await fotosDeBeto()).every((f) => f.activa), 'el dueño puede volver a poner la foto quitada');
  await dlg.locator('.modal-pie').getByRole('button', { name: 'Cerrar' }).tap();
  await dlg.waitFor({ state: 'hidden' });
  await hasta(async () => (await filaDe('Beto').locator('.ver-foto').count()) === 2, 8000);
  ok((await filaDe('Beto').locator('.ver-foto').allInnerTexts()).map((t) => t.trim()).join('|') === 'Ver 1|Ver 2', 'con dos fotos, la planilla muestra "Ver 1" y "Ver 2"');
  await captura(adm.page, '49-admin-planilla-dos-fotos');

  // ---- recepción solo las ve
  const rec = await contexto({ hasTouch: true, isMobile: true });
  await recepcionLogin(rec.page, 'huespedes');
  await rec.page.locator('.planilla tbody tr').nth(1).waitFor();
  const recBeto = rec.page.locator('.planilla tbody tr', { hasText: 'Beto' });
  ok((await recBeto.locator('.ver-foto').allInnerTexts()).map((t) => t.trim()).join('|') === 'Ver 1|Ver 2', 'recepción ve las dos fotos de Beto (para consultarlas)');
  await recBeto.getByRole('button', { name: 'Fotos de Dos Beto' }).tap();
  const recDlg = rec.page.getByRole('dialog', { name: 'Fotos de Beto Dos' });
  await recDlg.waitFor();
  await recDlg.getByText('Foto 2', { exact: true }).waitFor();
  ok(await recDlg.getByText('Foto 1', { exact: true }).isVisible(), 'recepción abre las fotos de Beto y ve la 1 y la 2');
  ok((await recDlg.getByRole('button', { name: /^Quitar/ }).count()) === 0 && (await recDlg.getByText('Quitadas').count()) === 0, 'pero no tiene ningún botón para quitarlas');
  await recDlg.locator('.modal-pie').getByRole('button', { name: 'Cerrar' }).tap();
  await rec.ctx.close();

  // ---- el historial de cambios
  await adm.page.getByText('Historial de cambios').tap();
  await adm.page.locator('.historial li').first().waitFor();
  const historial = await adm.page.locator('.historial').innerText();
  ok(/agregó una foto/.test(historial) && /quitó una foto/.test(historial) && /volvió a poner una foto/.test(historial), 'queda en el historial de cambios: agregó, quitó y volvió a poner una foto');
  ok(!/Dos_Beto/.test(historial), 'sin el nombre del archivo (lleva el nombre del huésped)');

  // ---- sin Drive conectado
  await configurar({ foto_url: null });
  await filaDe('Ana').getByRole('button', { name: 'Fotos de Uno Ana' }).tap();
  const dlgAna = adm.page.getByRole('dialog', { name: 'Fotos de Ana Uno' });
  await dlgAna.waitFor();
  await dlgAna.getByText(/primero hay que conectar Drive/).waitFor();
  ok(await dlgAna.getByText('Foto 1', { exact: true }).isVisible() && await dlgAna.getByRole('button', { name: /Sacar foto/ }).isDisabled() && await dlgAna.getByRole('button', { name: /Elegir de la galería/ }).isDisabled(), 'sin Drive conectado se siguen viendo las fotos, pero no se puede subir (y avisa por qué)');
  await dlgAna.locator('.modal-pie').getByRole('button', { name: 'Cerrar' }).tap();

  ok((await sql1('select count(*)::int as n from private.checkins')).n === 2 && (await sql1('select count(*)::int as n from private.checkin_fotos')).n === 3, 'no se borró ningún huésped ni ninguna foto en todo el recorrido');
  ok(adm.errores.length === 0, 'sin errores en la consola ' + adm.errores.join('|'));
  await adm.ctx.close();
});

await seccion('13b. Fotos del documento: recepción agrega la foto que el huésped no subió, pero no puede quitar ninguna', async () => {
  await reiniciar();
  await configurar({ activo: true, codigo_seg: 300, usos_max: 20, foto_url: `${back.url}/apps-script/exec` });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  await huespedPorApi({ nombre: 'Ana', apellido: 'Uno', doc_numero: '30000001' }, { conFoto: true });
  await huespedPorApi({ nombre: 'Beto', apellido: 'Dos', doc_numero: '30000002' });
  const drive = async () => (await fetch(`${back.url}/__test/drive`).then((x) => x.json())).filter((a) => a.mime === 'image/jpeg');
  const fotosDe = (n) => back.sql(`select f.foto_id, f.origen, f.cargada_por, f.activa from private.checkin_fotos f join private.checkins k on k.id = f.checkin_id where k.datos ->> 'nombre' = $1 order by f.id`, [n]);

  const rec = await contexto({ hasTouch: true, isMobile: true });
  await recepcionLogin(rec.page, 'huespedes');
  await rec.page.locator('.planilla tbody tr').nth(1).waitFor();
  const fila = (n) => rec.page.locator('.planilla tbody tr', { hasText: n });
  ok(await fila('Beto').getByRole('button', { name: 'Agregar foto de Dos Beto' }).isVisible() && await fila('Ana').getByRole('button', { name: 'Fotos de Uno Ana' }).isVisible(), 'en la planilla de recepción, Beto (sin foto) tiene "Agregar foto" y Ana "Fotos"');
  await sinDesborde(rec.page, 'recepción: planilla con el botón de fotos (celular)');

  await fila('Beto').getByRole('button', { name: 'Agregar foto de Dos Beto' }).tap();
  const dlg = rec.page.getByRole('dialog', { name: 'Fotos de Beto Dos' });
  await dlg.waitFor();
  await dlg.getByText('Este huésped no tiene ninguna foto cargada.').waitFor();
  ok(await dlg.getByRole('button', { name: /Sacar foto/ }).isEnabled() && await dlg.getByRole('button', { name: /Elegir de la galería/ }).isEnabled(), 'recepción ve "Sacar foto" y "Elegir de la galería"');
  await captura(rec.page, '53-recepcion-fotos-sin-foto');
  const b64 = await jpegBase64(rec.page);
  await dlg.locator('input[type=file]').nth(1).setInputFiles({ name: 'dni.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') });
  await dlg.locator('.foto-prev').waitFor();
  await dlg.getByRole('button', { name: 'Subir esta foto' }).tap();
  await dlg.getByText('Foto agregada.').waitFor({ timeout: 15000 });
  ok(await dlg.getByText('Foto 1', { exact: true }).isVisible() && await dlg.getByText(/La cargó recepción/).isVisible(), 'recepción sube la foto y queda en la lista como "La cargó recepción"');
  ok((await dlg.getByRole('button', { name: /^Quitar/ }).count()) === 0, 'sin botón para quitarla');
  await captura(rec.page, '54-recepcion-foto-agregada');
  const d1 = await drive();
  const fb = await fotosDe('Beto');
  ok(d1.length === 2 && fb.length === 1 && fb[0].origen === 'admin' && fb[0].cargada_por === 'recepcion' && fb[0].activa === true && fb[0].foto_id === d1[1].id, 'el archivo quedó en Drive y en la base solo el id, marcada como cargada por recepción');
  await dlg.locator('.modal-pie').getByRole('button', { name: 'Cerrar' }).tap();
  await dlg.waitFor({ state: 'hidden' });
  await hasta(async () => (await fila('Beto').locator('.ver-foto').count()) === 1, 8000);
  ok(await fila('Beto').locator('.ver-foto').isVisible(), 'al cerrar, la planilla de recepción ya muestra el link "Ver"');

  // lo que mandó el huésped no se puede quitar desde recepción
  await fila('Ana').getByRole('button', { name: 'Fotos de Uno Ana' }).tap();
  const dlgAna = rec.page.getByRole('dialog', { name: 'Fotos de Ana Uno' });
  await dlgAna.waitFor();
  await dlgAna.getByText(/La mandó el huésped/).waitFor();
  ok((await dlgAna.getByRole('button', { name: /^Quitar/ }).count()) === 0, 'la foto que mandó el huésped no tiene botón para quitarla');
  await dlgAna.locator('.modal-pie').getByRole('button', { name: 'Cerrar' }).tap();
  await rec.ctx.close();

  // el dueño ve las dos marcas
  const adm = await contexto({ hasTouch: true, isMobile: true });
  await entrarAdmin(adm.page, '#/admin/huespedes');
  await adm.page.locator('.planilla tbody tr').nth(1).waitFor();
  await adm.page.locator('.planilla tbody tr', { hasText: 'Beto' }).getByRole('button', { name: 'Fotos de Dos Beto' }).tap();
  const dlgAdm = adm.page.getByRole('dialog', { name: 'Fotos de Beto Dos' });
  await dlgAdm.waitFor();
  await dlgAdm.getByText('Foto 1', { exact: true }).waitFor();
  ok(await dlgAdm.getByText(/La cargó recepción/).isVisible() && await dlgAdm.getByRole('button', { name: /^Quitar/ }).isVisible(), 'el dueño ve que la cargó recepción y sí puede quitarla');
  await adm.ctx.close();
  ok((await fotosDe('Ana')).length === 1 && (await fotosDe('Beto')).length === 1, 'al final no se borró ninguna foto');
});

await seccion('14. Foto grande del celular y página cerrada por falta de memoria', async () => {
  await reiniciar();
  await configurar({ activo: true, codigo_seg: 300, usos_max: 20, foto_url: `${back.url}/apps-script/exec` });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const rec = await contexto();
  await recepcionLogin(rec.page);
  const cod = await codigoDeRecepcion(rec.page);
  const drive = async () => (await fetch(`${back.url}/__test/drive`).then((x) => x.json())).filter((a) => a.mime === 'image/jpeg');
  const usos = async () => (await sql1('select usos from private.checkin_codigo where id = 1')).usos;

  // Un celular de verdad (toca con el dedo). Además se cuenta cuántas veces la página le pide al navegador abrir una foto entera
  // (una foto grande no debería: se achica mientras se decodifica) y, para poder ver el aviso "Preparando…", se puede demorar el armado de
  // la foto (esta computadora es mucho más rápida que un celular).
  const abrirFormulario = async (tag) => {
    const g = await contexto({ hasTouch: true, isMobile: true });
    await g.page.addInitScript(() => {
      window.__enteras = 0;
      const abrir = window.createImageBitmap?.bind(window);
      if (abrir) window.createImageBitmap = (...a) => { window.__enteras += 1; return abrir(...a); };
      const aBlob = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (cb, ...r) { if (window.__retraso) setTimeout(() => aBlob.call(this, cb, ...r), window.__retraso); else aBlob.call(this, cb, ...r); };
    });
    await g.page.goto(BASE + '#/registro');
    await ingresarCodigo(g.page, cod);
    await g.page.getByRole('heading', { name: 'Tus datos' }).waitFor();
    return g;
  };

  // ---- 1. Una foto de 12 MP de un celular acostado: se achica, se endereza y llega a Drive
  const g = await abrirFormulario();
  await completarFormulario(g.page);
  await g.page.getByLabel(/Acepto que el hotel/).check();
  const grande = conOrientacion(await jpegGrande(g.page, 4000, 3000), 6);
  const cab = infoJpeg(new Uint8Array(grande));
  ok(cab.ancho === 4000 && cab.alto === 3000 && cab.orientacion === 6, `se arma una foto de 12 MP (${cab.ancho}x${cab.alto}) con la orientación de un celular acostado (${Math.round(grande.length / 1024)} KB)`);
  await g.page.evaluate(() => { window.__retraso = 900; });
  await g.page.locator('input[type=file]').nth(1).setInputFiles({ name: 'IMG_20260101_120000.jpg', mimeType: 'image/jpeg', buffer: grande });
  await g.page.getByText('Preparando la foto…').waitFor({ timeout: 4000 });
  ok(true, 'mientras se prepara la foto, avisa "Preparando la foto…"');
  ok(await g.page.getByRole('button', { name: /Sacar foto/ }).isDisabled() && await g.page.getByRole('button', { name: /Elegir de la galería/ }).isDisabled(), 'y los dos botones de la foto quedan apagados (así no se pisan dos fotos a la vez)');
  ok((await marca(g.page))?.estado === 'procesando', 'y queda anotado que se está procesando (para saber si la página se cierra justo ahí)');
  await captura(g.page, '16-formulario-preparando-foto');
  await g.page.locator('.foto-prev').waitFor();
  ok(!(await g.page.getByText('Preparando la foto…').count()) && (await marca(g.page)) === null, 'al terminar se saca el aviso y se borra la anotación');
  ok((await g.page.evaluate(() => window.__enteras)) === 0, 'el navegador NO decodificó la foto grande entera (esto es lo que evita quedarse sin memoria)');
  const prev = await esquinasDe(g.page, await g.page.locator('.foto-prev').getAttribute('src'));
  ok(prev.w === 1200 && prev.h === 1600, `la vista previa quedó derecha (vertical) y achicada: ${prev.w}x${prev.h}`);
  ok(JSON.stringify(prev.esq) === JSON.stringify(ESQUINAS_EXIF[6]), 'y con las esquinas donde corresponden: la foto se ve como la sacó el huésped');
  await g.page.getByRole('button', { name: 'Enviar formulario' }).click();
  await g.page.getByRole('heading', { name: '¡Check-in realizado!' }).waitFor({ timeout: 15000 });
  const subidas = await drive();
  ok(subidas.length === 1 && subidas[0].bytes < 900 * 1024, `la foto llegó a Drive y pesa poco (${Math.round((subidas[0]?.bytes ?? 0) / 1024)} KB, la original pesaba ${Math.round(grande.length / 1024)} KB)`);
  ok(g.errores.length === 0, 'sin errores en la consola ' + g.errores.join('|'));
  await g.ctx.close();

  // ---- 2. Se cierra la página mientras se saca la foto (le falta memoria al celular): vuelve al formulario y se le explica
  const g2 = await abrirFormulario();
  await g2.page.getByLabel('Nombre', { exact: true }).fill('Lucía');
  await g2.page.getByLabel('Apellido', { exact: true }).fill('Fernández');
  await g2.page.getByLabel(/Acepto que el hotel/).check();
  const u0 = await usos();
  await g2.page.getByRole('button', { name: /Elegir de la galería/ }).scrollIntoViewIfNeeded();
  const [selector] = await Promise.all([g2.page.waitForEvent('filechooser'), g2.page.getByRole('button', { name: /Elegir de la galería/ }).tap()]);
  ok(selector.isMultiple() === false && (await marca(g2.page))?.estado === 'eligiendo', 'al tocar "Elegir de la galería" se abre el selector de fotos y queda anotado que se está eligiendo la foto');
  // el sistema cierra la página en segundo plano y la vuelve a abrir cuando el huésped regresa de la cámara
  await g2.page.reload();
  await g2.page.getByRole('heading', { name: 'Tus datos' }).waitFor();
  await aviso(g2.page).waitFor();
  ok(true, 'al volver, el formulario sigue abierto y explica que la página se cerró mientras elegía la foto');
  ok((await g2.page.getByLabel('Nombre', { exact: true }).inputValue()) === 'Lucía' && (await g2.page.getByLabel('Apellido', { exact: true }).inputValue()) === 'Fernández' && await g2.page.getByLabel(/Acepto que el hotel/).isChecked(), 'no perdió lo que había escrito ni la casilla de aceptación');
  ok((await usos()) === u0, 'y no gastó otro uso del código (no tuvo que pedirlo de nuevo)');
  const alto = g2.page.viewportSize().height;
  const aLaVista = async () => { const c = await g2.page.locator('#campo-foto').boundingBox(); return !!c && c.y >= 0 && c.y + c.height <= alto + 1; };
  const llego = await hasta(aLaVista, 4000, 100); // la pantalla se desliza suave hasta la foto
  const caja = await g2.page.locator('#campo-foto').boundingBox();
  ok(llego, `la pantalla se desliza sola hasta la foto (no hay que buscarla): el área de la foto queda a la vista (${Math.round(caja?.y ?? -1)} a ${Math.round((caja?.y ?? 0) + (caja?.height ?? 0))} px de ${alto})`);
  ok(/sacale la foto al documento con la cámara del celular, afuera de esta página, y elegila de la galería/.test(await aviso(g2.page).innerText()) && /También podés enviar el formulario sin foto/.test(await aviso(g2.page).innerText()), 'el aviso dice qué hacer si vuelve a pasar (sacarla afuera y elegirla de la galería) y que puede enviar sin foto');
  await sinDesborde(g2.page, 'formulario con el aviso de página cerrada');
  await captura(g2.page, '17-formulario-pagina-cerrada');
  // vuelve a elegir la foto y todo sigue normal
  await g2.page.locator('input[type=file]').nth(1).setInputFiles({ name: 'dni.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(await jpegBase64(g2.page), 'base64') });
  await g2.page.locator('.foto-prev').waitFor();
  ok(!(await aviso(g2.page).count()), 'al elegir la foto de nuevo, el aviso desaparece');
  await g2.page.reload();
  await g2.page.getByRole('heading', { name: 'Tus datos' }).waitFor();
  await espera(300);
  ok(!(await aviso(g2.page).count()), 'y si recarga después de que la foto se eligió bien, no vuelve a aparecer');
  ok(g2.errores.length === 0, 'sin errores en la consola ' + g2.errores.join('|'));
  await g2.ctx.close();

  // ---- 3. Cuándo NO hay que avisar
  const g3 = await abrirFormulario();
  await g3.page.getByLabel('Nombre', { exact: true }).fill('Beto');
  // 3a. Eligió "Elegir de la galería" pero canceló: la página sigue viva, así que tocar la pantalla borra la anotación y recargar no avisa nada
  const [selector2] = await Promise.all([g3.page.waitForEvent('filechooser'), g3.page.getByRole('button', { name: /Elegir de la galería/ }).tap()]);
  ok((await marca(g3.page))?.estado === 'eligiendo', 'al tocar "Elegir de la galería" también queda anotado');
  await espera(1300);
  await g3.page.getByRole('heading', { name: 'Tus datos' }).tap();
  ok((await marca(g3.page)) === null, 'si canceló y la página sigue viva, tocar la pantalla borra la anotación');
  await g3.page.reload();
  await g3.page.getByRole('heading', { name: 'Tus datos' }).waitFor();
  await espera(300);
  ok(!(await aviso(g3.page).count()) && (await g3.page.getByLabel('Nombre', { exact: true }).inputValue()) === 'Beto', 'recargar después de cancelar no muestra el aviso (y conserva lo escrito)');
  // 3b. Se cerró mientras se preparaba la foto: avisa
  await g3.page.evaluate((k) => sessionStorage.setItem(k, JSON.stringify({ estado: 'procesando', en: Date.now() })), MARCA);
  await g3.page.reload();
  await aviso(g3.page).waitFor();
  ok((await marca(g3.page)) === null, 'se cerró mientras se preparaba la foto: avisa, y la anotación se borra para que no avise dos veces');
  // 3c. Una anotación vieja (más de 30 minutos) ya no sirve
  await g3.page.evaluate((k) => sessionStorage.setItem(k, JSON.stringify({ estado: 'procesando', en: Date.now() - 31 * 60 * 1000 })), MARCA);
  await g3.page.reload();
  await g3.page.getByRole('heading', { name: 'Tus datos' }).waitFor();
  await espera(300);
  ok(!(await aviso(g3.page).count()), 'una anotación de hace más de 30 minutos no genera el aviso');
  // 3d. La sesión venció mientras tanto: vuelve a pedir el código, sin aviso de foto (ni cuando entre con un código nuevo)
  await g3.page.evaluate((k) => sessionStorage.setItem(k, JSON.stringify({ estado: 'eligiendo', en: Date.now() })), MARCA);
  await back.sql(`update private.checkin_sesiones set vence = now() - interval '1 minute'`);
  await g3.page.reload();
  await g3.page.getByLabel(/Código de 6 números/).waitFor();
  ok(!(await aviso(g3.page).count()), 'con la sesión vencida vuelve a pedir el código, sin hablar de la foto');
  await ingresarCodigo(g3.page, cod);
  await g3.page.getByRole('heading', { name: 'Tus datos' }).waitFor();
  await espera(300);
  ok(!(await aviso(g3.page).count()), 'y con el código nuevo el formulario abre limpio, sin el aviso');
  ok(g3.errores.length === 0, 'sin errores en la consola ' + g3.errores.join('|'));
  await g3.ctx.close();
  await rec.ctx.close();
  ok((await sql1('select count(*)::int as n from private.checkins')).n === 1, 'ninguna de estas pruebas dejó huéspedes de más ni borró nada');
});

await seccion('15. Cámara dentro de la página: se saca la foto sin abrir la aplicación de cámara del celular', async () => {
  await reiniciar();
  await configurar({ activo: true, codigo_seg: 300, usos_max: 20, foto_url: `${back.url}/apps-script/exec` });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const rec = await contexto();
  await recepcionLogin(rec.page);
  const cod = await codigoDeRecepcion(rec.page);
  const drive = async () => (await fetch(`${back.url}/__test/drive`).then((x) => x.json())).filter((a) => a.mime === 'image/jpeg');

  // Un huésped con el formulario abierto. `modo` dice cómo responde el navegador a la cámara:
  //   real (la cámara simulada) · permiso (el huésped no dio permiso) · sin-api (el navegador no tiene cámara web) · colgada (no responde)
  // Además se anotan los flujos de cámara que se abren, para comprobar que se cierran (que la cámara se apague).
  const abrir = async (modo = 'real') => {
    const g = await contexto({ hasTouch: true, isMobile: true });
    await g.page.addInitScript((m) => {
      window.__flujos = [];
      if (m === 'sin-api') { Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true }); return; }
      const md = navigator.mediaDevices;
      const real = md.getUserMedia.bind(md);
      md.getUserMedia = (c) => {
        if (m === 'permiso') return Promise.reject(Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }));
        if (m === 'colgada') return new Promise(() => {});
        return real(c).then((s) => { window.__flujos.push(s); return s; });
      };
    }, modo);
    await g.page.goto(BASE + '#/registro');
    await ingresarCodigo(g.page, cod);
    await g.page.getByRole('heading', { name: 'Tus datos' }).waitFor();
    await completarFormulario(g.page);
    await g.page.getByLabel(/Acepto que el hotel/).check();
    await g.page.getByRole('button', { name: /Sacar foto/ }).scrollIntoViewIfNeeded();
    return g;
  };
  const sacarFoto = (g) => g.page.getByRole('button', { name: /Sacar foto/ });
  const camaraDe = (g) => g.page.getByRole('dialog', { name: /Cámara/ });
  const flujosAbiertos = (g) => g.page.evaluate(() => window.__flujos.filter((f) => f.getTracks().some((t) => t.readyState === 'live')).length);

  // ---- 1. Se saca la foto con la cámara de la página
  const g = await abrir();
  await sacarFoto(g).tap();
  const cam = camaraDe(g);
  await cam.waitFor();
  ok(true, 'al tocar "Sacar foto" se abre la cámara DENTRO de la página (no la aplicación de cámara del celular)');
  await cam.locator('.camara-disparo:not([disabled])').waitFor();
  const v = await cam.locator('video').evaluate((el) => ({ w: el.videoWidth, h: el.videoHeight, andando: !el.paused && !el.ended }));
  ok(v.w === 1280 && v.h === 720 && v.andando, `se ve la imagen de la cámara andando (${v.w}x${v.h})`);
  ok(await g.page.evaluate(() => document.body.style.overflow === 'hidden') && await g.page.evaluate(() => document.querySelector('.camara')?.contains(document.activeElement)), 'el fondo no se desplaza y el foco queda adentro de la cámara');
  ok((await marca(g.page))?.estado === 'eligiendo', 'queda anotado que se está sacando la foto (por si el sistema cierra la página)');
  ok(!(await cam.getByRole('button', { name: /luz/i }).count()), 'sin linterna en este dispositivo, no se ofrece el botón de luz');
  await espera(1300);
  await cam.locator('video').tap();
  ok((await marca(g.page))?.estado === 'eligiendo', 'tocar la pantalla de la cámara (para enfocar, por ejemplo) no borra la anotación: la cámara sigue abierta');
  await sinDesborde(g.page, 'cámara dentro de la página');
  await captura(g.page, '18-camara-en-la-pagina');
  await cam.locator('.camara-disparo').tap();
  await cam.waitFor({ state: 'hidden' });
  await g.page.locator('.foto-prev').waitFor();
  ok(await flujosAbiertos(g) === 0, 'al sacar la foto la cámara se apaga');
  const prev = await esquinasDe(g.page, await g.page.locator('.foto-prev').getAttribute('src'));
  ok(prev.w === 1280 && prev.h === 720 && JSON.stringify(prev.esq) === JSON.stringify(ESQUINAS_EXIF[1]), `la foto sale derecha y sin espejo, con las esquinas en su lugar (${prev.w}x${prev.h})`);
  ok((await marca(g.page)) === null, 'y se borra la anotación');
  await captura(g.page, '19-camara-foto-sacada');
  await g.page.getByRole('button', { name: 'Enviar formulario' }).click();
  await g.page.getByRole('heading', { name: '¡Check-in realizado!' }).waitFor({ timeout: 15000 });
  const subidas = await drive();
  ok(subidas.length === 1 && subidas[0].bytes < 900 * 1024, `la foto llegó a Drive (${Math.round((subidas[0]?.bytes ?? 0) / 1024)} KB)`);
  ok(g.errores.length === 0, 'sin errores en la consola ' + g.errores.join('|'));
  await g.ctx.close();

  // ---- 2. Cancelar (con el botón o con Esc) no deja nada
  const g2 = await abrir();
  await sacarFoto(g2).tap();
  await camaraDe(g2).locator('.camara-disparo:not([disabled])').waitFor();
  await camaraDe(g2).getByRole('button', { name: 'Cancelar' }).tap();
  await camaraDe(g2).waitFor({ state: 'hidden' });
  ok(!(await g2.page.locator('.foto-prev').count()) && await flujosAbiertos(g2) === 0 && (await marca(g2.page)) === null, 'cancelar cierra la cámara, la apaga, no deja foto y borra la anotación');
  await hasta(() => g2.page.evaluate(() => document.activeElement?.textContent?.includes('Sacar foto')), 3000);
  ok(await g2.page.evaluate(() => document.activeElement?.textContent?.includes('Sacar foto')), 'y el foco vuelve al botón "Sacar foto"');
  await sacarFoto(g2).tap();
  await camaraDe(g2).locator('.camara-disparo:not([disabled])').waitFor();
  await g2.page.keyboard.press('Escape');
  await camaraDe(g2).waitFor({ state: 'hidden' });
  ok(await flujosAbiertos(g2) === 0, 'con Esc también se cierra y se apaga');

  // ---- 3. Si la página se cierra mientras la cámara está abierta (la cerró el sistema), al volver se explica
  await sacarFoto(g2).tap();
  await camaraDe(g2).locator('.camara-disparo:not([disabled])').waitFor();
  await g2.page.reload();
  await g2.page.getByRole('heading', { name: 'Tus datos' }).waitFor();
  await aviso(g2.page).waitFor();
  ok(true, 'si la página se cierra con la cámara abierta, al volver el formulario sigue y explica qué pasó');
  ok(g2.errores.length === 0, 'sin errores en la consola ' + g2.errores.join('|'));
  await g2.ctx.close();

  // ---- 4. Sin permiso: se explica y se ofrece la cámara del celular; después no se insiste
  const g3 = await abrir('permiso');
  await sacarFoto(g3).tap();
  await camaraDe(g3).getByRole('alert').waitFor();
  ok(/No tenemos permiso para usar la cámara/.test(await camaraDe(g3).getByRole('alert').innerText()) && await camaraDe(g3).locator('.camara-disparo').isDisabled(), 'sin permiso para la cámara: lo explica y el botón de sacar queda apagado');
  await captura(g3.page, '20-camara-sin-permiso');
  const [selector] = await Promise.all([g3.page.waitForEvent('filechooser'), camaraDe(g3).getByRole('button', { name: 'Usar la cámara del celular' }).tap()]);
  ok(selector && !(await camaraDe(g3).count()), '"Usar la cámara del celular" cierra esa cámara y abre la del celular (fuera de la página)');
  const [selector2] = await Promise.all([g3.page.waitForEvent('filechooser'), sacarFoto(g3).tap()]);
  ok(selector2 && !(await camaraDe(g3).count()), 'y la próxima vez que toca "Sacar foto" va directo a la cámara del celular (no se insiste con la que falló)');
  await g3.ctx.close();

  // ---- 5. Un navegador sin cámara web va directo a la cámara del celular
  const g4 = await abrir('sin-api');
  const [selector3] = await Promise.all([g4.page.waitForEvent('filechooser'), sacarFoto(g4).tap()]);
  ok(selector3 && !(await camaraDe(g4).count()), 'si el navegador no tiene cámara web, "Sacar foto" abre directo la cámara del celular');
  await g4.ctx.close();

  // ---- 6. Una cámara que no responde no deja al huésped esperando para siempre
  const g5 = await abrir('colgada');
  await g5.page.clock.install(); // reloj simulado: así no hace falta esperar de verdad los 25 segundos
  await sacarFoto(g5).tap();
  await camaraDe(g5).getByText(/Abriendo la cámara/).waitFor();
  ok(true, 'mientras abre dice "Abriendo la cámara…" y avisa del permiso');
  await g5.page.clock.fastForward(20000);
  ok(!(await camaraDe(g5).getByRole('alert').count()), 'a los 20 segundos todavía espera (el huésped puede estar leyendo el pedido de permiso del navegador)');
  await g5.page.clock.fastForward(6000);
  await camaraDe(g5).getByRole('alert').waitFor();
  ok(/La cámara no responde/.test(await camaraDe(g5).getByRole('alert').innerText()) && await camaraDe(g5).getByRole('button', { name: 'Usar la cámara del celular' }).isVisible(), 'si en 25 segundos no hay respuesta, avisa y ofrece la cámara del celular');
  await g5.ctx.close();

  ok((await sql1('select count(*)::int as n from private.checkins')).n === 1, 'ninguna de estas pruebas dejó huéspedes de más ni borró nada');
  await rec.ctx.close();
});

await seccion('16. Ingreso del personal: una sola pantalla, sesión que queda abierta en el dispositivo e instalable como app', async () => {
  await reiniciar();
  await configurar({ activo: true, codigo_seg: 300, usos_max: 20 });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const abiertas = (rol) => sql1(`select count(*)::int as n from private.sesiones where rol = $1 and revocada_en is null`, [rol]).then((x) => x.n);

  // ---- el dueño pone la clave una sola vez
  const due = await contexto({ hasTouch: true, isMobile: true });
  await due.page.goto(BASE + '#/entrar');
  await due.page.locator('input[name=clave]').waitFor();
  ok(await due.page.getByRole('heading', { name: 'Ingreso del personal' }).isVisible(), 'en #/entrar hay una sola pantalla de ingreso para todo el personal');
  await sinDesborde(due.page, 'ingreso del personal (celular)');
  await captura(due.page, '55-personal-ingreso');
  await due.page.locator('input[name=clave]').fill('clave-equivocada');
  await due.page.getByRole('button', { name: 'Entrar' }).click();
  await due.page.getByRole('alert').waitFor();
  ok(/Clave incorrecta/.test(await due.page.getByRole('alert').innerText()) && await abiertas('admin') === 0, 'una clave mala se rechaza y no abre ninguna sesión');
  await due.page.locator('input[name=clave]').fill(CLAVE_ADMIN);
  await due.page.getByRole('button', { name: 'Entrar' }).click();
  await due.page.waitForURL(/#\/admin$/);
  await due.page.getByRole('heading', { name: 'Panel del dueño' }).waitFor();
  ok(true, 'con la clave del dueño se abre su panel (la pantalla reconoce el rol)');
  const guardado = await due.page.evaluate(() => ({ local: localStorage.getItem('chipre-sesion'), sesion: JSON.stringify(sessionStorage) }));
  ok(/"token":"sd_[0-9a-f]{64}"/.test(guardado.local) && !guardado.local.includes(CLAVE_ADMIN) && !guardado.sesion.includes(CLAVE_ADMIN), 'en el celular queda solo el código de dispositivo: la clave no se guarda en ningún lado');
  ok(await abiertas('admin') === 1 && (await sql1(`select etiqueta from private.sesiones order by id desc limit 1`)).etiqueta?.length > 0, 'en la base queda una sesión abierta, con el nombre del dispositivo');

  // ---- cierra la app y la vuelve a abrir: entra directo
  await due.page.close();
  const app = await due.ctx.newPage();
  app.setDefaultTimeout(12000);
  await app.goto(BASE + '#/entrar');
  await app.waitForURL(/#\/admin$/);
  await app.getByRole('heading', { name: 'Panel del dueño' }).waitFor();
  ok(!(await app.locator('input[name=clave]').count()), 'al volver a abrir la app entra directo, sin pedir la clave');
  await app.goto(BASE + '#/admin/huespedes');
  await app.getByRole('heading', { name: 'Huéspedes' }).first().waitFor();
  ok(true, 'y las demás pantallas del dueño también');
  await app.goto(BASE + '#/recepcion');
  await app.locator('.codigo-grande').waitFor();
  ok(await app.getByRole('link', { name: 'Inicio' }).isVisible(), 'el dueño también entra a recepción con la misma sesión, y desde ahí vuelve a su panel con la pestaña Inicio');
  await captura(app, '56-dueno-ve-recepcion');
  await app.goto(BASE + '#/admin');
  await app.getByRole('link', { name: /Código para el huésped/ }).waitFor();
  ok(true, 'en su inicio hay un acceso al código para el huésped');

  // ---- recepción: su clave abre recepción, y solo recepción
  const rec = await contexto({ hasTouch: true, isMobile: true });
  await rec.page.goto(BASE + '#/entrar');
  await rec.page.locator('input[name=clave]').fill(CLAVE_RECEPCION);
  await rec.page.getByRole('button', { name: 'Entrar' }).click();
  await rec.page.waitForURL(/#\/recepcion$/);
  await rec.page.locator('.codigo-grande').waitFor();
  ok(!(await rec.page.getByRole('link', { name: 'Inicio' }).count()), 'con la clave de recepción se abre recepción (sin pestaña al panel del dueño)');
  await rec.page.reload();
  await rec.page.locator('.codigo-grande').waitFor();
  ok(true, 'y al recargar sigue adentro');
  await rec.page.goto(BASE + '#/admin');
  await rec.page.locator('input[name=clave]').waitFor();
  ok(await rec.page.getByRole('heading', { name: 'Panel del dueño' }).isVisible(), 'pero el panel del dueño le pide la clave del dueño');
  await rec.page.goto(BASE + '#/recepcion');
  await rec.page.locator('.codigo-grande').waitFor();

  // ---- el dueño ve los dispositivos y cierra los demás
  await app.reload();
  await app.getByRole('region', { name: 'Dispositivos con sesión abierta' }).waitFor();
  await hasta(async () => (await app.locator('.dispositivos .foto-item').count()) === 2, 8000);
  ok(await app.getByText(/este dispositivo/).isVisible() && await app.locator('.dispositivos').getByText('Recepción', { exact: false }).first().isVisible(), 'el dueño ve la lista de dispositivos: el suyo y el de recepción');
  await sinDesborde(app, 'panel del dueño con la lista de dispositivos (celular)');
  await captura(app, '57-dueno-dispositivos');
  app.on('dialog', (d) => d.accept());
  await app.getByRole('button', { name: 'Cerrar en los demás dispositivos' }).click();
  await hasta(async () => (await abiertas('recepcion')) === 0, 8000);
  ok(await abiertas('admin') === 1, 'cierra en los demás dispositivos y el del dueño se queda adentro');
  await rec.page.reload();
  await rec.page.locator('input[name=clave]').waitFor();
  ok(true, 'el celular de recepción queda afuera: al abrir pide la clave de nuevo');
  const filas = (await sql1(`select count(*)::int as n from private.sesiones`)).n;
  ok(filas === 2, 'nada se borró: las sesiones cerradas siguen en la base marcadas como cerradas');

  // ---- "Salir" cierra la sesión de ese dispositivo
  await rec.page.locator('input[name=clave]').fill(CLAVE_RECEPCION);
  await rec.page.getByRole('button', { name: 'Entrar' }).click();
  await rec.page.locator('.codigo-grande').waitFor();
  ok(await abiertas('recepcion') === 1, 'recepción vuelve a entrar con su clave');
  await rec.page.getByRole('button', { name: 'Más' }).click();
  await rec.page.getByRole('button', { name: /^Salir/ }).click();
  await rec.page.locator('input[name=clave]').waitFor();
  ok(await abiertas('recepcion') === 0 && (await rec.page.evaluate(() => localStorage.getItem('chipre-sesion'))) === null, '"Salir" cierra la sesión en la base y borra el código del celular');

  // ---- un celular abierto no puede cambiar la clave del dueño
  await app.goto(BASE + '#/admin/editar/datos');
  const claveActual = app.getByLabel('Tu clave actual');
  await claveActual.waitFor();
  await claveActual.fill('no-es-la-clave');
  await app.getByLabel('Clave nueva (mínimo 10 caracteres)').fill('una-clave-nueva-12345');
  await app.getByLabel('Repetí la clave nueva').fill('una-clave-nueva-12345');
  await app.getByRole('button', { name: 'Cambiar clave' }).click();
  await app.getByText('Clave incorrecta.').waitFor();
  ok((await sql1(`select count(*)::int as n from private.sesiones where rol = 'admin' and revocada_en is null`)).n === 1, 'para cambiar la clave del dueño hay que escribir la clave actual: con una mala no pasa nada');
  const otro = await contexto({ hasTouch: true, isMobile: true });
  await otro.page.goto(BASE + '#/entrar');
  await otro.page.locator('input[name=clave]').fill(CLAVE_ADMIN);
  await otro.page.getByRole('button', { name: 'Entrar' }).click();
  await otro.page.waitForURL(/#\/admin$/);
  await claveActual.fill(CLAVE_ADMIN);
  await app.getByRole('button', { name: 'Cambiar clave' }).click();
  await app.getByText(/Clave cambiada/).waitFor();
  ok(true, 'con la clave actual se cambia');
  ok(await abiertas('admin') === 1, 'cierra la sesión de los demás dispositivos del dueño y abre una nueva en este');
  await otro.page.reload();
  await otro.page.locator('input[name=clave]').waitFor();
  ok(true, 'el otro dispositivo del dueño queda afuera: ahí hay que usar la clave nueva');
  await app.reload();
  await app.getByRole('heading', { name: /Datos generales|Panel/ }).first().waitFor();
  ok(!(await app.locator('input[name=clave]').count()), 'y este dispositivo sigue adentro');
  await due.ctx.close(); await rec.ctx.close(); await otro.ctx.close();

  // ---- instalable como app
  const inst = await contexto({ hasTouch: true, isMobile: true });
  await inst.page.goto(BASE + '#/entrar');
  await inst.page.locator('input[name=clave]').waitFor();
  const href = await inst.page.locator('link[rel=manifest]').getAttribute('href');
  ok(href === 'personal.webmanifest', 'el ingreso del personal ofrece el manifiesto de la app');
  const man = await inst.page.evaluate(async () => (await fetch(document.querySelector('link[rel=manifest]').href)).json());
  ok(man.display === 'standalone' && man.start_url === './#/entrar' && man.scope === './' && man.icons.length === 3 && man.icons.some((i) => i.purpose === 'maskable'), 'abre a pantalla completa en #/entrar y trae los 3 íconos (uno "maskable" para Android)');
  const iconos = await inst.page.evaluate(async (lista) => Promise.all(lista.map(async (u) => { const r = await fetch(new URL(u, document.querySelector('link[rel=manifest]').href)); return [r.status, r.headers.get('content-type')]; })), [...man.icons.map((i) => i.src), 'iconos/apple-touch-icon.png']);
  ok(iconos.every(([st, tipo]) => st === 200 && /image\/png/.test(tipo)), 'los íconos existen (incluido el de iPhone)');
  const cdp = await inst.ctx.newCDPSession(inst.page);
  // el navegador de prueba es una ventana privada: ese aviso no cuenta (en un celular de verdad no aparece)
  const { errors } = await cdp.send('Page.getInstallabilityErrors').then((r) => ({ errors: r.installabilityErrors.filter((e) => e.errorId !== 'in-incognito') })).catch(() => ({ errors: ['no se pudo consultar'] }));
  ok(errors.length === 0, 'Chrome no encuentra ningún problema para instalarla' + (errors.length ? ': ' + JSON.stringify(errors) : ''));
  await inst.page.goto(BASE + '#/');
  await menuVisible(inst.page);
  ok((await inst.page.locator('link[rel=manifest]').count()) === 0, 'la guía de los huéspedes no ofrece instalar nada');
  await inst.ctx.close();
  const iph = await contexto({ hasTouch: true, isMobile: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1' });
  await iph.page.goto(BASE + '#/entrar');
  await iph.page.getByText(/Añadir a pantalla de inicio/).waitFor();
  ok(true, 'en iPhone explica cómo agregarla a la pantalla de inicio');
  await captura(iph.page, '58-personal-iphone-instalar');
  await iph.ctx.close();
  ok((await sql1(`select count(*)::int as n from private.checkins`)).n === 0, 'nada de esto tocó los datos de huéspedes');
});

await seccion('17. App del personal: pestañas abajo, «Más» y huéspedes en tarjetas (sin deslizar de costado)', async () => {
  await reiniciar();
  await configurar({ activo: true, codigo_seg: 300, usos_max: 20, foto_url: `${back.url}/apps-script/exec` });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  await huespedPorApi({ nombre: 'Ana María', apellido: 'Pérez García', doc_numero: '30000001' }, { conFoto: true });
  await huespedPorApi({ nombre: 'Beto', apellido: 'Gómez', doc_numero: '30000002' });
  const pestanas = async (page) => (await page.locator('.tabs-personal li').allInnerTexts()).map((t) => t.trim());

  // ---- el dueño, en el celular
  const due = await contexto({ hasTouch: true, isMobile: true });
  await entrarAdmin(due.page, '#/admin/huespedes');
  await due.page.locator('.planilla tbody tr').nth(1).waitFor();
  const barra = due.page.locator('.barra-personal');
  const tabs = due.page.getByRole('navigation', { name: 'Secciones' });
  ok(/Huéspedes/.test(await barra.locator('.bp-titulo').innerText()) && /Dueño/.test(await barra.locator('.bp-quien').innerText()), 'arriba se ve el nombre de la pantalla y quién entró');
  const lista = await pestanas(due.page);
  ok(JSON.stringify(lista) === JSON.stringify(['Inicio', 'Código', 'Huéspedes', 'Equipo', 'Más']), 'abajo hay pestañas, como una app: ' + lista.join(' · '));
  ok(await tabs.getByRole('link', { name: 'Huéspedes' }).getAttribute('aria-current') === 'page', 'la pestaña de la pantalla donde estás está marcada');
  const medidas = await due.page.evaluate(() => { const c = document.querySelector('.planilla-scroll'); return { ancho: c.clientWidth, contenido: c.scrollWidth }; });
  ok(medidas.contenido <= medidas.ancho + 1, `la lista de huéspedes no se desliza hacia los costados en el celular (${medidas.contenido} de ${medidas.ancho} px)`);
  const tarjeta = due.page.locator('.planilla tbody tr', { hasText: 'Gómez' });
  ok(/Gómez\s+Beto/.test(await tarjeta.locator('.c-ape, .c-nom').allInnerTexts().then((t) => t.join(' '))) && await tarjeta.getByText('30000002').isVisible(), 'cada huésped es una tarjeta con su nombre, el documento y lo que se usa seguido');
  ok(!(await tarjeta.locator('.c-email').isVisible()), 'los datos de contacto largos quedan para el botón Editar (la tarjeta no se llena de texto)');
  const orden = await due.page.evaluate(() => { const y = (s) => document.querySelector(`.planilla tbody tr .${s}`).getBoundingClientRect().top; return y('c-ape') < y('c-pago') && y('c-pago') < y('c-doc'); });
  ok(orden, 'en la tarjeta primero va el nombre, después el pago y el documento');
  await captura(due.page, '59-huespedes-tarjetas');
  ok((await due.page.getByRole('heading', { name: 'Ajustes' }).boundingBox()).y > (await due.page.locator('.planilla tbody tr').first().boundingBox()).y, 'primero está la lista de huéspedes y los ajustes quedan más abajo');
  ok(!(await due.page.locator('#cfg-activo').isVisible()), 'y los ajustes vienen cerrados (se abren tocándolos)');

  // ---- las pestañas
  await due.page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const caja = await tabs.boundingBox();
  const alto = await due.page.evaluate(() => innerHeight);
  ok(caja.y + caja.height >= alto - 1 && caja.height >= 56, 'las pestañas quedan fijas abajo aunque se deslice la pantalla, y son lo bastante grandes para tocar');
  await tabs.getByRole('link', { name: 'Código' }).tap();
  await due.page.locator('.codigo-grande').waitFor();
  ok(await tabs.getByRole('link', { name: 'Código' }).getAttribute('aria-current') === 'page' && /Dueño/.test(await due.page.locator('.codigo-quien').innerText()), 'la pestaña Código muestra el código del dueño y dice a nombre de quién queda');
  await captura(due.page, '60-codigo-pestanas');
  await tabs.getByRole('link', { name: 'Inicio' }).tap();
  await due.page.getByRole('heading', { name: 'Panel del dueño' }).waitFor();
  ok(true, 'la pestaña Inicio vuelve al inicio del panel');

  // ---- «Más»
  const mas = tabs.getByRole('button', { name: 'Más' });
  await mas.tap();
  const dlg = due.page.getByRole('dialog', { name: 'Más' });
  await dlg.waitFor();
  const opciones = (await dlg.locator('a.bp-item, button.bp-item').allInnerTexts()).map((t) => t.split('\n')[0].trim());
  ok(JSON.stringify(opciones) === JSON.stringify(['Editar la guía', 'Ver la guía del huésped', 'Salir']), '«Más» tiene lo que no es una sección: ' + opciones.join(' · '));
  ok(/Dueño \(dueño\)/.test(await dlg.locator('.bp-sesion').innerText()), 'y dice quién tiene la sesión abierta');
  await captura(due.page, '61-mas-dueno');
  await due.page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'hidden' });
  await mas.click(); // con el mouse o el teclado el botón recibe el foco (con el dedo, según el navegador)
  await due.page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'hidden' });
  ok(await hasta(() => mas.evaluate((el) => el === document.activeElement), 3000), 'con Esc se cierra y el cursor vuelve al botón Más');
  await mas.tap();
  await dlg.getByRole('link', { name: /^Editar la guía/ }).tap();
  await due.page.locator('.tile-wrap').first().waitFor();
  ok(!(await dlg.count()) && /activa/.test(await mas.getAttribute('class')), 'elegir «Editar la guía» la abre, cierra la ventana y deja marcado «Más»');

  // ---- el editor avisa si hay cambios sin guardar
  await due.page.locator('.caja textarea').first().fill('Texto sin guardar');
  let preguntas = 0;
  due.page.on('dialog', (d) => { preguntas += 1; d.dismiss(); });
  await due.page.locator('.barra-personal').getByRole('link', { name: 'Inicio' }).tap();
  await tabs.getByRole('link', { name: 'Huéspedes' }).tap();
  await mas.tap();
  await hasta(async () => preguntas >= 3, 4000);
  ok(preguntas === 3 && /editar/i.test(await due.page.locator('.barra-personal .bp-titulo').innerText()), 'si hay cambios sin guardar, la flecha, las pestañas y «Más» preguntan antes de salir (y si se dice que no, se queda)');
  await sinDesborde(due.page, 'editor con la barra nueva (celular)');
  await captura(due.page, '62-editor-barra');
  await due.ctx.close();

  // ---- recepción: solo lo suyo
  const rec = await contexto({ hasTouch: true, isMobile: true });
  await recepcionLogin(rec.page, 'huespedes');
  await rec.page.locator('.planilla tbody tr').nth(1).waitFor();
  const listaRec = await pestanas(rec.page);
  ok(JSON.stringify(listaRec) === JSON.stringify(['Código', 'Huéspedes', 'Más']), 'recepción solo tiene Código, Huéspedes y Más: ' + listaRec.join(' · '));
  await rec.page.getByRole('button', { name: 'Más' }).tap();
  const opcionesRec = (await rec.page.getByRole('dialog', { name: 'Más' }).locator('a.bp-item, button.bp-item').allInnerTexts()).map((t) => t.split('\n')[0].trim());
  ok(JSON.stringify(opcionesRec) === JSON.stringify(['Ver la guía del huésped', 'Salir']), 'y en «Más» solo ve la guía del huésped y Salir: ' + opcionesRec.join(' · '));
  await captura(rec.page, '63-mas-recepcion');
  await rec.ctx.close();

  // ---- en la compu se sigue viendo la tabla completa
  const pc = await contexto({ viewport: { width: 1280, height: 800 } });
  await entrarAdmin(pc.page, '#/admin/huespedes');
  await pc.page.locator('.planilla tbody tr').nth(1).waitFor();
  ok(await pc.page.locator('.planilla thead th', { hasText: 'Domicilio' }).isVisible() && await pc.page.locator('.planilla .c-email').first().isVisible(), 'en la compu la lista sigue siendo una tabla con todas las columnas');
  await captura(pc.page, '64-huespedes-compu');
  await pc.ctx.close();
});

await seccion('18. Equipo: cada persona con su alias y su clave, y «habilitó» en cada check-in', async () => {
  await reiniciar();
  await configurar({ activo: true, codigo_seg: 300, usos_max: 20 });
  const checkinCon = async (codigo, nombre, doc) => {
    const ses = await back.llamar('checkin_canjear', { p_codigo: codigo }, `198.51.100.${150 + Math.floor(Math.random() * 90)}`);
    const env = await back.llamar('checkin_enviar', { p_token: ses.token, p_idioma: 'es', p_acepta: true, p_datos: { nombre, apellido: 'Prueba', email: 'p@correo.com', telefono: '+541155551234', nacionalidad: 'Argentina', localidad: 'Capital Federal', domicilio: 'Av. Corrientes 1234 5° B', doc_tipo: 'DNI', doc_numero: String(doc) } });
    if (!env.ok) throw new Error('no se pudo cargar: ' + JSON.stringify(env));
  };
  const due = await contexto({ hasTouch: true, isMobile: true });
  await entrarAdmin(due.page, '#/admin/equipo');
  await due.page.getByRole('heading', { name: 'Equipo', exact: true }).waitFor();
  const agregar = async (nombre, rol, clave) => {
    await due.page.getByRole('button', { name: 'Agregar persona' }).tap();
    await due.page.getByLabel('Nombre (como lo ves en la lista)').fill(nombre);
    if (rol === 'admin') await due.page.getByRole('radio', { name: /Dueño/ }).check();
    if (clave) await due.page.locator('#eq-clave').fill(clave); else await due.page.getByRole('button', { name: 'Generar' }).tap();
    const usada = await due.page.locator('#eq-clave').inputValue();
    await due.page.getByRole('button', { name: 'Agregar', exact: true }).tap();
    await due.page.getByText(`${nombre} ya puede entrar con su clave.`).waitFor();
    return usada;
  };
  const claveJorge = await agregar('Jorge', 'recepcion');
  ok(/^[a-z2-9]{10}$/.test(claveJorge) && !/[0oO1lI]/.test(claveJorge), 'el botón Generar arma una clave de 10 letras y números que no se confunden');
  await agregar('Mara', 'recepcion', 'mara-clave-1234');
  await agregar('Papá', 'admin', 'papa-clave-12345');
  ok((await due.page.locator('.equipo-lista .foto-item').count()) === 3, 'el dueño agrega a Jorge, Mara y Papá y los ve en la lista');
  await captura(due.page, '65-equipo');
  await due.page.getByRole('button', { name: 'Agregar persona' }).tap();
  await due.page.getByLabel('Nombre (como lo ves en la lista)').fill('jorge');
  await due.page.locator('#eq-clave').fill('otra-clave-12345');
  await due.page.getByRole('button', { name: 'Agregar', exact: true }).tap();
  await due.page.getByRole('alert').waitFor();
  ok(/Ya hay otra persona activa con ese nombre/.test(await due.page.getByRole('alert').innerText()), 'no deja repetir un nombre');
  await due.page.getByLabel('Nombre (como lo ves en la lista)').fill('Lola');
  await due.page.locator('#eq-clave').fill('mara-clave-1234');
  await due.page.getByRole('button', { name: 'Agregar', exact: true }).tap();
  await hasta(async () => /ya la usa otra persona/.test(await due.page.getByRole('alert').innerText().catch(() => '')), 4000);
  ok(/ya la usa otra persona/.test(await due.page.getByRole('alert').innerText()), 'ni repetir una clave');
  await due.page.getByRole('button', { name: 'Cancelar' }).tap();

  // ---- cada uno entra con lo suyo y ve su código
  const jorge = await contexto({ hasTouch: true, isMobile: true });
  await jorge.page.goto(BASE + '#/entrar');
  await jorge.page.locator('input[name=clave]').fill(claveJorge);
  await jorge.page.getByRole('button', { name: 'Entrar' }).click();
  await jorge.page.waitForURL(/#\/recepcion$/);
  const codJ = await codigoDeRecepcion(jorge.page);
  ok(/Jorge/.test(await jorge.page.locator('.bp-quien').innerText()) && /Jorge/.test(await jorge.page.locator('.codigo-quien').innerText()), 'Jorge entra con su clave: arriba dice Jorge y el código queda a su nombre');
  const mara = await contexto({ hasTouch: true, isMobile: true });
  await mara.page.goto(BASE + '#/entrar');
  await mara.page.locator('input[name=clave]').fill('mara-clave-1234');
  await mara.page.getByRole('button', { name: 'Entrar' }).click();
  await mara.page.waitForURL(/#\/recepcion$/);
  const codM = await codigoDeRecepcion(mara.page);
  ok(codJ !== codM, `Jorge y Mara tienen códigos distintos (${codJ} y ${codM})`);

  // ---- el check-in dice quién lo habilitó
  await checkinCon(codJ, 'Ana', 30111001);
  await checkinCon(codM, 'Beto', 30111002);
  await verPlanilla(jorge.page);
  await jorge.page.locator('.planilla tbody tr').nth(1).waitFor();
  const filaAna = jorge.page.locator('.planilla tbody tr', { hasText: 'Ana' });
  ok((await filaAna.locator('.c-hab-por').innerText()).trim() === 'Jorge' && (await jorge.page.locator('.planilla tbody tr', { hasText: 'Beto' }).locator('.c-hab-por').innerText()).trim() === 'Mara', 'la planilla de recepción dice «Habilitó» Jorge o Mara según de quién era el código');
  await captura(jorge.page, '66-habilito-recepcion');
  await due.page.goto(BASE + '#/admin/huespedes');
  await due.page.locator('.planilla tbody tr').nth(1).waitFor();
  ok(/Mara/.test(await due.page.locator('.planilla tbody tr', { hasText: 'Beto' }).locator('.c-hab-por').innerText()), 'y la del dueño también');

  // ---- cambia el alias y la clave: lo anterior no cambia
  await due.page.goto(BASE + '#/admin/equipo');
  await due.page.getByRole('button', { name: 'Editar a Jorge' }).tap();
  await due.page.getByLabel('Nombre (como lo ves en la lista)').fill('Lucas');
  await due.page.getByText(/Los check-ins que ya hizo siguen diciendo «Jorge»/).waitFor();
  await due.page.locator('#eq-clave').fill('lucas-clave-123');
  await due.page.getByRole('button', { name: 'Guardar', exact: true }).tap();
  await due.page.getByText('Cambios guardados en Lucas.').waitFor();
  ok((await sql1(`select habilitado_por from private.checkins where datos ->> 'nombre' = 'Ana'`)).habilitado_por === 'Jorge', 'Jorge pasa a ser Lucas y el check-in anterior sigue diciendo Jorge');
  await jorge.page.reload();
  await jorge.page.locator('input[name=clave]').waitFor();
  ok(true, 'el celular de Jorge queda afuera: ahí hay que poner la clave nueva');
  await jorge.page.locator('input[name=clave]').fill('lucas-clave-123');
  await jorge.page.getByRole('button', { name: 'Entrar' }).click();
  const codL = await codigoDeRecepcion(jorge.page);
  ok(/Lucas/.test(await jorge.page.locator('.bp-quien').innerText()), 'con la clave nueva entra Lucas');
  await checkinCon(codL, 'Carla', 30111003);
  ok((await sql1(`select habilitado_por from private.checkins where datos ->> 'nombre' = 'Carla'`)).habilitado_por === 'Lucas', 'y los check-ins que habilita ahora dicen Lucas');
  await due.page.goto(BASE + '#/admin/huespedes');
  await due.page.locator('.planilla tbody tr').nth(2).waitFor();
  const quien = async (n) => (await due.page.locator('.planilla tbody tr', { hasText: n }).locator('.c-hab-por').innerText()).trim();
  ok(await quien('Ana') === 'Jorge' && await quien('Carla') === 'Lucas', 'en la lista del dueño conviven: Ana con Jorge y Carla con Lucas');

  // ---- dar de baja
  await due.page.goto(BASE + '#/admin/equipo');
  due.page.once('dialog', (d) => d.accept());
  await due.page.getByRole('button', { name: 'Editar a Mara' }).tap();
  await due.page.getByRole('button', { name: 'Dar de baja' }).tap();
  await due.page.getByText('Mara quedó de baja.').waitFor();
  ok(/de baja/.test(await due.page.locator('.equipo-lista .foto-item', { hasText: 'Mara' }).innerText()), 'el dueño da de baja a Mara');
  await mara.page.reload();
  await mara.page.locator('input[name=clave]').waitFor();
  ok((await back.llamar('sesion_entrar', { p_clave: 'mara-clave-1234' }, '198.51.100.30')).ok === false, 'a Mara se le cierra el celular y su clave ya no entra');

  // ---- Papá (acceso de dueño) no maneja al equipo
  const papa = await contexto({ hasTouch: true, isMobile: true });
  await papa.page.goto(BASE + '#/entrar');
  await papa.page.locator('input[name=clave]').fill('papa-clave-12345');
  await papa.page.getByRole('button', { name: 'Entrar' }).click();
  await papa.page.waitForURL(/#\/admin$/);
  await papa.page.getByRole('heading', { name: 'Panel del dueño' }).waitFor();
  const listaPapa = (await papa.page.locator('.tabs-personal li').allInnerTexts()).map((t) => t.trim());
  ok(JSON.stringify(listaPapa) === JSON.stringify(['Inicio', 'Código', 'Huéspedes', 'Más']) && !(await papa.page.locator('nav a.tile', { hasText: 'Equipo' }).count()), 'Papá ve todo el panel, pero no la pestaña Equipo: ' + listaPapa.join(' · '));
  await papa.page.goto(BASE + '#/admin/equipo');
  await papa.page.getByRole('alert').waitFor();
  ok(/solamente el dueño/.test(await papa.page.getByRole('alert').innerText()), 'y si entra a Equipo por la dirección, la base le dice que es solo del dueño');
  await captura(papa.page, '67-equipo-solo-dueno');
  for (const c of [due, jorge, mara, papa]) await c.ctx.close();
});


await seccion('19. Continuar el check-in tardío en la misma reserva', async () => {
  await reiniciar();
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  await configurar({ activo: true, usos_max: 20 });
  const canal = (await sql1(`select id from private.catalogo where tipo = 'canal' and nombre = 'Directo'`)).id;
  const categoria = (await sql1(`select id from private.catalogo where tipo = 'categoria' and nombre = 'Doble'`)).id;
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
  const abierta = await back.llamar('recepcion_reserva_nueva', {
    p_clave: CLAVE_RECEPCION, p_habitacion: 'QA-TARDIA-1', p_monto: 100000, p_moneda: 'ARS',
    p_medio_pago: 2, p_fecha: hoy, p_noches: 1, p_canal: canal, p_categoria: categoria, p_huespedes: 2
  });
  ok(abierta.ok === true, 'se prepara una reserva sintética de dos huéspedes');
  await huespedPorApi({ nombre: 'QA-Primero', apellido: 'Prueba', email: 'qa-primero@example.test', doc_numero: '30123450', anio_nac: 1990 });

  const recep = await contexto({ isMobile: true, hasTouch: true });
  await recepcionLogin(recep.page);
  const tabEstadia = recep.page.getByRole('tab', { name: /En estadía/ });
  await tabEstadia.waitFor();
  await tabEstadia.tap();
  const fila = recep.page.locator('.pp-card', { hasText: 'QA-TARDIA-1' });
  await fila.waitFor();
  const boton = fila.getByRole('button', { name: 'Dar código' });
  await boton.scrollIntoViewIfNeeded();
  const antesY = await recep.page.evaluate(() => window.scrollY);
  await boton.tap();
  const dialogo = recep.page.getByRole('dialog', { name: 'Continuar check-in de esta reserva' });
  await dialogo.waitFor();
  ok((await dialogo.innerText()).includes('No crees una reserva nueva') && (await dialogo.locator('.codigo-grande').count()) === 1, 'abre un diálogo claro con el código y la instrucción de continuar la reserva');
  ok(await recep.page.evaluate(() => document.activeElement?.getAttribute('role') === 'dialog'), 'el foco accesible pasa al diálogo');
  ok(Math.abs((await recep.page.evaluate(() => window.scrollY)) - antesY) <= 1, 'Dar código conserva el desplazamiento de la lista');

  const botonNuevo = dialogo.getByRole('button', { name: 'Actualizar código ahora' });
  await botonNuevo.tap();
  await hasta(async () => !(await botonNuevo.isDisabled()));
  ok((await dialogo.locator('.codigo-grande').count()) === 1, 'se puede renovar el código desde el diálogo sin salir del flujo');

  const codigoEnDialogo = await dialogo.locator('.codigo-grande').innerText();
  await dialogo.getByRole('button', { name: 'Volver a reservas' }).tap();
  await dialogo.waitFor({ state: 'detached' });
  ok(await recep.page.evaluate(() => document.activeElement?.textContent?.includes('Dar código')), 'al volver, el foco regresa al botón de la reserva');
  ok((await tabEstadia.getAttribute('aria-selected')) === 'true', 'se conserva la pestaña En estadía');

  await huespedPorApi({ nombre: 'QA-Tardio', apellido: 'Prueba', email: 'qa-tardio@example.test', doc_numero: '30123451', anio_nac: 1990 });
  const resumen = await sql1(`select count(*)::int as estadias from private.estadias where habitacion = 'QA-TARDIA-1'`);
  const checkins = await sql1(`select count(*)::int as checkins from private.checkins where estadia_id = $1`, [abierta.id]);
  ok(resumen.estadias === 1 && checkins.checkins === 2, 'la segunda llegada queda en la misma reserva sin duplicarla');

  // El valor solo se compara dentro de esta prueba sintética; nunca se incluye en la salida del test.
  ok(Boolean(codigoEnDialogo), 'el diálogo mantiene el código disponible para la llegada tardía');
  await sinDesborde(recep.page, 'recepción móvil');
  ok(recep.errores.length === 0, 'el flujo no genera errores de interfaz');
  await recep.ctx.close();
});

await seccion('20. Editor único de reserva desde Reservas y Huéspedes', async () => {
  await reiniciar();
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  await configurar({ activo: true, edicion_activa: true, edicion_min: 10, dias_recepcion: 5, usos_max: 20 });
  const canal = (await sql1(`select id from private.catalogo where tipo = 'canal' and nombre = 'Directo'`)).id;
  const categoria = (await sql1(`select id from private.catalogo where tipo = 'categoria' and nombre = 'Doble'`)).id;
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
  const crear = async (habitacion) => back.llamar('recepcion_reserva_nueva', {
    p_clave: CLAVE_RECEPCION, p_habitacion: habitacion, p_monto: 100000, p_moneda: 'ARS', p_medio_pago: 2,
    p_fecha: hoy, p_noches: 2, p_canal: canal, p_categoria: categoria, p_huespedes: 1
  });
  const destino = await crear('106');
  ok(destino.ok === true, 'se prepara un destino sintético ocupado');
  await huespedPorApi({ nombre: 'QA-Destino', apellido: 'Prueba', email: 'qa-destino@example.test', doc_numero: '30123460', anio_nac: 1990 });
  const origen = await crear('105');
  ok(origen.ok === true, 'se prepara una reserva sintética con check-in');
  await huespedPorApi({ nombre: 'QA-Origen', apellido: 'Prueba', email: 'qa-origen@example.test', doc_numero: '30123461', anio_nac: 1990 });
  const numeroOrigen = (await sql1(`select numero from private.estadias where id=$1`, [origen.id])).numero;
  const antes = await sql1(`select e.id, e.monto, e.medio_pago_id, e.fecha_cobro, e.noches,
      (select array_agg(c.id order by c.id)::text from private.checkins c where c.estadia_id=e.id) as checkins
    from private.estadias e where e.id=$1`, [origen.id]);

  const dueno = await contexto({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await entrarAdmin(dueno.page, '#/recepcion');
  await dueno.page.getByRole('heading', { name: 'Reservas' }).waitFor();
  await dueno.page.getByRole('tab', { name: /En estadía/ }).tap();
  const fila = dueno.page.locator('.pp-card', { hasText: '105' });
  await fila.waitFor();
  ok(await fila.getByRole('button', { name: 'Corregir reserva' }).count() === 1
    && await fila.getByRole('button', { name: 'Corregir habitación' }).count() === 0, 'Reservas muestra una sola acción de corrección');
  await fila.getByRole('button', { name: 'Corregir reserva' }).tap();
  let editor = dueno.page.getByRole('dialog').filter({ hasText: 'Corregir la reserva' });
  await editor.waitFor();
  let editPayload = null;
  let editStatus = null;
  await dueno.page.route('**/rpc/recepcion_estadia_editar*', async (route) => {
    editPayload = route.request().postDataJSON();
    await route.continue();
  });
  const capturarEstado = (response) => {
    if (response.url().includes('/rpc/recepcion_estadia_editar')) editStatus = response.status();
  };
  dueno.page.on('response', capturarEstado);
  await editor.getByLabel('Habitación', { exact: true }).fill('106');
  await editor.getByRole('button', { name: 'Guardar solo habitación' }).tap();
  await editor.getByRole('alert').filter({ hasText: 'Los demás cambios siguen sin guardar' }).waitFor();
  let estado = await sql1(`select habitacion, noches from private.estadias where id=$1`, [origen.id]);
  ok(estado.habitacion === '106' && estado.noches === 2, 'la corrección deja guardar un destino ya asignado sin modificar noches');
  await editor.getByLabel('Cantidad de noches').fill('3');
  await editor.getByRole('button', { name: 'Guardar cambios' }).tap();
  const resultadoGuardado = await editor.waitFor({ state: 'detached', timeout: 5000 }).then(() => 'cerrado').catch(async () => {
    const alertas = await editor.getByRole('alert').allInnerTexts().catch(() => []);
    return `abierto; HTTP=${editStatus}; alertas=${alertas.join(' | ')}`;
  });
  if (resultadoGuardado !== 'cerrado') throw new Error(`guardado general no cerró el editor: ${resultadoGuardado}`);
  estado = await sql1(`select habitacion, noches from private.estadias where id=$1`, [origen.id]);
  ok(estado.habitacion === '106' && estado.noches === 3 && editStatus === 200, 'el guardado general responde 200 y aplica el cambio no financiero');
  ok(editPayload && !Object.hasOwn(editPayload, 'p_llegada_real'), 'el RPC de edición no recibe el argumento exclusivo de llegada rápida que causaba el 404 en PostgREST');
  dueno.page.off('response', capturarEstado);
  await dueno.page.unroute('**/rpc/recepcion_estadia_editar*');
  const filaActualizada = dueno.page.locator('.pp-card', { hasText: `N.º ${numeroOrigen}` });
  await filaActualizada.getByRole('button', { name: 'Corregir reserva' }).tap();
  editor = dueno.page.getByRole('dialog').filter({ hasText: 'Corregir la reserva' });
  await editor.waitFor();
  await editor.getByLabel('Habitación', { exact: true }).fill('107');
  await editor.getByLabel('Cantidad de noches').fill('4');
  await editor.getByRole('button', { name: 'Guardar cambios' }).tap();
  await editor.getByRole('alert').filter({ hasText: 'Para evitar un guardado parcial' }).waitFor();
  estado = await sql1(`select habitacion, noches from private.estadias where id=$1`, [origen.id]);
  ok(estado.habitacion === '106' && estado.noches === 3, 'habitación + otro campo se rechazan sin escrituras parciales');
  await editor.getByRole('button', { name: 'Guardar solo habitación' }).tap();
  await editor.getByRole('alert').filter({ hasText: 'Los demás cambios siguen sin guardar' }).waitFor();
  estado = await sql1(`select habitacion, noches from private.estadias where id=$1`, [origen.id]);
  ok(estado.habitacion === '107' && estado.noches === 3, 'la operación dedicada guarda solo habitación y preserva el otro cambio en el formulario');
  await dueno.page.route('**/rpc/recepcion_estadia_editar*', (route) => route.fulfill({
    status: 503, contentType: 'application/json', body: '{"message":"synthetic unavailable"}'
  }));
  await editor.getByLabel('Cantidad de noches').fill('5');
  await editor.getByRole('button', { name: 'Guardar cambios' }).tap();
  await editor.getByRole('alert').filter({ hasText: 'El servidor respondió HTTP 503' }).waitFor();
  estado = await sql1(`select habitacion, noches from private.estadias where id=$1`, [origen.id]);
  ok(estado.habitacion === '107' && estado.noches === 3, 'el fallo HTTP simulado no cambia datos y no se presenta como error de conexión');
  await dueno.page.unroute('**/rpc/recepcion_estadia_editar*');
  await editor.getByRole('button', { name: 'Guardar cambios' }).tap();
  await editor.waitFor({ state: 'detached' });
  estado = await sql1(`select habitacion, noches from private.estadias where id=$1`, [origen.id]);
  ok(estado.habitacion === '107' && estado.noches === 5, 'el reintento desde un estado fresco aplica el cambio general');
  await back.sql(`update private.estadias set creado=now()-interval '11 minutes' where id=$1`, [origen.id]);

  await dueno.page.goto(BASE + '#/recepcion/huespedes');
  await dueno.page.getByRole('heading', { name: 'Huéspedes cargados' }).waitFor();
  const grupo = dueno.page.locator('.rg').filter({ hasText: '107' }).first();
  await grupo.waitFor();
  ok(await grupo.getByRole('button', { name: /Corregir la reserva/ }).count() === 1
    && await grupo.getByRole('button', { name: 'Corregir habitación' }).count() === 0, 'el bloque de reserva en Huéspedes expone una sola acción antes de abrir la ficha');
  await grupo.getByRole('button', { name: /Corregir la reserva/ }).tap();
  editor = dueno.page.getByRole('dialog').filter({ hasText: 'Corregir la reserva' });
  await editor.waitFor();
  await editor.getByLabel('Habitación', { exact: true }).waitFor();
  await editor.getByRole('button', { name: 'Cerrar' }).tap();
  await editor.waitFor({ state: 'detached' });
  await dueno.page.getByRole('button', { name: /Ver a .*QA-Origen/ }).tap();
  const ficha = dueno.page.getByRole('dialog');
  await ficha.waitFor();
  ok(await ficha.getByRole('button', { name: 'Corregir reserva' }).count() === 1
    && await ficha.getByRole('button', { name: /Corregir habitación/ }).count() === 0, 'la ficha del huésped conserva una sola acción de corrección');
  await ficha.getByRole('button', { name: 'Corregir reserva' }).tap();
  editor = dueno.page.getByRole('dialog').filter({ hasText: 'Corregir la reserva' });
  await editor.waitFor();
  await editor.getByRole('button', { name: 'Cerrar' }).tap();
  await editor.waitFor({ state: 'detached' });

  const despues = await sql1(`select e.habitacion, e.monto, e.medio_pago_id, e.fecha_cobro, e.noches,
      (select array_agg(c.id order by c.id)::text from private.checkins c where c.estadia_id=e.id) as checkins,
      (select count(*)::int from private.checkin_auditoria a where a.accion='estadia_editar' and a.detalle->>'estadia'=$1::text) as auditoria
    from private.estadias e where e.id=$1::bigint`, [origen.id]);
  ok(despues.habitacion === '107' && antes.id === origen.id
    && ['monto','medio_pago_id','fecha_cobro','checkins'].every((k) => String(despues[k]) === String(antes[k])),
    'las dos operaciones conservan identidad, pago y check-ins de la reserva');
  ok(despues.auditoria >= 2, 'los cambios quedan auditados sin crear otra reserva');
  ok(dueno.errores.length === 0, 'las rutas sintéticas no generan errores de interfaz');
  await sinDesborde(dueno.page, 'editor unificado en celular');
  await dueno.ctx.close();

  await back.sql(`update private.estadias set creado=now()-interval '11 minutes' where id=$1`, [origen.id]);
  const rec = await contexto({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await recepcionLogin(rec.page);
  await rec.page.getByRole('tab', { name: /En estadía/ }).tap();
  const filaRecep = rec.page.locator('.pp-card', { hasText: '107' });
  await filaRecep.waitFor();
  const corregirRecep = filaRecep.getByRole('button', { name: 'Corregir reserva' });
  ok(await corregirRecep.isDisabled() && /Pasaron los 10 minutos para recepción/.test(await corregirRecep.getAttribute('title') ?? '')
    && await filaRecep.getByRole('button', { name: 'Corregir habitación' }).count() === 0,
    'recepción conserva su límite de 10 minutos y no ve una segunda acción');
  ok((await sql1(`select habitacion from private.estadias where id=$1`, [origen.id])).habitacion === '107', 'el bloqueo de recepción no modifica la reserva');
  ok(rec.errores.length === 0, 'la vista de recepción no genera errores de interfaz');
  await rec.ctx.close();
});

await seccion('21. Navegación reorganizada: reservas, salidas y hoja de creación (solo fixtures)', async () => {
  await reiniciar();
  await configurar({ activo: true, codigo_seg: 300, usos_max: 20, foto_url: `${back.url}/apps-script/exec` });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  for (const width of [390, 320]) {
    const due = await contexto({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true });
    await entrarAdmin(due.page, '#/admin');
    await due.page.getByRole('heading', { name: 'Inicio' }).waitFor();
    await due.page.getByRole('button', { name: 'Crear reserva' }).tap();
    const sheet = due.page.getByRole('dialog', { name: 'Crear reserva' });
    await sheet.waitFor();
    ok(await sheet.getByRole('button', { name: /Crear reserva con nombre/ }).isVisible() && await sheet.getByRole('button', { name: /Reserva rápida/ }).isVisible(), `${width}px: Inicio abre la hoja con los dos flujos existentes`);
    await sheet.getByRole('button', { name: /Crear reserva con nombre/ }).tap();
    await due.page.getByRole('heading', { name: 'Reservas anotadas' }).waitFor();
    await due.page.getByRole('button', { name: 'Anotar una reserva' }).tap();
    await due.page.getByRole('heading', { name: 'Anotar una reserva' }).waitFor();
    await due.page.getByRole('button', { name: 'Cancelar' }).tap();
    await due.page.goto(BASE + '#/recepcion');
    await due.page.getByRole('heading', { name: 'Reservas' }).waitFor();
    await due.page.getByRole('button', { name: 'Crear reserva' }).tap();
    await due.page.getByRole('dialog', { name: 'Crear reserva' }).getByRole('button', { name: /Reserva rápida/ }).tap();
    await due.page.getByRole('heading', { name: 'Reserva rápida \(sin nombre\)' }).waitFor();
    await due.page.getByRole('button', { name: 'Cancelar' }).tap();
    const tabsRes = due.page.getByRole('tablist', { name: 'Secciones de reservas' });
    ok(await tabsRes.getByRole('tab', { name: /Falta llegar/ }).isVisible() && await tabsRes.getByRole('tab', { name: /En estadía/ }).isVisible() && await tabsRes.getByRole('tab', { name: /Próximas/ }).isVisible() && await tabsRes.getByRole('tab', { name: /Historial/ }).isVisible(), `${width}px: Reservas mantiene tabs operativas e Historial del dueño`);
    await tabsRes.getByRole('tab', { name: /Historial/ }).tap();
    ok(await due.page.getByRole('button', { name: 'Repetidas' }).isVisible() && await due.page.getByRole('button', { name: 'Repetir', exact: true }).count() === 0, `${width}px: conserva la revisión Repetidas y quita la acción Repetir`);
    await due.page.goto(BASE + '#/recepcion/salidas');
    await due.page.getByRole('heading', { name: 'Salidas' }).waitFor();
    const tabsSal = due.page.getByRole('tablist', { name: 'Secciones de salidas' });
    const tabsSalDom = tabsSal.locator('[role=tab]');
    const etiquetasSal = (await tabsSalDom.allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').trim().replace(/\s+\d+$/, ''));
    ok(etiquetasSal.join() === 'Hoy,Próximas,Sin registrar,Historial', `${width}px: Salidas conserva las cuatro pestañas en su orden`);
    const tabHistorialSal = tabsSalDom.nth(3);
    await tabHistorialSal.scrollIntoViewIfNeeded();
    ok(await tabHistorialSal.isVisible(), `${width}px: Historial se alcanza desplazando la barra de Salidas`);
    ok(await tabsSalDom.nth(0).getAttribute('aria-selected') === 'true', `${width}px: Salidas abre Hoy por defecto para el enlace de avisos`);
    const tabHoy = tabsSalDom.nth(0);
    await tabHoy.focus();
    await due.page.keyboard.press('ArrowRight');
    ok(await tabsSalDom.nth(1).getAttribute('aria-selected') === 'true', `${width}px: ArrowRight recorre las pestañas y actualiza el panel`);
    await due.page.keyboard.press('Home');
    ok(await tabHoy.getAttribute('aria-selected') === 'true', `${width}px: Home vuelve a la primera pestaña`);
    const layoutTabs = await due.page.evaluate(() => { const e = document.querySelector('.hub-tabs'); const b=[...e.querySelectorAll('[role=tab]')].map(t=>t.getBoundingClientRect()); return { doc: document.documentElement.scrollWidth, width: document.documentElement.clientWidth, tabsScroll: e.scrollWidth, tabsClient: e.clientWidth, tabTops:b.map(x=>Math.round(x.top)) }; });
    ok(width<=350 ? new Set(layoutTabs.tabTops).size===2 : new Set(layoutTabs.tabTops).size===1, `${width}px: las cuatro pestañas están en una fila o en cuadrícula 2×2 sin recorte`);
    ok(layoutTabs.doc <= layoutTabs.width + 1 && layoutTabs.tabsScroll >= layoutTabs.tabsClient, `${width}px: el desplazamiento queda dentro de la barra de pestañas, sin ensanchar la página`);
    const desborde = await due.page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
    ok(desborde, `${width}px: las pestañas no generan desborde horizontal de página`);
    await due.ctx.close();
  }
});

await seccion('22. Geometría móvil de reservas y acciones (fixtures sintéticos)', async () => {
  await reiniciar();
  await configurar({ activo: true, edicion_activa: true, edicion_min: 10, dias_recepcion: 5, usos_max: 20 });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const canal = (await sql1(`select id from private.catalogo where tipo = 'canal' and nombre = 'Directo'`)).id;
  const categoria = (await sql1(`select id from private.catalogo where tipo = 'categoria' and nombre = 'Doble'`)).id;
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
  const manana = new Date(Date.parse(`${hoy}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
  const guardarAnotada = async (titular, ingreso, habitacion) => back.llamar('recepcion_anotada_guardar', {
    p_clave: CLAVE_RECEPCION, p_id: null, p_titular: titular, p_ingreso: ingreso, p_habitacion: habitacion,
    p_noches: 1, p_categoria: categoria, p_canal: canal, p_huespedes: 1, p_efectivo: 1000,
    p_transferencia: null, p_usd: null, p_sena: 0, p_fecha_sena: null, p_nota: null
  });
  for (const [titular, ingreso, habitacion] of [
    ['QA-Falta-1', hoy, '901'], ['QA-Falta-2', hoy, '902'],
    ['QA-PROXIMA-A-NombreCompuestoMuyLargo-Ficticio', manana, '903'], ['QA-PROXIMA-B-ApellidoExtensoDePrueba', manana, '904']
  ]) {
    const creada = await guardarAnotada(titular, ingreso, habitacion);
    ok(creada.ok === true, `se crea fixture anotada ${titular}: ${JSON.stringify(creada)}`);
  }
  let fixtureN = 0;
  const crearActiva = async (habitacion) => {
    const r = await back.llamar('recepcion_reserva_nueva', {
      p_clave: CLAVE_RECEPCION, p_habitacion: habitacion, p_monto: 1000, p_moneda: 'ARS', p_medio_pago: 2,
      p_fecha: hoy, p_noches: 2, p_canal: canal, p_categoria: categoria, p_huespedes: 1
    });
    if (!r.ok) throw new Error('no se pudo preparar fixture activa');
    fixtureN += 1;
    await huespedPorApi({ nombre: 'QA', apellido: 'FicticioApellidoCompuestoMuyLargo', email: `qa-${fixtureN}@example.test`, doc_numero: String(30100000 + fixtureN), anio_nac: 1990 });
    return r.id;
  };
  const activaA = await crearActiva('905');
  const activaB = await crearActiva('906');
  const tercera = await crearActiva('907');
  // La duplicación se crea solo en el backend local de prueba, sin depender de reglas de stock de producción.
  await back.sql(`update private.estadias set habitacion='906' where id=$1`, [tercera]);
  const layout = async (page, width, cardLocator, nombre) => {
    await cardLocator.scrollIntoViewIfNeeded();
    const r = await cardLocator.evaluate((card) => {
      const list = card.closest('ul') ?? card.parentElement;
      const edit = card.querySelector('.reserva-editar, .rg-editar:not(.rg-sumar)');
      const sumar = card.querySelector('.rg-sumar');
      const actions = card.querySelector('.reserva-caja-acciones');
      const footer = card.querySelector('.reserva-caja-pie');
      const rail = document.querySelector('.crear-reserva-rail');
      const fab = document.querySelector('.crear-fab');
      const nav = document.querySelector('.tabs-personal');
      const scroll = document.querySelector('.page.personal > .card');
      const box = (e) => { const b=e?.getBoundingClientRect(); return b && {x:b.x,y:b.y,right:b.right,bottom:b.bottom,width:b.width,height:b.height}; };
      const intersects=(a,b)=>Boolean(a&&b&&a.x<b.right&&a.right>b.x&&a.y<b.bottom&&a.bottom>b.y);
      return {card:box(card),list:box(list),edit:box(edit),sumar:box(sumar),actions:box(actions),footer:box(footer),rail:box(rail),fab:box(fab),nav:box(nav),scroll:box(scroll),
        documentWidth:document.documentElement.scrollWidth, viewport:document.documentElement.clientWidth,
        overlapFab:intersects(box(fab),box(edit))||intersects(box(fab),box(actions))||intersects(box(fab),box(footer)),overlapSumar:intersects(box(edit),box(sumar)),railSeparate:!!rail&&!!scroll&&rail.parentElement===document.querySelector('.page.personal')&&rail.getBoundingClientRect().top>=scroll.getBoundingClientRect().bottom-1,railAboveNav:!!rail&&!!nav&&rail.getBoundingClientRect().bottom<=nav.getBoundingClientRect().top+1,editTarget:!edit||edit.getBoundingClientRect().width>=44&&edit.getBoundingClientRect().height>=44,footerTargets:[...card.querySelectorAll('.reserva-icono')].every(e=>e.getBoundingClientRect().width>=44&&e.getBoundingClientRect().height>=44)};
    });
    ok(r.card && r.list && r.card.width >= r.list.width - 2, `${width}px ${nombre}: la tarjeta ocupa todo el ancho de la lista`);
    ok(!r.edit || (r.edit.x >= r.card.x && r.edit.right <= r.card.right), `${width}px ${nombre}: Corregir reserva queda dentro de la tarjeta`);
    ok(!r.actions || (r.actions.x >= r.card.x && r.actions.right <= r.card.right), `${width}px ${nombre}: acciones de check-in quedan dentro de la tarjeta`);
    ok(!r.footer || (r.footer.x >= r.card.x && r.footer.right <= r.card.right), `${width}px ${nombre}: cronología y papelera quedan dentro de la tarjeta`);
    ok(!r.overlapFab, `${width}px ${nombre}: el botón + no tapa acciones visibles`);
    if (nombre === 'Huéspedes') ok(!r.overlapSumar, `${width}px Huéspedes: «Sumar a mano» no tapa «Corregir reserva»`);
    ok(nombre === 'Huéspedes' ? !r.rail : r.railSeparate && r.railAboveNav, `${width}px ${nombre}: rail separado de la lista solo en Inicio/Reservas`);
    ok(r.editTarget && r.footerTargets, `${width}px ${nombre}: lápiz, cronología y papelera conservan targets de 44 px`);
    ok(r.documentWidth <= r.viewport + 1, `${width}px ${nombre}: no hay desborde horizontal del documento`);
  };
  for (const width of [320, 375, 390, 430]) {
    const due = await contexto({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true });
    await entrarAdmin(due.page, '#/recepcion');
    await due.page.getByRole('heading', { name: 'Reservas' }).waitFor();
    const tabs = due.page.getByRole('tablist', { name: 'Secciones de reservas' });
    await tabs.waitFor(); // Esperar la respuesta sintética antes de medir las pestañas.
    for (const label of ['Falta llegar', 'En estadía', 'Próximas', 'Historial']) {
      const tab = tabs.getByRole('tab', { name: new RegExp(label) });
      ok(await tab.isVisible(), `${width}px: pestaña ${label} visible, incluida Historial`);
      ok(await tab.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), `${width}px: etiqueta ${label} cabe sin recortarse`);
      await tab.tap();
      const railBefore = await due.page.evaluate(() => {
        const rail = document.querySelector('.crear-reserva-rail');
        const button = document.querySelector('.crear-fab');
        const b = button.getBoundingClientRect();
        return {visible: !!rail && getComputedStyle(rail).display !== 'none' && b.width >= 44 && b.height >= 44, x:b.x,y:b.y};
      });
      await due.page.locator('.page.personal > .card').evaluate((el) => { el.scrollTop=el.scrollHeight; });
      await due.page.waitForTimeout(30);
      const railAfter = await due.page.evaluate(() => { const b=document.querySelector('.crear-fab').getBoundingClientRect(); return {x:b.x,y:b.y}; });
      ok(railBefore.visible && Math.abs(railBefore.y-railAfter.y)<1 && Math.abs(railBefore.x-railAfter.x)<1, `${width}px: + sigue visible en ${label} aunque la lista se desplace`);
      await due.page.locator('.page.personal > .card').evaluate((el) => { el.scrollTop=0; });
    }
    await tabs.getByRole('tab', { name: /Falta llegar/ }).tap();
    for (const name of ['QA-Falta-1', 'QA-Falta-2']) {
      const card = due.page.locator('.pp-item', { hasText: name });
      await card.waitFor();
      await layout(due.page, width, card, 'Falta llegar');
    }
    await tabs.getByRole('tab', { name: /Próximas/ }).tap();
    if (width === 390) {
      const topFlow = await due.page.evaluate(() => {
        const root=document.querySelector('.reservas-hub');
        const tabs=root?.querySelector('.hub-tabs');
        const banner=root?.querySelector('.hub-resumen');
        const card=root?.querySelector('.pp-item');
        const t=tabs?.getBoundingClientRect();
        const b=banner?.getBoundingClientRect();
        const c=card?.getBoundingClientRect();
        const position=tabs ? getComputedStyle(tabs).position : '';
        return {position,isFirst:root?.firstElementChild===tabs,tabBottom:t?.bottom,bannerTop:b?.top,firstCardTop:c?.top};
      });
      ok(topFlow.position !== 'sticky' && topFlow.position !== 'fixed', '390px: tabs en flujo normal, no superpuestas al desplazar');
      ok(topFlow.isFirst && topFlow.tabBottom <= topFlow.bannerTop + 1, '390px reposo: tabs inmediatamente bajo el encabezado y antes de los avisos');
      ok(topFlow.tabBottom <= topFlow.firstCardTop + 1, '390px reposo: tabs antes de la primera tarjeta');
      await captura(due.page, 'reservas-proximas-390-reposo');
    }
    for (const name of ['QA-PROXIMA-A-NombreCompuestoMuyLargo-Ficticio', 'QA-PROXIMA-B-ApellidoExtensoDePrueba']) {
      const card = due.page.locator('.pp-item', { hasText: name });
      await card.waitFor();
      await layout(due.page, width, card, 'Próximas');
      if (width === 390 && name === 'QA-PROXIMA-B-ApellidoExtensoDePrueba') {
        await captura(due.page, 'reservas-proximas-390-scroll');
        const noCruce = await due.page.evaluate(() => {
          const t=document.querySelector('.hub-tabs')?.getBoundingClientRect();
          return [...document.querySelectorAll('.reserva-caja')].every(e=>{const c=e.getBoundingClientRect();return !t||c.bottom<=t.top||c.top>=t.bottom});
        });
        ok(noCruce, '390px scroll: ninguna tarjeta queda debajo/detrás de las tabs');
      }
    }
    await tabs.getByRole('tab', { name: /En estadía/ }).tap();
    const activos = due.page.locator('.pp-card');
    await activos.first().waitFor();
    const conteo = (await tabs.getByRole('tab', { name: /En estadía/ }).innerText()).replace(/\s+/g, ' ');
    ok(/En estadía\s*2/.test(conteo), `${width}px: el badge cuenta dos habitaciones únicas, no tres reservas`);
    ok(await activos.count() === 3, `${width}px: las tres reservas siguen visibles aunque dos ocupen la misma habitación`);
    for (let i = 0; i < await activos.count(); i += 1) await layout(due.page, width, activos.nth(i), 'En estadía');
    if (width === 390) { await activos.last().scrollIntoViewIfNeeded(); await captura(due.page, 'reservas-en-estadia-390-scroll'); }
    await due.page.goto(BASE + '#/recepcion/huespedes');
    const grupos = due.page.locator('.rg');
    await grupos.first().waitFor();
    ok(await due.page.locator('.rg-editar').count() >= 3, `${width}px: Huéspedes conserva Corregir reserva en cada reserva del bloque`);
    for (let i = 0; i < await grupos.count(); i += 1) await layout(due.page, width, grupos.nth(i), 'Huéspedes');
    if (width === 430) {
      const idCheckin = (await sql1('select id from private.checkins where estadia_id=$1 order by id limit 1', [activaA])).id;
      ok(Number.isFinite(Number(idCheckin)), 'fixture sintético de huésped vinculado disponible para auditoría');
      const rpcNulo = await back.llamar('admin_huesped_estadia', { p_clave: CLAVE_ADMIN, p_id: idCheckin, p_estadia: null });
      const trasRpc = await sql1('select estadia_id from private.checkins where id=$1', [idCheckin]);
      console.log(`RPC admin_huesped_estadia en backend local sintético: ${rpcNulo.ok ? 'aceptó' : 'rechazó'} p_estadia=NULL`);
      ok(rpcNulo.ok === false || trasRpc.estadia_id == null, 'fixture registra si el RPC aún permite desvincular; no se invoca en producción');
      await due.page.reload();
      await due.page.getByRole('region', { name: 'Huéspedes sin reserva vinculada' }).waitFor();
      ok(await due.page.locator('.rg').filter({ hasText: 'no es una reserva' }).count() === 1, 'un huésped sin vínculo queda rotulado como registro anterior, no como reserva');
    }
    await sinDesborde(due.page, `${width}px vistas móviles`);
    ok(due.errores.length === 0, `${width}px: sin errores de interfaz`);
    await due.ctx.close();
  }
  const llegadaParaProbar = await guardarAnotada('QA-LLEGADA-CODIGO-SINTETICA', hoy, '908');
  ok(llegadaParaProbar.ok, 'se prepara una llegada anotada de hoy para comprobar el panel de código');
  const codigoMobile = await contexto({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await entrarAdmin(codigoMobile.page, '#/recepcion');
  const scrollerCodigo = codigoMobile.page.locator('.page.personal > main.card');
  await scrollerCodigo.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  const tarjetaLlegada = codigoMobile.page.locator('.pp-item', { hasText: 'QA-LLEGADA-CODIGO-SINTETICA' });
  await tarjetaLlegada.getByRole('button', { name: 'Dar código' }).tap();
  const cobroLlegada = codigoMobile.page.getByRole('dialog');
  await cobroLlegada.getByRole('heading', { name: /Cobro/ }).waitFor();
  await cobroLlegada.locator('[role="radiogroup"][aria-labelledby="forma-etq"]').getByRole('radio', { name: /Efectivo/ }).tap();
  await cobroLlegada.locator('[role="radiogroup"][aria-labelledby="medio-etq"]').getByRole('radio').first().tap();
  await cobroLlegada.locator('.confirma input').check();
  await cobroLlegada.getByRole('button', { name: 'Hacer el check-in y dar el código' }).tap();
  const panelCodigo = codigoMobile.page.locator('.codigo-panel[aria-label="Código para el huésped"]');
  await panelCodigo.waitFor();
  await codigoMobile.page.waitForFunction(() => document.querySelector('.page.personal > main.card')?.scrollTop <= 1);
  const geometriaCodigo = await codigoMobile.page.evaluate(() => {
    const card=document.querySelector('.page.personal > main.card');
    const panel=document.querySelector('.codigo-panel[aria-label="Código para el huésped"]');
    const a=card.getBoundingClientRect(), b=panel.getBoundingClientRect();
    return {scrollTop:card.scrollTop, top:b.top, bottom:b.bottom, areaTop:a.top, areaBottom:a.bottom};
  });
  ok(geometriaCodigo.scrollTop <= 1 && geometriaCodigo.top >= geometriaCodigo.areaTop && geometriaCodigo.top < geometriaCodigo.areaBottom, 'móvil: tras check-in desde lista desplazada, el panel de código vuelve a quedar visible bajo el encabezado');
  await codigoMobile.ctx.close();

  const desktop = await contexto({ viewport: { width: 1440, height: 900 } });
  await entrarAdmin(desktop.page, '#/recepcion');
  const desktopTabs = desktop.page.getByRole('tablist', { name: 'Secciones de reservas' });
  await desktopTabs.waitFor();
  const desktopTabRows = await desktopTabs.locator('[role=tab]').evaluateAll((els) => new Set(els.map((e) => Math.round(e.getBoundingClientRect().top))).size);
  ok(desktopTabRows === 1, 'escritorio: pestañas completas en una fila');
  ok(await desktop.page.getByRole('button', { name: 'Crear reserva' }).isVisible(), 'escritorio: rail + visible en Reservas');
  const desktopRail = await desktop.page.evaluate(() => { const a=document.querySelector('.crear-fab').getBoundingClientRect(); document.querySelector('.page.personal > .card').scrollTop=120; return {x:a.x,y:a.y}; });
  await desktop.page.waitForTimeout(30);
  const desktopRailAfter=await desktop.page.evaluate(()=>{const b=document.querySelector('.crear-fab').getBoundingClientRect();return{x:b.x,y:b.y}});
  ok(Math.abs(desktopRail.y-desktopRailAfter.y)<1, 'escritorio: + no se desplaza con la lista');
  await desktop.page.goto(BASE + '#/admin');
  await desktop.page.waitForSelector('.crear-fab');
  const inicioRail = await desktop.page.evaluate(() => { const a=document.querySelector('.crear-fab').getBoundingClientRect(); document.querySelector('.page.personal > .card').scrollTop=400; return {x:a.x,y:a.y}; });
  await desktop.page.waitForTimeout(30);
  const inicioRailAfter = await desktop.page.evaluate(() => { const b=document.querySelector('.crear-fab').getBoundingClientRect(); return {x:b.x,y:b.y}; });
  ok(Math.abs(inicioRail.y-inicioRailAfter.y)<1, 'Inicio: rail + permanece visible cuando se desplaza la pantalla');
  await desktop.page.getByRole('button', {name:'Crear reserva'}).click();
  ok(await desktop.page.getByRole('button',{name:'Crear reserva con nombre'}).isVisible() && await desktop.page.getByRole('button',{name:'Reserva rápida'}).isVisible(), 'Inicio: + abre los dos formularios existentes sin duplicarlos');
  await desktop.page.getByRole('button',{name:'Cancelar'}).click();
  await desktop.ctx.close();
  const rec = await contexto({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await recepcionLogin(rec.page);
  await rec.page.getByRole('tab', { name: /Falta llegar/ }).tap();
  const cardRec = rec.page.locator('.pp-item', { hasText: 'QA-Falta-1' });
  await cardRec.waitFor();
  ok(await cardRec.getByRole('button', { name: 'Corregir reserva' }).isVisible(), 'recepción conserva la acción dentro de su ventana autorizada');
  await layout(rec.page, 390, cardRec, 'Falta llegar con rol recepción');
  await rec.ctx.close();
});

await seccion('23. Media jornada: salida, upgrade y pago separado (fixture sintético)', async () => {
  await reiniciar();
  await configurar({ activo: true, edicion_activa: true, edicion_min: 10, dias_recepcion: 5, usos_max: 20 });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
  const ayer = (d) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };
  const canal = await sql1(`select id from private.catalogo where tipo='canal' and nombre='Directo'`);
  const categoria = await sql1(`select id from private.catalogo where tipo='categoria' and nombre='Doble'`);
  const alta = await back.llamar('recepcion_reserva_nueva', {
    p_clave: CLAVE_RECEPCION, p_habitacion: '709', p_monto: 100000, p_pago_hotel: 100000, p_moneda: 'ARS', p_medio_pago: 2,
    p_fecha: hoy, p_fecha_sena: null, p_noches: 1, p_canal: canal.id, p_categoria: categoria.id, p_huespedes: 1,
    p_llegada_real: `${ayer(hoy)}T14:00:00-03:00`
  });
  if (!alta.ok) throw new Error(`fixture no creado: ${alta.error}`);
  await back.sql(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id) values(1,'{}'::jsonb,'{"aceptado":true}'::jsonb,'709',$1)`, [alta.id]);
  const habilitado = await back.llamar('admin_media_jornada_config', { p_clave: CLAVE_ADMIN, p_habilitada: true });
  if (!habilitado.ok) throw new Error(`piloto sintético no habilitado: ${habilitado.error}`);
  const due = await contexto({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await entrarAdmin(due.page, '#/recepcion/salidas');
  await due.page.getByRole('heading', { name: 'Salidas' }).first().waitFor();
  await due.page.getByRole('button', { name: 'Extender estadía' }).click();
  const modal = due.page.getByRole('dialog', { name: 'Extender la Hab. 709' });
  await modal.waitFor();
  await due.page.getByRole('radio', { name: /Media jornada/ }).check();
  ok(await due.page.getByLabel('Hora de salida').inputValue() === '16:00', 'móvil muestra media jornada con salida 16:00 por defecto');
  await due.page.getByLabel('Tarifa de media jornada (ARS)').fill('25000');
  await due.page.screenshot({ path: path.join(os.tmpdir(), 'chipre-media-jornada-390.png'), fullPage: true, timeout: 60000 });
  await due.page.getByRole('button', { name: 'Anotar media jornada' }).click();
  await modal.waitFor({ state: 'detached' });
  const estadoJornada = await back.llamar('recepcion_media_jornada_estado', { p_clave: CLAVE_RECEPCION, p_id: alta.id });
  const cobroJornada = await back.llamar('recepcion_extension_cobrar', { p_clave: CLAVE_RECEPCION, p_extension: estadoJornada.jornada.id, p_monto: 10000, p_medio_pago: 2 });
  if (!cobroJornada.ok) throw new Error(`cobro sintético de media jornada no anotado: ${cobroJornada.error}`);
  await due.page.getByRole('button', { name: 'Extender estadía' }).click();
  const upgradeModal = due.page.getByRole('dialog', { name: 'Extender la Hab. 709' });
  await due.page.getByRole('radio', { name: /Pasar a noche completa/ }).check();
  await due.page.getByLabel('Tarifa de la noche completa (ARS)').fill('40000');
  ok(await due.page.getByText(/Diferencia pendiente: ARS 30.000/).isVisible(), 'la diferencia pendiente descuenta solo los 10.000 efectivamente pagados');
  await due.page.getByRole('button', { name: 'Pasar a noche completa' }).click();
  await upgradeModal.waitFor({ state: 'detached' });
  const estado = await back.llamar('recepcion_salidas', { p_clave: CLAVE_RECEPCION });
  const fila = estado.salidas.find((x) => x.id === alta.id);
  const manana = (d) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };
  ok(fila?.salida === manana(hoy), 'el fixture queda con salida prevista mañana');
  const totals = await sql1(`select e.monto::numeric original,e.pago_hotel::numeric pagado,e.noches,
    (select count(*) from private.estadia_cobros c where c.estadia_id=e.id and c.extension_id is null) pagos_originales,
    private.estadia_salida(e.id)::text salida,private.estadia_hora_salida(e.id)::text hora
    from private.estadias e where e.id=$1`, [alta.id]);
  ok(Number(totals.original) === 100000 && Number(totals.pagado) === 100000 && totals.noches === 1 && totals.salida !== hoy && totals.hora === '10:00:00', 'upgrade conserva la reserva y fija checkout a las 10 del día siguiente');
  const extensions = await back.sql(`select tipo,noches,monto::numeric monto,cobertura,reemplazada_en from private.estadia_extensiones where estadia_id=$1 order by id`, [alta.id]);
  ok(extensions.length === 2 && extensions[0].tipo === 'media_jornada' && extensions[0].reemplazada_en && extensions[1].tipo === 'noche' && Number(extensions[1].monto) === 40000, 'queda una línea de media jornada histórica y una de noche completa');
  ok(fila?.salida_hora === '10:00:00' && totals.pagos_originales === 0, 'Salidas muestra 10:00 y no se registró cobro del upgrade automáticamente');
  await sinDesborde(due.page, 'media jornada a 390px');
  await due.ctx.close();

  // Recepción también ve la opción del piloto habilitado, pero el dueño sigue
  // siendo quien activa/desactiva la bandera. Este segundo fixture solo abre el modal.
  const altaRec = await back.llamar('recepcion_reserva_nueva', {
    p_clave: CLAVE_RECEPCION, p_habitacion: '710', p_monto: 50000, p_pago_hotel: 50000, p_moneda: 'ARS', p_medio_pago: 2,
    p_fecha: hoy, p_fecha_sena: null, p_noches: 1, p_canal: canal.id, p_categoria: categoria.id, p_huespedes: 1,
    p_llegada_real: `${ayer(hoy)}T14:00:00-03:00`
  });
  if (!altaRec.ok) throw new Error(`fixture de recepción no creado: ${altaRec.error}`);
  await back.sql(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id) values(1,'{}'::jsonb,'{"aceptado":true}'::jsonb,'710',$1)`, [altaRec.id]);
  const recep = await contexto({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const mediaStatusReception = await back.llamar('recepcion_media_jornada_estado', {p_clave:CLAVE_RECEPCION,p_id:altaRec.id});
  ok(mediaStatusReception.ok && mediaStatusReception.habilitada, `el servidor devuelve piloto habilitado a recepción (${mediaStatusReception.error ?? mediaStatusReception.habilitada})`);
  await recepcionLogin(recep.page);
  await recep.page.goto(BASE + '#/recepcion/salidas');
  await recep.page.getByRole('heading', { name: 'Salidas' }).first().waitFor();
  await recep.page.getByRole('button', { name: 'Extender estadía' }).click();
  await recep.page.getByRole('dialog', { name: 'Extender la Hab. 710' }).waitFor();
  const mediaReceptionOption = recep.page.getByRole('radio', { name: /Media jornada/ });
  await mediaReceptionOption.waitFor({ state: 'visible' });
  ok(await mediaReceptionOption.isVisible(), 'recepción ve la opción del piloto habilitado y puede abrirla');
  await recep.page.getByRole('button', { name: 'Cancelar' }).click();
  await recep.ctx.close();
});


await seccion('24. Responsable de salida: asignación y reasignación en la UI (fixtures)', async () => {
  await reiniciar();
  await configurar({ activo: true, edicion_activa: true, edicion_min: 10, dias_recepcion: 5, usos_max: 20 });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
  const ayer = (d) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };
  const canal = await sql1(`select id from private.catalogo where tipo='canal' and nombre='Directo'`);
  const categoria = await sql1(`select id from private.catalogo where tipo='categoria' and nombre='Doble'`);
  const alta = await back.llamar('recepcion_reserva_nueva', {
    p_clave: CLAVE_RECEPCION,p_habitacion:'711',p_monto:100000,p_pago_hotel:100000,p_moneda:'ARS',p_medio_pago:2,
    p_fecha:hoy,p_fecha_sena:null,p_noches:1,p_canal:canal.id,p_categoria:categoria.id,p_huespedes:1,
    p_llegada_real:`${ayer(hoy)}T14:00:00-03:00`
  });
  if (!alta.ok) throw new Error(`fixture no creado: ${alta.error}`);
  await back.sql(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id) values(1,'{}'::jsonb,'{"aceptado":true}'::jsonb,'711',$1)`, [alta.id]);
  const asignada = await back.llamar('recepcion_salida_ocupar', {p_clave:CLAVE_RECEPCION,p_estadia_id:alta.id,p_reasignar:false});
  if (!asignada.ok) throw new Error(`asignación sintética falló: ${asignada.error}`);
  const due = await contexto({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await entrarAdmin(due.page, '#/recepcion/salidas');
  const card = due.page.locator('.sal-card', {hasText:'Hab. 711'});
  await card.waitFor();
  ok(await card.getByRole('status').filter({hasText:'Se ocupa'}).isVisible(), 'dueño ve quién tomó la salida');
  const reassign = card.getByRole('button',{name:'Reasignar a mí'});
  ok(await reassign.isVisible(), 'solo dueño recibe la acción de reasignar');
  await reassign.click();
  await card.getByRole('status').filter({hasText:'Se ocupa'}).waitFor();
  await hasta(async()=> (await card.getByRole('status').allTextContents()).some(x=>x.includes('vos')));
  const afterOwnerClaim = await card.getByRole('status').allTextContents();
  ok(afterOwnerClaim.some(x=>x.includes('vos')), 'la reasignación queda reflejada como responsable propio para el dueño');
  await captura(due.page, 'responsable-salida-dueno');
  await sinDesborde(due.page, 'responsable de salida dueño a 390px');
  await due.page.setViewportSize({width:320,height:700});
  await sinDesborde(due.page, 'responsable de salida dueño a 320px');
  const ownerButtonBox=await card.getByRole('button',{name:'Liberarme'}).boundingBox();
  ok(ownerButtonBox && ownerButtonBox.x>=0 && ownerButtonBox.x+ownerButtonBox.width<=320, 'el control del dueño queda dentro de la pantalla a 320px');
  const release = card.getByRole('button',{name:'Liberarme'});
  await release.click();
  await card.getByRole('button',{name:'Yo me ocupo'}).waitFor();
  ok(await card.getByRole('button',{name:'Yo me ocupo'}).isVisible(), 'liberar restituye la acción de asignación sin cerrar la salida');
  await due.ctx.close();

  const rec = await contexto({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await recepcionLogin(rec.page);
  await rec.page.goto(BASE+'#/recepcion/salidas');
  const cardRec=rec.page.locator('.sal-card',{hasText:'Hab. 711'});
  await cardRec.waitFor();
  ok(await cardRec.getByRole('button',{name:'Yo me ocupo'}).isVisible(), 'recepción puede tomar una salida sin responsable');
  ok(await cardRec.getByRole('button',{name:'Reasignar a mí'}).count()===0, 'recepción no puede reasignar una tarea de otro rol');
  await cardRec.getByRole('button',{name:'Yo me ocupo'}).click();
  await cardRec.getByRole('button',{name:'Liberarme'}).waitFor();
  ok((await cardRec.getByRole('status').allTextContents()).some(x=>x.includes('vos')), 'la UI confirma la asignación propia a recepción');
  await captura(rec.page, 'responsable-salida-recepcion');
  await sinDesborde(rec.page, 'responsable de salida recepción a 390px');
  await rec.page.setViewportSize({width:320,height:700});
  await sinDesborde(rec.page, 'responsable de salida recepción a 320px');
  const receptionButtonBox=await cardRec.getByRole('button',{name:'Liberarme'}).boundingBox();
  ok(receptionButtonBox && receptionButtonBox.x>=0 && receptionButtonBox.x+receptionButtonBox.width<=320, 'el control de recepción queda dentro de la pantalla a 320px');
  await rec.ctx.close();
});

await navegador.close();
web.close();
await back.cerrar();
fs.rmSync(carpeta, { recursive: true, force: true });
console.log(`\n${pasos} comprobaciones, ${fallas} falla(s)`);
process.exit(fallas ? 1 : 0);
