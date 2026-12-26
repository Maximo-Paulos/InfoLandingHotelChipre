import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
// Solo datos sintéticos en PGlite; toda conexión externa se bloquea. Requiere Playwright y Chromium.
const root=fileURLToPath(new URL('..', import.meta.url));
const { chromium }=createRequire(root+'/package.json')('playwright');
const { iniciarBackend, CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION }=await import(root+'/scripts/backend-local.mjs');
const { sembrarRevision }=await import(root+'/scripts/fixtures/sembrar-revision.mjs');
const AR=(n=0)=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Argentina/Buenos_Aires'}).format(new Date(Date.now()+n*864e5));
const b=await iniciarBackend({puerto:0,estadias:true}); let vite, browser;
try {
 await b.exec(await readFile(root+'/supabase/migrations/20261227010000_busqueda_titular_anotado.sql','utf8'));
 await b.sql('update private.checkin_config set activo=true, dias_recepcion=5 where id=1'); await b.sql(SQL_RECEPCION,[CLAVE_RECEPCION]);
 let ip=0; const call=(n,a)=>b.llamar(n,a,`198.51.100.${++ip}`); const token=(await call('sesion_entrar',{p_clave:CLAVE_ADMIN})).token;
 const sem=await sembrarRevision({back:b,llamar:call,dueno:token,AR});
 await b.sql("update private.reservas_anotadas set titular='Niña Álvarez' where id=$1",[sem.s1.anotada]);
 vite=spawn('./node_modules/.bin/vite',['--port','5182','--host','127.0.0.1','--strictPort'],{cwd:root,env:{...process.env,VITE_SUPABASE_URL:b.url,VITE_SUPABASE_KEY:'clave-local'}});
 for(let i=0;i<80;i++){try{if((await fetch('http://127.0.0.1:5182/src/config.js')).ok) break;}catch{} await new Promise(r=>setTimeout(r,100));}
 browser=await chromium.launch({executablePath:process.env.CHROMIUM || '/usr/bin/chromium',args:['--no-sandbox']});
 for(const [width,height] of [[390,844],[1280,800]]){
  const ctx=await browser.newContext({viewport:{width,height},locale:'es-AR'}); await ctx.route('**/*',r=>{const u=new URL(r.request().url()); return ['127.0.0.1','localhost'].includes(u.hostname)?r.continue():r.abort();});
  const p=await ctx.newPage(); p.on('pageerror',e=>console.log('PAGE ERROR',e.message));
  await p.goto('http://127.0.0.1:5182/#/entrar'); await p.fill('input[type=password]',CLAVE_ADMIN); await p.keyboard.press('Enter'); await p.waitForSelector('.tabs-personal');
  await p.click('.tabs-personal a:has-text("Reservas")'); await p.waitForSelector('#pp-buscar'); await p.fill('#pp-buscar','nina alvarez'); await p.click('[role=tab]:has-text("En estadía")');
  const card=p.locator('.reserva-caja',{hasText:'Niña Álvarez'}).first(); await card.waitFor(); await card.scrollIntoViewIfNeeded(); await p.screenshot({path:`/tmp/reservas-tarjetas-${width}.png`}); await card.getByRole('button',{name:'Ver ficha de Ana Pérez'}).click(); await p.getByRole('dialog').waitFor(); await p.screenshot({path:`/tmp/reservas-titular-${width}.png`}); await p.getByRole('button',{name:/cerrar/i}).last().click();
  await p.click('.tabs-personal a:has-text("Salidas")'); await p.waitForSelector('#sal-buscar'); await p.fill('#sal-buscar','nina alvarez'); await p.click('[role=tab]:has-text("Próximas")'); await p.locator('.sal-card',{hasText:'Niña Álvarez'}).waitFor(); await p.locator('.sal-card',{hasText:'Niña Álvarez'}).scrollIntoViewIfNeeded(); await p.screenshot({path:`/tmp/salidas-titular-${width}.png`});
  await p.goto('http://127.0.0.1:5182/#/admin/huespedes'); await p.waitForSelector('#buscar'); await p.fill('#buscar','proxima ramirez'); await p.getByText('Reserva anotada sin check-in').waitFor(); await p.screenshot({path:`/tmp/huespedes-titular-${width}.png`});
  const overflow=await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth); if(overflow) throw Error(`Desborde ${width}`);
  console.log(`UI ${width}px: búsqueda en Reservas, ficha, Salidas y reserva sin check-in OK`); await ctx.close();
  const rec=await browser.newContext({viewport:{width,height},locale:'es-AR'}); await rec.route('**/*',r=>{const u=new URL(r.request().url()); return ['127.0.0.1','localhost'].includes(u.hostname)?r.continue():r.abort();});
  const rp=await rec.newPage(); await rp.goto('http://127.0.0.1:5182/#/entrar'); await rp.fill('input[type=password]',CLAVE_RECEPCION); await rp.keyboard.press('Enter'); await rp.waitForSelector('.tabs-personal');
  await rp.click('.tabs-personal a:has-text("Reservas")'); await rp.waitForSelector('#pp-buscar'); await rp.fill('#pp-buscar','NINA ALVAREZ'); await rp.click('[role=tab]:has-text("En estadía")');
  await rp.locator('.reserva-caja',{hasText:'Niña Álvarez'}).getByRole('button',{name:'Ver ficha de Ana Pérez'}).click(); await rp.getByRole('dialog').waitFor();
  console.log(`UI recepción ${width}px: titular y ficha autorizada OK`); await rec.close();
 }
} finally {await browser?.close(); vite?.kill(); await b.cerrar();}
