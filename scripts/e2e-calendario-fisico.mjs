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
await back.exec(fs.readFileSync(path.join(raiz,'supabase/migrations/20261223050000_reservas_correccion_historica.sql'),'utf8'));
await back.exec(fs.readFileSync(path.join(raiz,'supabase/migrations/20261223030000_inventario_tablero_historial_checkins.sql'),'utf8'));
await back.exec(fs.readFileSync(path.join(raiz,'supabase/migrations/20261223040000_reservas_edicion_solo_dueno.sql'),'utf8'));
await back.exec(fs.readFileSync(path.join(raiz,'supabase/migrations/20261223060000_inventario_corregir_vinculo_activo.sql'),'utf8'));
await back.exec(fs.readFileSync(path.join(raiz, 'supabase/migrations/20261224010000_inventario_ocupaciones_fechadas.sql'), 'utf8'));
let web;
let browser;
let trabajo;
try {
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  const hoy = (await sql1(back, "select to_char((now() at time zone 'America/Argentina/Buenos_Aires')::date,'YYYY-MM-DD') d")).d;
  const canal = (await sql1(back, "select id from private.catalogo where tipo='canal' and nombre='Directo' limit 1")).id;
  const categoria = (await sql1(back, "select id from private.catalogo where tipo='categoria' and nombre='Doble' limit 1")).id;

  const fechas=await sql1(back,`select d::text hoy,(d+1)::text manana,(d+2)::text pasado,(d+3)::text siguiente
    from (select (now() at time zone 'America/Argentina/Buenos_Aires')::date d) q`);
  await back.exec(`insert into private.habitaciones_fisicas(habitacion,categoria_referencia_id)
    select n::text,${Number(categoria)} from generate_series(1,37) n;
    update private.checkin_config set activo=true where id=1;
    insert into private.inventario_ocupaciones_fechadas(habitacion_id,desde,hasta)
      select id,'${hoy}'::date,'${hoy}'::date+1 from private.habitaciones_fisicas where habitacion='4';`);
  const legado=await crearEstadia(back,'5',95101,canal,categoria,hoy);
  const anterior=async()=>sql1(back,`select row_to_json(o)::text periodo,row_to_json(e)::text estadia
    from private.inventario_ocupaciones_fechadas o cross join private.estadias e where e.id=$1 order by o.id limit 1`,[legado]);
  const previo=await anterior();
  await back.exec(fs.readFileSync(path.join(raiz,'supabase/migrations/20261225010000_calendario_fisico.sql'),'utf8'));
  const actual=await anterior();
  comprobar(previo.periodo===actual.periodo && Object.entries(JSON.parse(previo.estadia)).every(([k,v])=>JSON.stringify(JSON.parse(actual.estadia)[k])===JSON.stringify(v)),
    'instalar el calendario mantiene los períodos y datos anteriores de #51');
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


  const estado=n=>page.getByLabel('Estado Hab. '+n,{exact:true});
  const card=n=>page.locator('.inv-tablero-room[aria-label="Habitación '+n+'"]');
  const boton=(p,name)=>p.getByRole('button',{name,exact:true});
  await card(4).getByText('Ocupada · sin check-in',{exact:true}).waitFor();
  comprobar(await page.locator('.inv-tablero-room').count()===37 && (await card(4).innerText()).includes('Doble'),
    '37 habitaciones físicas con categoría y período previo accesibles desde Más → Inventario');
  if (frontendAnterior) {
    comprobar(await estado(4).inputValue()==='ocupada','frontend #51 reconoce el período tras migrar');
  } else {
    await estado(5).selectOption('ocupada');
    const dialog=page.getByRole('dialog',{name:/Hab[.] 5/});
    comprobar(await dialog.getByLabel('Desde',{exact:true}).inputValue()===hoy && !await page.getByLabel(/Buscar check-in/).count(),
      'Ocupada abre fechas aun con un check-in viejo del mismo número, sin selector de huéspedes');
    await dialog.getByLabel('Hasta (fecha de salida)',{exact:true}).fill(fechas.manana);
    await dialog.getByLabel('Motivo',{exact:true}).fill('Planilla sintética');
    await boton(dialog,'Guardar').tap();
    await card(5).getByText('Ocupada · sin check-in',{exact:true}).waitFor();
    for(const [n,valor] of [[1,'lista'],[2,'falta_limpiar'],[3,'fuera_servicio'],[11,'lista'],[12,'lista']]){
      await estado(n).selectOption(valor);
      await page.getByLabel('Motivo para Hab. '+n,{exact:true}).fill('Control sintético');
    }
    await boton(page,'Guardar estado de habitaciones').tap();
    await page.getByText(/Estado de habitaciones guardado/).waitFor();
    await page.reload();
    await card(5).getByText('Ocupada · sin check-in',{exact:true}).waitFor();
    comprobar(!await boton(page,'Guardar estado de habitaciones').count() && await estado(11).inputValue()==='lista'
      && await estado(37).inputValue()==='' && (await anterior()).estadia===actual.estadia,
      'carga persistente, sin reconciliar la reserva antigua ni liberar las no verificadas');
    comprobar(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'sin desborde en pantalla de 390 px');
    const recep=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,locale:'es-AR'});
    await recep.route(/fonts[.]g(oogleapis|static)[.]com|translate[.]google/,r=>r.abort());
    const rec=await recep.newPage(); rec.setDefaultTimeout(12000);
    rec.on('pageerror',err=>console.error(err.message));
    await rec.goto(base+'#/recepcion');
    await rec.locator('input[name=clave]').fill(CLAVE_RECEPCION);
    await boton(rec,'Entrar').tap();
    const abrir=async rapida=>{
      await boton(rec,'Crear reserva').tap();
      await rec.getByRole('button',{name:rapida?/Reserva rápida.*llegada inmediata/:/Crear reserva con nombre/}).tap();
      return rec.getByRole('dialog');
    };
    const opcion=(p,n)=>p.locator('select option[value="'+n+'"]');
    const guardar=async(p,label,rpc)=>{
      const response=rec.waitForResponse(r=>r.url().endsWith('/rpc/'+rpc));
      await boton(p,label).tap();
      const res=await (await response).json();
      if (!res.ok) throw new Error('Error en '+rpc+': '+JSON.stringify(res));
      await p.waitFor({state:'detached'});
      return res;
    };
    const doble=p=>p.getByRole('radiogroup',{name:'Categoría comercial vendida'}).getByRole('radio',{name:'Doble',exact:true}).tap();
    const futura=await abrir(false);
    await futura.getByLabel('A nombre de',{exact:true}).fill('Reserva de prueba');
    await futura.getByLabel('Fecha de ingreso',{exact:true}).fill(fechas.manana);
    await futura.getByLabel('Cantidad de noches',{exact:true}).fill('1');
    await opcion(futura,5).waitFor({state:'attached'});
    comprobar(!await opcion(futura,5).isDisabled() && !await opcion(futura,2).isDisabled() && await opcion(futura,3).isDisabled(),
      'reserva futura admite cuarto ocupado o sucio hoy, bloqueada no disponible');
    await futura.getByLabel('Habitación',{exact:true}).selectOption('5');
    await futura.getByLabel('Huéspedes',{exact:true}).fill('1');
    await doble(futura);
    await futura.getByLabel('Precio en efectivo (pesos)',{exact:true}).fill('5000');
    await guardar(futura,'Anotar reserva','recepcion_anotada_guardar');
    comprobar((await sql1(back,"select count(*)::int n from private.reservas_anotadas a join private.habitaciones_fisicas h on a.calendario_habitacion_id=h.id where h.habitacion='5'")).n===1,
      'alta anotada de Recepción en el primer hueco disponible, una sola FK');
    const rapida=await abrir(true);
    await rapida.getByLabel('Cantidad de noches',{exact:true}).fill('2');
    await opcion(rapida,11).waitFor({state:'attached'});
    comprobar(await opcion(rapida,2).isDisabled() && await opcion(rapida,3).isDisabled() && await opcion(rapida,5).isDisabled() && !await opcion(rapida,11).isDisabled(),
      'llegada inmediata excluye limpieza, bloqueo y ocupación');
    await rapida.getByLabel('Habitación',{exact:true}).selectOption('11');
    await rapida.getByLabel('Cantidad de huéspedes',{exact:true}).fill('1');
    await doble(rapida);
    await rapida.getByLabel('Valor total de la habitación',{exact:true}).fill('5000');
    await guardar(rapida,'Generar códigos','recepcion_reserva_nueva');
    const reserva=await sql1(back,`select e.id,e.numero from private.estadias e join private.habitaciones_fisicas h on e.calendario_habitacion_id=h.id where h.habitacion='11'`);
    const codigoFixture=await sql1(back,'select codigo from private.codigos_usuario where estadia_id=$1',[reserva.id]);
    const sesionFixture=await back.llamar('checkin_canjear',{p_codigo:codigoFixture.codigo});
    if (!sesionFixture.ok) throw new Error(`No se pudo canjear el código de la reserva sintética: ${sesionFixture.error}`);
    const registroFixture={
      p_token:sesionFixture.token,p_idioma:'es',p_acepta:true,
      p_datos:{nombre:'Huesped',apellido:'Sintetico',email:'qa-ocupacion@example.test',telefono:'+541155551234',
        nacionalidad:'Argentina',localidad:'Ciudad de prueba',domicilio:'Dirección de prueba',
        doc_tipo:'DNI',doc_numero:'30123456',anio_nac:1990}
    };

    const ingreso=await back.llamar('checkin_enviar',registroFixture);
    comprobar(ingreso.ok,'check-in real con el código de la rápida');
    await page.reload();
    await card(11).getByText('Reserva #'+reserva.numero,{exact:true}).waitFor();
    comprobar(await estado(11).inputValue()==='ocupada' && await estado(1).inputValue()==='lista','el ticket y la ocupación siguen el ID físico correcto');
    comprobar((await back.llamar('recepcion_salida_marcar',{p_clave:CLAVE_RECEPCION,p_id:reserva.id,p_salio:true})).ok,'salida efectiva por Recepción');
    await page.reload();
    await boton(card(11),'Ya limpié la habitación').waitFor();
    comprobar(await estado(11).inputValue()==='falta_limpiar','la salida deja el cuarto en limpieza');
    await boton(card(11),'Ya limpié la habitación').tap();
    await page.getByText(/Hab. 11: limpieza confirmada/).waitFor();
    comprobar(await estado(11).inputValue()==='lista' && (await sql1(back,'select count(*)::int n from private.habitaciones_limpiezas where estadia_id=$1',[reserva.id])).n===1,
      'Ya limpié la habitación registra la evidencia una vez y deja Libre');
    const respaldo=()=>sql1(back,`select row_to_json(e)::text reserva,row_to_json(l)::text limpieza,private.calendario_estado(e.calendario_habitacion_id) estado
      from private.estadias e join private.habitaciones_limpiezas l on l.estadia_id=e.id where e.id=$1`,[reserva.id]);
    const antesHist=await respaldo();
    const corregir=p_clave=>back.llamar('admin_reserva_habitacion_historica_corregir',
      {p_clave,p_id:reserva.id,p_habitacion:'12',p_motivo:'Planilla histórica de prueba'});
    await back.sql("insert into private.usuarios(alias,rol,hash_clave) values ('Segundo dueño','admin',extensions.crypt($1,extensions.gen_salt('bf')))",['dueno-sintetico-2026']);
    comprobar(!(await corregir(CLAVE_RECEPCION)).ok && (await corregir('dueno-sintetico-2026')).ok
      && JSON.stringify(antesHist)===JSON.stringify(await respaldo()),'solo Dueño corrige el histórico sin mover pagos, salida, habitación o limpieza');
    const alta=(hab,fecha=hoy,id=null)=>back.llamar('recepcion_anotada_guardar',{
      p_clave:CLAVE_RECEPCION,p_id:id,p_titular:'Fixture',p_ingreso:fecha,p_habitacion:hab,p_noches:1,
      p_categoria:categoria,p_canal:canal,p_huespedes:1,p_efectivo:5000,p_transferencia:null,p_usd:null,p_sena:0,p_fecha_sena:null,p_nota:null});
    const esperaError=async(fn,esperado)=>{
      try { const r=await fn(); return r.error===esperado; } catch(e) { return e.message===esperado; }
    };
    comprobar(await esperaError(()=>alta('3',fechas.siguiente),'inventario_fuera_servicio')
      && await esperaError(()=>alta('5',fechas.manana),'inventario_reserva_conflicto')
      && await esperaError(()=>alta('888',fechas.manana),'inventario_habitacion_desconocida'),
      'RPC rechaza bloqueada, superposición y habitación ajena al padrón');
    const a12=await alta('12');
    if(!a12.ok) throw Error('No se pudo crear anotada: '+JSON.stringify(a12));
    const a12id=(await sql1(back,"select id from private.reservas_anotadas where habitacion='12'")).id;
    comprobar(await esperaError(()=>alta('1',hoy,a12id),'sin_permiso'),'Recepción carece de edición arbitraria');
    const iniciar=p_habitacion=>back.llamar('recepcion_llegada_iniciar',{p_clave:CLAVE_RECEPCION,p_id:a12id,p_habitacion,p_monto:5000,
      p_moneda:'ARS',p_medio_pago:2,p_fecha:hoy,p_pago_hotel:5000,p_fecha_sena:null,p_noches:1,p_canal:canal,p_categoria:categoria,p_huespedes:1});
    comprobar(await esperaError(()=>iniciar('1'),'inventario_habitacion_invalida'),'iniciar una llegada no cambia por detrás el cuarto elegido');
    const llegada=await iniciar('12');
    if(!llegada.ok) throw Error('Llegada no iniciada: '+JSON.stringify(llegada));
    const vinculada=await sql1(back,`select e.id,e.calendario_habitacion_id=a.calendario_habitacion_id misma,
      private.calendario_conflicto(e.calendario_habitacion_id,$2::date,$2::date+1,e.id,null,false) sin_duplicar
      from private.reservas_anotadas a join private.estadias e on e.id=a.estadia_id where a.id=$1`,[a12id,hoy]);
    comprobar(vinculada.misma && vinculada.sin_duplicar==='ok','anotada → estadía en la misma habitación sin doble stock');
    const token12=await back.llamar('checkin_canjear',{p_codigo:(await sql1(back,'select codigo from private.codigos_usuario where estadia_id=$1',[vinculada.id])).codigo});
    const ingresar12=()=>back.llamar('checkin_enviar',{...registroFixture,p_token:token12.token});
    const cambiar12=p_estado=>back.llamar('admin_inventario_tablero_estado_guardar',{p_clave:CLAVE_ADMIN,
      p_habitacion_id:12,p_estado,p_motivo:'Control de ingreso de prueba'});
    await cambiar12('falta_limpiar');
    comprobar(await esperaError(ingresar12,'inventario_limpieza_pendiente'),'limpieza posterior al código impide el ingreso real');
    await cambiar12('lista');
    comprobar((await ingresar12()).ok,'mismo código válido después de limpiar');
    const extender=()=>back.llamar('recepcion_estadia_extender_moneda',{p_clave:CLAVE_RECEPCION,p_id:vinculada.id,p_noches:1,
      p_monto:5000,p_medio_pago:2,p_nota:null,p_cobertura:'cobro',p_cobrar:true,p_cobrado_en:null,p_moneda:'ARS'});
    comprobar((await extender()).ok && (await alta('12',fechas.pasado)).ok && await esperaError(extender,'inventario_reserva_conflicto'),
      'extensión real ocupa otra noche y detiene el cruce siguiente con una futura sin moverla');
    await recep.close();
    const page2=page;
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
    await card601.getByRole('button',{name:'Ya limpié la habitación',exact:true}).tap();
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
    await card603.getByRole('button',{name:'Ya limpié la habitación',exact:true}).tap();
    const limpiezaDialog=page2.getByRole('dialog',{name:/Hab[.] 603/});
    await limpiezaDialog.getByLabel('Motivo',{exact:true}).fill('Limpieza verificada');
    await limpiezaDialog.getByRole('button',{name:'Guardar',exact:true}).tap();
    await limpiezaDialog.waitFor({state:'detached'});
    await card603.getByLabel('Estado Hab. 603',{exact:true}).waitFor();
    comprobar(await card603.getByLabel('Estado Hab. 603',{exact:true}).inputValue()==='lista',
      'período vencido pasa a En limpieza y solo queda Libre al confirmar');

  }
} finally {
  if (browser) await browser.close();
  if (web) await new Promise((resolve) => web.close(resolve));
  await back.cerrar();
  if (trabajo) fs.rmSync(trabajo, { recursive: true, force: true });
}
console.log('E2E móvil de inventario: ' + (checks - fallas) + '/' + checks);
if (fallas) process.exitCode = 1;
