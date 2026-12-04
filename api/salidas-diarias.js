import { timingSafeEqual } from 'node:crypto';
import { SUPABASE_KEY, SUPABASE_URL } from '../src/config.js';

const mismo = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

// Endpoint para un disparador programado opcional. No se registra cron en Vercel todavía:
// sin SALIDAS_CRON_SECRETO y PUSH_SECRETO no puede activar el envío.
export function crearManejadorSalidasDiarias({
  env = process.env, fetcher = fetch, supabaseUrl = SUPABASE_URL, supabaseKey = SUPABASE_KEY
} = {}) {
  return async function manejador(req, res) {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader?.('allow', 'GET, POST');
      return res.status(405).json({ ok: false, error: 'metodo' });
    }
    if (env.SALIDAS_CRON_HABILITADO !== 'true' || !env.SALIDAS_CRON_SECRETO || !env.PUSH_SECRETO) {
      return res.status(503).json({ ok: false, error: 'desactivado' });
    }
    if (!req.headers?.['x-vercel-cron-schedule']) {\n      return res.status(403).json({ ok: false, error: 'disparador_requerido' });\n    }\n    if (!mismo(req.headers?.authorization ?? '', `Bearer ${env.SALIDAS_CRON_SECRETO}`)) {
      return res.status(401).json({ ok: false, error: 'no_autorizado' });
    }
    try {
      const r = await fetcher(`${supabaseUrl}/rest/v1/rpc/push_salidas_diarias`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          apikey: supabaseKey,
          authorization: `Bearer ${supabaseKey}`
        },
        body: JSON.stringify({ p_secreto: env.PUSH_SECRETO, p_fecha: null })
      });
      if (!r.ok) return res.status(502).json({ ok: false, error: 'fallo_envio' });
      const resultado = await r.json();
      const datos = Array.isArray(resultado) ? resultado[0] : resultado;
      return res.status(200).json({
        ok: datos?.ok === true,
        fecha: datos?.fecha ?? null,
        cantidad: Number.isInteger(datos?.cantidad) ? datos.cantidad : 0,
        motivo: typeof datos?.motivo === 'string' ? datos.motivo : 'sin_resultado'
      });
    } catch {
      return res.status(502).json({ ok: false, error: 'fallo_envio' });
    }
  };
}

export default crearManejadorSalidasDiarias();
