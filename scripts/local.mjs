// Prueba el check-in en tu compu SIN tocar la base real ni tu Drive.
//   npm run local
// Levanta una base de prueba en memoria (los mismos archivos SQL que producción) y la guía apuntando a ella.
// Al cerrar (Ctrl+C) todo lo cargado se pierde: es solo para probar.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CLAVE_ADMIN, CLAVE_RECEPCION, SQL_RECEPCION, iniciarBackend } from './backend-local.mjs';
import { cargarDemo } from './datos-demo.mjs';

const raiz = fileURLToPath(new URL('..', import.meta.url));
const PUERTO = Number(process.env.LOCAL_BACKEND_PORT || 54321);
const PUERTO_VITE = Number(process.env.LOCAL_VITE_PORT || 5173);
const conInventario = process.argv.includes('--inventario');
if (conInventario) process.env.INVENTARIO_PREVIEW = '1';

const back = await iniciarBackend({ puerto: PUERTO, silencioso: false, estadias: true });
// El check-in arranca prendido, con la clave de recepción cargada y con un Drive simulado, para ahorrar pasos.
await back.sql(`update private.checkin_config set activo = true, foto_url = $1 where id = 1`, [`${back.url}/apps-script/exec`]);
await back.sql(SQL_RECEPCION, [CLAVE_RECEPCION]);
// Con datos inventados (casi un año de reservas) para ver las estadísticas llenas. `npm run local -- --vacio` arranca sin nada.
const conDemo = !process.argv.includes('--vacio');
if (conDemo) await cargarDemo(back);

console.log(`
Base de prueba lista en ${back.url} (vive solo en memoria).
${conInventario ? 'Inventario: preview aislado con migraciones (sin datos de producción).\n' : ''}
  Guía:        http://localhost:${PUERTO_VITE}/
  Admin:       http://localhost:${PUERTO_VITE}/#/admin           clave: ${CLAVE_ADMIN}
  Recepción:   http://localhost:${PUERTO_VITE}/#/recepcion       clave: ${CLAVE_RECEPCION}
  Huésped:     http://localhost:${PUERTO_VITE}/#/registro        (el código lo muestra la pantalla de recepción)
  Fotos:       van a un Drive simulado (solo para probar); lo guardado se ve con el link "Ver foto" de la planilla.
Personal de prueba: Lucía y Martín (recepción), clave clave-demo-123.${conDemo ? '\nLos huéspedes y las reservas de estos meses son inventados (npm run local -- --vacio para empezar sin nada).' : ''}
Para salir: Ctrl+C.
`);

const vite = spawn('npx', ['vite', '--host', '--port', String(PUERTO_VITE)], {
  cwd: raiz,
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, VITE_SUPABASE_URL: back.url, VITE_SUPABASE_KEY: 'clave-local' }
});
const salir = async () => { vite.kill(); await back.cerrar().catch(() => {}); process.exit(0); };
process.on('SIGINT', salir);
process.on('SIGTERM', salir);
vite.on('exit', salir);
