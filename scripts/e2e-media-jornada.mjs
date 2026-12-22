import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createReadStream, existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, extname } from 'node:path';
import { chromium, webkit } from 'playwright';
import assert from 'node:assert/strict';
import { CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION, iniciarBackend } from './backend-local.mjs';
import { completarEsquemaMediaJornada } from './media-jornada-esquema.mjs';

process.env.INVENTARIO_PREVIEW = '1';
const backend = await iniciarBackend({ puerto: 0, estadias: true });
const temp = await mkdtemp(join(tmpdir(), 'media-jornada-'));
const dist = join(temp, 'dist');
let browser;
let server;
try {
  await completarEsquemaMediaJornada(backend);
  await backend.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  await backend.sql('update private.checkin_config set activo=true where id=1');
  const [f] = await backend.sql(`select
    (now() at time zone 'America/Argentina/Buenos_Aires')::date::text hoy,
    ((now() at time zone 'America/Argentina/Buenos_Aires')::date+1)::text manana,
    (select id from private.catalogo where tipo='canal' and nombre='Directo') directo,
    (select id from private.catalogo where tipo='canal' and nombre='Obra social') obra,
    (select id from private.catalogo where tipo='categoria' and nombre='Doble') doble`);
  assert.equal((await backend.sql('select habilitado from private.inventario_config where id=1'))[0].habilitado, false);
  const habitacion = async (numero, canal=f.directo) => {
    const [{ id }] = await backend.sql(`insert into private.estadias
      (habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,categoria_id,noche_operativa,llegada_real)
      values ($1,$2,'ARS',2,$3::date,'Fixture', $2,1,1,$4,$5,$3::date-1,
        ($3::date-1+time '14:00') at time zone 'America/Argentina/Buenos_Aires') returning id`,
      [numero, canal===f.obra ? 0 : 100000, f.hoy, canal, f.doble]);
    await backend.sql(`insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
      values ($1,'{"nombre":"Persona","apellido":"Sintética"}','{}',$2,$3)`, [Number(numero),numero,id]);
    return id;
  };
  const ids = {};
  for (const hab of ['701','702','703','704','705','706']) ids[hab] = await habitacion(hab, hab==='704' ? f.obra : f.directo);
  await backend.sql(`insert into private.reservas_anotadas (cargado_por,titular,fecha_ingreso,noches,habitacion,categoria_id,canal_id,huespedes_esperados,precio_efectivo)
    values ('Fixture','Entrada sintética',$1,1,'705',$2,$3,1,100000),
      ('Fixture','Entrada sintética',$1,1,'706',$2,$3,1,100000)`,[f.hoy,f.doble,f.directo]);

  execFileSync('npx', ['vite','build','--outDir',dist,'--emptyOutDir'],{
    stdio:'inherit', env:{...process.env,VITE_SUPABASE_URL:backend.url,VITE_SUPABASE_KEY:'local-key'}
  });
  const mime = {'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};
  server = createServer((req,res)=>{
    const p = resolve(dist,'.'+new URL(req.url,'http://localhost').pathname);
    const archivo = p.startsWith(dist+'/') && existsSync(p) ? p : join(dist,'index.html');
    res.setHeader('Content-Type',mime[extname(archivo)] ?? 'application/octet-stream');
    createReadStream(archivo).pipe(res);
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origen = 'http://127.0.0.1:'+server.address().port;
  browser = await (process.env.MOTOR==='webkit' ? webkit : chromium).launch();
  const ctx = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,locale:'es-AR'});
  await ctx.route(/fonts[.]g(oogleapis|static)[.]com|translate[.]google/,r=>r.abort());
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  const boton = (d,name) => d.getByRole('button',{name,exact:true});
  const card = hab => page.locator('.sal-card').filter({has:page.getByText('Hab. '+hab,{exact:true})});
  const entrar = async (pantalla, clave) => {
    await pantalla.goto(origen+'/#/recepcion/salidas');
    await pantalla.locator('input[name=clave]').fill(clave);
    await boton(pantalla,'Entrar').click();
  };
  await entrar(page,CLAVE_RECEPCION);

  const abrir = async hab => {
    await boton(card(hab),'Extender estadía').click();
    const modal=page.getByRole('dialog',{name:'Extender la Hab. '+hab});
    await modal.waitFor();
    return modal;
  };
  const enviar = async (modal,label,rpc,{ok=true,puedeSerTrigger=false}={})=>{
    const respuesta=page.waitForResponse(r=>r.url().endsWith('/rpc/'+rpc));
    await boton(modal,label).click();
    const datos=await (await respuesta).json();
    if (!puedeSerTrigger || datos.code !== 'P0001') assert.equal(datos.ok,ok,JSON.stringify(datos));
    if(ok) await modal.waitFor({state:'detached'});
    return datos;
  };

  const off = await abrir('701');
  await off.getByLabel('¿Cuántas noches más se quedan?').waitFor();
  assert.equal(await off.getByRole('radio',{name:'Media jornada',exact:true}).count(),0);
  await enviar(off,'Extender y registrar el cobro','recepcion_estadia_extender_moneda');
  console.log('OK extensión normal por Salidas, media jornada apagada');
  const cambio = await backend.llamar('admin_media_jornada_config',{p_clave:CLAVE_RECEPCION,p_habilitada:true});
  assert.equal(cambio.ok,false);
  assert((await backend.llamar('admin_media_jornada_config',{p_clave:CLAVE_ADMIN,p_habilitada:true})).habilitada);

  async function media(hab,moneda,tarifa,hora) {
    const modal=await abrir(hab);
    await modal.getByRole('radio',{name:'Media jornada',exact:true}).check();
    assert.equal(await modal.getByLabel('Hora de salida').inputValue(),'16:00');
    if(hora) await modal.getByLabel('Hora de salida').fill(hora);
    if(tarifa) {
      await modal.getByLabel('Moneda',{exact:true}).selectOption(moneda);
      await modal.getByLabel('Tarifa de media jornada ('+moneda+')',{exact:true}).fill(tarifa);
    } else {
      assert.equal(await modal.getByLabel(/Tarifa de media jornada/).count(),0);
    }
    return modal;
  }
  const caja = id=>backend.sql(`select monto::text,moneda,medio_pago_id from private.estadia_cobros where estadia_id=$1 and anulado_en is null order by id`,[id]);
  async function cobrar(hab,moneda,monto) {
    const c = card(hab);
    const detalles=c.locator('details.sal-ext');
    if (await detalles.getAttribute('open')===null) await detalles.locator('summary').click();
    assert.equal(await boton(c,'Anular cobro').count(),0);
    await boton(c,'Registrar cobro').click();
    const modal=page.getByRole('dialog',{name:`Cobrar la extensión · Hab. ${hab}`});
    await modal.getByLabel('Cuánto se cobra ahora ('+moneda+')').fill(monto);
    await modal.getByLabel('Cómo pagó').selectOption('2');
    return enviar(modal,'Registrar el cobro','recepcion_extension_cobrar');
  }
  for (const [hab,moneda,tarifa,abonado,total,saldo,hora] of [
    ['702','ARS','25000','10000','40000','30000','17:15'],
    ['703','USD','25','10','40','30','16:00']
  ]) {
    const modal=await media(hab,moneda,tarifa,hora);
    const m=await enviar(modal,'Anotar media jornada','recepcion_media_jornada');
    assert.equal(m.salida_hora.slice(0,5),hora);
    assert.equal((await caja(ids[hab])).length,0);
    await card(hab).getByText(new RegExp(hora)).first().waitFor();
    await cobrar(hab,moneda,abonado);
    const cambiar=await abrir(hab);
    await cambiar.getByLabel('Tarifa de la noche completa ('+moneda+')').fill(total);
    const n=await enviar(cambiar,'Pasar a noche completa','recepcion_media_jornada_noche');
    assert.equal(Number(n.diferencia_pendiente),Number(saldo));
    assert.equal((await caja(ids[hab])).length,1);
    // La conversión mueve la tarjeta al grupo de salidas de mañana.
    await page.getByRole('tab',{name:/^Próximas/}).click();
    await card(hab).getByText(/10:00/).first().waitFor();
    await cobrar(hab,moneda,saldo);
    const movimientos=await caja(ids[hab]);
    assert.deepEqual(movimientos.map(x=>[Number(x.monto),x.moneda,x.medio_pago_id]),[[Number(abonado),moneda,2],[Number(saldo),moneda,2]]);
    const [s] = await backend.sql(`select monto::int,pago_hotel::int,noches,private.estadia_salida(id)::text salida
      from private.estadias where id=$1`,[ids[hab]]);
    assert.deepEqual(s,{monto:100000,pago_hotel:100000,noches:1,salida:f.manana});
    console.log('OK',moneda,'tarifa propia, cobro separado, conversión, crédito y caja');
    await page.getByRole('tab',{name:/^Hoy/}).click();
  }
  const aparte=await media('704');
  await enviar(aparte,'Anotar media jornada','recepcion_media_jornada');
  await card('704').getByText(/16:00/).first().waitFor();
  await enviar(await abrir('704'),'Pasar a noche completa','recepcion_media_jornada_noche');
  assert.equal((await caja(ids['704'])).length,0);
  console.log('OK factura aparte en media jornada y noche, sin caja');
  const conflicto=await media('705','ARS','15000');
  const r=await enviar(conflicto,'Anotar media jornada','recepcion_media_jornada',{ok:false});
  assert.equal(r.error,'jornada_reserva_conflicto');
  assert.match(await conflicto.getByRole('alert').innerText(),/se superpone/);
  assert.equal((await caja(ids['705'])).length,0);
  await boton(conflicto,'Cancelar').click();
  await conflicto.waitFor({state:'detached'});
  assert.equal((await backend.sql('select habilitado from private.inventario_config where id=1'))[0].habilitado,false);
  console.log('OK conflicto próximo explícito, permisos y piloto de inventario apagado');

  const corta=await media('706','ARS','15000','13:00');
  await enviar(corta,'Anotar media jornada','recepcion_media_jornada');
  await card('706').getByText(/13:00/).first().waitFor();
  const ampliacion=await abrir('706');
  await ampliacion.getByLabel('Tarifa de la noche completa (ARS)').fill('40000');
  const cruceNoche=await enviar(ampliacion,'Pasar a noche completa','recepcion_media_jornada_noche',{ok:false,puedeSerTrigger:true});
  assert.equal(cruceNoche.error ?? cruceNoche.message,'jornada_reserva_conflicto');
  assert.match(await ampliacion.getByRole('alert').innerText(),/se superpone/);
  const [vigente]=await backend.sql(`select count(*)::int cantidad, max(salida_hora)::text hora
    from private.estadia_extensiones where estadia_id=$1 and anulada_en is null and reemplazada_en is null`,[ids['706']]);
  assert.deepEqual(vigente,{cantidad:1,hora:'13:00:00'});
  await boton(ampliacion,'Cancelar').click();
  console.log('OK conversión rechazada por la llegada a las 14:00, media jornada anterior intacta');

  const owner = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,locale:'es-AR'});
  await owner.route(/fonts[.]g(oogleapis|static)[.]com|translate[.]google/,r=>r.abort());
  const pantallaDueno = await owner.newPage();
  await entrar(pantallaDueno,CLAVE_ADMIN);
  await pantallaDueno.getByRole('tab',{name:/^Próximas/}).click();
  const tarjetaDueno = pantallaDueno.locator('.sal-card').filter({has:pantallaDueno.getByText('Hab. 703',{exact:true})});
  await tarjetaDueno.locator('details summary').click();
  await boton(tarjetaDueno,'Anular cobro').first().waitFor();
  console.log('OK Dueño conserva acceso al control de cobros en Salidas');
  await owner.close();
} finally {
  await browser?.close();
  if(server) await new Promise(r=>server.close(r));
  await backend.cerrar();
  await rm(temp,{recursive:true,force:true});
}
