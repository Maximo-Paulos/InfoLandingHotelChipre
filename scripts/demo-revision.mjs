// Levanta la REVISIÓN DE RESERVAS en tu compu para probarla en Chrome, con DATOS INVENTADOS y SIN tocar la app real ni la base de producción.
//   npm install        (una sola vez)
//   npm run demo:revision
// Qué hace: arma una base de prueba en memoria (los mismos archivos SQL de esta rama), le carga reservas inventadas, y abre la guía apuntando a esa base.
// Al cerrar (Ctrl+C) todo se pierde. Solo escucha en tu compu (127.0.0.1): no se puede entrar desde otro equipo.
//
// SEGURIDAD: src/config.js usa la base de producción si no se le dice otra cosa. Por eso este script (1) le pasa la dirección de la base de prueba y (2) ANTES de mostrarte
// ninguna dirección comprueba, pidiéndole a la guía su propia configuración, que de verdad apunta a la base de prueba; si no, se corta y no muestra nada.
//   Variables opcionales:  DEMO_PUERTO_WEB=5174  DEMO_PUERTO_BASE=54331
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION, iniciarBackend } from './backend-local.mjs';
import { sembrarRevision } from './fixtures/sembrar-revision.mjs';

const raiz = fileURLToPath(new URL('..', import.meta.url));
const PUERTO_WEB = Number(process.env.DEMO_PUERTO_WEB || 5174);
const PUERTO_BASE = Number(process.env.DEMO_PUERTO_BASE || 54331);
const WEB = `http://127.0.0.1:${PUERTO_WEB}`;
const AR = (n = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date(Date.now() + n * 864e5));

const back = await iniciarBackend({ puerto: PUERTO_BASE, silencioso: true, estadias: true });
let vite = null;
const salir = async (codigo = 0) => { try { vite?.kill(); } catch { /* ya está */ } await back.cerrar().catch(() => {}); process.exit(codigo); };
process.on('SIGINT', () => salir(0));
process.on('SIGTERM', () => salir(0));

try {
  await back.sql(`update private.checkin_config set activo = true, usos_max = 20, dias_recepcion = 5 where id = 1`);
  await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
  let ip = 1;
  const llamar = (n, a) => back.llamar(n, a, `198.51.100.${(ip++ % 250) + 1}`);
  const dueno = (await llamar('sesion_entrar', { p_clave: CLAVE_ADMIN })).token;
  await sembrarRevision({ back, llamar, dueno, AR });

  vite = spawn('npx', ['vite', '--port', String(PUERTO_WEB), '--strictPort', '--host', '127.0.0.1'], {
    cwd: raiz, stdio: 'ignore', shell: process.platform === 'win32',
    env: { ...process.env, VITE_SUPABASE_URL: back.url, VITE_SUPABASE_KEY: 'clave-local' }
  });
  vite.on('exit', (c) => { if (c) { console.error(`La guía se cortó (código ${c}). ¿Ya hay algo usando el puerto ${PUERTO_WEB}? Probá DEMO_PUERTO_WEB=5180 npm run demo:revision`); salir(1); } });

  // Espera a que la guía responda y comprueba a QUÉ base apunta.
  let config = '';
  for (let i = 0; i < 120 && !config; i += 1) {
    try { const r = await fetch(`${WEB}/src/config.js`); if (r.ok) config = await r.text(); } catch { /* todavía no arrancó */ }
    if (!config) await new Promise((r) => setTimeout(r, 500));
  }
  if (!config) throw new Error('La guía no arrancó a tiempo.');
  // Vite le entrega a la guía un objeto `import.meta.env` con lo que recibió: ahí se lee la dirección y la clave que de verdad va a usar.
  let env = null;
  try { env = JSON.parse(config.match(/^import\.meta\.env = (\{.*?\});/)?.[1] ?? 'null'); } catch { env = null; }
  if (!env || env.VITE_SUPABASE_URL !== back.url || env.VITE_SUPABASE_KEY !== 'clave-local') {
    throw new Error('CORTADO POR SEGURIDAD: no se pudo confirmar que la guía use la base de prueba (podría estar apuntando a producción). No se muestra ninguna dirección.');
  }

  console.log(`
Revisión de Reservas lista, con datos INVENTADOS (viven solo en memoria; al cerrar se pierden).
Base de prueba: ${back.url}   ·   comprobado: la guía apunta a ella, no a producción.

  Dueño:       ${WEB}/#/entrar     clave: ${CLAVE_ADMIN}
  Recepción:   ${WEB}/#/entrar     clave: ${CLAVE_RECEPCION}

Qué mirar (entrá como dueño y como recepción, en el celular —herramientas de Chrome: F12, ícono de celular— y en escritorio):
  · Reservas → Próximas · Falta llegar · En estadía (con «Falta cerrar el registro») · Historial (filtros de estado y de fecha) · Repetidas · Eliminadas
  · Salidas → extender, cobrar la extensión (efectivo / transferencia, otro día), «a $0 ya cubierta» vs obra social «Factura aparte / Sin cobro»
  · Cronología de cada reserva (botón «Cronología»), Caja y Datos (promedio por extensión)
  Reservas inventadas: Familia Pérez (original en efectivo + extensión por transferencia ayer), Carla Cubierta ($0), Gómez Obra Social (factura aparte),
  Viejo Sin Dato (sin noches ni salida), Viejo Con Salida (sin noches, salida conocida), Los Faltan, Los Cerrados, Salió Temprano.
Para salir: Ctrl+C.
`);
} catch (e) {
  console.error(String(e.message ?? e));
  await salir(1);
}
