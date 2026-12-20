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
async function huespedPorApi(datos = {}, { conFoto = false, codigo } = {}) {
  if (!/^\d{6}$/.test(String(codigo ?? ''))) throw new Error('el fixture requiere un código de reserva contextual');
  const ses = await back.llamar('checkin_canjear', { p_codigo: String(codigo) }, '198.51.100.99');
  if (conFoto) {
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7)]).toString('base64'); // lo que revisa el script es la firma del archivo
    const r = await fetch(`${back.url}/apps-script/exec`, { method: 'POST', body: JSON.stringify({ ticket: ses.foto.ticket, nombre: datos.nombre ?? 'Ana María', apellido: datos.apellido ?? 'Pérez García', imagen: jpg }) }).then((x) => x.json());
    if (!r.ok) throw new Error('no se pudo subir la foto del huésped: ' + JSON.stringify(r));
  }
  const env = await back.llamar('checkin_enviar', { p_token: ses.token, p_idioma: 'es', p_acepta: true, p_datos: { nombre: 'Ana María', apellido: 'Pérez García', email: 'ana@correo.com', telefono: '+541155551234', nacionalidad: 'Argentina', localidad: 'Capital Federal', domicilio: 'Av. Corrientes 1234 5° B', anio_nac: 1990, doc_tipo: 'DNI', doc_numero: '30123456', anio_nac: 1990, ...datos } }, '198.51.100.99');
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
const DATOS = { nombre: 'Ana María', apellido: 'Pérez García', email: 'Ana@Correo.com', telefono: '11 5555-1234', localidad: 'Capital Federal', domicilio: 'Av. Corrientes 1234 5° B', doc_numero: '30.123.456', anio_nac: 1990 };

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
  if (d.anio_nac != null) await page.getByLabel(/Año de nacimiento/i).fill(String(d.anio_nac));
}
// Recepción tiene dos pestañas: Código (#/recepcion) y Huéspedes (#/recepcion/huespedes).
const verPlanilla = (page) => page.goto(BASE + '#/recepcion/huespedes');
const verCodigo = (page) => page.goto(BASE + '#/recepcion');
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

async function crearReservaSinteticaCheckin(habitacion, esperados = 1) {
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
  const canal = (await sql1("select id from private.catalogo where tipo='canal' and nombre='Directo'" )).id;
  const categoria = (await sql1("select id from private.catalogo where tipo='categoria' and nombre='Doble'" )).id;
  const alta = await back.llamar('recepcion_reserva_nueva', {
    p_clave: CLAVE_RECEPCION,p_habitacion:habitacion,p_monto:100000,p_pago_hotel:100000,p_moneda:'ARS',p_medio_pago:2,
    p_fecha:hoy,p_fecha_sena:null,p_noches:1,p_canal:canal,p_categoria:categoria,p_huespedes:esperados
  });
  if (!alta.ok) throw new Error(`reserva sintética: ${JSON.stringify(alta)}`);
  return alta;
}
async function codigoDesdeReserva(page, habitacion) {
  const card=page.locator('.pp-card',{hasText:habitacion});
  await card.waitFor();
  await card.getByRole('button',{name:'Dar código'}).click();
  const dialog=page.getByRole('dialog',{name:'Continuar check-in de esta reserva'});
  await dialog.waitFor();
  const code=(await dialog.locator('.codigo-grande').innerText()).replace(/\D/g,'');
  if (!/^\d{6}$/.test(code)) throw new Error('el diálogo no entregó un código válido');
  return {dialog,code,card};
}
async function codigoReservaSintetica(habitacion) {
  const ctx=await contexto();
  await recepcionLogin(ctx.page);
  const {dialog,code}=await codigoDesdeReserva(ctx.page,habitacion);
  await dialog.getByRole('button',{name:'Volver a reservas'}).click();
  await dialog.waitFor({state:'detached'});
  await ctx.ctx.close();
  return code;
}

await seccion('3. Check-in web desde el código de una reserva (ruta vigente)', async () => {
  await reiniciar();
  await configurar({activo:true,edicion_activa:true,edicion_min:10,dias_recepcion:5,usos_max:20});
  await back.sql(SQL_RECEPCION,[CLAVE_RECEPCION]);
  const alta=await crearReservaSinteticaCheckin('QA-FLOW-3');
  const rec=await contexto({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await recepcionLogin(rec.page);
  const {dialog,code}=await codigoDesdeReserva(rec.page,'QA-FLOW-3');
  ok(await dialog.getByRole('heading',{name:'Continuar check-in de esta reserva'}).isVisible(),'recepción entrega el código desde la reserva que corresponde');
  ok((await dialog.innerText()).includes('No crees una reserva nueva'),'el diálogo indica continuar en la misma reserva');
  await captura(rec.page,'e2e-checkin-reserva-codigo');
  const hue=await contexto();
  await hue.page.goto(BASE+'#/registro');
  const incorrecto=code==='111111'?'000000':'111111';
  await ingresarCodigo(hue.page,incorrecto);
  await hue.page.getByText('El código no es correcto o ya venció').waitFor();
  ok(true,'un código que no corresponde se rechaza en el formulario web');
  await ingresarCodigo(hue.page,code);
  await hue.page.getByRole('heading',{name:'Tus datos'}).waitFor();
  await completarFormulario(hue.page,{...DATOS,nombre:'QA-Checkin',apellido:'Sintético',email:'qa-checkin@example.test',doc_numero:'30123480',anio_nac:1990});
  await hue.page.getByLabel(/Acepto que el hotel/).check();
  await hue.page.getByRole('button',{name:'Enviar formulario'}).click();
  await hue.page.getByRole('heading',{name:'¡Check-in realizado!'}).waitFor();
  ok(!(await hue.page.getByText('QA-Checkin').count()),'la pantalla final no vuelve a exponer los datos enviados');
  const row=await sql1('select estadia_id,habitacion,datos->>\'nombre\' nombre,consentimiento from private.checkins order by id desc limit 1');
  ok(Number(row.estadia_id)===Number(alta.id)&&row.habitacion==='QA-FLOW-3'&&row.nombre==='QA-Checkin','el check-in se asocia a la misma reserva sin crear una segunda');
  await rec.page.getByRole('button',{name:'Volver a reservas'}).click();
  await dialog.waitFor({state:'detached'});
  await rec.page.reload();
  await rec.page.getByRole('tab',{name:/En estadía/}).click();
  const active=rec.page.locator('.pp-card',{hasText:'QA-FLOW-3'});
  await active.waitFor();
  ok((await active.innerText()).includes('QA-Checkin'),'la lista de En estadía refleja el huésped en su reserva');
  await sinDesborde(rec.page,'check-in de reserva en móvil');
  ok(rec.errores.length===0&&hue.errores.length===0,'sin errores de interfaz en la entrada y recepción');
  await hue.ctx.close(); await rec.ctx.close();
});

await seccion('4. Código de reserva: usos máximos y asociación de varias personas', async () => {
  await reiniciar(); await configurar({activo:true,usos_max:3}); await back.sql(SQL_RECEPCION,[CLAVE_RECEPCION]);
  const alta=await crearReservaSinteticaCheckin('QA-GROUP-4',3);
  const rec=await contexto(); await recepcionLogin(rec.page);
  const {dialog,code}=await codigoDesdeReserva(rec.page,'QA-GROUP-4');
  for (let i=0;i<3;i++) {
    const guest=await contexto(); await guest.page.goto(BASE+'#/registro'); await ingresarCodigo(guest.page,code);
    await guest.page.getByRole('heading',{name:'Tus datos'}).waitFor();
    await completarFormulario(guest.page,{...DATOS,nombre:['Luz','Sol','Mar'][i],apellido:'Grupo',email:`qa-${i+1}@example.test`,doc_numero:String(30123481+i),anio_nac:1990});
    await guest.page.getByLabel(/Acepto que el hotel/).check(); await guest.page.getByRole('button',{name:'Enviar formulario'}).click();
    await guest.page.getByRole('heading',{name:'¡Check-in realizado!'}).waitFor(); await guest.ctx.close();
  }
  ok((await sql1('select count(*)::int n from private.checkins where estadia_id=$1',[alta.id])).n===3,'tres huéspedes ingresan con el código de la reserva sin duplicarla');
  const fourth=await contexto(); await fourth.page.goto(BASE+'#/registro'); await ingresarCodigo(fourth.page,code);
  await fourth.page.getByText('El código no es correcto o ya venció').waitFor();
  ok(true,'el mismo código se rechaza al alcanzar tres usos');
  await fourth.ctx.close();
  await rec.page.getByRole('button',{name:'Volver a reservas'}).click();
  await rec.page.getByRole('tab',{name:/En estadía/}).click();
  const active=rec.page.locator('.pp-card',{hasText:'QA-GROUP-4'}); await active.waitFor();
  ok((await active.innerText()).includes('3 de 3'),'la tarjeta de la reserva refleja los tres check-ins');
  await dialog.waitFor({state:'detached'}); await rec.ctx.close();
});

await seccion('5. Renovar código desde la reserva y anular el anterior', async () => {
  await reiniciar(); await configurar({activo:true,codigo_seg:5,usos_max:3}); await back.sql(SQL_RECEPCION,[CLAVE_RECEPCION]);
  await crearReservaSinteticaCheckin('QA-RENEW-5');
  const rec=await contexto(); await recepcionLogin(rec.page);
  const {dialog,code:oldCode}=await codigoDesdeReserva(rec.page,'QA-RENEW-5');
  const refresh=dialog.getByRole('button',{name:'Actualizar código ahora'});
  await refresh.click();
  await hasta(async()=>{const t=(await dialog.locator('.codigo-grande').innerText()).replace(/\D/g,'');return t.length===6&&t!==oldCode;},8000);
  const newCode=(await dialog.locator('.codigo-grande').innerText()).replace(/\D/g,'');
  ok(newCode.length===6&&newCode!==oldCode,'recepción puede pedir un código nuevo para la reserva');
  const bad=await back.llamar('checkin_canjear',{p_codigo:oldCode});
  const good=await back.llamar('checkin_canjear',{p_codigo:newCode});
  ok(bad?.ok===false&&good?.ok===true,'el código anterior queda invalidado y el vigente puede canjearse');
  await dialog.getByRole('button',{name:'Volver a reservas'}).click(); await rec.ctx.close();
});

await seccion('6. Edición del huésped: recepción respeta el plazo y el dueño puede corregir', async () => {
  await reiniciar(); await configurar({activo:true,edicion_activa:true,edicion_min:10,dias_recepcion:5,usos_max:20}); await back.sql(SQL_RECEPCION,[CLAVE_RECEPCION]);
  const alta=await crearReservaSinteticaCheckin('QA-EDIT-6');
  const rec=await contexto(); await recepcionLogin(rec.page); const {dialog,code}=await codigoDesdeReserva(rec.page,'QA-EDIT-6');
  await dialog.getByRole('button',{name:'Volver a reservas'}).click();
  const guestBrowser=await contexto(); await guestBrowser.page.goto(BASE+'#/registro'); await ingresarCodigo(guestBrowser.page,code);
  await guestBrowser.page.getByRole('heading',{name:'Tus datos'}).waitFor();
  await completarFormulario(guestBrowser.page,{...DATOS,nombre:'QA-Edit',apellido:'Sintético',email:'qa-edit@example.test',doc_numero:'30123490',anio_nac:1990});
  await guestBrowser.page.getByLabel(/Acepto que el hotel/).check(); await guestBrowser.page.getByRole('button',{name:'Enviar formulario'}).click();
  await guestBrowser.page.getByRole('heading',{name:'¡Check-in realizado!'}).waitFor(); await guestBrowser.ctx.close();
  const guest=(await sql1('select id from private.checkins where estadia_id=$1 order by id desc limit 1',[alta.id])).id;
  await back.sql("update private.checkins set creado=now()-interval '11 minutes' where id=$1",[guest]);
  const estadoRecepcion=await back.llamar('recepcion_estado',{p_clave:CLAVE_RECEPCION});
  const checkinRecepcion=estadoRecepcion.huespedes?.find((h)=>Number(h.id)===Number(guest));
  ok(Boolean(checkinRecepcion)&&checkinRecepcion.editable_seg===0,'la sesión de recepción recibe el check-in vencido como no editable');
  const denied=await back.llamar('recepcion_editar',{p_clave:CLAVE_RECEPCION,p_id:guest,p_datos:{nombre:'QA-HACK'},p_habitacion:'QA-EDIT-6'});
  ok(denied?.ok===false,'el servidor también rechaza la edición vencida'); await rec.ctx.close();
  const guestData=(await sql1('select datos from private.checkins where id=$1',[guest])).datos;
  const allow=await back.llamar('admin_huesped_editar',{p_clave:CLAVE_ADMIN,p_id:guest,p_datos:{...guestData,localidad:'QA City'},p_habitacion:'QA-EDIT-6'});
  ok(allow?.ok===true,'el dueño puede corregir al huésped después del plazo');
  ok((await sql1("select datos->>'localidad' ciudad,editado_por from private.checkins where id=$1",[guest])).ciudad==='QA City','la corrección del dueño queda guardada y auditada');
});

await seccion('7. Foto del documento → Drive (simulado) y asistente de conexión', async () => {
  await reiniciar();
  await configurar({ activo: true, codigo_seg: 120, edicion_activa: true, edicion_min: 10 });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);

  // asistente en el admin (el nombre de la foto lleva la hora del hotel: se usa la zona cargada en Datos generales)
  await back.sql(`update public.contenido set data = jsonb_set(data, '{hotel,zonaHoraria}', '"America/Montevideo"') where id = 1`);
  const adm = await contexto({ viewport: { width: 1000, height: 900 } });
  await entrarAdmin(adm.page, '#/admin/ajustes');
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
  await crearReservaSinteticaCheckin('QA-FOTO-7',3);
  await recepcionLogin(rec.page);
  const codigoReserva = async (habitacion='QA-FOTO-7') => {
    await rec.page.goto(BASE+'#/recepcion');
    let tarjeta=rec.page.locator('.pp-card',{hasText:habitacion});
    if (!(await hasta(()=>tarjeta.isVisible().catch(()=>false),1200))) {
      await rec.page.getByRole('tab',{name:/En estadía/}).click();
      tarjeta=rec.page.locator('.pp-card',{hasText:habitacion});
    }
    const {dialog,code}=await codigoDesdeReserva(rec.page,habitacion);
    await dialog.getByRole('button',{name:'Volver a reservas'}).click(); await dialog.waitFor({state:'detached'});
    return code;
  };
  const cod = await codigoReserva();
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
  await completarFormulario(g.page,{...DATOS,anio_nac:1990});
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
  const estadoRecepcionResponses=[];
  rec.page.on('response',async response=>{if(/\/rpc\/recepcion_estado/.test(response.url())){let data=null;try{data=await response.json()}catch{};estadoRecepcionResponses.push({status:response.status(),ok:data?.ok,hasHuespedes:Array.isArray(data?.huespedes),huespedes:Array.isArray(data?.huespedes)?data.huespedes.length:null,guestFields:Array.isArray(data?.huespedes)&&data.huespedes[0]?Object.keys(data.huespedes[0]).sort():[],hasFotoId:Boolean(data?.huespedes?.[0]?.foto_id),fotosCount:Array.isArray(data?.huespedes?.[0]?.fotos)?data.huespedes[0].fotos.length:null,hasError:Boolean(data?.error)});}});
  await verPlanilla(rec.page); await rec.page.reload();
  await rec.page.getByRole('heading',{name:'Huéspedes cargados'}).waitFor();
  await rec.page.locator('.lista-hue .rg').first().waitFor();
  ok(estadoRecepcionResponses.some(x=>x.ok&&x.huespedes===1&&x.hasFotoId), 'la respuesta de recepción carga el huésped y su referencia a la foto');
  const tarjetaHuesped=rec.page.locator('.lista-hue .rg').first();
  await tarjetaHuesped.getByRole('button',{name:/Ver a/}).click();
  const fichaHuesped=rec.page.getByRole('dialog').last();
  await fichaHuesped.locator('.ver-foto').first().waitFor({timeout:8000});
  ok((await fichaHuesped.locator('.ver-foto').first().getAttribute('href')) === `https://drive.google.com/file/d/${drive[0].id}/view`, 'en móvil, recepción abre la ficha del huésped y ve el link a Drive');
  await captura(rec.page, '34-recepcion-con-foto', { fullPage: true });
  await g.ctx.close();

  // foto obligatoria
  await configurar({ foto_modo: 'obligatoria' });
  const cod2 = await codigoReserva();
  const g2 = await contexto();
  await g2.page.goto(BASE + '#/registro');
  await ingresarCodigo(g2.page, cod2);
  await g2.page.getByRole('heading', { name: 'Tus datos' }).waitFor();
  await completarFormulario(g2.page, { ...DATOS, doc_numero: '30999888', anio_nac: 1990 });
  await g2.page.getByLabel(/Acepto que el hotel/).check();
  await g2.page.getByRole('button', { name: 'Enviar formulario' }).click();
  await g2.page.getByText('Falta la foto del documento').first().waitFor();
  ok(true, 'con la foto obligatoria no deja enviar sin foto');
  const r = await fetch(`${back.url}/rest/v1/rpc/checkin_enviar`, { method: 'POST', body: JSON.stringify({ p_token: 'x', p_datos: {}, p_idioma: 'es', p_acepta: true }) }).then((x) => x.json());
  ok(r.ok === false, 'y la base tampoco acepta saltearse la sesión');
  await g2.ctx.close();

  // si Drive falla: se puede reintentar o enviar sin foto (cuando es opcional)
  await configurar({ foto_modo: 'opcional', foto_url: `${back.url}/apps-script/no-existe` });
  const g3 = await contexto();
  await g3.page.goto(BASE + '#/registro');
  await ingresarCodigo(g3.page, await codigoReserva());
  await g3.page.getByRole('heading', { name: 'Tus datos' }).waitFor();
  await completarFormulario(g3.page, { ...DATOS, doc_numero: '30555444', anio_nac: 1990 });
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
  await crearReservaSinteticaCheckin('QA-SESSION-8');
  const rec = await contexto();
  await recepcionLogin(rec.page);
  const {dialog: dialogCodigo, code: codigo} = await codigoDesdeReserva(rec.page, 'QA-SESSION-8');
  await dialogCodigo.getByRole('button', {name:'Volver a reservas'}).click();
  await dialogCodigo.waitFor({state:'detached'});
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
  await dialogCodigo.waitFor({state:'detached'});
  const {dialog: dialogRenovado, code: codigoRenovado} = await codigoDesdeReserva(rec.page, 'QA-SESSION-8');
  await dialogRenovado.getByRole('button', {name:'Actualizar código ahora'}).click();
  await hasta(async()=> (await dialogRenovado.locator('.codigo-grande').innerText()).replace(/\D/g,'') !== codigoRenovado, 8000);
  const codigoVigente=(await dialogRenovado.locator('.codigo-grande').innerText()).replace(/\D/g,'');
  await dialogRenovado.getByRole('button', {name:'Volver a reservas'}).click();
  await ingresarCodigo(g.page, codigoVigente);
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
  const esperadas = ["admin_anotada_cancelar","admin_anotada_guardar","admin_anotadas","admin_catalogo_guardar","admin_catalogos","admin_checkin_auditoria","admin_checkin_clave_recepcion","admin_checkin_config","admin_checkin_config_guardar","admin_checkin_manual","admin_checkin_manual_anotada","admin_checkin_manual_editar","admin_cobro_anular","admin_equipo","admin_equipo_guardar","admin_estadia_checkout_y_anotar","admin_estadia_completar","admin_estadia_editar","admin_estadia_extender_reubicar","admin_estadia_habitacion_mover","admin_estadia_reabrir","admin_estadisticas","admin_extension_anular","admin_foto_permiso","admin_foto_quitar","admin_fotos","admin_habitacion_mantenimiento_resolver","admin_huesped_editar","admin_huesped_estadia","admin_huesped_quitar","admin_huesped_quitar_con_motivo","admin_huespedes","admin_huespedes_quitados","admin_inventario_categoria_guardar","admin_inventario_config_guardar","admin_inventario_extension_contexto","admin_inventario_habitacion_estado","admin_inventario_habitacion_guardar","admin_inventario_habitaciones","admin_inventario_reconciliar","admin_mantenimiento_previsualizar","admin_media_jornada_config","admin_medios_pago","admin_medios_pago_guardar","admin_push_config","admin_repetida_descartar","admin_reserva_anular","admin_reserva_min","admin_reservas_historial","admin_reservas_unificar","admin_salidas_recordatorios_config","admin_sesion_cerrar","admin_sesiones","cambiar_clave","checkin_canjear","checkin_enviar","checkin_estado","checkin_foto_registrar","checkin_sesion","guardar_contenido","inventario_selector_habitaciones","operacion_habitacion_limpieza_confirmar","operacion_habitacion_mantenimiento_guardar","operaciones_habitaciones","push_desuscribir","push_estado","push_limpiar","push_prueba","push_salidas_diarias","push_suscribir","recepcion_anotada_guardar","recepcion_anotada_unir","recepcion_codigo_nuevo","recepcion_cronologia","recepcion_editar","recepcion_entrar","recepcion_estadia_cerrar","recepcion_estadia_editar","recepcion_estadia_extender","recepcion_estadia_extender_moneda","recepcion_estadia_habitacion_corregir","recepcion_estado","recepcion_extension_cobrar","recepcion_foto_permiso","recepcion_fotos","recepcion_llegada_iniciar","recepcion_media_jornada","recepcion_media_jornada_estado","recepcion_media_jornada_noche","recepcion_proximas","recepcion_reserva_abrir","recepcion_reserva_anular","recepcion_reserva_cerrar","recepcion_reserva_nueva","recepcion_reserva_nueva","recepcion_salida_corregir","recepcion_salida_liberar","recepcion_salida_marcar","recepcion_salida_ocupar","recepcion_salidas","recepcion_salidas_responsables","sesion_cerrar","sesion_entrar","sesion_estado","verificar_clave"];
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
  await configurar({ activo: true, codigo_seg: 120, edicion_activa: true, edicion_min: 10 });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  await crearReservaSinteticaCheckin('QA-STRICT-10');
  const recCode = await contexto();
  await recepcionLogin(recCode.page);
  const {dialog: dialogCode,code: contextualCode}=await codigoDesdeReserva(recCode.page,'QA-STRICT-10');
  await dialogCode.getByRole('button',{name:'Volver a reservas'}).click();
  await dialogCode.waitFor({state:'detached'});
  await recCode.ctx.close();
  const ses = await back.llamar('checkin_canjear', { p_codigo: contextualCode });
  const envio = await back.llamar('checkin_enviar', { p_token: ses.token, p_idioma: 'es', p_acepta: true, p_datos: { nombre: 'QA-Strict', apellido: 'Sintético', email: 'qa-strict@example.test', telefono: '+541155551234', nacionalidad: 'Argentina', localidad: 'Capital Federal', domicilio: 'Dirección de prueba', doc_tipo: 'DNI', doc_numero: '30123456', anio_nac: 1990 } });
  if (!envio.ok) throw new Error(`fixture de modo desarrollo: ${envio.error}`);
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
    await rec.page.getByRole('heading', { name: 'Reservas' }).waitFor();
    await rec.page.goto(`http://localhost:${PUERTO_DEV}/#/recepcion/huespedes`);
    await rec.page.getByRole('heading', { name: 'Huéspedes' }).waitFor();
    const bloque = rec.page.locator('.lista-hue .rg').filter({ hasText: 'QA-Strict' });
    await bloque.waitFor();
    await bloque.getByRole('button', { name: /Corregir la reserva/ }).tap();
    const dialogo = rec.page.getByRole('dialog');
    await dialogo.waitFor();
    const habitacion = dialogo.getByLabel('Habitación', { exact: true });
    await habitacion.click();
    await habitacion.fill('');
    await habitacion.click();
    await rec.page.keyboard.type('306', { delay: 800 });
    ok((await habitacion.inputValue()) === '306' && await habitacion.evaluate((el) => el === document.activeElement), 'en desarrollo: la tarjeta móvil abre Corregir reserva y se escribe la habitación despacio sin perder el foco');
    const guardarHabitacion = dialogo.getByRole('button', { name: 'Guardar solo habitación' });
    await guardarHabitacion.tap();
    await dialogo.getByText('Habitación guardada. Los demás cambios siguen sin guardar.').waitFor({ timeout: 10000 });
    ok(true, 'en desarrollo: guardar solo habitación confirma la operación sin descartar otros cambios');
    await dialogo.getByRole('button', { name: 'Cancelar' }).tap();
    await dialogo.waitFor({ state: 'hidden', timeout: 10000 });
    await hasta(async () => /306/.test(await bloque.innerText()), 10000);
    ok(/306/.test(await bloque.innerText()), 'en desarrollo: la tarjeta vinculada a la reserva muestra enseguida la habitación corregida');
    ok(rec.errores.filter((e) => !/Failed to load resource|ERR_FAILED/.test(e)).length === 0, 'sin errores en la consola ' + rec.errores.join('|'));
    await rec.ctx.close();
  } finally {
    dev.kill();
  }
});

await seccion('11. Medio de pago: recepción consulta el cobro de la reserva y el dueño edita la lista', async () => {
  await reiniciar();
  await configurar({ activo: true, codigo_seg: 300, usos_max: 20 });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  await crearReservaSinteticaCheckin('QA-PAY-11',3);
  const recCode=await contexto(); await recepcionLogin(recCode.page);
  const {dialog:codeDialog,code:paymentCode}=await codigoDesdeReserva(recCode.page,'QA-PAY-11');
  await codeDialog.getByRole('button',{name:'Volver a reservas'}).click(); await codeDialog.waitFor({state:'detached'}); await recCode.ctx.close();
  for (const [nombre,apellido,doc] of [['Ana','Uno','30000001'],['Beto','Dos','30000002'],['Carla','Tres','30000003']]) await huespedPorApi({ nombre, apellido, doc_numero: doc },{codigo:paymentCode});
  const estadoCobro = async () => sql1(`select monto, moneda, medio_pago_id, fecha_cobro from private.estadias where titular='QA-PAY-11'`);
  const cobroAntes = await estadoCobro();

  const recMovil = await contexto({ hasTouch: true, isMobile: true });
  await recepcionLogin(recMovil.page, 'huespedes');
  const grupo = recMovil.page.locator('.lista-hue .rg').filter({ hasText: 'QA-PAY-11' });
  await grupo.waitFor();
  ok(/Efectivo|Transferencia/.test(await grupo.locator('.rg-plata').innerText()), 'la tarjeta móvil conserva el medio del cobro en la cabecera de reserva');
  await grupo.locator('.hf').first().tap();
  const ficha = recMovil.page.getByRole('dialog').last(); await ficha.waitFor();
  ok(await ficha.getByText('Cobro de la habitación').isVisible() && !(await ficha.getByText('Medio de pago',{exact:true}).count()), 'el medio se consulta desde la reserva, sin duplicarlo en cada huésped vinculado');
  await recMovil.ctx.close();

  const adm = await contexto({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  await entrarAdmin(adm.page, '#/admin/huespedes');
  await adm.page.goto(BASE + '#/admin/ajustes');
  await adm.page.getByRole('heading', { name: 'Ajustes', exact: true }).waitFor();
  await adm.page.locator('details.panel').filter({ hasText: 'Medios de pago' }).locator('summary').click();
  await adm.page.locator('.medios .entrada').first().waitFor();
  const nombres = () => adm.page.locator('details.panel').filter({ hasText: 'Medios de pago' }).locator('.medios .entrada').evaluateAll((els) => els.map((e) => e.value));
  const mediosIniciales = await nombres();
  ok(['Efectivo','Transferencia','USD efectivo','PayPal','Otros'].every((n) => mediosIniciales.includes(n)), 'el dueño puede revisar los medios actuales: ' + mediosIniciales.join(' · '));
  ok(!(await adm.page.getByRole('button', { name: /Quitar Otros/ }).count()), 'Otros no se puede quitar');
  const nuevo = adm.page.getByLabel('Agregar un medio de pago');
  await nuevo.fill('Tarjeta de crédito'); await adm.page.getByRole('button',{name:'Agregar',exact:true}).click();
  ok((await nombres()).includes('Tarjeta de crédito') && (await nombres()).at(-1) === 'Otros', 'el medio nuevo se agrega y Otros permanece al final: ' + (await nombres()).join(' · '));
  await nuevo.fill('efectivo'); await adm.page.getByRole('button',{name:'Agregar',exact:true}).click();
  ok(await adm.page.getByText('Ya hay un medio de pago con ese nombre').isVisible(), 'un duplicado se rechaza sin importar mayúsculas');
  await nuevo.fill('');
  await adm.page.getByRole('button',{name:'Quitar Link de pago'}).click();
  ok(await adm.page.locator('.medios-quitados li',{hasText:'Link de pago'}).isVisible(), 'el medio retirado queda recuperable en Quitados');
  await adm.page.getByRole('button',{name:'Guardar medios de pago'}).click();
  await adm.page.getByText('Medios de pago guardados').waitFor();
  const listaGuardada = (await back.sql('select nombre, activo from private.medios_pago order by id')).map((m)=>`${m.nombre}${m.activo?'':' (quitado)'}`).join('|');
  ok(listaGuardada === 'Efectivo|Transferencia|USD efectivo|PayPal|Link de pago (quitado)|Otros|Tarjeta de crédito', 'la lista se guarda sin borrar el método retirado');
  const cobroDespues = await estadoCobro();
  ok(JSON.stringify(cobroDespues) === JSON.stringify(cobroAntes), 'editar el catálogo no altera el cobro, su moneda, método ni fecha de la reserva');
  ok((await sql1('select count(*)::int as n from private.checkins')).n === 3, 'los tres check-ins siguen vinculados y no se duplicaron');
  ok(adm.errores.length === 0, 'sin errores de interfaz ' + adm.errores.join('|'));
  await adm.ctx.close();
});

await seccion('12. Planilla del admin: «Cargar más» muestra a todos los huéspedes, del más nuevo al más viejo', async () => {
  await reiniciar();
  await configurar({ activo: true, codigo_seg: 300, usos_max: 20 });
  // 120 huéspedes ya cargados (la planilla muestra de a 50)
  await back.sql(`insert into private.checkins (grupo, idioma, datos, consentimiento)
    select 1, 'es', jsonb_build_object('nombre', 'Nombre' || g, 'apellido', 'Apellido' || lpad(g::text, 3, '0'), 'email', 'h' || g || '@correo.com', 'telefono', '+541155551234', 'nacionalidad', 'Argentina', 'localidad', 'Capital Federal', 'domicilio', 'Calle ' || g, 'doc_tipo', 'DNI', 'doc_numero', (30000000 + g)::text), '{"aceptado":true}'::jsonb
      from generate_series(1, 120) g`);
  const admMovil = await contexto({ hasTouch: true, isMobile: true });
  await entrarAdmin(admMovil.page, '#/admin/huespedes');
  await admMovil.page.locator('.lista-hue .rg').first().waitFor();
  ok(/Mostrando 50 huéspedes/.test(await admMovil.page.getByRole('status').innerText()), 'en móvil la carga inicial informa los primeros 50 huéspedes');
  ok((await admMovil.page.locator('.lista-hue .hf').count()) > 0 && await admMovil.page.getByRole('button', { name: 'Cargar más' }).isVisible(), 'la lista móvil muestra tarjetas y conserva «Cargar más»');
  await admMovil.page.getByRole('button', { name: 'Cargar más' }).tap();
  await hasta(async () => /Mostrando 100 huéspedes/.test(await admMovil.page.getByRole('status').innerText()), 8000);
  ok(/Mostrando 100 huéspedes/.test(await admMovil.page.getByRole('status').innerText()), 'al pedir más en móvil se agregan huéspedes sin resetear la lista');
  await admMovil.ctx.close();
  const adm = await contexto({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  await entrarAdmin(adm.page, '#/admin/huespedes');
  const filas = () => adm.page.locator('.planilla tbody tr:not(.grupo)');
  const apellidos = () => adm.page.evaluate(() => [...document.querySelectorAll('.planilla tbody tr:not(.grupo)')].map((tr) => tr.querySelector('.c-ape')?.innerText.trim()));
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
  await crearReservaSinteticaCheckin('QA-PHOTO-13',2);
  const codeCtx=await contexto(); await recepcionLogin(codeCtx.page);
  const {dialog:codeDlg,code:photoCode}=await codigoDesdeReserva(codeCtx.page,'QA-PHOTO-13');
  await codeDlg.getByRole('button',{name:'Volver a reservas'}).click(); await codeDlg.waitFor({state:'detached'}); await codeCtx.ctx.close();
  // Ana mandó su foto al hacer el check-in; Beto no (la foto era opcional y se la salteó)
  await huespedPorApi({ nombre: 'Ana', apellido: 'Uno', doc_numero: '30000001' }, { conFoto: true,codigo:photoCode });
  await huespedPorApi({ nombre: 'Beto', apellido: 'Dos', doc_numero: '30000002' }, {codigo:photoCode});
  const drive = async () => (await fetch(`${back.url}/__test/drive`).then((x) => x.json())).filter((a) => a.mime === 'image/jpeg');
  const fotosDeBeto = () => back.sql(`select f.id, f.foto_id, f.nombre, f.origen, f.activa from private.checkin_fotos f join private.checkins k on k.id = f.checkin_id where k.datos ->> 'nombre' = 'Beto' order by f.id`);
  ok((await drive()).length === 1, 'arranca con una sola foto en Drive: la que mandó Ana');

  const admMovil = await contexto({ hasTouch: true, isMobile: true });
  await entrarAdmin(admMovil.page, '#/admin/huespedes');
  await admMovil.page.locator('.lista-hue .rg').first().waitFor();
  const anaMovil = admMovil.page.locator('.lista-hue .hf', { hasText: 'Ana' });
  await anaMovil.tap();
  const fichaAnaMovil = admMovil.page.getByRole('dialog').last(); await fichaAnaMovil.waitFor();
  ok(await fichaAnaMovil.locator('.ver-foto').isVisible() && await fichaAnaMovil.getByRole('button', { name: 'Fotos' }).isVisible(), 'en móvil, la ficha de Ana ofrece ver la foto y abrir Fotos');
  await admMovil.page.keyboard.press('Escape');
  const betoMovil = admMovil.page.locator('.lista-hue .hf', { hasText: 'Beto' });
  await betoMovil.tap();
  const fichaBetoMovil = admMovil.page.getByRole('dialog').last(); await fichaBetoMovil.waitFor();
  ok(await fichaBetoMovil.getByText('Sin foto').isVisible() && await fichaBetoMovil.getByRole('button', { name: 'Agregar foto' }).isVisible(), 'en móvil, Beto aparece sin foto y el botón está en su ficha');
  await fichaBetoMovil.getByRole('button', { name: 'Agregar foto' }).tap();
  const dlgMovil = admMovil.page.getByRole('dialog', { name: 'Fotos de Beto Dos' }); await dlgMovil.waitFor();
  ok(await dlgMovil.getByRole('button', { name: /Elegir de la galería/ }).isEnabled(), 'el flujo móvil llega al diálogo de carga con permisos del dueño');
  await admMovil.page.keyboard.press('Escape'); await admMovil.ctx.close();
  const adm = await contexto({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  await entrarAdmin(adm.page, '#/admin/huespedes');
  await adm.page.locator('.planilla tbody tr').nth(1).waitFor();
  const filaDe = (nombre) => adm.page.locator('.planilla tbody tr:not(.grupo)', { hasText: nombre });
  ok((await filaDe('Ana').locator('.ver-foto').count()) === 1 && (await filaDe('Ana').locator('.ver-foto').innerText()).trim() === 'Ver', 'en la planilla, Ana tiene su foto ("Ver")');
  ok(await filaDe('Ana').getByRole('button', { name: /Fotos/ }).isVisible(), 'y un botón "Fotos" para verlas o agregar otra');
  ok((await filaDe('Beto').locator('.ver-foto').count()) === 0 && await filaDe('Beto').getByRole('button', { name: /Agregar foto/ }).isVisible(), 'Beto no tiene foto: figura sin foto y con el botón "Agregar foto"');
  await sinDesborde(adm.page, 'admin: planilla con el botón de fotos (celular)');

  // ---- agregar la foto que Beto no mandó
  await filaDe('Beto').getByRole('button', { name: /Agregar foto/ }).click();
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
  ok((await filaDe('Beto').locator('.ver-foto').getAttribute('href')) === `https://drive.google.com/file/d/${d1[1].id}/view` && await filaDe('Beto').getByRole('button', { name: /Fotos/ }).isVisible(), 'al cerrar, la planilla ya muestra el link "Ver" que abre esa foto en Drive');

  // ---- otra foto al mismo huésped (por si la primera no se ve)
  await filaDe('Beto').getByRole('button', { name: /Fotos/ }).click();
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
  await filaDe('Beto').getByRole('button', { name: /Fotos/ }).click();
  await dlg.waitFor();
  await dlg.getByRole('button', { name: 'Volver a poner' }).tap();
  await dlg.getByText('Foto puesta de nuevo.').waitFor();
  ok(!(await dlg.getByRole('heading', { name: 'Quitadas' }).count()) && (await fotosDeBeto()).every((f) => f.activa), 'el dueño puede volver a poner la foto quitada');
  await dlg.locator('.modal-pie').getByRole('button', { name: 'Cerrar' }).tap();
  await dlg.waitFor({ state: 'hidden' });
  await hasta(async () => (await filaDe('Beto').locator('.ver-foto').count()) === 2, 8000);
  ok((await filaDe('Beto').locator('.ver-foto').allInnerTexts()).map((t) => t.trim()).join('|') === 'Ver 1|Ver 2', 'con dos fotos, la planilla muestra "Ver 1" y "Ver 2"');
  await captura(adm.page, '49-admin-planilla-dos-fotos');

  // ---- recepción solo las ve, siguiendo tarjeta → ficha → fotos en móvil
  const rec = await contexto({ hasTouch: true, isMobile: true });
  await recepcionLogin(rec.page, 'huespedes');
  await rec.page.locator('.lista-hue .rg').first().waitFor();
  await rec.page.locator('.lista-hue .hf', { hasText: 'Beto' }).tap();
  const fichaRecBeto = rec.page.getByRole('dialog').last(); await fichaRecBeto.waitFor();
  ok((await fichaRecBeto.locator('.ver-foto').count()) === 2 && await fichaRecBeto.getByRole('button', { name: 'Fotos' }).isVisible(), 'recepción ve ambas fotos en la ficha móvil y puede abrir el administrador de fotos');
  await fichaRecBeto.getByRole('button', { name: 'Fotos' }).tap();
  const recDlg = rec.page.getByRole('dialog', { name: 'Fotos de Beto Dos' }); await recDlg.waitFor();
  await recDlg.getByText('Foto 2', { exact: true }).waitFor();
  ok(await recDlg.getByText('Foto 1', { exact: true }).isVisible(), 'recepción abre las fotos desde el flujo móvil y ve la 1 y la 2');
  ok((await recDlg.getByRole('button', { name: /^Quitar/ }).count()) === 0 && (await recDlg.getByText('Quitadas').count()) === 0, 'recepción no tiene ningún botón para quitarlas');
  await rec.page.keyboard.press('Escape'); await rec.ctx.close();

  // ---- el historial de cambios
  await adm.page.goto(BASE + '#/admin/ajustes');
  await adm.page.getByRole('heading', { name: 'Ajustes', exact: true }).waitFor();
  await adm.page.locator('details.panel').filter({ hasText: 'Historial de cambios' }).locator('summary').click();
  await adm.page.locator('.historial li').first().waitFor();
  const historial = await adm.page.locator('.historial').innerText();
  ok(/agregó una foto/.test(historial) && /quitó una foto/.test(historial) && /volvió a poner una foto/.test(historial), 'queda en el historial de cambios: agregó, quitó y volvió a poner una foto');
  ok(!/Dos_Beto/.test(historial), 'sin el nombre del archivo (lleva el nombre del huésped)');

  // ---- sin Drive conectado
  await configurar({ foto_url: null });
  await adm.page.goto(BASE + '#/admin/huespedes');
  await adm.page.locator('.planilla tbody tr:not(.grupo)').first().waitFor();
  await filaDe('Ana').getByRole('button', { name: /Fotos/ }).last().click();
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
  await crearReservaSinteticaCheckin('QA-PHOTO-13B',2);
  const codeCtx=await contexto(); await recepcionLogin(codeCtx.page);
  const {dialog:codeDlg,code:photoCode}=await codigoDesdeReserva(codeCtx.page,'QA-PHOTO-13B');
  await codeDlg.getByRole('button',{name:'Volver a reservas'}).click(); await codeDlg.waitFor({state:'detached'}); await codeCtx.ctx.close();
  await huespedPorApi({ nombre: 'Ana', apellido: 'Uno', doc_numero: '30000001' }, { conFoto: true,codigo:photoCode });
  await huespedPorApi({ nombre: 'Beto', apellido: 'Dos', doc_numero: '30000002' }, {codigo:photoCode});
  const drive = async () => (await fetch(`${back.url}/__test/drive`).then((x) => x.json())).filter((a) => a.mime === 'image/jpeg');
  const fotosDe = (n) => back.sql(`select f.foto_id, f.origen, f.cargada_por, f.activa from private.checkin_fotos f join private.checkins k on k.id = f.checkin_id where k.datos ->> 'nombre' = $1 order by f.id`, [n]);

  const recMovil = await contexto({ hasTouch: true, isMobile: true });
  await recepcionLogin(recMovil.page, 'huespedes');
  await recMovil.page.locator('.lista-hue .rg').first().waitFor();
  await recMovil.page.locator('.lista-hue .hf', { hasText: 'Beto' }).tap();
  const fichaBetoRecMovil = recMovil.page.getByRole('dialog').last(); await fichaBetoRecMovil.waitFor();
  ok(await fichaBetoRecMovil.getByText('Sin foto').isVisible() && await fichaBetoRecMovil.getByRole('button', { name: 'Agregar foto' }).isVisible(), 'en móvil, recepción encuentra Agregar foto dentro de la ficha');
  await fichaBetoRecMovil.getByRole('button', { name: 'Agregar foto' }).tap();
  const fotosRecMovil = recMovil.page.getByRole('dialog', { name: 'Fotos de Beto Dos' }); await fotosRecMovil.waitFor();
  ok(await fotosRecMovil.getByRole('button', { name: /Elegir de la galería/ }).isEnabled() && !(await fotosRecMovil.getByRole('button', { name: /^Quitar/ }).count()), 'el diálogo móvil de recepción permite agregar y no ofrece quitar fotos');
  const fotoRecepcion = await jpegBase64(recMovil.page);
  await fotosRecMovil.locator('input[type=file]').nth(1).setInputFiles({ name: 'dni-sintetico.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(fotoRecepcion, 'base64') });
  await fotosRecMovil.locator('.foto-prev').waitFor();
  await fotosRecMovil.getByRole('button', { name: 'Subir esta foto' }).tap();
  await fotosRecMovil.getByText('Foto agregada.').waitFor({ timeout: 15000 });
  ok(await fotosRecMovil.getByText('Foto 1', { exact: true }).isVisible() && await fotosRecMovil.getByText(/La cargó recepción/).isVisible(), 'recepción sube la foto desde el diálogo móvil y queda atribuida al rol');
  ok((await fotosRecMovil.getByRole('button', { name: /^Quitar/ }).count()) === 0, 'después de subir sigue sin ofrecer quitarla');
  const dRec = await drive(); const fbRec = await fotosDe('Beto');
  ok(dRec.length === 2 && fbRec.length === 1 && fbRec[0].cargada_por === 'recepcion' && fbRec[0].foto_id === dRec[1].id, 'la foto simulada quedó vinculada por ID sin guardar el archivo en filas del huésped');
  await fotosRecMovil.locator('.modal-pie').getByRole('button', { name: 'Cerrar' }).tap();
  await recMovil.ctx.close();
  const rec = await contexto({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  await recepcionLogin(rec.page, 'huespedes');
  await rec.page.locator('.planilla tbody tr').nth(1).waitFor();
  const fila = (n) => rec.page.locator('.planilla tbody tr:not(.grupo)', { hasText: n });
  const filasRecFotos = rec.page.locator('.planilla tbody tr:not(.grupo)');
  ok(await filasRecFotos.nth(0).getByRole('button', { name: 'Fotos de Dos, Beto' }).isVisible() && await filasRecFotos.nth(1).getByRole('button', { name: 'Fotos de Uno, Ana' }).isVisible(), 'en escritorio la planilla conserva acciones de fotos para ambos huéspedes');
  await sinDesborde(rec.page, 'recepción: acceso a fotos comprobado antes desde tarjetas móviles');

  // lo que mandó el huésped no se puede quitar desde recepción
  await fila('Ana').getByRole('button', { name: 'Fotos de Uno, Ana' }).click();
  const dlgAna = rec.page.getByRole('dialog', { name: 'Fotos de Ana Uno' });
  await dlgAna.waitFor();
  await dlgAna.getByText(/La mandó el huésped/).waitFor();
  ok((await dlgAna.getByRole('button', { name: /^Quitar/ }).count()) === 0, 'la foto que mandó el huésped no tiene botón para quitarla');
  await dlgAna.locator('.modal-pie').getByRole('button', { name: 'Cerrar' }).tap();
  await rec.ctx.close();

  // el dueño ve las dos marcas
  const adm = await contexto({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  await entrarAdmin(adm.page, '#/admin/huespedes');
  await adm.page.locator('.planilla tbody tr:not(.grupo)').first().waitFor();
  const filaBetoDueno = adm.page.locator('.planilla tbody tr:not(.grupo)', { hasText: 'Beto' });
  await filaBetoDueno.locator('.foto-gestion').click();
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
  const alta=await crearReservaSinteticaCheckin('QA-PHOTO-14',12);
  const rec = await contexto();
  await recepcionLogin(rec.page);
  const {dialog:codeDialog,code:cod}=await codigoDesdeReserva(rec.page,'QA-PHOTO-14');
  await codeDialog.getByRole('button',{name:'Volver a reservas'}).click(); await codeDialog.waitFor({state:'detached'});
  const drive = async () => (await fetch(`${back.url}/__test/drive`).then((x) => x.json())).filter((a) => a.mime === 'image/jpeg');
  const usos = async () => (await sql1('select usos from private.codigos_usuario where estadia_id = $1 order by usuario_id limit 1',[alta.id])).usos;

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
  await crearReservaSinteticaCheckin('QA-CAMERA-15',12);
  const rec = await contexto();
  await recepcionLogin(rec.page);
  const {dialog:codeDialog,code:cod}=await codigoDesdeReserva(rec.page,'QA-CAMERA-15');
  await codeDialog.getByRole('button',{name:'Volver a reservas'}).click(); await codeDialog.waitFor({state:'detached'});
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
  await due.page.getByRole('heading', { name: 'Inicio', exact: true }).waitFor();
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
  await crearReservaSinteticaCheckin('QA-S16');
  await app.goto(BASE + '#/recepcion');
  await app.locator('.pp-card', { hasText: 'QA-S16' }).waitFor();
  const codigoSesion = await codigoDesdeReserva(app, 'QA-S16');
  ok(await codigoSesion.dialog.locator('.codigo-grande').isVisible() && /^\d{6}$/.test(codigoSesion.code), 'el dueño entrega el código desde la reserva, no desde una pestaña genérica');
  ok(await app.getByRole('link', { name: 'Inicio' }).isVisible(), 'el dueño entra a Recepción con la misma sesión y puede volver a Inicio');
  await captura(app, '56-dueno-ve-recepcion');
  await codigoSesion.dialog.getByRole('button', { name: 'Volver a reservas' }).click();
  await codigoSesion.dialog.waitFor({ state: 'detached' });
  await app.goto(BASE + '#/admin');
  await app.getByRole('heading', { name: 'Inicio', exact: true }).waitFor();
  ok(!(await app.locator('.tabs-personal a', { hasText: 'Código' }).count()), 'Inicio no presenta una pestaña Código separada; el acceso contextual sigue en Reservas');

  // ---- recepción: su clave abre recepción, y solo recepción
  const rec = await contexto({ hasTouch: true, isMobile: true });
  await rec.page.goto(BASE + '#/entrar');
  await rec.page.locator('input[name=clave]').fill(CLAVE_RECEPCION);
  await rec.page.getByRole('button', { name: 'Entrar' }).click();
  await rec.page.waitForURL(/#\/recepcion$/);
  await rec.page.locator('.pp-card', { hasText: 'QA-S16' }).waitFor();
  ok(!(await rec.page.getByRole('link', { name: 'Inicio' }).count()), 'con la clave de recepción se abre recepción (sin pestaña al panel del dueño)');
  await rec.page.reload();
  await rec.page.locator('.pp-card', { hasText: 'QA-S16' }).waitFor();
  ok(true, 'y al recargar sigue adentro');
  await rec.page.goto(BASE + '#/admin');
  await rec.page.locator('input[name=clave]').waitFor();
  ok(await rec.page.getByRole('heading', { name: 'Panel del dueño' }).isVisible(), 'pero el panel del dueño le pide la clave del dueño');
  await rec.page.goto(BASE + '#/recepcion');
  const codigoRecepcion = await codigoDesdeReserva(rec.page, 'QA-S16');
  ok(await codigoRecepcion.dialog.locator('.codigo-grande').isVisible(), 'recepción da código desde la reserva contextual, sin código global');
  await codigoRecepcion.dialog.getByRole('button', { name: 'Volver a reservas' }).click();
  await codigoRecepcion.dialog.waitFor({ state: 'detached' });

  // ---- el dueño ve los dispositivos y cierra los demás
  await app.goto(BASE + '#/admin/ajustes');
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
  await rec.page.locator('nav.tabs-personal').getByRole('button', { name: 'Más' }).click();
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
  await crearReservaSinteticaCheckin('QA-MOBILE-17',2);
  const codeCtx=await contexto(); await recepcionLogin(codeCtx.page);
  const {dialog:codeDlg,code:mobileCode}=await codigoDesdeReserva(codeCtx.page,'QA-MOBILE-17');
  await codeDlg.getByRole('button',{name:'Volver a reservas'}).click(); await codeDlg.waitFor({state:'detached'}); await codeCtx.ctx.close();
  await huespedPorApi({ nombre: 'Ana María', apellido: 'Pérez García', doc_numero: '30000001' }, { conFoto: true,codigo:mobileCode });
  await huespedPorApi({ nombre: 'Beto', apellido: 'Gómez', email:'qa-beto@example.test', doc_numero: '30000002' }, {codigo:mobileCode});
  const pestanas = async (page) => (await page.locator('.tabs-personal li').allInnerTexts()).map((t) => t.trim());

  // ---- el dueño, en el celular
  const due = await contexto({ hasTouch: true, isMobile: true });
  await entrarAdmin(due.page, '#/admin/huespedes');
  await due.page.getByRole('heading', { name: 'Huéspedes', exact: true }).waitFor();
  await due.page.locator('.lista-hue .rg').first().waitFor();
  const barra = due.page.locator('.barra-personal');
  const tabs = due.page.getByRole('navigation', { name: 'Secciones' });
  ok(/Huéspedes/.test(await barra.locator('.bp-titulo').innerText()) && /Dueño/.test(await barra.locator('.bp-quien').innerText()), 'arriba se ve el nombre de la pantalla y quién entró');
  const lista = await pestanas(due.page);
  ok(JSON.stringify(lista) === JSON.stringify(['Inicio', 'Reservas', 'Salidas', 'Huéspedes', 'Datos', 'Más']), 'abajo hay pestañas, como una app: ' + lista.join(' · '));
  ok(await tabs.getByRole('link', { name: 'Huéspedes' }).getAttribute('aria-current') === 'page', 'la pestaña de la pantalla donde estás está marcada');
  const medidas = await due.page.evaluate(() => { const c = document.querySelector('.lista-hue'); return { ancho: c.clientWidth, contenido: c.scrollWidth }; });
  ok(medidas.contenido <= medidas.ancho + 1, `la lista de huéspedes no se desliza hacia los costados en el celular (${medidas.contenido} de ${medidas.ancho} px)`);
  const tarjeta = due.page.locator('.lista-hue .hf', { hasText: 'Beto' });
  ok(await tarjeta.isVisible() && /Beto/.test(await tarjeta.innerText()) && /Gómez/.test(await tarjeta.innerText()) && /1990/.test(await tarjeta.innerText()), 'cada huésped aparece en una tarjeta compacta con nombre y año de nacimiento');
  ok(!(await tarjeta.getByText('30000002').count()), 'el documento no se expone en la tarjeta resumida');
  await tarjeta.click();
  const fichaMovil = due.page.getByRole('dialog').last();
  await fichaMovil.waitFor();
  ok(await fichaMovil.getByText('30000002').isVisible() && await fichaMovil.getByText('qa-beto@example.test').isVisible(), 'al abrir la ficha se conservan documento y contacto');
  await due.page.keyboard.press('Escape');
  await fichaMovil.waitFor({ state: 'hidden' });
  await captura(due.page, '59-huespedes-tarjetas');
  const eliminados=due.page.locator('summary',{hasText:'Huéspedes eliminados'});
  ok((await eliminados.boundingBox()).y > (await due.page.locator('.lista-hue .rg').first().boundingBox()).y, 'los controles de huéspedes eliminados quedan después de la lista');
  ok(!(await due.page.getByRole('heading',{name:'Ajustes'}).count()) && !(await due.page.locator('#cfg-activo').count()), 'los ajustes ya no se mezclan con la lista de huéspedes');

  // ---- las pestañas
  await due.page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const caja = await tabs.boundingBox();
  const alto = await due.page.evaluate(() => innerHeight);
  ok(caja.y + caja.height >= alto - 1 && caja.height >= 56, 'las pestañas quedan fijas abajo aunque se deslice la pantalla, y son lo bastante grandes para tocar');
  ok(!(await tabs.getByRole('link', { name: 'Código' }).count()), 'el código ya no ocupa una pestaña: se entrega desde la reserva correspondiente');
  await captura(due.page, '60-codigo-pestanas');
  await tabs.getByRole('link', { name: 'Inicio' }).tap();
  await due.page.getByRole('heading', { name: 'Inicio', exact: true }).waitFor();
  ok(true, 'la pestaña Inicio vuelve al inicio del panel');

  // ---- «Más»
  const mas = tabs.getByRole('button', { name: 'Más' });
  await mas.tap();
  const dlg = due.page.getByRole('dialog', { name: 'Más' });
  await dlg.waitFor();
  const opciones = (await dlg.locator('a.bp-item, button.bp-item').allInnerTexts()).map((t) => t.split('\n')[0].trim());
  ok(JSON.stringify(opciones) === JSON.stringify(['Limpieza y mantenimiento','Equipo','Inventario','Reservas anotadas','Ajustes','Editar la guía','Ver la guía del huésped','Salir']), '«Más» reúne las secciones complementarias y accesos del dueño: ' + opciones.join(' · '));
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
  await rec.page.getByRole('heading', { name: 'Huéspedes cargados' }).waitFor();
  await rec.page.locator('.lista-hue .rg').first().waitFor();
  const listaRec = await pestanas(rec.page);
  ok(JSON.stringify(listaRec) === JSON.stringify(['Reservas', 'Salidas', 'Huéspedes', 'Más']), 'recepción conserva Reservas, Salidas y Huéspedes en la barra: ' + listaRec.join(' · '));
  await rec.page.getByRole('button', { name: 'Más' }).tap();
  const opcionesRec = (await rec.page.getByRole('dialog', { name: 'Más' }).locator('a.bp-item, button.bp-item').allInnerTexts()).map((t) => t.split('\n')[0].trim());
  ok(JSON.stringify(opcionesRec) === JSON.stringify(['Limpieza y mantenimiento','Ver la guía del huésped','Salir']), 'recepción ve la operación de limpieza y sus accesos permitidos en «Más»: ' + opcionesRec.join(' · '));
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
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  await configurar({ activo: true, codigo_seg: 300, usos_max: 20 });
  const checkinCon = async (codigo, nombre, doc) => {
    const ses = await back.llamar('checkin_canjear', { p_codigo: codigo }, `198.51.100.${150 + Math.floor(Math.random() * 90)}`);
    const env = await back.llamar('checkin_enviar', { p_token: ses.token, p_idioma: 'es', p_acepta: true, p_datos: { nombre, apellido: 'Prueba', email: 'p@correo.com', telefono: '+541155551234', nacionalidad: 'Argentina', localidad: 'Capital Federal', domicilio: 'Av. Corrientes 1234 5° B', anio_nac: 1990, doc_tipo: 'DNI', doc_numero: String(doc) } });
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
  const equipo = await due.page.locator('.equipo-lista .foto-item').allInnerTexts();
  ok(['Jorge','Mara','Papá'].every((n) => equipo.some((t) => t.includes(n))), 'el dueño agrega a Jorge, Mara y Papá y los ve en la lista: ' + equipo.length + ' integrantes');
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
  await crearReservaSinteticaCheckin('QA-TEAM17-J');
  const {dialog:dlgJ,code:codJ}=await codigoDesdeReserva(jorge.page,'QA-TEAM17-J'); await dlgJ.getByRole('button',{name:'Volver a reservas'}).click(); await dlgJ.waitFor({state:'detached'});
  ok(/Jorge/.test(await jorge.page.locator('.bp-quien').innerText()) && /Jorge/.test(await jorge.page.locator('.codigo-quien').innerText()), 'Jorge entra con su clave: arriba dice Jorge y el código queda a su nombre');
  const mara = await contexto({ hasTouch: true, isMobile: true });
  await mara.page.goto(BASE + '#/entrar');
  await mara.page.locator('input[name=clave]').fill('mara-clave-1234');
  await mara.page.getByRole('button', { name: 'Entrar' }).click();
  await mara.page.waitForURL(/#\/recepcion$/);
  await crearReservaSinteticaCheckin('QA-TEAM17-M');
  const {dialog:dlgM,code:codM}=await codigoDesdeReserva(mara.page,'QA-TEAM17-M'); await dlgM.getByRole('button',{name:'Volver a reservas'}).click(); await dlgM.waitFor({state:'detached'});
  ok(codJ !== codM, `Jorge y Mara tienen códigos distintos (${codJ} y ${codM})`);

  // ---- el check-in dice quién lo habilitó
  await checkinCon(codJ, 'Ana', 30111001);
  await checkinCon(codM, 'Beto', 30111002);
  const quienEnFicha = async (page, nombre, actor) => {
    await page.locator('.lista-hue .rg').first().waitFor();
    await page.locator('.lista-hue .hf', { hasText: nombre }).tap();
    const ficha = page.getByRole('dialog').last(); await ficha.waitFor();
    const confirma = await ficha.getByText(new RegExp(`habilitó\\s+${actor}`,'i')).isVisible();
    await page.keyboard.press('Escape');
    return confirma;
  };
  await verPlanilla(jorge.page);
  ok(await quienEnFicha(jorge.page, 'Ana', 'Jorge') && await quienEnFicha(jorge.page, 'Beto', 'Mara'), 'las fichas móviles de recepción indican quién habilitó cada check-in');
  await captura(jorge.page, '66-habilito-recepcion');
  await due.page.goto(BASE + '#/admin/huespedes');
  ok(await quienEnFicha(due.page, 'Beto', 'Mara'), 'la ficha móvil del dueño también identifica quién habilitó');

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
  await jorge.page.waitForURL(/#\/recepcion(?:\/huespedes)?$/);
  await jorge.page.goto(BASE + '#/recepcion');
  await crearReservaSinteticaCheckin('QA-TEAM17-L');
  await jorge.page.reload();
  await jorge.page.getByRole('heading', { name: 'Reservas', exact: true }).waitFor();
  const {dialog:dlgL,code:codL}=await codigoDesdeReserva(jorge.page,'QA-TEAM17-L'); await dlgL.getByRole('button',{name:'Volver a reservas'}).click(); await dlgL.waitFor({state:'detached'});
  ok(/Lucas/.test(await jorge.page.locator('.bp-quien').innerText()), 'con la clave nueva entra Lucas');
  await checkinCon(codL, 'Carla', 30111003);
  ok((await sql1(`select habilitado_por from private.checkins where datos ->> 'nombre' = 'Carla'`)).habilitado_por === 'Lucas', 'y los check-ins que habilita ahora dicen Lucas');
  await due.page.goto(BASE + '#/admin/huespedes');
  ok(await quienEnFicha(due.page, 'Ana', 'Jorge') && await quienEnFicha(due.page, 'Carla', 'Lucas'), 'en las fichas móviles del dueño conviven: Ana con Jorge y Carla con Lucas');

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
  await papa.page.getByRole('heading', { name: 'Inicio', exact: true }).waitFor();
  const listaPapa = (await papa.page.locator('.tabs-personal li').allInnerTexts()).map((t) => t.trim());
  ok(JSON.stringify(listaPapa) === JSON.stringify(['Inicio','Reservas','Salidas','Huéspedes','Datos','Más']) && !(await papa.page.locator('nav a.tile', { hasText: 'Equipo' }).count()), 'Papá mantiene las pestañas operativas y no recibe acceso directo a Equipo: ' + listaPapa.join(' · '));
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
  let codigoTardia=await codigoReservaSintetica('QA-TARDIA-1');
  await huespedPorApi({ nombre: 'QA-Primero', apellido: 'Prueba', email: 'qa-primero@example.test', doc_numero: '30123450', anio_nac: 1990 },{codigo:codigoTardia});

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
  codigoTardia=codigoEnDialogo.replace(/\D/g,'');
  await dialogo.getByRole('button', { name: 'Volver a reservas' }).tap();
  await dialogo.waitFor({ state: 'detached' });
  ok(await recep.page.evaluate(() => document.activeElement?.textContent?.includes('Dar código')), 'al volver, el foco regresa al botón de la reserva');
  ok((await tabEstadia.getAttribute('aria-selected')) === 'true', 'se conserva la pestaña En estadía');

  await huespedPorApi({ nombre: 'QA-Tardio', apellido: 'Prueba', email: 'qa-tardio@example.test', doc_numero: '30123451', anio_nac: 1990 },{codigo:codigoTardia});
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
  await huespedPorApi({ nombre: 'QA-Destino', apellido: 'Prueba', email: 'qa-destino@example.test', doc_numero: '30123460', anio_nac: 1990 },{codigo:await codigoReservaSintetica('106')});
  const origen = await crear('105');
  ok(origen.ok === true, 'se prepara una reserva sintética con check-in');
  await huespedPorApi({ nombre: 'QA-Origen', apellido: 'Prueba', email: 'qa-origen@example.test', doc_numero: '30123461', anio_nac: 1990 },{codigo:await codigoReservaSintetica('105')});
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
    await huespedPorApi({ nombre: 'QA', apellido: 'FicticioApellidoCompuestoMuyLargo', email: `qa-${fixtureN}@example.test`, doc_numero: String(30100000 + fixtureN), anio_nac: 1990 },{codigo:await codigoReservaSintetica(habitacion)});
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


await seccion('25. Prueba de ruta vigente: código desde una reserva concreta', async () => {
  await reiniciar();
  await configurar({activo:true,usos_max:20,edicion_activa:true,edicion_min:10,dias_recepcion:5});
  await back.sql(SQL_RECEPCION,[CLAVE_RECEPCION]);
  const hoy=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Argentina/Buenos_Aires'}).format(new Date());
  const canal=(await sql1("select id from private.catalogo where tipo='canal' and nombre='Directo'" )).id;
  const categoria=(await sql1("select id from private.catalogo where tipo='categoria' and nombre='Doble'" )).id;
  const r=await back.llamar('recepcion_reserva_nueva',{p_clave:CLAVE_RECEPCION,p_habitacion:'QA-25',p_monto:50000,p_pago_hotel:50000,p_moneda:'ARS',p_medio_pago:2,p_fecha:hoy,p_noches:1,p_canal:canal,p_categoria:categoria,p_huespedes:1});
  if(!r.ok) throw new Error(`reserva fixture: ${r.error}`);
  const pageCtx=await contexto({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await recepcionLogin(pageCtx.page);
  const tab=pageCtx.page.getByRole('tab',{name:/Falta llegar/}); await tab.waitFor();
  const card=pageCtx.page.locator('.pp-card',{hasText:'QA-25'}); await card.waitFor();
  ok(await card.getByRole('button',{name:'Dar código'}).isVisible(),'la reserva de fixture muestra Dar código en Falta llegar');
  await card.getByRole('button',{name:'Dar código'}).click();
  const dlg=pageCtx.page.getByRole('dialog',{name:'Continuar check-in de esta reserva'}); await dlg.waitFor();
  ok(await dlg.locator('.codigo-grande').isVisible(),'la acción abre el código contextual de esta reserva');
  await pageCtx.ctx.close();
});

await seccion('26. Recambio del dueño: confirmar, cancelar y esperar limpieza (fixture)', async () => {
  await reiniciar();
  await configurar({activo:true,usos_max:20,edicion_activa:true,edicion_min:10,dias_recepcion:5});
  await back.sql(SQL_RECEPCION,[CLAVE_RECEPCION]);
  const hoy=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Argentina/Buenos_Aires'}).format(new Date());
  const ayer=(d)=>{const x=new Date(`${d}T12:00:00Z`);x.setUTCDate(x.getUTCDate()-1);return x.toISOString().slice(0,10)};
  const manana=(d)=>{const x=new Date(`${d}T12:00:00Z`);x.setUTCDate(x.getUTCDate()+1);return x.toISOString().slice(0,10)};
  const anteayer=(d)=>ayer(ayer(d));
  const canal=(await sql1("select id from private.catalogo where tipo='canal' and nombre='Directo'")).id;
  const categoria=(await sql1("select id from private.catalogo where tipo='categoria' and nombre='Doble'")).id;
  await back.exec(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por) values
      ('726','ocupada',now(),'fixture'),('727','lista',now(),'fixture'),('728','lista',now(),'fixture');
    insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,categoria_id,noche_operativa,llegada_real)
    values('726',90000,'ARS',2,current_date,'Fixture QA',90000,1,1,${canal},${categoria},'${ayer(hoy)}',now()-interval '1 day');
    insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
    select 62026,'{"nombre":"Fixture QA"}'::jsonb,'{"aceptado":true}'::jsonb,'726',id from private.estadias where habitacion='726';
    update private.inventario_config set habilitado=true,padron_confirmado=true,reservas_revisadas=true,cobertura_desde='${anteayer(hoy)}',cobertura_hasta_exclusiva='${manana(hoy)}'::date+30 where id=1;`);
  const stay=(await sql1("select id from private.estadias where habitacion='726'")).id;
  const llegada0459=await back.llamar('recepcion_reserva_nueva',{p_clave:CLAVE_RECEPCION,p_habitacion:'727',p_monto:50000,p_moneda:'ARS',p_medio_pago:2,p_fecha:ayer(hoy),p_pago_hotel:50000,p_fecha_sena:null,p_noches:1,p_canal:canal,p_categoria:categoria,p_huespedes:1,p_llegada_real:`${ayer(hoy)}T04:59:00-03`});
  const op0459=await sql1('select noche_operativa::text as fecha,llegada_real from private.estadias where id=$1',[llegada0459.id]);
  ok(llegada0459.ok&&op0459.fecha?.slice(0,10)===anteayer(hoy)&&String(op0459.llegada_real).includes('04:59:00'),'la reserva rápida con piloto activo mantiene 04:59 en noche anterior y conserva la hora real');
  const llegada0500=await back.llamar('recepcion_reserva_nueva',{p_clave:CLAVE_RECEPCION,p_habitacion:'728',p_monto:50000,p_moneda:'ARS',p_medio_pago:2,p_fecha:ayer(hoy),p_pago_hotel:50000,p_fecha_sena:null,p_noches:1,p_canal:canal,p_categoria:categoria,p_huespedes:1,p_llegada_real:`${ayer(hoy)}T05:00:00-03`});
  const op0500=await sql1('select noche_operativa::text as fecha,llegada_real from private.estadias where id=$1',[llegada0500.id]);
  ok(llegada0500.ok&&op0500.fecha?.slice(0,10)===ayer(hoy)&&String(op0500.llegada_real).includes('05:00:00'),'la reserva rápida con piloto activo mantiene 05:00 en el día actual y conserva la hora real');

  const rec=await contexto({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await recepcionLogin(rec.page);
  await rec.page.goto(BASE+'#/recepcion/salidas');
  const recCard=rec.page.locator('.sal-card',{hasText:'726'});
  await recCard.waitFor();
  ok(await recCard.getByRole('button',{name:'Anotar recambio de hoy'}).count()===0,'recepción no ve la confirmación owner-only de recambio');
  await rec.ctx.close();

  const owner=await contexto({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await entrarAdmin(owner.page,'#/recepcion/salidas');
  const card=owner.page.locator('.sal-card',{hasText:'726'});
  await card.waitFor();
  const cta=card.getByRole('button',{name:'Anotar recambio de hoy'});
  ok(await cta.isVisible(),'dueño ve el acceso al recambio en la salida de hoy');
  owner.page.once('dialog',d=>d.dismiss());
  await cta.click();
  ok((await sql1('select salio_en from private.estadias where id=$1',[stay])).salio_en==null,'cancelar la confirmación inicial no cambia la salida');
  owner.page.once('dialog',d=>d.accept());
  await card.getByRole('button',{name:'Anotar recambio de hoy'}).click();
  const modal=owner.page.getByRole('dialog',{name:/Recambio de hoy/});
  await modal.waitFor();
  ok(await modal.getByText(/pendiente de limpieza/i).isVisible(),'el modal advierte que la reserva nueva no recibe check-in antes de limpiar');
  await modal.getByRole('button',{name:'Cancelar'}).click();
  await modal.waitFor({state:'detached'});
  ok((await sql1('select salio_en from private.estadias where id=$1',[stay])).salio_en==null&&
    (await sql1("select count(*)::int n from private.reservas_anotadas where titular='Reserva recambio QA 26'")).n===0,
    'cancelar el formulario tampoco guarda salida ni nueva reserva');

  await owner.page.once('dialog',d=>d.accept());
  await card.getByRole('button',{name:'Anotar recambio de hoy'}).click();
  const form=owner.page.getByRole('dialog',{name:/Recambio de hoy/});
  await form.getByLabel('Confirmo que el huésped anterior ya se retiró físicamente.').check();
  await form.getByLabel('Motivo de la confirmación').fill('Fixture: retiro físico confirmado');
  await form.getByLabel('A nombre de').fill('Reserva recambio QA 26');
  await form.getByLabel('Huéspedes').fill('1');
  await form.getByLabel('Cantidad de noches').fill('1');
  await form.getByRole('radio',{name:/Doble/}).click();
  await form.getByRole('radio',{name:/Directo/}).click();
  await form.getByLabel('Precio en efectivo (pesos)').fill('50000');
  await form.getByRole('button',{name:'Registrar salida y anotar reserva'}).click();
  await form.waitFor({state:'detached'});
  const result=await sql1(`select e.salio_en,e.salio_por,h.estado_operativo,
    (select count(*)::int from private.checkins c where c.estadia_id=e.id and c.quitado_en is null) old_guests,
    (select count(*)::int from private.reservas_anotadas a where a.titular='Reserva recambio QA 26' and a.estadia_id is null) pending_booking
    from private.estadias e join private.habitaciones_fisicas h on h.habitacion_key=upper(private.habitacion_normal(e.habitacion)) where e.id=$1`,[stay]);
  ok(result.salio_en&&result.salio_por&&result.old_guests===1&&result.pending_booking===1&&result.estado_operativo==='falta_limpiar',
    'operación atómica registra la salida real, conserva huésped previo y deja reserva anotada pendiente de limpieza');
  const pending=(await sql1("select id from private.reservas_anotadas where titular='Reserva recambio QA 26' and estadia_id is null")).id;
  ok(Number((await sql1('select recambio_checkout_estadia_id from private.reservas_anotadas where id=$1',[pending])).recambio_checkout_estadia_id)===Number(stay),
    'la reserva anotada conserva el vínculo al checkout sintético que originó el recambio');
  const catId=(await sql1("select id from private.catalogo where tipo='categoria' and nombre='Doble'")).id;
  let blocked;
  try { blocked=await back.llamar('recepcion_llegada_iniciar',{p_clave:CLAVE_RECEPCION,p_id:pending,p_habitacion:'726',p_monto:50000,p_moneda:'ARS',p_medio_pago:2,p_fecha:hoy,p_pago_hotel:50000,p_noches:1,p_canal:canal,p_categoria:catId,p_huespedes:1}); }
  catch(e) { blocked={ok:false,error:e.message}; }
  const stillPending=await sql1('select estadia_id from private.reservas_anotadas where id=$1',[pending]);
  ok(blocked?.ok===false&&String(blocked.error).includes('inventario_limpieza_pendiente')&&stillPending.estadia_id==null,
    `el servidor devuelve inventario_limpieza_pendiente exacto y no inicia la reserva antes de limpiar (recibido: ${String(blocked?.error)})`);
  const dirtySelector=await back.llamar('inventario_selector_habitaciones',{p_clave:CLAVE_ADMIN,p_desde:manana(hoy),p_noches:1,p_excluir_anotada:pending});
  const dirtyOption=dirtySelector.habitaciones.find(x=>x.habitacion==='726');
  ok(dirtyOption?.disponible===true&&dirtyOption.estado==='falta_limpiar','la reserva futura se mantiene visible con prioridad de limpieza, sin habilitar el check-in inmediato');
  const cleanResult=await back.llamar('operacion_habitacion_limpieza_confirmar',{p_clave:CLAVE_RECEPCION,p_estadia_id:stay,p_nota:'Limpieza de fixture confirmada'});
  ok(cleanResult.ok===true,'recepción puede confirmar la limpieza después de la salida efectiva');
  const futureSelector=await back.llamar('inventario_selector_habitaciones',{p_clave:CLAVE_ADMIN,p_desde:manana(hoy),p_noches:1,p_excluir_anotada:pending});
  const cleanOption=futureSelector.habitaciones.find(x=>x.habitacion==='726');
  ok(cleanOption?.disponible===true&&cleanOption.estado==='lista','tras limpieza verificada el selector muestra el cuarto como disponible antes del nuevo check-in');
  await back.exec(`update private.inventario_config set habilitado=false where id=1;
    insert into private.reservas_anotadas(cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,categoria_id,huespedes_esperados,precio_efectivo,sena)
    values('Fixture QA','Conflicto sintético',date '${hoy}',1,'726',${canal},${catId},1,50000,0);
    update private.inventario_config set habilitado=true where id=1;`);
  const competing=(await sql1("select id from private.reservas_anotadas where titular='Conflicto sintético'")).id;
  let collision;
  try { collision=await back.llamar('recepcion_llegada_iniciar',{p_clave:CLAVE_RECEPCION,p_id:pending,p_habitacion:'726',p_monto:50000,p_moneda:'ARS',p_medio_pago:2,p_fecha:hoy,p_pago_hotel:50000,p_noches:1,p_canal:canal,p_categoria:catId,p_huespedes:1}); }
  catch(e) { collision={ok:false,error:e.message}; }
  ok(collision?.ok===false&&String(collision.error).includes('inventario_reserva_conflicto')
    &&(await sql1('select estadia_id from private.reservas_anotadas where id=$1',[pending])).estadia_id==null,
    `el vínculo de recambio no ignora otra reserva superpuesta (recibido: ${String(collision?.error)})`);
  await back.exec("update private.reservas_anotadas set cancelada_en=now(),cancelada_por='Fixture QA' where id="+Number(competing));
  const afterCleaning=await back.llamar('recepcion_llegada_iniciar',{p_clave:CLAVE_RECEPCION,p_id:pending,p_habitacion:'726',p_monto:50000,p_moneda:'ARS',p_medio_pago:2,p_fecha:hoy,p_pago_hotel:50000,p_noches:1,p_canal:canal,p_categoria:catId,p_huespedes:1});
  const linked=await sql1('select a.estadia_id,e.noche_operativa::text as noche_operativa,a.fecha_ingreso::text as fecha_ingreso from private.reservas_anotadas a left join private.estadias e on e.id=a.estadia_id where a.id=$1',[pending]);
  ok(afterCleaning.ok===true&&linked.estadia_id!=null&&linked.noche_operativa?.slice(0,10)===linked.fecha_ingreso?.slice(0,10),
    'después de confirmar la limpieza inicia la misma reserva anotada y conserva su primera noche pactada');
  if(afterCleaning.ok===true&&linked.estadia_id!=null){
    let arrivalError=null;
    try { await back.exec(`update private.estadias set llegada_real=now() where id=${linked.estadia_id}`); } catch(e) { arrivalError=String(e.message); }
    const roomAfterArrival=(await sql1("select estado_operativo from private.habitaciones_fisicas where habitacion='726'")).estado_operativo;
    ok(!arrivalError&&roomAfterArrival==='ocupada',`el check-in real después de la limpieza marca la habitación Ocupada (error=${arrivalError??'ninguno'}, estado=${roomAfterArrival})`);
  }
  await sinDesborde(owner.page,'recambio de hoy a 390px');
  await owner.ctx.close();
});

await seccion('27. Movimiento visual de habitación: dueño confirma, recepción no puede y RPC revalida (fixtures)', async () => {
  await reiniciar();
  await configurar({ activo: true, edicion_activa: true, edicion_min: 10, dias_recepcion: 5, usos_max: 20 });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
  const offset = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const ayer = offset(hoy, -1);
  const pasado = offset(hoy, 2);
  const canal = (await sql1("select id from private.catalogo where tipo='canal' and nombre='Directo'")).id;
  const categoria = (await sql1("select id from private.catalogo where tipo='categoria' and nombre='Doble'")).id;
  await back.exec("insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por) values " +
    "('731','ocupada',now(),'Fixture'),('732','lista',now(),'Fixture')," +
    "('733','lista',now(),'Fixture'),('734','lista',now(),'Fixture'),('735','lista',now(),'Fixture');" +
    " insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,categoria_id,noche_operativa,llegada_real)" +
    " values('731',50000,'ARS',2,current_date,'Fixture QA',50000,1,3," + canal + "," + categoria + ",'" + ayer + "','" + hoy + " 02:00:00-03');" +
    " insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)" +
    " select 62701,'{\"nombre\":\"QA\",\"apellido\":\"Mover\"}'::jsonb,'{\"aceptado\":true}'::jsonb,'731',id from private.estadias where habitacion='731';" +
    " insert into private.reservas_anotadas(cargado_por,titular,fecha_ingreso,noches,habitacion,categoria_id,canal_id,huespedes_esperados,precio_efectivo,sena)" +
    " values('Fixture QA','QA conflicto primera noche','" + ayer + "',1,'735'," + categoria + "," + canal + ",1,50000,0);" +
    " update private.inventario_config set habilitado=true,padron_confirmado=true,reservas_revisadas=true,cobertura_desde='" + offset(hoy, -3) + "',cobertura_hasta_exclusiva='" + pasado + "'::date+20 where id=1;");
  const stay = (await sql1("select id from private.estadias where habitacion='731'")).id;
  const before = await sql1("select id,habitacion,monto::numeric monto,pago_hotel::numeric pagado,noches from private.estadias where id=$1", [stay]);

  const reception = await contexto({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await recepcionLogin(reception.page);
  await reception.page.goto(BASE + '#/recepcion/salidas');
  await reception.page.getByRole('tab', { name: /Próximas/ }).tap();
  const recCard = reception.page.locator('.sal-card', { hasText: '731' });
  await recCard.waitFor();
  ok(await recCard.getByRole('button', { name: 'Mover habitación' }).count() === 0, 'recepción no ve el traslado owner-only');
  await reception.ctx.close();

  const owner = await contexto({ viewport: { width: 1440, height: 900 } });
  await entrarAdmin(owner.page, '#/recepcion/salidas');
  await owner.page.getByRole('tab', { name: /Próximas/ }).click();
  let card = owner.page.locator('.sal-card', { hasText: '731' });
  await card.waitFor();
  const moveButton = card.getByRole('button', { name: 'Mover habitación' });
  ok(await moveButton.isVisible(), 'el dueño ve Mover habitación solo con inventario activo y check-in existente');
  await moveButton.click();
  let panel = owner.page.locator('.sal-mover-panel');
  await panel.waitFor();
  await panel.getByRole('button', { name: /Elegir Hab\. 733/ }).waitFor();
  ok(await panel.getByRole('button', { name: /Elegir Hab\. 735/ }).count() === 0,
    'el selector excluye un conflicto en la noche operativa anterior a la fecha real de llegada');
  await panel.scrollIntoViewIfNeeded();
  await captura(owner.page, '27-mover-desktop');
  ok(await panel.locator('.sal-mover-ficha').count() === 0 && await panel.locator('[draggable="true"]').count() === 0,
    'el traslado cotidiano ya no ofrece arrastre, reservado a la vinculación inicial');
  await panel.getByLabel('Habitación destino').selectOption('733');
  ok(await panel.getByLabel('Habitación destino').inputValue() === '733', 'elegir destino no guarda por sí solo');
  await panel.getByLabel('Motivo del cambio').fill('Fixture: seleccionar destino');
  owner.page.once('dialog', (d) => d.dismiss());
  await panel.getByRole('button', { name: 'Confirmar movimiento' }).click();
  ok((await sql1("select habitacion from private.estadias where id=$1", [stay])).habitacion === '731', 'cancelar la confirmación no mueve la reserva');

  await panel.getByLabel('Habitación destino').selectOption('732');
  await panel.getByLabel('Motivo del cambio').fill('Fixture: cambio autorizado');
  owner.page.once('dialog', (d) => d.accept());
  await panel.getByRole('button', { name: 'Confirmar movimiento' }).click();
  await panel.waitFor({ state: 'detached' });
  let moved = await sql1("select id,habitacion,monto::numeric monto,pago_hotel::numeric pagado,noches from private.estadias where id=$1", [stay]);
  ok(moved.id === before.id && moved.habitacion === '732' && Number(moved.monto) === Number(before.monto)
    && Number(moved.pagado) === Number(before.pagado) && moved.noches === before.noches,
    'el movimiento usa la misma estadía y preserva tarifa, pago y noches');
  const movedGuests = await sql1("select count(*)::int n from private.checkins where estadia_id=$1 and habitacion='732'", [stay]);
  ok(movedGuests.n === 1, 'los check-ins permanecen vinculados a la misma reserva y habitación nueva');
  const moveEvents = await sql1("select count(*)::int n from private.habitaciones_eventos where tipo='reserva' and nuevo->>'estadia_id'=$1", [String(stay)]);
  ok(moveEvents.n === 2, 'el movimiento deja auditoría en origen y destino');

  const mobile = await contexto({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await entrarAdmin(mobile.page, '#/recepcion/salidas');
  await mobile.page.getByRole('tab', { name: /Próximas/ }).tap();
  card = mobile.page.locator('.sal-card', { hasText: '732' });
  await card.waitFor();
  await card.getByRole('button', { name: 'Mover habitación' }).tap();
  panel = mobile.page.locator('.sal-mover-panel');
  await panel.waitFor();
  await panel.getByLabel('Habitación destino').selectOption('733');
  await panel.getByLabel('Motivo del cambio').fill('Fixture: selección móvil');
  await mobile.page.setViewportSize({ width: 320, height: 700 });
  await sinDesborde(mobile.page, 'reasignación móvil a 320px');
  await panel.scrollIntoViewIfNeeded();
  await captura(mobile.page, '27-mover-mobile-320');
  mobile.page.once('dialog', (d) => d.accept());
  await panel.getByRole('button', { name: 'Confirmar movimiento' }).tap();
  await panel.waitFor({ state: 'detached' });
  moved = await sql1("select habitacion from private.estadias where id=$1", [stay]);
  ok(moved.habitacion === '733', 'en móvil el selector accesible confirma el mismo traslado protegido');

  await mobile.page.setViewportSize({ width: 390, height: 844 });
  await mobile.page.getByRole('tab', { name: /Próximas/ }).tap();
  card = mobile.page.locator('.sal-card', { hasText: '733' });
  await card.getByRole('button', { name: 'Mover habitación' }).tap();
  panel = mobile.page.locator('.sal-mover-panel');
  await panel.waitFor();
  const destinoConcurrente = panel.getByRole('button', { name: /Elegir Hab. 734/ });
  await destinoConcurrente.waitFor({ state: 'visible' });
  ok(await destinoConcurrente.isVisible(), 'el destino C aparece disponible antes de una reserva concurrente');
  const anotada = await back.llamar('recepcion_anotada_guardar', {
    p_clave: CLAVE_RECEPCION, p_id: null, p_titular: 'QA-conflicto sintético', p_ingreso: hoy,
    p_habitacion: '734', p_noches: 1, p_categoria: categoria, p_canal: canal,
    p_huespedes: 1, p_efectivo: 50000, p_transferencia: null, p_usd: null,
    p_sena: 0, p_fecha_sena: null, p_nota: 'fixture'
  });
  if (!anotada.ok) throw new Error('fixture de conflicto no creado: ' + anotada.error);
  await panel.getByLabel('Habitación destino').selectOption('734');
  await panel.getByLabel('Motivo del cambio').fill('Fixture: conflicto concurrente');
  mobile.page.once('dialog', (d) => d.accept());
  await panel.getByRole('button', { name: 'Confirmar movimiento' }).tap();
  await panel.getByRole('alert').filter({ hasText: 'La habitación destino se superpone con otra reserva' }).waitFor();
  moved = await sql1("select habitacion from private.estadias where id=$1", [stay]);
  ok(moved.habitacion === '733', 'la RPC revalida el conflicto concurrente y no cambia parcialmente la estadía');
  await sinDesborde(mobile.page, 'error de conflicto móvil');
  ok(owner.errores.length === 0 && mobile.errores.length === 0 && reception.errores.length === 0, 'las tres vistas sintéticas no registran errores de interfaz');
  await owner.ctx.close();
  await mobile.ctx.close();
});


await seccion('28. Inicialización de ocupaciones desde evidencia, sin activar el piloto (fixtures)', async () => {
  await reiniciar();
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
  const canal = (await sql1("select id from private.catalogo where tipo='canal' and nombre='Directo'")).id;
  await back.exec(
    "insert into private.habitaciones_fisicas(habitacion) values ('751'),('752'),('753');" +
    " insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)" +
    " values('751',42000,'ARS',2,current_date,'Fixture',42000,1,1," + canal + ",'" + hoy + "',now())," +
    " ('752',0,'ARS',1,current_date,'Fixture',0,1,1," + canal + ",'" + hoy + "',now())," +
    " ('752',0,'ARS',1,current_date,'Fixture',0,1,1," + canal + ",'" + hoy + "',now());" +
    " insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)" +
    " select id,'{}'::jsonb,jsonb_build_object('aceptado',true),habitacion,id from private.estadias where habitacion in ('751','752');"
  );
  const antes = await sql1("select count(*)::int n,coalesce(sum(pago_hotel),0)::numeric pago from private.estadias");
  const owner = await contexto({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await entrarAdmin(owner.page, '#/admin/inventario');
  await owner.page.getByRole('button', { name: 'Generar vista previa' }).click();
  await owner.page.getByText(/1 habitación Por verificar tiene un check-in real único/).waitFor();
  await owner.page.getByLabel('Motivo para confirmar ocupaciones iniciales').fill('Revisión sintética del dueño');
  const confirmar = owner.page.getByRole('button', { name: 'Confirmar 1 habitación ocupada verificada' });
  await confirmar.waitFor();
  await confirmar.scrollIntoViewIfNeeded();
  await captura(owner.page, '28-inventario-previo-confirmacion');
  owner.page.once('dialog', (d) => d.accept());
  await confirmar.click();
  await owner.page.getByRole('status').filter({ hasText: 'Ocupaciones iniciales aplicadas: 1 habitación ocupada' }).waitFor();
  const estados = Object.fromEntries((await back.sql("select habitacion,estado_operativo from private.habitaciones_fisicas order by habitacion"))
    .map(x => [x.habitacion,x.estado_operativo]));
  const despues = await sql1("select count(*)::int n,coalesce(sum(pago_hotel),0)::numeric pago from private.estadias");
  ok(estados['751'] === 'ocupada' && estados['752'] === 'por_verificar' && estados['753'] === 'por_verificar',
    'la UI aplica solo el check-in único; conflicto y ausencia de evidencia siguen Por verificar');
  ok((await sql1('select habilitado from private.inventario_config where id=1')).habilitado === false,
    'confirmar ocupaciones no activa el inventario');
  ok(antes.n === despues.n && Number(antes.pago) === Number(despues.pago),
    'la inicialización no crea ni altera reservas o pagos');
  await sinDesborde(owner.page, 'inicialización de ocupación a 390px');
  ok(owner.errores.length === 0, 'la pantalla de inicialización no registra errores de interfaz');
  await owner.ctx.close();
});

await seccion('29. Vinculación de check-in existente solo en la configuración inicial (fixtures)', async () => {
  await reiniciar();
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
  const canal = (await sql1("select id from private.catalogo where tipo='canal' and nombre='Directo' limit 1")).id;
  const categoria = (await sql1("select id from private.catalogo where tipo='categoria' and nombre='Doble' limit 1")).id;
  await back.exec("insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por) values ('781','por_verificar',now(),'Fixture'),('782','por_verificar',now(),'Fixture'),('783','por_verificar',now(),'Fixture');" +
    " insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,categoria_id,noche_operativa,llegada_real)" +
    " values('LEGACY-781',84000,'ARS',2,current_date,'Fixture',64000,1,2," + canal + "," + categoria + ",('" + hoy + "'::date-1),now()-interval '1 day')," +
    " ('LEGACY-780',56000,'ARS',1,current_date,'Fixture',56000,1,1," + canal + "," + categoria + ",('" + hoy + "'::date-1),now()-interval '1 day');" +
    " insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)" +
    " select 82701+row_number() over(order by id),'{}'::jsonb,'{\"aceptado\":true}'::jsonb,habitacion,id from private.estadias where habitacion in ('LEGACY-781','LEGACY-780');" +
    " insert into private.reservas_anotadas(cargado_por,titular,fecha_ingreso,noches,habitacion,categoria_id,canal_id,huespedes_esperados,precio_efectivo,sena,estadia_id)" +
    " select 'Fixture','Reserva vinculada sintética',noche_operativa,noches,habitacion,categoria_id,canal_id,1,monto,0,id from private.estadias where habitacion in ('LEGACY-781','LEGACY-780');");
  const stay = (await sql1("select id from private.estadias where habitacion='LEGACY-781'" )).id;
  const stayNext = (await sql1("select id from private.estadias where habitacion='LEGACY-780'" )).id;
  const before = await sql1("select id,habitacion,monto::numeric monto,pago_hotel::numeric pagado,noches,noche_operativa from private.estadias where id=$1", [stay]);
  const checkinsBefore = await sql1("select id,estadia_id,habitacion from private.checkins where estadia_id=$1", [stay]);
  const annotationsBefore = await sql1("select id,estadia_id,habitacion,fecha_ingreso,noches,precio_efectivo::numeric precio,sena::numeric sena from private.reservas_anotadas where estadia_id=$1", [stay]);

  const ownerDesk = await contexto({ viewport: { width: 1440, height: 900 } });
  await entrarAdmin(ownerDesk.page, '#/admin/inventario');
  const section = ownerDesk.page.getByRole('region', { name: /Vincular check-ins existentes/ });
  await section.waitFor();
  const sourceCard = section.locator('.inv-vinculacion-card', { hasText: 'LEGACY-781' });
  const nextCard = section.locator('.inv-vinculacion-card', { hasText: 'LEGACY-780' });
  const dragHandle = sourceCard.getByRole('button', { name: /Arrastrar estadía/ });
  ok(await dragHandle.isVisible() && await dragHandle.getAttribute('draggable') === 'true',
    'el dueño ve el arrastre solo en la preparación inicial');
  const target = section.getByRole('button', { name: /Habitación 782, por verificar, destino de vinculación inicial/ });
  const destinoInicial = sourceCard.getByLabel('Destino físico para estadía ' + stay);
  ok(await nextCard.getByLabel('Destino físico para estadía ' + stayNext).locator('option[value="782"]').count() === 1,
    'antes del primer vínculo, el mismo destino disponible aparece en ambos selectores iniciales');
  if (MOTOR === 'webkit') {
    await destinoInicial.selectOption('782');
    ok(await destinoInicial.inputValue() === '782', 'el selector de habitación solo prepara el destino; no guarda');
  } else {
    await dragHandle.dragTo(target, { steps: 5 });
    ok(await destinoInicial.inputValue() === '782', 'soltar en una habitación solo selecciona el destino; no guarda');
  }
  await sourceCard.getByLabel('Motivo para estadía ' + stay).fill('Vinculación inicial fixture');
  ownerDesk.page.once('dialog', (d) => d.dismiss());
  await sourceCard.getByRole('button', { name: 'Confirmar vínculo inicial' }).click();
  ok((await sql1("select habitacion from private.estadias where id=$1", [stay])).habitacion === 'LEGACY-781',
    'cancelar la confirmación no modifica la estadía');
  await ownerDesk.ctx.close();

  const ownerTouch = await contexto({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await entrarAdmin(ownerTouch.page, '#/admin/inventario');
  let touchSection = ownerTouch.page.getByRole('region', { name: /Vincular check-ins existentes/ });
  await touchSection.waitFor();
  let touchCard = touchSection.locator('.inv-vinculacion-card', { hasText: 'LEGACY-781' });
  await touchCard.getByLabel('Destino físico para estadía ' + stay).selectOption('782');
  await touchCard.getByLabel('Motivo para estadía ' + stay).fill('Vinculación inicial fixture');
  await captura(ownerTouch.page, '29-vinculacion-inicial-mobile-390');
  await ownerTouch.page.setViewportSize({ width: 320, height: 700 });
  await sinDesborde(ownerTouch.page, 'vinculación inicial móvil a 320px');
  ownerTouch.page.once('dialog', (d) => d.accept());
  await touchCard.getByRole('button', { name: 'Confirmar vínculo inicial' }).tap();
  const nextTouchCard = touchSection.locator('.inv-vinculacion-card', { hasText: 'LEGACY-780' });
  const nextTouchSelect = nextTouchCard.getByLabel('Destino físico para estadía ' + stayNext);
  await nextTouchSelect.waitFor();
  const destinoRetirado = await hasta(async () => {
    const values = await nextTouchSelect.locator('option').evaluateAll((opts) => opts.map((x) => x.value));
    return !values.includes('782') && values.includes('783');
  }, 8000, 100);
  ok(destinoRetirado,
    'después del primer vínculo, la habitación asignada desaparece del selector del siguiente check-in');
  const after = await sql1("select id,habitacion,monto::numeric monto,pago_hotel::numeric pagado,noches,noche_operativa from private.estadias where id=$1", [stay]);
  const checkinsAfter = await sql1("select id,estadia_id,habitacion from private.checkins where estadia_id=$1", [stay]);
  const annotationsAfter = await sql1("select id,estadia_id,habitacion,fecha_ingreso,noches,precio_efectivo::numeric precio,sena::numeric sena from private.reservas_anotadas where estadia_id=$1", [stay]);
  ok(after.id === before.id && after.habitacion === '782' && after.monto === before.monto && after.pagado === before.pagado
    && after.noches === before.noches && String(after.noche_operativa) === String(before.noche_operativa),
    'selección táctil conserva la misma estadía, fechas, noches y pagos');
  ok(checkinsAfter?.id === checkinsBefore?.id
    && checkinsAfter?.estadia_id === stay && checkinsAfter?.habitacion === '782',
    'se conserva el check-in existente, sin crear otro');
  ok(annotationsAfter?.id === annotationsBefore?.id
    && annotationsAfter?.estadia_id === stay && annotationsAfter?.habitacion === '782'
    && String(annotationsAfter?.fecha_ingreso) === String(annotationsBefore?.fecha_ingreso)
    && annotationsAfter?.noches === annotationsBefore?.noches && annotationsAfter?.precio === annotationsBefore?.precio,
    'la reserva anotada conserva identidad, fecha y precio; solo sincroniza habitación');
  ok((await sql1('select habilitado from private.inventario_config where id=1')).habilitado === false
    && (await sql1("select estado_operativo from private.habitaciones_fisicas where habitacion='782'")).estado_operativo === 'por_verificar',
    'vincular no activa inventario ni declara limpia la habitación');
  await nextTouchSelect.selectOption('783');
  await nextTouchCard.getByLabel('Motivo para estadía ' + stayNext).fill('Segunda vinculación fixture');
  ownerTouch.page.once('dialog', (d) => d.accept());
  await nextTouchCard.getByRole('button', { name: 'Confirmar vínculo inicial' }).tap();
  await touchSection.getByRole('status').filter({ hasText: /No hay check-ins activos sin coincidencia/ }).waitFor();
  ok((await sql1('select habitacion from private.estadias where id=$1', [stayNext])).habitacion === '783',
    'el segundo check-in queda vinculado a la habitación restante desde el flujo móvil');
  const cerrarInicial = touchSection.getByRole('button', { name: 'Cerrar vinculación inicial' });
  await cerrarInicial.waitFor();
  ownerTouch.page.once('dialog', (d) => d.accept());
  await cerrarInicial.tap();
  await ownerTouch.page.getByRole('status').filter({ hasText: /La vinculación inicial quedó cerrada/ }).waitFor();
  const configClose = await sql1('select habilitado,reservas_revisadas,vinculacion_inicial_cerrada from private.inventario_config where id=1');
  ok(configClose.vinculacion_inicial_cerrada && !configClose.habilitado && !configClose.reservas_revisadas,
    'el cierre se guarda desde la UI y no enciende el piloto ni declara revisada la cobertura');
  await sinDesborde(ownerTouch.page, 'vinculación inicial móvil después de guardar');
  ok(ownerTouch.errores.length === 0, 'la interfaz de vinculación inicial no registra errores');
  await ownerTouch.page.reload();
  ok(await ownerTouch.page.getByRole('region', { name: /Vincular check-ins existentes/ }).count() === 0,
    'al cerrar la configuración inicial desaparece la interfaz de arrastre');
  await ownerTouch.ctx.close();
});

await seccion('30. Extensión conserva la reserva entrante pendiente hasta reubicación del dueño (fixtures)', async () => {
  await reiniciar();
  await configurar({ activo: true, usos_max: 20, edicion_activa: true, edicion_min: 10, dias_recepcion: 5 });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
  const offset = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const ayer = offset(hoy, -1);
  const manana = offset(hoy, 1);
  const canal = (await sql1("select id from private.catalogo where tipo='canal' and nombre='Directo'")).id;
  const categoria = (await sql1("select id from private.catalogo where tipo='categoria' and nombre='Doble'")).id;
  await back.exec(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por) values
      ('791','ocupada',now(),'Fixture'),('792','lista',now(),'Fixture'),('793','lista',now(),'Fixture');
    insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,categoria_id,noche_operativa,llegada_real)
      values ('791',60000,'ARS',2,current_date,'Fixture',60000,1,1,${canal},${categoria},'${ayer}',now()-interval '1 day');
    insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
      select 63030,'{"nombre":"Ficticio QA"}'::jsonb,'{"aceptado":true}'::jsonb,'791',id from private.estadias where habitacion='791';
    insert into private.reservas_anotadas(cargado_por,titular,fecha_ingreso,noches,habitacion,categoria_id,canal_id,huespedes_esperados,precio_efectivo,sena)
      values ('Fixture','Anotada pendiente QA','${manana}',1,'791',${categoria},${canal},1,50000,0),
        ('Fixture','Segunda anotada pendiente QA','${manana}',1,'791',${categoria},${canal},1,52000,0);
    update private.inventario_config set habilitado=true,padron_confirmado=true,reservas_revisadas=true,
      cobertura_desde='${ayer}'::date-1,cobertura_hasta_exclusiva='${manana}'::date+30 where id=1;`);
  const stay = (await sql1("select id from private.estadias where habitacion='791'")).id;
  const ann = (await sql1("select id from private.reservas_anotadas where titular='Anotada pendiente QA'")).id;
  const ann2 = (await sql1("select id from private.reservas_anotadas where titular='Segunda anotada pendiente QA'")).id;
  const before = await sql1('select id,habitacion,fecha_ingreso,noches,precio_efectivo::numeric precio,sena::numeric sena from private.reservas_anotadas where id=$1',[ann]);

  const reception = await contexto({ viewport:{width:390,height:844}, isMobile:true, hasTouch:true });
  await recepcionLogin(reception.page);
  await reception.page.goto(BASE+'#/recepcion/salidas');
  const stayCard = reception.page.locator('.sal-card',{hasText:'791'});
  await stayCard.waitFor();
  await stayCard.getByRole('button',{name:'Extender estadía'}).tap();
  const extension = reception.page.getByRole('dialog',{name:/Extender la Hab\. 791/});
  await extension.waitFor();
  await extension.locator('input[name="ext-forma"][value="pendiente"]').check();
  await extension.getByLabel('¿Cuántas noches más se quedan?').fill('2');
  await extension.getByLabel(/Precio por noche de estas noches/).fill('50000');
  await captura(reception.page,'30-extension-pendiente-recepcion-mobile-390');
  await extension.getByRole('button',{name:'Extender, cobro pendiente'}).tap();
  await extension.waitFor({state:'detached'});
  const avisoReubicacion = reception.page.getByText(/2 reservas entrantes quedaron pendientes de reubicar/);
  await avisoReubicacion.waitFor();
  ok(await avisoReubicacion.isVisible(), 'recepción recibe el aviso y la ruta para que el dueño reubique');
  const pending = await sql1('select id,estado,habitacion_origen from private.inventario_reubicaciones_pendientes where reserva_anotada_id=$1',[ann]);
  const pending2 = await sql1('select id,estado,habitacion_origen from private.inventario_reubicaciones_pendientes where reserva_anotada_id=$1',[ann2]);
  const afterExtension = await sql1('select id,habitacion,fecha_ingreso,noches,precio_efectivo::numeric precio,sena::numeric sena from private.reservas_anotadas where id=$1',[ann]);
  const extensionExit = await sql1('select private.estadia_salida($1)::text salida from private.estadias where id=$1',[stay]);
  ok(pending?.estado==='pendiente'&&pending?.habitacion_origen==='791',
    'la extensión queda guardada y la primera anotada entrante permanece pendiente en la habitación original');
  ok(pending2?.estado==='pendiente'&&pending2?.habitacion_origen==='791',
    'la misma extensión conserva una segunda reserva entrante pendiente sin alterar ninguna de las dos');
  ok(extensionExit.salida===offset(hoy,2),'el período operativo de la estadía actual se amplía dos noches');
  ok(JSON.stringify(before)===JSON.stringify(afterExtension),'el flujo de recepción no altera fecha, noches, tarifa ni seña de la entrante');
  const stillOneCheckin=(await sql1('select count(*)::int n from private.checkins where estadia_id=$1',[stay])).n;
  ok(stillOneCheckin===1,'la extensión conserva el único check-in actual y no crea otro');
  await reception.ctx.close();

  const owner=await contexto({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await entrarAdmin(owner.page,'#/admin/inventario');
  const section=owner.page.getByRole('region',{name:/Reservas pendientes de reubicar/});
  await section.waitFor();
  await owner.page.getByRole('button',{name:'Apagar control de habitaciones'}).tap();
  const disableAlert=owner.page.getByRole('alert').filter({hasText:/No se puede apagar el piloto mientras haya reservas pendientes de reubicar/});
  await disableAlert.waitFor();
  ok(await disableAlert.isVisible()&&(await sql1('select habilitado from private.inventario_config where id=1')).habilitado,
    'la pantalla explica por qué no puede apagarse Inventario y el servidor conserva el piloto con tareas pendientes');
  // Emulate only in disposable PGlite a stale/legacy state that normal RPCs now
  // refuse: inventory off while reallocation rows remain. The owner must still
  // see the tasks, with destinations and writes disabled until re-enabling.
  await back.exec(`drop trigger if exists inventario_no_apagar_con_reubicaciones on private.inventario_config;
    update private.inventario_config set habilitado=false where id=1;`);
  await owner.page.reload();
  await section.waitFor();
  const firstPendingOff=section.getByRole('article',{name:`Reserva ${ann} pendiente de reubicar`});
  ok(await section.getByRole('alert').filter({hasText:/figura apagado, pero estas tareas se conservan/}).isVisible()
      && await firstPendingOff.locator('select').isDisabled()
      && await firstPendingOff.getByRole('button',{name:'Confirmar nueva habitación'}).isDisabled(),
    'si un legado deja el piloto apagado con pendientes, Inventario las muestra sin ofrecer destino ni acción insegura');
  await back.exec(`update private.inventario_config set habilitado=true where id=1;
    create trigger inventario_no_apagar_con_reubicaciones before update of habilitado on private.inventario_config
      for each row execute function private.inventario_no_apagar_con_reubicaciones();`);
  await owner.page.reload();
  await section.waitFor();
  const pendingCard=section.getByRole('article',{name:`Reserva ${ann} pendiente de reubicar`});
  await pendingCard.waitFor();
  ok(await pendingCard.getByText(/Hab\. original 791/).isVisible(),'el dueño ve origen, llegada y duración sin nombres de huéspedes');
  const destination=pendingCard.locator('select');
  const destinationOptions=await destination.locator('option').evaluateAll(xs=>xs.map(x=>x.value));
  ok(destinationOptions.includes('792'),'el servidor ofrece el destino 792 libre para todo el intervalo sintético');
  await destination.selectOption('792');
  await pendingCard.locator('textarea').fill('Evitar cruce de extensión');
  await captura(owner.page,'30-extension-pendiente-inventario-owner-mobile-390');
  owner.page.once('dialog',d=>d.accept());
  await pendingCard.getByRole('button',{name:'Confirmar nueva habitación'}).tap();
  await pendingCard.waitFor({state:'detached'});
  const afterMove=await sql1('select habitacion,fecha_ingreso,noches,precio_efectivo::numeric precio,sena::numeric sena from private.reservas_anotadas where id=$1',[ann]);
  const state=await sql1('select estado from private.inventario_reubicaciones_pendientes where reserva_anotada_id=$1',[ann]);
  ok(afterMove.habitacion==='792'&&String(afterMove.fecha_ingreso)===String(before.fecha_ingreso)&&afterMove.noches===before.noches
    &&afterMove.precio===before.precio&&afterMove.sena===before.sena&&state.estado==='reubicada',
    'la confirmación del dueño reubica solo el cuarto y conserva los datos comerciales de la reserva');
  ok((await sql1('select count(*)::int n from private.checkins where estadia_id=$1',[stay])).n===1,
    'la reasignación no crea ni elimina check-ins');
  const secondPendingCard=section.getByRole('article',{name:`Reserva ${ann2} pendiente de reubicar`});
  await secondPendingCard.waitFor();
  const secondOptions=await secondPendingCard.locator('select').locator('option').evaluateAll(xs=>xs.map(x=>x.value));
  ok(!secondOptions.includes('792')&&secondOptions.includes('793'),
    'después de asignar 792 a la primera reserva, Inventario quita ese destino de la segunda y deja 793');
  const rejectDuplicateDestination=await back.llamar('admin_inventario_reubicacion_resolver',{
    p_clave:CLAVE_ADMIN,p_solicitud:'20000000-0000-4000-8000-000000000034',p_reubicacion_id:pending2.id,
    p_habitacion_destino:'792',p_motivo:'Prueba sintética de destino ocupado por otra entrante'
  });
  const secondBeforeMove=await sql1('select habitacion,fecha_ingreso,noches,precio_efectivo::numeric precio,sena::numeric sena from private.reservas_anotadas where id=$1',[ann2]);
  ok(!rejectDuplicateDestination.ok&&rejectDuplicateDestination.error==='inventario_reserva_conflicto'
      &&secondBeforeMove.habitacion==='791'&&(await sql1('select estado from private.inventario_reubicaciones_pendientes where id=$1',[pending2.id])).estado==='pendiente',
    'el servidor rechaza también el intento sintético de reutilizar 792 y conserva intacta la segunda reserva pendiente');
  await secondPendingCard.locator('select').selectOption('793');
  await secondPendingCard.locator('textarea').fill('Resolver segunda entrante sin colisión');
  owner.page.once('dialog',d=>d.accept());
  await secondPendingCard.getByRole('button',{name:'Confirmar nueva habitación'}).tap();
  await section.getByRole('status').filter({hasText:'No hay reservas pendientes de reubicar.'}).waitFor();
  const secondAfterMove=await sql1('select habitacion,fecha_ingreso,noches,precio_efectivo::numeric precio,sena::numeric sena from private.reservas_anotadas where id=$1',[ann2]);
  ok(secondAfterMove.habitacion==='793'&&String(secondAfterMove.fecha_ingreso)===String(secondBeforeMove.fecha_ingreso)
      &&secondAfterMove.noches===secondBeforeMove.noches&&secondAfterMove.precio===secondBeforeMove.precio&&secondAfterMove.sena===secondBeforeMove.sena,
    'el dueño puede confirmar 793 para la segunda y conserva fecha, noches, tarifa y seña');
  await sinDesborde(owner.page,'reubicación pendiente móvil a 390px');
  ok(owner.errores.length===0&&reception.errores.length===0,'recepción y dueño completan el flujo sin errores de interfaz');
  await owner.ctx.close();
});

await seccion('31. Check-in espera confirmación de limpieza y permite reintento explícito (fixtures)', async () => {
  await reiniciar();
  await configurar({ activo: true, edicion_activa: true, edicion_min: 10, dias_recepcion: 5, usos_max: 20 });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
  const ayer = (d) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };
  const canal = (await sql1("select id from private.catalogo where tipo='canal' and nombre='Obra social' limit 1")).id;
  const categoria = (await sql1("select id from private.catalogo where tipo='categoria' and nombre='Doble' limit 1")).id;
  const prepararDirty = async (habitacion, grupo, titular) => {
    const stay = (await back.sql(`insert into private.estadias
      (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,categoria_id,noche_operativa,llegada_real)
      values ($1,0,'ARS',1,$2,'Fixture QA',0,1,1,$3,$4,$5::date-1,($5::date-1+time '14:00') at time zone 'America/Argentina/Buenos_Aires') returning id`,
      [habitacion, hoy, canal, categoria, hoy]))[0].id;
    await back.sql(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
      values ($1,'{}'::jsonb,'{"aceptado":true}'::jsonb,$2,$3)`, [grupo, habitacion, stay]);
    await back.sql("update private.estadias set salio_en=now()-interval '15 minutes',salio_por='Fixture QA',cerrada_en=now(),cerrada_por='Fixture QA' where id=$1", [stay]);
    const ann = (await back.sql(`insert into private.reservas_anotadas
      (cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,categoria_id,huespedes_esperados,precio_efectivo,sena)
      values ('Fixture QA',$1,$2::date,1,$3,$4,$5,1,0,0) returning id`, [titular, hoy, habitacion, canal, categoria]))[0].id;
    await back.sql(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por)
      values ($1,'falta_limpiar',now(),'Fixture QA')`, [habitacion]);
    return { stay, ann };
  };
  const a = await prepararDirty('731', 83131, 'QA-Limpieza-Recepción');
  const b = await prepararDirty('733', 83133, 'QA-Limpieza-Dueño');
  await back.exec(`update private.inventario_config set habilitado=true,padron_confirmado=true,reservas_revisadas=true,
      cobertura_desde='${ayer(hoy)}'::date-30,cobertura_hasta_exclusiva='${hoy}'::date+30 where id=1;
    update private.checkin_config set activo=true where id=1;`);
  ok((await sql1('select activo from private.checkin_config where id=1')).activo === true, 'el check-in queda habilitado solo en esta base sintética');

  const rec = await contexto({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await recepcionLogin(rec.page);
  const card = rec.page.locator('.pp-item', { hasText: 'QA-Limpieza-Recepción' });
  await card.waitFor();
  await card.getByRole('button', { name: 'Dar código' }).tap();
  const cobro = rec.page.getByRole('dialog', { name: 'QA-Limpieza-Recepción' });
  await cobro.waitFor();
  const avisoPersonaDistinta = cobro.getByRole('button', { name: /No es la misma persona: seguir con el check-in/ });
  if (await avisoPersonaDistinta.count()) await avisoPersonaDistinta.tap();
  const iniciar = cobro.getByRole('button', { name: 'Hacer el check-in y dar el código' });
  await iniciar.tap();
  let limpieza = rec.page.getByRole('dialog', { name: 'Confirmar limpieza · Hab. 731' });
  await limpieza.waitFor();
  ok(await limpieza.getByText(/no se va a iniciar automáticamente/i).isVisible(), 'el diálogo explica que confirmar limpieza no inicia el check-in automáticamente');
  await captura(rec.page, 'e2e-limpieza-confirmacion-no-390');
  await limpieza.getByRole('button', { name: 'No, volver' }).tap();
  await limpieza.waitFor({ state: 'detached' });
  const afterNo = await sql1(`select
      (select count(*)::int from private.habitaciones_limpiezas where estadia_id=$1) limpiezas,
      (select estadia_id from private.reservas_anotadas where id=$2) vinculada`, [a.stay, a.ann]);
  ok(afterNo.limpiezas === 0 && afterNo.vinculada == null && await cobro.isVisible(), 'No conserva la limpieza pendiente, no inicia la reserva y deja el formulario de llegada abierto');

  await cobro.getByRole('button', { name: 'Hacer el check-in y dar el código' }).tap();
  limpieza = rec.page.getByRole('dialog', { name: 'Confirmar limpieza · Hab. 731' });
  await limpieza.waitFor();
  await captura(rec.page, 'e2e-limpieza-confirmacion-si-390');
  await limpieza.getByRole('button', { name: 'Sí, ya está limpia' }).tap();
  await limpieza.getByText(/limpieza quedó registrada/i).waitFor();
  const afterYes = await sql1(`select l.limpiada_por,l.limpiada_en,l.salida_verificada_en,h.estado_operativo,
      (select estadia_id from private.reservas_anotadas where id=$2) vinculada
    from private.habitaciones_limpiezas l join private.habitaciones_fisicas h on h.id=l.habitacion_id where l.estadia_id=$1`, [a.stay, a.ann]);
  ok(afterYes.limpiada_por && afterYes.limpiada_en && afterYes.salida_verificada_en && afterYes.estado_operativo === 'lista', 'Sí usa la RPC de limpieza: actor, hora y salida quedan registrados y el cuarto pasa a lista');
  ok(afterYes.vinculada == null, 'confirmar limpieza por sí sola todavía no inicia ni vincula el check-in');
  ok(await limpieza.getByRole('button', { name: /Reintentar check-in/ }).isVisible(), 'el diálogo ofrece un reintento separado y explícito');
  await limpieza.getByRole('button', { name: /Reintentar check-in/ }).tap();
  await limpieza.waitFor({ state: 'detached' });
  await card.waitFor({ state: 'detached' });
  const afterRetry = await sql1(`select a.estadia_id,e.habitacion,
      (select count(*)::int from private.checkins c where c.estadia_id=$1 and c.quitado_en is null) checkout_guest,
      (select count(*)::int from private.habitaciones_limpiezas l where l.estadia_id=$2) limpieza_count
    from private.reservas_anotadas a left join private.estadias e on e.id=a.estadia_id where a.id=$3`, [a.stay, a.stay, a.ann]);
  ok(afterRetry.estadia_id && afterRetry.habitacion === '731' && afterRetry.checkout_guest === 1 && afterRetry.limpieza_count === 1, 'el reintento inicia la misma reserva después de limpiar y preserva el check-in anterior');
  await rec.ctx.close();

  const owner = await contexto({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await entrarAdmin(owner.page, '#/recepcion');
  const manualCard = owner.page.locator('.pp-item', { hasText: 'QA-Limpieza-Dueño' });
  await manualCard.waitFor();
  await manualCard.getByRole('button', { name: 'Check-in a mano' }).tap();
  const manual = owner.page.getByRole('dialog', { name: 'Check-in a mano · Hab. 733' });
  await manual.waitFor();
  await manual.getByRole('button', { name: 'Guardar el check-in' }).tap();
  const manualClean = owner.page.getByRole('dialog', { name: 'Confirmar limpieza · Hab. 733' });
  await manualClean.waitFor();
  await manualClean.getByRole('button', { name: 'Sí, ya está limpia' }).tap();
  await manualClean.getByText(/limpieza quedó registrada/i).waitFor();
  ok((await sql1('select count(*)::int n from private.checkins where estadia_id=$1',[b.stay])).n===1, 'la ruta de check-in manual tampoco se ejecuta junto con el registro de limpieza');
  await manualClean.getByRole('button', { name: /Reintentar check-in/ }).tap();
  await manualClean.waitFor({ state: 'detached' });
  const manualAfter = await sql1(`select a.estadia_id,
      (select count(*)::int from private.checkins c where c.estadia_id=a.estadia_id and c.quitado_en is null) checkins
    from private.reservas_anotadas a where a.id=$1`, [b.ann]);
  ok(manualAfter.estadia_id && manualAfter.checkins === 1, 'el dueño debe pulsar el reintento para completar el check-in manual');
  ok(owner.errores.length === 0 && rec.errores.length === 0, 'los diálogos de llegada y check-in manual no producen errores de interfaz');
  await sinDesborde(owner.page, 'confirmación de limpieza a 390px');
  await owner.ctx.close();
});

await seccion('32. Media jornada con reserva entrante: mismo flujo pendiente que la extensión nocturna (fixtures)', async () => {
  await reiniciar();
  await configurar({ activo: true, edicion_activa: true, edicion_min: 10, dias_recepcion: 5, usos_max: 20 });
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
  const ayer = (d) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };
  const canal = (await sql1("select id from private.catalogo where tipo='canal' and nombre='Directo' limit 1")).id;
  const categoria = (await sql1("select id from private.catalogo where tipo='categoria' and nombre='Doble' limit 1")).id;
  const stay = (await back.sql(`insert into private.estadias
    (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,categoria_id,noche_operativa,llegada_real)
    values ('734',65000,'ARS',1,$1,'Fixture QA',0,1,1,$2,$3,$4::date-1,($4::date-1+time '14:00') at time zone 'America/Argentina/Buenos_Aires') returning id`,
    [hoy, canal, categoria, hoy]))[0].id;
  await back.sql("insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id) values(83234,'{}'::jsonb,'{\"aceptado\":true}'::jsonb,'734',$1)", [stay]);
  const ann = (await back.sql(`insert into private.reservas_anotadas
    (cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,categoria_id,huespedes_esperados,precio_efectivo,sena)
    values ('Fixture QA','QA-Media-Entrante',$1::date,1,'734',$2,$3,1,42000,7000) returning id`, [hoy, canal, categoria]))[0].id;
  const before = await sql1('select habitacion,fecha_ingreso,noches,precio_efectivo::numeric precio,sena::numeric sena,estadia_id from private.reservas_anotadas where id=$1', [ann]);
  await back.exec(`insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por) values('734','ocupada',now(),'Fixture QA');
    update private.inventario_config set habilitado=true,padron_confirmado=true,reservas_revisadas=true,
      cobertura_desde='${ayer(hoy)}'::date-30,cobertura_hasta_exclusiva='${hoy}'::date+30 where id=1;
    update private.media_jornada_config set habilitada=true where id=1;`);

  const rec = await contexto({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await recepcionLogin(rec.page);
  await rec.page.goto(BASE + '#/recepcion/salidas');
  const card = rec.page.locator('.sal-card', { hasText: '734' });
  await card.waitFor();
  await card.getByRole('button', { name: 'Extender estadía' }).tap();
  const modal = rec.page.getByRole('dialog', { name: 'Extender la Hab. 734' });
  await modal.waitFor();
  await modal.getByRole('radio', { name: /Media jornada/ }).check();
  await modal.getByLabel('Tarifa de media jornada (ARS)').fill('24000');
  await captura(rec.page, 'e2e-media-jornada-cruce-anotada-390');
  await modal.getByRole('button', { name: 'Anotar media jornada' }).tap();
  await modal.waitFor({ state: 'detached' });
  await rec.page.getByText(/Una reserva entrante quedó pendiente de reubicar/i).waitFor();
  const extension = await sql1(`select x.id,x.tipo,x.salida_anterior::text anterior,x.salida_hora::text hora
    from private.estadia_extensiones x where x.estadia_id=$1 order by x.id desc limit 1`, [stay]);
  const pending = await sql1(`select p.estado,p.habitacion_origen,p.extension_id,a.habitacion,a.fecha_ingreso,a.noches,
      a.precio_efectivo::numeric precio,a.sena::numeric sena,a.estadia_id
    from private.inventario_reubicaciones_pendientes p join private.reservas_anotadas a on a.id=p.reserva_anotada_id where p.reserva_anotada_id=$1`, [ann]);
  ok(extension.tipo === 'media_jornada' && String(extension.hora).startsWith('16:00') && pending.estado === 'pendiente'
    && Number(pending.extension_id) === Number(extension.id), 'la media jornada 16:00 se guarda y usa el mismo registro de reubicación pendiente');
  ok(pending.habitacion === before.habitacion && String(pending.fecha_ingreso) === String(before.fecha_ingreso)
    && pending.noches === before.noches && pending.precio === before.precio && pending.sena === before.sena
    && pending.estadia_id == null, 'la reserva entrante conserva habitación original, fechas, noches, precio, seña y no recibe check-in');
  let blocked;
  try {
    blocked = await back.llamar('recepcion_llegada_iniciar', { p_clave: CLAVE_RECEPCION, p_id: ann, p_habitacion: '734',
      p_monto: 42000, p_moneda: 'ARS', p_medio_pago: 2, p_fecha: hoy, p_pago_hotel: 0, p_noches: 1,
      p_canal: canal, p_categoria: categoria, p_huespedes: 1 });
  } catch (e) { blocked = { ok: false, error: String(e.message) }; }
  ok(blocked.ok === false && String(blocked.error).includes('inventario_reubicacion_pendiente')
    && (await sql1('select estadia_id from private.reservas_anotadas where id=$1', [ann])).estadia_id == null,
    'el servidor bloquea el check-in de la entrante hasta la reubicación explícita del dueño');
  const pendingCount = await back.llamar('recepcion_extension_reubicaciones_pendientes', { p_clave: CLAVE_RECEPCION, p_estadia_id: stay });
  ok(pendingCount.ok && pendingCount.cantidad === 1, 'recepción recibe el conteo de pendientes sin poder reubicar ni ver datos personales');
  ok(rec.errores.length === 0, 'el recorrido de media jornada no produce errores de interfaz');
  await sinDesborde(rec.page, 'media jornada con cruce a 390px');
  await rec.ctx.close();
});

await navegador.close();
web.close();
await back.cerrar();
fs.rmSync(carpeta, { recursive: true, force: true });
console.log(`\n${pasos} comprobaciones, ${fallas} falla(s)`);
process.exit(fallas ? 1 : 0);
