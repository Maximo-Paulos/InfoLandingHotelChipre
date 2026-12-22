import { useCallback, useEffect, useRef, useState } from 'react';
import Icon from '../components/Icon.jsx';
import FotosHuesped from '../admin/FotosHuesped.jsx';
import BarraPersonal from '../BarraPersonal.jsx';
import { useNoIndexar } from '../personal.js';
import { cerrarSesion, entrarConClave, leerSesion } from '../sesion.js';
import { cargarCotizaciones } from '../admin/cotizaciones.js';
import { AvisosBanner } from '../components/Avisos.jsx';
import { adminReservaHabitacionHistoricaCorregir, adminAnotadaCancelar, adminCheckinManual, adminCheckinManualAnotada, adminCheckinManualEditar, adminCobroAnular, adminEstadiaCheckoutYAnotar, adminEstadiaCompletar, adminEstadiaExtenderReubicar, adminEstadiaHabitacionMover, adminExtensionAnular, adminInventarioExtensionContexto, adminRepetidaDescartar, adminReservaAnular, adminReservasUnificar, inventarioSelectorHabitaciones, operacionLimpiezaConfirmar, operacionesHabitaciones, recepcionAnotadaGuardar, recepcionCodigoNuevo, recepcionEditar, recepcionEstadiaCerrar, recepcionEstadiaEditar, recepcionEstadiaHabitacionCorregir, recepcionEstadiaExtender, recepcionExtensionCobrar, recepcionExtensionReubicacionesPendientes, recepcionEstado, recepcionLlegadaIniciar, recepcionMediaJornada, recepcionMediaJornadaNoche, recepcionReservaAbrir, recepcionReservaCerrar, recepcionReservaNueva, recepcionSalidaMarcar, textoCodigo } from './checkinApi.js';
import AnotadaForm from './AnotadaForm.jsx';
import CheckinManual from './CheckinManual.jsx';
import CobrarExtension from './CobrarExtension.jsx';
import CobroLlegada from './CobroLlegada.jsx';
import CompletarSalida from './CompletarSalida.jsx';
import Cronologia from './Cronologia.jsx';
import EditarHuesped from './EditarHuesped.jsx';
import ExtenderEstadia from './ExtenderEstadia.jsx';
import { ventaDeHoy } from './Llegadas.jsx';
import Modal from './Modal.jsx';
import CrearReservaMenu from './CrearReservaMenu.jsx';
import Planilla from './Planilla.jsx';
import ReservaForm, { cobroLinea, detalleTexto, hoyAR, huespedesTexto, plata } from './ReservaForm.jsx';
import { paraUnir } from './hub.js';
import Unificar from './Unificar.jsx';
import Reservas from './Reservas.jsx';
import Salidas from './Salidas.jsx';
import RecambioExpress from './RecambioExpress.jsx';
import { agruparCodigo, minSeg, useAhora } from './util.js';

const CADA_MS = 3000;

// Pantalla de recepción: ingreso con la clave propia de cada persona (o la del dueño, desde su panel). Tiene dos pestañas de abajo: «Reservas» y «Huéspedes» (la planilla de los últimos días).
// «Reservas» es todo lo de las reservas en un solo lugar (ver Reservas.jsx): un cartel de qué falta llegar, crear una reserva (anotada a nombre de alguien o rápida, sin nombre) y las
// pestañas de arriba (Faltan llegar · Falta cerrar · Cerradas · Próximas · Historial). El código para el huésped no es una pestaña: aparece arriba, apenas se crea o se le da código a una
// reserva (es de quien está en sesión). Al tocar una reserva que falta llegar se ve la habitación y cuánto hay que cobrar, se confirma el cobro y recién ahí se hace el check-in (ver CobroLlegada).
// Recepción también anota reservas (por ejemplo, al que llega de la calle sin reserva) y corrige las llegadas que ve; cancelar es solo del dueño, por eso acá no hay ningún botón de cancelar una llegada.
// Cerrar una reserva a la que vino menos gente de la esperada puede recepción; reabrirla, solo el dueño.
// La sesión queda abierta en el dispositivo (ver sesion.js).
export default function Recepcion({ vista = 'reservas', abrirRapida = false }) {
  useNoIndexar('Recepción');
  const [sesion, setSesion] = useState(leerSesion); // { token, rol } o null
  const salir = useCallback(() => { cerrarSesion(); setSesion(null); }, []);
  if (!sesion) return <Ingreso alEntrar={setSesion} />;
  return <Panel clave={sesion.token} rol={sesion.rol} vista={vista} salir={salir} abrirRapida={abrirRapida} />;
}

function Ingreso({ alEntrar }) {
  const [error, setError] = useState('');
  const [entrando, setEntrando] = useState(false);
  const entrar = async (e) => {
    e.preventDefault();
    const k = e.currentTarget.elements.clave.value;
    setEntrando(true);
    setError('');
    try {
      alEntrar(await entrarConClave(k));
    } catch (err) {
      setError(err.codigo ? textoCodigo(err.codigo) : 'No se pudo conectar. Revisá tu conexión.');
    } finally {
      setEntrando(false);
    }
  };
  return (
    <div className="page">
      <main className="card login">
        <h1>Recepción</h1>
        <form onSubmit={entrar}>
          <p className="lead">Ingresá la clave de recepción para ver el código y los huéspedes.</p>
          <label className="caja">
            <span>Clave</span>
            <input name="clave" type="password" autoComplete="current-password" autoFocus required />
          </label>
          {error && <p className="ed-error" role="alert">{error}</p>}
          <div className="btns"><button type="submit" className="btn" disabled={entrando}>{entrando ? 'Entrando…' : 'Entrar'}</button></div>
        </form>
      </main>
    </div>
  );
}

function Panel({ clave, rol, vista, salir, abrirRapida = false }) {
  const [estado, setEstado] = useState(null); // la última respuesta + { recibido }
  const [error, setError] = useState('');
  const [editando, setEditando] = useState(null);
  const [nuevo, setNuevo] = useState(false);
  const [rapida, setRapida] = useState(false); // la ventana de «Reserva rápida (sin nombre)»
  const [trabajando, setTrabajando] = useState(null); // la reserva de la lista a la que se le está dando código o que se está anulando
  const [codigoEntregadoId, setCodigoEntregadoId] = useState(null); // diálogo para continuar una reserva existente
  const [editandoReserva, setEditandoReserva] = useState(null);
  const [anotando, setAnotando] = useState(null); // 'nueva' o la llegada que se está corrigiendo: el formulario de reserva anotada
  const [aviso, setAviso] = useState(''); // lo que pasó al anotar (por ejemplo, que se pisa con otra reserva de la misma habitación)
  const [unificando, setUnificando] = useState(null); // la pareja de reservas repetidas que el dueño está por unificar
  const [haciendoCheckin, setHaciendoCheckin] = useState(null); // la llegada anotada a la que se le está haciendo el check-in (se elige cómo paga)
  const [limpiezaCheckin, setLimpiezaCheckin] = useState(null); // confirmación explícita de limpieza cuando el servidor bloquea un check-in
  const [cotizaciones, setCotizaciones] = useState(null); // el dólar oficial, para decir cuánto cobrar en dólares (solo se pide si hay llegadas)
  const [cargandoMano, setCargandoMano] = useState(null); // la reserva a la que el dueño le carga el check-in a mano (con los datos que tenga)
  const [cronologia, setCronologia] = useState(null); // { tipo: 'e' | 'a', id }: la reserva de la que se está viendo la cronología
  const [cobrando, setCobrando] = useState(null); // la extensión a la que se le registra un cobro: { salida, extension }
  const [completando, setCompletando] = useState(null); // la reserva vieja a la que el dueño le completa la salida
  const [recambio, setRecambio] = useState(null); // dueño: confirmar salida real y crear nueva anotada en operación atómica
  const [extendiendo, setExtendiendo] = useState(null); // la reserva a la que se le están sumando noches (ventana «Extender estadía»)
  const [resolucionExtension, setResolucionExtension] = useState(null);
  const [editandoMano, setEditandoMano] = useState(null); // un huésped cargado a mano al que el dueño le completa los datos
  const [fotos, setFotos] = useState(null);
  const [calendario, setCalendario] = useState(false);
  const [inventarioActivo, setInventarioActivo] = useState(false);
  const [version, setVersion] = useState(0); // sube cuando algo cambia (se anotó, se hizo un check-in): la lista de próximas reservas se vuelve a pedir
  const ahora = useAhora(250);
  const reloj = useRef(null);
  const ultimoVencido = useRef(0);
  const duplicadaAvisada = useRef(''); // la habitación por la que ya se avisó «ya hay una reserva anotada»: a la segunda vez se crea igual

  useEffect(() => {
    let viva=true;
    operacionesHabitaciones(clave).then(r=>{if(viva&&r?.ok)setInventarioActivo(Boolean(r.habilitado));}).catch(()=>{});
    // El padrón por fechas es independiente de recambio, alertas y piloto.
    inventarioSelectorHabitaciones(clave,hoyAR(),1).then(r => {
      if (viva && r?.ok) setCalendario(r.calendario === true);
    }).catch(() => {});
    return()=>{viva=false};
  },[clave]);
  const cargarOpcionesHabitacion=useCallback((fecha,noches,excluirAnotada=null,reservaFutura=true,excluirEstadia=null)=>(inventarioActivo || calendario)
    ?inventarioSelectorHabitaciones(clave,fecha,noches,excluirAnotada,excluirEstadia,reservaFutura):Promise.resolve(null),[clave,inventarioActivo,calendario]);

  useEffect(() => {
    if (!abrirRapida || estado?.activo == null) return;
    if (estado.activo) setRapida(true);
    else setAviso('El check-in digital está apagado. El dueño puede activarlo desde su panel.');
  }, [abrirRapida, estado?.activo]);

  const refrescar = useCallback(async () => {
    try {
      const r = await recepcionEstado(clave);
      if (!r.ok) {
        if (r.error === 'clave_incorrecta') { salir(); return; }
        setError(textoCodigo(r.error));
        return;
      }
      setEstado({ ...r, recibido: Date.now() });
      setError('');
      return r;
    } catch {
      setError('Sin conexión. Reintentando…');
    }
    return null;
  }, [clave, salir]);

  // Consulta cada pocos segundos mientras la pantalla se ve; al volver a la pestaña consulta enseguida.
  useEffect(() => {
    let vivo = true;
    const vuelta = async () => {
      if (document.visibilityState !== 'hidden') await refrescar();
      if (vivo) reloj.current = setTimeout(vuelta, CADA_MS);
    };
    vuelta();
    const alVolver = () => { if (document.visibilityState === 'visible') { clearTimeout(reloj.current); vuelta(); } };
    document.addEventListener('visibilitychange', alVolver);
    return () => { vivo = false; clearTimeout(reloj.current); document.removeEventListener('visibilitychange', alVolver); };
  }, [refrescar]);

  const restanteCodigo = estado?.codigo ? Math.max(0, estado.codigo.vence_seg - (ahora - estado.recibido) / 1000) : 0;
  const duracion = estado?.config?.codigo_seg ?? 15;

  // Cuando el código se termina de contar, pide otro enseguida (sin esperar al próximo ciclo).
  useEffect(() => {
    if (estado?.activo && estado.codigo && restanteCodigo <= 0 && ultimoVencido.current !== estado.recibido) {
      ultimoVencido.current = estado.recibido;
      refrescar();
    }
  }, [estado, restanteCodigo, refrescar]);

  const codigoNuevo = async () => {
    setNuevo(true);
    try {
      const r = await recepcionCodigoNuevo(clave);
      if (r.ok) await refrescar(); else setError(textoCodigo(r.error));
    } catch {
      setError('No se pudo conectar. Revisá tu conexión.');
    } finally {
      setNuevo(false);
    }
  };

  // Cuando la reserva se termina de contar, se vuelve a consultar: el código desaparece y vuelve el formulario.
  const restanteReserva = estado?.reserva ? Math.max(0, estado.reserva.vence_seg - (ahora - estado.recibido) / 1000) : 0;
  const reservaVencida = useRef(0);
  useEffect(() => {
    if (estado?.reserva && restanteReserva <= 0 && reservaVencida.current !== estado.recibido) {
      reservaVencida.current = estado.recibido;
      refrescar();
    }
  }, [estado, restanteReserva, refrescar]);

  // Antes de abrir una reserva nueva (rápida, o anotada a nombre de alguien) se mira si esa habitación ya tiene una reserva anotada esperando: puede ser la misma persona y quedaría duplicada.
  // Se avisa una vez; si es otra persona, a la segunda vez se crea igual.
  const avisoDuplicada = (habitacion) => {
    if (calendario) return null;
    const h = String(habitacion ?? '').trim().toLowerCase();
    if (!h || duplicadaAvisada.current === h) return null;
    const a = (estado?.llegadas ?? []).find((x) => String(x.habitacion).trim().toLowerCase() === h && x.estado === 'anotada');
    if (a) {
      duplicadaAvisada.current = h;
      return `La Hab. ${habitacion} ya tiene una reserva anotada${a.numero != null ? ` (N.º ${a.numero})` : ''} a nombre de ${a.titular}${a.dias_para === 0 ? ' (llega hoy)' : a.dias_para < 0 ? ' (todavía no llegó)' : ''}. Si es esa persona, cerrá esta ventana y hacé el check-in desde «Faltan llegar»: así no queda duplicada. Si es otra persona, tocá de nuevo el botón.`;
    }
    // Lo mismo si esa habitación ya tiene una reserva abierta (a la que todavía le faltan huéspedes): para sumar a otro huésped se le da el código a esa reserva, no se abre otra.
    const e = (estado?.reservas_abiertas ?? []).map((x) => x.estadia).find((x) => x && !x.anulada && String(x.habitacion).trim().toLowerCase() === h);
    if (!e) return null;
    duplicadaAvisada.current = h;
    return `La Hab. ${habitacion} ya tiene una reserva abierta${e.numero != null ? ` (N.º ${e.numero})` : ''}${e.titular ? ` a nombre de ${e.titular}` : ''} con ${e.con_checkin} de ${e.esperados} ${e.esperados === 1 ? 'huésped ingresado' : 'huéspedes ingresados'}. Si es la misma, no abras otra: dale el código a esa reserva desde «Falta cerrar» o «Faltan llegar». Si es otra persona, tocá de nuevo el botón.`;
  };

  // Anota una reserva (o corrige una llegada). Si es nueva y llega hoy (el que vino de la calle), se sigue directo con el check-in: elegir cómo paga y generar el código.
  const guardarAnotada = async (r) => {
    const nueva = anotando === 'nueva' || !!anotando?.repetir;
    if (!nueva && rol !== 'admin') return { ok: false, mensaje: 'Solo un dueño puede corregir reservas.' };
    if (nueva) { const dup = avisoDuplicada(r.habitacion); if (dup) return { ok: false, mensaje: dup }; }
    let res;
    try { res = await recepcionAnotadaGuardar(clave, nueva ? null : anotando.id, r); }
    catch (e) { if (e.codigo) return { ok:false, mensaje:textoCodigo(e.codigo) }; throw e; }
    if (!res.ok) {
      if (['anotada_ya_empezo', 'anotada_cancelada', 'llegada_fuera_de_fecha', 'no_existe'].includes(res.error)) { setAnotando(null); setError(textoCodigo(res.error)); setVersion((v) => v + 1); await refrescar(); }
      return { ok: false, mensaje: textoCodigo(res.error), campos: res.campos };
    }
    setVersion((v) => v + 1);
    const pisan = res.superpuestas ?? [];
    setAnotando(null);
    setError('');
    setAviso(`${nueva ? 'Reserva anotada.' : 'Reserva guardada.'}${pisan.length ? ` Atención: la ${r.habitacion} ya tiene ${pisan.length === 1 ? 'otra reserva' : 'otras reservas'} que se pisa con estas fechas: ${pisan.map((x) => `${x.titular} (${x.fecha_ingreso.split('-').reverse().slice(0, 2).join('/')} al ${x.salida.split('-').reverse().slice(0, 2).join('/')})`).join(', ')}.` : ''}`);
    const nuevo = await refrescar();
    if (nueva && r.ingreso === hoyAR()) {
      const llegada = nuevo?.llegadas?.find((x) => x.id === res.id);
      if (llegada) setHaciendoCheckin(llegada);
    }
    return { ok: true };
  };

  const llevarCodigoAlInicio = () => requestAnimationFrame(() => {
    const tarjeta = document.querySelector('.page.personal > main.card');
    tarjeta?.scrollTo({ top: 0, behavior: 'auto' });
    window.scrollTo({ top: 0, behavior: 'auto' });
  });

  // El error de limpieza viene del guard del servidor, así que la UI no supone
  // qué salida liberar. La RPC de operaciones devuelve solo metadatos de cuartos;
  // se elige la salida pendiente más reciente del mismo cuarto y falla cerrada
  // ante fechas inválidas o empates. La confirmación real vuelve a validar todo.
  const pedirLimpiezaAntesDeCheckin = async (habitacion, reintentar) => {
    const cuarto = normalizarHabitacion(habitacion);
    const base = { habitacion, reintentar, cargando: true, estadiaId: null, error: '' };
    setLimpiezaCheckin(base);
    try {
      const datos = await operacionesHabitaciones(clave);
      if (!datos?.ok) {
        setLimpiezaCheckin({ ...base, cargando: false, error: textoCodigo(datos?.error ?? 'inventario_limpieza_pendiente') });
        return;
      }
      const pendientes = (datos.limpiezas_pendientes ?? []).filter((x) =>
        normalizarHabitacion(x.habitacion) === cuarto && x.estadia_id != null && x.salida
      ).map((x) => ({ ...x, instante: Date.parse(x.salida) }));
      if (!pendientes.length || pendientes.some((x) => !Number.isFinite(x.instante))) {
        setLimpiezaCheckin({ ...base, cargando: false, error: 'No se pudo verificar una salida pendiente de limpieza para esta habitación. No se registró ningún cambio; revisá Estado de habitaciones.' });
        return;
      }
      pendientes.sort((a, b) => b.instante - a.instante);
      const ultima = pendientes[0];
      const empatadas = pendientes.filter((x) => x.instante === ultima.instante);
      setLimpiezaCheckin({
        ...base,
        cargando: false,
        estadiaId: empatadas.length === 1 ? ultima.estadia_id : null,
        error: empatadas.length === 1 ? '' : 'Hay más de una salida con la misma hora. Revisá Estado de habitaciones; no se registró ningún cambio.'
      });
    } catch {
      setLimpiezaCheckin({ ...base, cargando: false, error: 'No se pudo verificar la salida pendiente. No se registró ningún cambio; revisá Estado de habitaciones e intentá de nuevo.' });
    }
  };

  const cancelarLimpiezaCheckin = () => {
    setLimpiezaCheckin(null);
    setError('No se confirmó la limpieza. La habitación sigue bloqueada y el check-in no se inició.');
  };

  const confirmarLimpiezaCheckin = async () => {
    const pendiente = limpiezaCheckin;
    if (!pendiente?.estadiaId || pendiente.confirmando) return;
    setLimpiezaCheckin({ ...pendiente, confirmando: true, error: '' });
    try {
      const r = await operacionLimpiezaConfirmar(clave, pendiente.estadiaId, 'Confirmada desde check-in');
      if (!r?.ok) {
        setLimpiezaCheckin({ ...pendiente, error: textoCodigo(r?.error ?? 'inventario_limpieza_pendiente') });
        return;
      }
      await refrescar();
      setLimpiezaCheckin({ ...pendiente, confirmando: false, registrada: true, limpiadaEn: r.limpiada_en, error: '' });
    } catch {
      setLimpiezaCheckin({ ...pendiente, confirmando: false, error: 'No se pudo confirmar. No des por registrada la limpieza; actualizá Estado de habitaciones antes de volver a intentar.' });
    }
  };

  const reintentarCheckinTrasLimpieza = () => {
    const reintentar = limpiezaCheckin?.reintentar;
    if (!limpiezaCheckin?.registrada || typeof reintentar !== 'function') return;
    setLimpiezaCheckin(null);
    setError('');
    // Reintento explícito: el check-in no se envía junto con la limpieza.
    void reintentar();
  };

  // Hace el check-in de una llegada anotada con el cobro elegido: arma la reserva y deja el código a la vista.
  const iniciarLlegada = async (r) => {
    let res;
    try {
      res = await recepcionLlegadaIniciar(clave, haciendoCheckin.id, r);
    } catch (e) {
      if (e?.codigo === 'inventario_limpieza_pendiente') {
        await pedirLimpiezaAntesDeCheckin(haciendoCheckin.habitacion, () => iniciarLlegada(r));
        return { ok: false, requiereLimpieza: true };
      }
      return { ok: false, mensaje: textoCodigo(e?.codigo ?? 'no_disponible') };
    }
    if (!res.ok) {
      if (res.error === 'inventario_limpieza_pendiente') {
        await pedirLimpiezaAntesDeCheckin(haciendoCheckin.habitacion, () => iniciarLlegada(r));
        return { ok: false, requiereLimpieza: true };
      }
      if (['anotada_ya_empezo', 'anotada_cancelada', 'llegada_fuera_de_fecha', 'no_existe'].includes(res.error)) { setHaciendoCheckin(null); setError(textoCodigo(res.error)); setVersion((v) => v + 1); await refrescar(); }
      return { ok: false, mensaje: textoCodigo(res.error), campos: res.campos };
    }
    setHaciendoCheckin(null);
    setError('');
    setAviso('');
    setVersion((v) => v + 1);
    await refrescar();
    llevarCodigoAlInicio(); // La lista móvil tiene desplazamiento propio; el código aparece debajo del encabezado.
    return { ok: true };
  };
  const abrirReserva = async (r) => {
    const dup = avisoDuplicada(r.habitacion);
    if (dup) return { ok: false, mensaje: dup };
    let res;
    try { res = await recepcionReservaNueva(clave, r); }
    catch (e) { if (e.codigo) return { ok:false, mensaje:textoCodigo(e.codigo) }; throw e; }
    if (!res.ok) return { ok: false, mensaje: textoCodigo(res.error), campos: res.campos };
    setRapida(false);
    setVersion((v) => v + 1);
    await refrescar();
    llevarCodigoAlInicio(); // La lista móvil tiene desplazamiento propio; el código aparece debajo del encabezado.
    return { ok: true };
  };
  const cerrarReserva = async (extender) => {
    try {
      const r = await recepcionReservaCerrar(clave, extender);
      if (r.ok) await refrescar(); else setError(textoCodigo(r.error));
    } catch {
      setError('No se pudo conectar. Revisá tu conexión.');
    }
  };
  const prepararRecambio = (s) => {
    if (rol !== 'admin' || !inventarioActivo || s?.salida !== hoyAR() || s?.salio_en) return;
    if (!window.confirm(`¿Confirmás que el huésped de la Hab. ${s.habitacion} ya se retiró físicamente? Todavía no se guardará nada: la salida real y la nueva reserva se registrarán juntas cuando completes y confirmes el formulario.`)) return;
    setRecambio(s);
  };
  const guardarRecambio = async ({ motivo, reserva }) => {
    if (!recambio || rol !== 'admin') return { ok: false, mensaje: 'Esta operación está reservada al dueño.' };
    if (String(motivo ?? '').trim().length < 5) return { ok: false, mensaje: 'Contá brevemente el motivo (al menos 5 caracteres).' };
    try {
      const r = await adminEstadiaCheckoutYAnotar(clave, recambio.id, motivo.trim(), reserva);
      if (!r?.ok) return { ok: false, mensaje: textoCodigo(r?.error) };
      const room = r.habitacion ?? recambio.habitacion;
      setRecambio(null); setError(''); setVersion(v => v + 1);
      setAviso(`Salida registrada y reserva anotada para la Hab. ${room}. Queda pendiente de limpieza; no se hizo el check-in ni se entregó código.`);
      await refrescar();
      return { ok: true };
    } catch (e) {
      return { ok: false, mensaje: e?.name === 'RpcHttpError' ? `El servidor respondió HTTP ${e.status}. No se pudo confirmar; actualizá Salidas antes de volver a intentar.` : 'No se pudo confirmar el guardado. No des por registrada la salida; actualizá Salidas y revisá el estado antes de reintentar.' };
    }
  };
  // Reabre la misma reserva para continuar el check-in de quien llegó más tarde.
  const darCodigo = async (id) => {
    setTrabajando(id);
    try {
      const r = await recepcionReservaAbrir(clave, id);
      setError(r.ok ? '' : textoCodigo(r.error));
      setVersion((v) => v + 1);
      if (r.ok) {
        const actualizada = await refrescar();
        if (String(actualizada?.reserva?.estadia?.id) === String(id)) setCodigoEntregadoId(String(id));
      }
    } catch {
      setError('No se pudo conectar. Revisá tu conexión.');
    } finally {
      setTrabajando(null);
    }
  };
  // Solo el dueño: unifica dos reservas que son la misma cargada dos veces (la ventana «Unificar» le muestra las dos y le dice qué va a pasar). Nada se borra.
  const unificarPar = async (par, conservar) => {
    const res = await adminReservasUnificar(clave, par.a.clave, par.b.clave, conservar);
    if (!res.ok) {
      if (['no_existe', 'anotada_ya_empezo', 'anotada_cancelada', 'reserva_anulada', 'estadia_ya_unida'].includes(res.error)) { setUnificando(null); setError(textoCodigo(res.error)); setVersion((v) => v + 1); await refrescar(); }
      return { ok: false, mensaje: textoCodigo(res.error) };
    }
    setUnificando(null);
    setHaciendoCheckin(null);
    setError('');
    setAviso(`Listo: las dos reservas quedaron unificadas en la ${res.numero != null ? `N.º ${res.numero}` : 'reserva elegida'}. La otra está en «Historial → Eliminadas», por si hay que restaurarla.`);
    setVersion((v) => v + 1);
    await refrescar();
    return { ok: true };
  };
  // El dueño dice «no son la misma»: esa sugerencia no se vuelve a mostrar.
  const descartarPar = async (par) => {
    if (!window.confirm(`¿Marcar que la ${par.a.numero != null ? `N.º ${par.a.numero}` : 'primera'} y la ${par.b.numero != null ? `N.º ${par.b.numero}` : 'segunda'} NO son la misma reserva? Dejan de sugerirse como repetidas.`)) return;
    setTrabajando(par.id);
    try {
      const res = await adminRepetidaDescartar(clave, par.a.clave, par.b.clave);
      setError(res.ok ? '' : textoCodigo(res.error));
      if (res.ok) { setUnificando(null); setAviso('Listo: no se vuelven a sugerir esas dos como repetidas.'); }
      setVersion((v) => v + 1);
      await refrescar();
    } catch {
      setError('No se pudo conectar. Revisá tu conexión.');
    } finally {
      setTrabajando(null);
    }
  };
  // Cierra a mano una reserva a la que vino menos gente de la esperada («al final no viene el otro»): deja de esperar a los que faltan y el código deja de servir.
  const cerrarEstadia = async (est) => {
    if (!window.confirm(`¿Cerrar el registro de huéspedes de la habitación ${est.habitacion}? Ya no se espera a los que faltan y el código deja de servir. Esto NO es la salida: la reserva sigue en estadía hasta que marques «Ya salió» en Salidas. Después solo el dueño lo puede reabrir.`)) return;
    setTrabajando(est.id);
    try {
      const r = await recepcionEstadiaCerrar(clave, est.id);
      setError(r.ok ? '' : textoCodigo(r.error));
      setVersion((v) => v + 1);
      await refrescar();
    } catch {
      setError('No se pudo conectar. Revisá tu conexión.');
    } finally {
      setTrabajando(null);
    }
  };
  // Solo el dueño: una reserva cerrada a mano vuelve a esperar a los que faltan.
  const reabrirEstadia = async (est) => {
    if (!window.confirm(`¿Reabrir el registro de huéspedes de la habitación ${est.habitacion}? Vuelve a esperar a los que faltan.`)) return;
    setTrabajando(est.id);
    try {
      const r = await adminEstadiaReabrir(clave, est.id);
      setError(r.ok ? '' : textoCodigo(r.error));
      setVersion((v) => v + 1);
      await refrescar();
    } catch {
      setError('No se pudo conectar. Revisá tu conexión.');
    } finally {
      setTrabajando(null);
    }
  };
  // Solo el dueño: elimina una reserva (por ejemplo la que quedó repetida). No se borra nada: va a «Eliminadas» y se puede restaurar. Con huéspedes ingresados, ellos se sacan con la reserva.
  const eliminarReserva = async (x) => {
    const num = x.numero != null ? ` N.º ${x.numero}` : '';
    const de = x.titular ? ` de ${x.titular}` : '';
    const con = Number(x.con_checkin) || 0;
    const texto = x.tipo === 'anotada'
      ? `¿Eliminar la reserva${num}${de} (Hab. ${x.habitacion})? Todavía no llegó. No se borra: queda en «Eliminadas» y la podés restaurar.`
      : `¿Eliminar la reserva${num}${de} (Hab. ${x.habitacion})?${con > 0 ? ` Tiene ${con} ${con === 1 ? 'huésped ingresado' : 'huéspedes ingresados'}: también se sacan de la lista de Huéspedes y de las estadísticas.` : ''} No se borra: queda en «Eliminadas» y la podés restaurar.`;
    if (!window.confirm(texto)) return;
    setTrabajando(x.tipo === 'anotada' ? `a${x.id}` : x.id);
    try {
      const r = x.tipo === 'anotada' ? await adminAnotadaCancelar(clave, x.id, true) : await adminReservaAnular(clave, x.id, true);
      setError(r.ok ? '' : textoCodigo(r.error));
      if (r.ok) setAviso(`Listo: se eliminó la reserva${num}. La podés restaurar desde la pestaña «Eliminadas».`);
      setVersion((v) => v + 1);
      await refrescar();
    } catch {
      setError('No se pudo conectar. Revisá tu conexión.');
    } finally {
      setTrabajando(null);
    }
  };
  const restaurarReserva = async (x) => {
    const num = x.numero != null ? ` N.º ${x.numero}` : '';
    if (!window.confirm(`¿Restaurar la reserva${num}${x.titular ? ` de ${x.titular}` : ''} (Hab. ${x.habitacion})? Vuelve a las listas${x.huespedes > 0 ? ` con sus ${x.huespedes} ${x.huespedes === 1 ? 'huésped' : 'huéspedes'}` : ''}.`)) return;
    setTrabajando(x.tipo === 'anotada' ? `a${x.id}` : x.id);
    try {
      const r = x.tipo === 'anotada' ? await adminAnotadaCancelar(clave, x.id, false) : await adminReservaAnular(clave, x.id, false);
      setError(r.ok ? '' : textoCodigo(r.error));
      if (r.ok) setAviso(`Listo: la reserva${num} volvió a las listas.`);
      setVersion((v) => v + 1);
      await refrescar();
    } catch {
      setError('No se pudo conectar. Revisá tu conexión.');
    } finally {
      setTrabajando(null);
    }
  };
  // Solo el dueño: carga a mano el check-in de una reserva (anotada que todavía no tiene check-in, o armada a la que le faltan huéspedes) con los datos que haya: ninguno es obligatorio.
  // Los huéspedes quedan marcados «a mano», cuentan como el check-in de la reserva y entran en las estadísticas. Si algún dato está mal no se guarda ninguno.
  const guardarManual = async (huespedes, cobro) => {
    const x = cargandoMano;
    let res;
    try {
      res = x.tipo === 'anotada' ? await adminCheckinManualAnotada(clave, x.id, huespedes, cobro) : await adminCheckinManual(clave, x.id, huespedes);
    } catch (e) {
      if (e?.codigo === 'inventario_limpieza_pendiente') {
        await pedirLimpiezaAntesDeCheckin(x.habitacion, () => guardarManual(huespedes, cobro));
        return { ok: false, requiereLimpieza: true };
      }
      return { ok: false, mensaje: textoCodigo(e?.codigo ?? 'no_disponible') };
    }
    if (!res.ok) {
      if (res.error === 'inventario_limpieza_pendiente') {
        await pedirLimpiezaAntesDeCheckin(x.habitacion, () => guardarManual(huespedes, cobro));
        return { ok: false, requiereLimpieza: true };
      }
      if (['no_existe', 'anotada_ya_empezo', 'anotada_cancelada', 'reserva_anulada'].includes(res.error)) { setCargandoMano(null); setError(textoCodigo(res.error)); setVersion((v) => v + 1); await refrescar(); }
      return { ok: false, mensaje: textoCodigo(res.error), indice: res.indice, campos: res.campos };
    }
    setCargandoMano(null);
    setError('');
    setAviso(`Listo: se cargó el check-in a mano${res.numero != null ? ` de la reserva N.º ${res.numero}` : ''} (${huespedes.length} ${huespedes.length === 1 ? 'huésped' : 'huéspedes'}). Queda marcado «a mano» con tu nombre. Para completar datos después, andá a «Huéspedes» del panel.`);
    setVersion((v) => v + 1);
    await refrescar();
    return { ok: true };
  };
  // Salidas: extiende una estadía (suma noches; lo cobrado es un cobro propio de la extensión, el pago original no se toca; el precio por noche puede ser otro). La puede hacer recepción o el dueño.
  const extenderEstadia = async (extension) => {
    let res;
    try {
      res = await recepcionEstadiaExtender(clave, extendiendo.id, extension.noches, extension.monto, extension.medioPago, extension.nota, {
        cobertura: extension.cobertura, cobrar: extension.cobrar, moneda: extension.moneda
      });
    } catch (e) {
      if (e?.codigo !== 'inventario_reserva_conflicto') {
        return { ok: false, mensaje: e?.codigo ? textoCodigo(e.codigo) : 'No se pudo confirmar la extensión. No se guardaron cambios; revisá Salidas antes de volver a intentar.' };
      }
      if (rol !== 'admin') return { ok: false, mensaje: textoCodigo('extension_requiere_dueno') };
      try {
        const contexto = await adminInventarioExtensionContexto(clave, extendiendo.id, extension.noches);
        if (!contexto.ok) return { ok: false, mensaje: textoCodigo(contexto.error) };
        const solicitud = globalThis.crypto?.randomUUID?.();
        if (!solicitud) return { ok: false, mensaje: 'Este navegador no permite crear una solicitud segura. No se guardó ningún cambio.' };
        setResolucionExtension({
          ...contexto, extension, solicitud,
          destino: contexto.destinos?.[0]?.habitacion ?? '', motivo: ''
        });
        return { ok: true, enResolucion: true };
      } catch {
        return { ok: false, mensaje: 'No se pudo consultar el cruce. No se guardó ningún cambio; actualizá Salidas y probá más tarde.' };
      }
    }
    if (!res.ok) {
      if (['no_existe', 'reserva_anulada', 'ya_salio', 'reserva_vencida', 'sin_huespedes', 'salida_desconocida'].includes(res.error)) { setExtendiendo(null); setError(textoCodigo(res.error)); setVersion((v) => v + 1); }
      if (res.error === 'inventario_reserva_conflicto') return { ok: false, mensaje: textoCodigo(rol === 'admin' ? res.error : 'extension_requiere_dueno') };
      return { ok: false, mensaje: textoCodigo(res.error), campos: res.campos };
    }
    const fecha = String(res.salida).slice(0, 10).split('-').reverse().slice(0, 2).join('/');
    const total = res.noches_total != null ? `: ahora son ${res.noches_total} noches y sale el ${fecha}` : `: ahora sale el ${fecha}`;
    const dinero = res.cobertura === 'factura_aparte' ? ' Queda como factura aparte, sin cobro.'
      : res.cobertura === 'cubierta' ? ' Queda a $0, ya cubierta.'
      : Number(res.saldo) > 0 ? ` Falta cobrar ${plata(res.saldo, res.moneda)} de la extensión.` : ` Se registró el cobro de ${plata(res.cobrado, res.moneda)}.`;
    let notaReubicacion = '';
    try {
      const pendientes = await recepcionExtensionReubicacionesPendientes(clave, extendiendo.id);
      if (pendientes?.ok && Number(pendientes.cantidad) > 0) {
        notaReubicacion = ` ${pendientes.cantidad === 1 ? 'Una reserva entrante quedó' : `${pendientes.cantidad} reservas entrantes quedaron`} pendiente${pendientes.cantidad === 1 ? '' : 's'} de reubicar. No se movieron ni cancelaron; el check-in queda bloqueado hasta que el dueño confirme otra habitación en Inventario.`;
      }
    } catch { /* La extensión ya quedó guardada; el mensaje secundario no puede revertirla. */ }
    setExtendiendo(null);
    setError('');
    setAviso(`Listo: la Hab. ${extendiendo.habitacion} se extendió ${extension.noches === 1 ? '1 noche' : `${extension.noches} noches`}${total}.${dinero}${notaReubicacion}`);
    setVersion((v) => v + 1);
    return { ok: true };
  };
  const guardarMediaJornada = async ({ hora, monto, moneda, nota }) => {
    try {
      const r = await recepcionMediaJornada(clave, extendiendo.id, hora, monto, moneda, nota);
      if (!r?.ok) return { ok: false, mensaje: textoCodigo(r?.error) };
      let notaReubicacion = '';
      try {
        const pendientes = await recepcionExtensionReubicacionesPendientes(clave, extendiendo.id);
        if (pendientes?.ok && Number(pendientes.cantidad) > 0) {
          notaReubicacion = ` ${pendientes.cantidad === 1 ? 'Una reserva entrante quedó' : `${pendientes.cantidad} reservas entrantes quedaron`} pendiente${pendientes.cantidad === 1 ? '' : 's'} de reubicar. No se movieron ni cancelaron; el check-in queda bloqueado hasta que el dueño confirme otra habitación en Inventario.`;
        }
      } catch { /* La operación confirmada no se revierte por el conteo informativo. */ }
      setExtendiendo(null); setVersion((v) => v + 1);
      setAviso(`Media jornada anotada para la Hab. ${extendiendo.habitacion}, salida ${r.salida_hora}. No se registró un cobro; si corresponde, cargalo desde Salidas.${notaReubicacion}`);
      await refrescar(); return { ok: true };
    } catch (e) { return { ok: false, mensaje: e?.codigo ? textoCodigo(e.codigo) : 'No se pudo confirmar. Actualizá Salidas antes de volver a intentar.' }; }
  };
  const guardarMediaJornadaNoche = async ({ jornada, precioNoche, moneda, nota }) => {
    try {
      const r = await recepcionMediaJornadaNoche(clave, jornada.id, precioNoche, moneda, nota);
      if (!r?.ok) return { ok: false, mensaje: textoCodigo(r?.error) };
      setExtendiendo(null); setVersion((v) => v + 1);
      const pendiente = Number(r.diferencia_pendiente) > 0 ? ` Queda pendiente ${plata(r.diferencia_pendiente, r.moneda)}; registrá el cobro desde Salidas.` : ' No queda diferencia por cobrar.';
      setAviso(`La Hab. ${extendiendo.habitacion} pasa a noche completa y sale mañana a las 10:00.${pendiente}`);
      await refrescar(); return { ok: true };
    } catch (e) { return { ok: false, mensaje: e?.codigo ? textoCodigo(e.codigo) : 'No se pudo confirmar. Actualizá Salidas antes de volver a intentar.' }; }
  };
  const confirmarResolucionExtension = async () => {
    const x = resolucionExtension;
    if (!x || !extendiendo || !x.destino || x.motivo.trim().length < 8) return { ok: false, mensaje: 'Elegí una habitación y escribí un motivo de al menos 8 caracteres.' };
    try {
      const res = await adminEstadiaExtenderReubicar(clave, x.solicitud, extendiendo.id, x.anotada_id, x.destino, x.extension, x.motivo.trim());
      if (!res.ok) return { ok: false, mensaje: textoCodigo(res.error) };
      const detalle = res.extension ?? {};
      const fecha = String(detalle.salida ?? res.salida_nueva ?? '').slice(0, 10).split('-').reverse().slice(0, 2).join('/');
      const dinero = detalle.cobertura === 'factura_aparte' ? ' Queda como factura aparte, sin cobro.'
        : detalle.cobertura === 'cubierta' ? ' Queda a $0, ya cubierta.'
          : Number(detalle.saldo) > 0 ? ` Falta cobrar ${plata(detalle.saldo, detalle.moneda)} de la extensión.` : ` Se registró el cobro de ${plata(detalle.cobrado, detalle.moneda)}.`;
      setResolucionExtension(null);
      setExtendiendo(null);
      setError('');
      setAviso(`Listo: la reserva entrante N.º ${x.conflictos?.[0]?.numero ?? x.anotada_id} pasó a la Hab. ${x.destino}; la Hab. ${extendiendo.habitacion} se extendió. Nueva salida ${fecha}.${dinero}`);
      setVersion((v) => v + 1);
      await refrescar();
      return { ok: true };
    } catch (e) {
      return { ok: false, mensaje: e?.codigo ? textoCodigo(e.codigo) : 'No se pudo confirmar el resultado. No cambies la solicitud: actualizá Salidas y verificá el estado antes de reintentar.' };
    }
  };
  // El servidor decide si es alta o corrección y aplica la ventana de 10 minutos con su reloj.
  const marcarSalida = async (s, salio) => {
    setTrabajando(s.id);
    try {
      let r = await recepcionSalidaMarcar(clave, s.id, salio, null);
      if (r.error === 'motivo_obligatorio' && rol === 'admin') {
        const motivo = window.prompt('Pasaron 10 minutos o la hora original no se puede verificar. Para guardar esta corrección, escribí el motivo. El registro anterior quedará en Cronología.');
        if (motivo === null) return;
        if (motivo.trim()) r = await recepcionSalidaMarcar(clave, s.id, salio, motivo.trim());
      }
      const mensajes = {
        correccion_solo_dueno: 'Pasaron 10 minutos desde el registro. Solo el dueño puede corregir esta salida.',
        correccion_legacy_solo_dueno: 'No hay una hora original confiable. Solo el dueño puede corregir este registro legado.',
        motivo_obligatorio: 'Para una corrección posterior a 10 minutos, escribí el motivo. El registro original se conserva en Cronología.'
      };
      setError(r.ok ? '' : (mensajes[r.error] ?? textoCodigo(r.error)));
      if (r.ok) setAviso(salio ? `Listo: la Hab. ${s.habitacion} figura como salida.` : `Listo: la Hab. ${s.habitacion} vuelve a figurar como alojada.`);
      setVersion((v) => v + 1);
    } catch {
      setError('No se pudo conectar. Revisá tu conexión.');
    } finally {
      setTrabajando(null);
    }
  };
  // Solo el dueño: deshace una extensión (resta sus noches y su monto) o la vuelve a poner. No se borra: queda marcada.
  const deshacerExtension = async (x, s, anular) => {
    const cobros = (x.cobros ?? []).filter((c) => !c.anulado_en);
    const sobreCobros = cobros.length ? ` Sus ${cobros.length === 1 ? 'cobro' : `${cobros.length} cobros`} (${plata(cobros.reduce((t, c) => t + Number(c.monto), 0), s.moneda)}) quedan registrados: anulalos aparte si hace falta.` : '';
    if (!window.confirm(anular
      ? `¿Deshacer la extensión de ${x.noches === 1 ? '1 noche' : `${x.noches} noches`}${x.cobertura === 'cobro' ? ` (${plata(x.monto, s.moneda)})` : x.cobertura === 'cubierta' ? ' (a $0, ya cubierta)' : ' (factura aparte)'} de la Hab. ${s.habitacion}? La salida vuelve a ${s.noches_total != null ? `${s.noches_total - x.noches} noches en total` : 'la anterior'}. No se borra: queda marcada como deshecha.${sobreCobros}`
      : `¿Volver a poner la extensión de ${x.noches === 1 ? '1 noche' : `${x.noches} noches`} de la Hab. ${s.habitacion}?`)) return;
    setTrabajando(s.id);
    try {
      const r = await adminExtensionAnular(clave, x.id, anular);
      setError(r.ok ? '' : textoCodigo(r.error));
      if (r.ok) setAviso(anular ? 'Listo: la extensión quedó deshecha (se puede volver a poner).' : 'Listo: la extensión volvió a valer.');
      setVersion((v) => v + 1);
    } catch {
      setError('No se pudo conectar. Revisá tu conexión.');
    } finally {
      setTrabajando(null);
    }
  };
  // Cobro de una extensión (propio: monto, medio, fecha/hora real y quién cobró). Recepción solo «ahora»; el dueño puede fechar uno de antes.
  const cobrarExtension = async ({ monto, medioPago, cobradoEn, nota }) => {
    const res = await recepcionExtensionCobrar(clave, cobrando.extension.id, monto, medioPago, cobradoEn, nota);
    if (!res.ok) {
      if (['no_existe', 'reserva_anulada', 'reserva_vencida', 'extension_sin_cobro'].includes(res.error)) { setCobrando(null); setError(textoCodigo(res.error)); setVersion((v) => v + 1); }
      return { ok: false, mensaje: textoCodigo(res.error), campos: res.campos };
    }
    const moneda = cobrando.salida.moneda;
    setCobrando(null);
    setError('');
    setAviso(`Listo: se registró el cobro de ${plata(monto, moneda)}${Number(res.saldo) > 0 ? `. Falta cobrar ${plata(res.saldo, moneda)} de esa extensión.` : '. La extensión quedó cobrada.'}`);
    setVersion((v) => v + 1);
    return { ok: true };
  };
  // Solo el dueño: anula un cobro (no se borra: queda marcado) o lo vuelve a poner.
  const anularCobro = async (cobro, s, anular) => {
    if (!window.confirm(anular ? `¿Anular el cobro de ${plata(cobro.monto, cobro.moneda)} (${cobro.medio_pago}) de la Hab. ${s.habitacion}? Deja de contar en la caja y en las estadísticas. No se borra: queda marcado y se puede volver a poner.` : `¿Volver a poner el cobro de ${plata(cobro.monto, cobro.moneda)}?`)) return;
    setTrabajando(s.id);
    try {
      const r = await adminCobroAnular(clave, cobro.id, anular);
      setError(r.ok ? '' : textoCodigo(r.error));
      if (r.ok) setAviso(anular ? 'Listo: el cobro quedó anulado (se puede volver a poner).' : 'Listo: el cobro volvió a contar.');
      setVersion((v) => v + 1);
    } catch {
      setError('No se pudo conectar. Revisá tu conexión.');
    } finally {
      setTrabajando(null);
    }
  };
  // Solo el dueño: completa la salida de una reserva vieja que no tiene noches (las noches o la fecha que conozca). Queda en el registro con su nombre.
  const completarSalida = async (dato) => {
    const res = await adminEstadiaCompletar(clave, completando.id, dato);
    if (!res.ok) {
      if (['no_existe', 'reserva_anulada', 'ya_tiene_salida'].includes(res.error)) { setCompletando(null); setError(textoCodigo(res.error)); setVersion((v) => v + 1); }
      return { ok: false, mensaje: textoCodigo(res.error), campos: res.campos };
    }
    setCompletando(null);
    setError('');
    setAviso('Listo: se completó el dato. Queda en el registro de movimientos con tu nombre. Ahora la reserva tiene salida y se puede extender.');
    setVersion((v) => v + 1);
    return { ok: true };
  };
  const guardarManualEditar = async (datos) => {
    const res = await adminCheckinManualEditar(clave, editandoMano.id, datos);
    if (!res.ok) return { ok: false, mensaje: textoCodigo(res.error), campos: res.campos };
    setEditandoMano(null);
    await refrescar();
    return { ok: true };
  };
  const normalizarHabitacion = (x) => String(x ?? '').replace(/\s+/g, ' ').trim().toLocaleUpperCase('es-AR');
  const cambioHabitacion = (r) => normalizarHabitacion(r.habitacion) !== normalizarHabitacion(editandoReserva?.habitacion);
  const cambioOtrosCampos = (r) => [
    [r.monto, editandoReserva?.monto, true],
    [r.moneda, editandoReserva?.moneda],
    [r.medioPago, editandoReserva?.medio_pago_id],
    [r.fecha, editandoReserva?.fecha_cobro],
    [r.pagoHotel, editandoReserva?.pago_hotel, true],
    [r.fechaSena, editandoReserva?.fecha_sena],
    [r.noches, editandoReserva?.noches, true],
    [r.canal, editandoReserva?.canal_id, true],
    [r.categoria, editandoReserva?.categoria_id, true],
    [r.huespedes, editandoReserva?.esperados, true]
  ].some(([nuevo, anterior, numerico]) => numerico
    ? (nuevo == null ? null : Number(nuevo)) !== (anterior == null ? null : Number(anterior))
    : String(nuevo ?? '') !== String(anterior ?? ''));
  const abrirEditorReserva = (reserva) => {
    if (rol !== 'admin') return;
    const id = Number(reserva?.id);
    const detalladas = [
      ...(estado?.huespedes ?? []).map((h) => h.estadia),
      ...(estado?.reservas_abiertas ?? []).map((x) => x.estadia)
    ].filter(Boolean);
    const completa = reserva?.salio_en ? reserva : (detalladas.find((e) => Number(e.id) === id) ?? reserva);
    const camposNecesarios = ['habitacion', 'monto', 'moneda', 'medio_pago_id', 'fecha_cobro', 'pago_hotel', 'fecha_sena', 'noches', 'canal_id', 'categoria_id', 'esperados'];
    const tieneDatosCompletos = camposNecesarios.every((k) => Object.prototype.hasOwnProperty.call(completa ?? {}, k));
    if (!tieneDatosCompletos) {
      setAviso('No se cargaron todos los datos de esta reserva. Actualizá la pantalla antes de corregirla.');
      return;
    }
    setAviso('');
    setEditandoReserva(completa);
  };

  const guardarReserva = async (r) => {
    if (rol !== 'admin') return { ok: false, mensaje: 'Solo un dueño puede corregir reservas.' };
    if (cambioHabitacion(r)) {
      if (cambioOtrosCampos(r)) {
        return { ok: false, mensaje: 'Cambiaste la habitación y otros datos. Para evitar un guardado parcial, primero elegí «Guardar solo habitación». Los demás cambios siguen en el formulario.' };
      }
      let res;
      if (editandoReserva.salio_en) {
        const motivo = window.prompt('Motivo de la corrección histórica de habitación (mínimo 5 caracteres). La salida y la limpieza conservan su registro.');
        if (motivo == null) return { ok: false, mensaje: 'Corrección cancelada.' };
        res = await adminReservaHabitacionHistoricaCorregir(clave, editandoReserva.id, r.habitacion, motivo.trim());
      } else if (inventarioActivo && rol === 'admin') {
        const motivo = window.prompt('Para mover esta estadía activa, escribí el motivo (mínimo 5 caracteres). No se cambia el check-out, los pagos ni la identidad de la reserva.');
        if (motivo == null) return { ok: false, mensaje: 'Movimiento cancelado.' };
        res = await adminEstadiaHabitacionMover(clave, editandoReserva.id, r.habitacion, motivo.trim());
      } else res = await recepcionEstadiaHabitacionCorregir(clave, editandoReserva.id, r.habitacion);
      if (!res.ok) return { ok: false, mensaje: textoCodigo(res.error) };
      setEditandoReserva(null);
      setVersion((v) => v + 1);
      await refrescar();
      return { ok: true };
    }
    const res = await recepcionEstadiaEditar(clave, editandoReserva.id,
      editandoReserva.salio_en ? { ...r, habitacion: editandoReserva.habitacion_operativa ?? editandoReserva.habitacion } : r);
    if (!res.ok) return { ok: false, mensaje: textoCodigo(res.error), campos: res.campos };
    setEditandoReserva(null);
    setVersion((v) => v + 1);
    await refrescar();
    return { ok: true };
  };
  const guardarSoloHabitacion = async ({ habitacion }) => {
    let res;
    if (editandoReserva.salio_en) {
      const motivo = window.prompt('Motivo de la corrección histórica de habitación (mínimo 5 caracteres). La salida y la limpieza conservan su registro.');
      if (motivo == null) return { ok: false, mensaje: 'Corrección cancelada.' };
      res = await adminReservaHabitacionHistoricaCorregir(clave, editandoReserva.id, habitacion, motivo.trim());
    } else if (inventarioActivo && rol === 'admin') {
      const motivo = window.prompt('Para mover esta estadía activa, escribí el motivo (mínimo 5 caracteres). No se cambia el check-out, los pagos ni la identidad de la reserva.');
      if (motivo == null) return { ok: false, mensaje: 'Movimiento cancelado.' };
      res = await adminEstadiaHabitacionMover(clave, editandoReserva.id, habitacion, motivo.trim());
    } else res = await recepcionEstadiaHabitacionCorregir(clave, editandoReserva.id, habitacion);
    if (!res.ok) return { ok: false, mensaje: textoCodigo(res.error) };
    setEditandoReserva((anterior) => anterior ? { ...anterior, habitacion: res.habitacion ?? habitacion } : anterior);
    setVersion((v) => v + 1);
    await refrescar();
    return { ok: true, mensaje: 'Habitación guardada. Los demás cambios siguen sin guardar.' };
  };

  const segundosEdicion = (f) => (estado?.config?.edicion_activa ? Math.max(0, f.editable_seg - (ahora - estado.recibido) / 1000) : 0);
  // Un check-in cargado a mano por el dueño lo corrige solo el dueño (sin límite de tiempo); para recepción queda cerrado.
  const restanteDe = (f) => (f.origen === 'manual' ? (rol === 'admin' ? null : 0) : segundosEdicion(f));

  const guardar = async (datos, habitacion, medioPago) => {
    const r = await recepcionEditar(clave, editando.id, datos, habitacion, medioPago);
    if (r.ok) return { ok: true };
    return { ok: false, mensaje: textoCodigo(r.error), campos: r.campos };
  };

  const activo = estado?.activo;
  const huespedes = estado?.huespedes ?? [];
  const venta = ventaDeHoy(cotizaciones);
  const pideDolar = !!anotando || vista === 'reservas' || !!haciendoCheckin;
  useEffect(() => {
    if (!pideDolar) return undefined;
    let vivo = true;
    cargarCotizaciones().then((c) => { if (vivo) setCotizaciones(c); }).catch(() => { /* sin dólar oficial: se avisa en cada llegada */ });
    return () => { vivo = false; };
  }, [pideDolar]);
  const segundosReserva = (e) => (e.editable_seg == null ? Infinity : Math.max(0, e.editable_seg - (ahora - estado.recibido) / 1000));
  const pct = Math.max(0, Math.min(100, (restanteCodigo / duracion) * 100));

  return (
    <div className="page personal">
      <BarraPersonal titulo={vista === 'reservas' ? 'Reservas' : vista === 'salidas' ? 'Salidas' : 'Huéspedes'} actual={vista === 'reservas' ? 'reservas' : vista === 'salidas' ? 'salidas' : rol === 'admin' ? 'huespedes' : 'huespedesRec'} salir={salir} ancha={vista === 'huespedes'} />
      <main className={`card${vista === 'huespedes' ? ' ancha' : ''}`}>
        <header>
          <p className="eyebrow">Recepción</p>
          <h1>{vista === 'reservas' ? 'Reservas' : vista === 'salidas' ? 'Salidas' : 'Huéspedes cargados'}</h1>
        </header>

        {!estado && !error && <p className="intro" role="status">Cargando…</p>}
        {error && <p className="ed-error" role="alert">{error}</p>}
        {aviso && vista !== 'huespedes' && <p className={aviso.includes('Atención') ? 'in-aviso' : 'ed-ok'} role="status">{aviso}</p>}
        {vista === 'reservas' && <AvisosBanner />}

        {estado && vista === 'reservas' && (
          <>
            {activo && estado.reserva && (
              <section className="codigo-panel" aria-label="Código para el huésped">
              <p className="reserva-cab"><b>Hab. {estado.reserva.estadia.habitacion}</b>{estado.reserva.estadia.numero != null && <> · <b>N.º {estado.reserva.estadia.numero}</b></>} · {detalleTexto(estado.reserva.estadia)}<br />{cobroLinea(estado.reserva.estadia)}</p>
              {estado.reserva.estadia.nota && <p className="reserva-nota"><b>Nota:</b> {estado.reserva.estadia.nota}</p>}
              <p className="reserva-prog">
                <b>{huespedesTexto(estado.reserva.estadia, estado.reserva.huespedes.length)}</b> {estado.reserva.huespedes.length < estado.reserva.estadia.esperados ? `· faltan ${estado.reserva.estadia.esperados - estado.reserva.huespedes.length}` : ''}
              </p>
              <p className="etq">Dáselo al próximo huésped de esta habitación</p>
              {restanteCodigo > 0
                ? <p className="codigo-grande" aria-label={`Código ${estado.codigo.valor.split('').join(' ')}`}>{agruparCodigo(estado.codigo.valor)}</p>
                : <p className="codigo-grande generando" role="status">Generando…</p>}
              <div className="barra" role="progressbar" aria-valuemin={0} aria-valuemax={duracion} aria-valuenow={Math.ceil(restanteCodigo)} aria-label="Tiempo que le queda al código">
                <span style={{ width: `${pct}%` }} />
              </div>
              <p className="codigo-meta">
                Cambia en {Math.ceil(restanteCodigo)} s · Usado {estado.codigo.usos} de {estado.codigo.usos_max}
              </p>
              <p className="codigo-meta">El código se apaga en {minSeg(restanteReserva)}. La reserva sigue abierta hasta que entren todos: si falta alguien, la encontrás en «Falta cerrar».</p>
              {estado.reserva.huespedes.length > 0 && (
                <>
                  <p className="etq">Ya hicieron el check-in ({estado.reserva.huespedes.length})</p>
                  <ul className="reserva-lista">{estado.reserva.huespedes.map((h) => <li key={h.id}>{h.nombre} {h.apellido}</li>)}</ul>
                </>
              )}
              <div className="btns reserva-btns">
                <button type="button" className="btn mini claro" onClick={codigoNuevo} disabled={nuevo}><Icon name="refrescar" size={18} sw={1.8} /> {nuevo ? 'Generando…' : 'Código nuevo ahora'}</button>
                <button type="button" className="btn mini claro" onClick={() => cerrarReserva(true)}>Dar {estado.config.reserva_min} min más</button>
                {segundosReserva(estado.reserva.estadia) > 0 && <button type="button" className="btn mini claro" onClick={() => setEditandoReserva(estado.reserva.estadia)}>Corregir reserva</button>}
                <button type="button" className="btn mini claro" onClick={() => cerrarReserva(false)}>Ocultar el código</button>
                {estado.reserva.huespedes.length > 0 && estado.reserva.huespedes.length < estado.reserva.estadia.esperados && <button type="button" className="btn mini claro" onClick={() => cerrarEstadia(estado.reserva.estadia)} disabled={trabajando === estado.reserva.estadia.id}>Cerrar reserva</button>}
                {rol === 'admin' && <button type="button" className="btn mini claro" onClick={() => eliminarReserva({ tipo: 'estadia', ...estado.reserva.estadia, con_checkin: estado.reserva.huespedes.length })} disabled={trabajando === estado.reserva.estadia.id}>Eliminar reserva</button>}
                <button type="button" className="btn mini" onClick={() => setRapida(true)}>Otra reserva rápida</button>
              </div>
              {segundosReserva(estado.reserva.estadia) <= 0 && <p className="codigo-quien">Para corregir esta reserva, avisale al dueño.</p>}
              {estado.quien && <p className="codigo-quien">Es tu código: los check-ins que se hagan con él quedan a nombre de <b>{estado.quien}</b>.</p>}
              </section>
            )}
            <Reservas clave={clave} version={version} salir={salir} dueno={rol === 'admin'} edicionActiva={Boolean(estado?.config?.edicion_activa)} edicionMin={estado?.config?.edicion_min ?? 10} apagado={!activo} trabajando={trabajando}
              onAbrir={(a) => { setAviso(''); setHaciendoCheckin(a); }} onAnotar={() => { setAviso(''); duplicadaAvisada.current = ''; setAnotando('nueva'); }} onRapida={() => { setAviso(''); duplicadaAvisada.current = ''; setRapida(true); }}
              onEditarAnotada={(a) => { setAviso(''); setAnotando(a); }}
              onDarCodigo={darCodigo} onCerrar={cerrarEstadia} onReabrir={reabrirEstadia} onEliminar={eliminarReserva} onRestaurar={restaurarReserva} onUnificar={setUnificando} onDescartar={descartarPar}
              onCheckinMano={(x) => { setAviso(''); setCargandoMano(x); }} onCronologia={setCronologia} onEditarReserva={abrirEditorReserva} />
          </>
        )}

        {vista === 'salidas' && (
          <Salidas clave={clave} version={version} salir={salir} dueno={rol === 'admin'} inventarioActivo={inventarioActivo} trabajando={trabajando}
            onExtender={(s) => { setAviso(''); setExtendiendo(s); }} onMarcar={marcarSalida} onDeshacer={deshacerExtension} onCobrar={(s, extension) => { setAviso(''); setCobrando({ salida: s, extension }); }}
            onAnularCobro={anularCobro} onCompletar={(s) => { setAviso(''); setCompletando(s); }} onCronologia={setCronologia}
            onRecambio={inventarioActivo ? prepararRecambio : null} />
        )}

        {estado && vista === 'huespedes' && (
          <>
            <div className="head-row">
              <span className="muted">Últimos {estado.config.dias} {estado.config.dias === 1 ? 'día' : 'días'}</span>
            </div>
            <p className="aclara">
              {estado.config.edicion_activa
                ? `Podés corregir los datos y la reserva durante ${estado.config.edicion_min} minutos desde que el huésped envía el formulario.`
                : 'Por ahora recepción no puede editar los datos. Si hay que corregir algo, avisale al administrador.'}
            </p>
            <Planilla filas={huespedes} restante={estado.config.edicion_activa ? restanteDe : (f) => (f.origen === 'manual' && rol === 'admin' ? null : 0)} onEditar={(f) => (f.origen === 'manual' ? setEditandoMano(f) : setEditando({ ...f, venceEn: estado.recibido + f.editable_seg * 1000 }))} onEditarReserva={rol === 'admin' ? abrirEditorReserva : null} reservaEditable={() => rol === 'admin'} onFotos={setFotos} vacio="Todavía no hay huéspedes cargados en estos días." />
          </>
        )}
      </main>

      {codigoEntregadoId && String(estado?.reserva?.estadia?.id) === codigoEntregadoId && (
        <Modal titulo="Continuar check-in de esta reserva" onCerrar={() => setCodigoEntregadoId(null)}>
          <section className="codigo-panel codigo-entrega" aria-label="Código para continuar el check-in">
            <p className="aclara">¿Llegó otra persona más tarde? Continuá esta reserva abierta para mantener a todos en el mismo historial. No crees una reserva nueva para sumar a alguien.</p>
            <p className="reserva-cab"><b>Hab. {estado.reserva.estadia.habitacion}</b>{estado.reserva.estadia.numero != null && <> · <b>N.º {estado.reserva.estadia.numero}</b></>}<br />{huespedesTexto(estado.reserva.estadia, estado.reserva.huespedes.length)}</p>
            <p className="etq">Código para el próximo huésped</p>
            {restanteCodigo > 0
              ? <p className="codigo-grande" aria-label={`Código ${estado.codigo.valor.split('').join(' ')}`}>{agruparCodigo(estado.codigo.valor)}</p>
              : <p className="codigo-grande generando" role="status">Generando…</p>}
            <p className="codigo-meta">Usado {estado.codigo.usos} de {estado.codigo.usos_max} · Ya ingresaron {estado.reserva.huespedes.length} de {estado.reserva.estadia.esperados}</p>
            {error && <p className="ed-error" role="alert">{error}</p>}
            <div className="btns reserva-btns">
              <button type="button" className="btn mini claro" onClick={codigoNuevo} disabled={nuevo}><Icon name="refrescar" size={18} sw={1.8} /> {nuevo ? 'Generando…' : 'Actualizar código ahora'}</button>
              <button type="button" className="btn mini" onClick={() => setCodigoEntregadoId(null)}>Volver a reservas</button>
            </div>
          </section>
        </Modal>
      )}

      {rapida && (
        <Modal titulo="Reserva rápida (sin nombre)" onCerrar={() => setRapida(false)}>
          <p className="aclara">Cargá la habitación, las noches, los huéspedes y lo que se cobró. Recién ahí aparece el código. Los huéspedes entran de a uno y la reserva queda abierta hasta que estén todos.</p>
          <ReservaForm medios={estado?.medios_pago ?? []} canales={estado?.canales ?? []} categorias={estado?.categorias ?? []} cargarHabitaciones={inventarioActivo || calendario ? cargarOpcionesHabitacion : null} onGuardar={abrirReserva} texto="Generar códigos" llegadaRapida alCancelar={() => setRapida(false)} />
        </Modal>
      )}

      {anotando && (
        <Modal titulo={anotando === 'nueva' ? 'Anotar una reserva' : anotando.repetir ? 'Repetir la reserva' : `Reserva de ${anotando.titular}`} onCerrar={() => setAnotando(null)}>
          <AnotadaForm inicial={anotando === 'nueva' ? null : anotando} repetir={!!anotando?.repetir} ingresoInicial={hoyAR()} canales={estado?.canales ?? []} categorias={estado?.categorias ?? []} cotizaciones={cotizaciones} cargarHabitaciones={inventarioActivo || calendario ? cargarOpcionesHabitacion : null} onGuardar={guardarAnotada} alCancelar={() => setAnotando(null)} />
        </Modal>
      )}

      {recambio && rol === 'admin' && (
        <Modal titulo={`Recambio de hoy · Hab. ${recambio.habitacion}`} onCerrar={() => setRecambio(null)}>
          <RecambioExpress salida={recambio} canales={estado?.canales ?? []} categorias={estado?.categorias ?? []} onGuardar={guardarRecambio} onCerrar={() => setRecambio(null)} />
        </Modal>
      )}

      {haciendoCheckin && (
        <CobroLlegada a={haciendoCheckin} venta={venta} medios={estado?.medios_pago ?? []} apagado={estado?.activo === false} dueno={rol === 'admin'}
          onIniciar={iniciarLlegada} onEditar={rol === 'admin' ? (a) => { setHaciendoCheckin(null); setAviso(''); setAnotando(a); } : null} onUnir={(a, e) => { setHaciendoCheckin(null); setUnificando(paraUnir(a, e)); return { ok: true }; }} onCerrar={() => setHaciendoCheckin(null)} />
      )}

      {cargandoMano && rol === 'admin' && (
        <CheckinManual reserva={cargandoMano} medios={estado?.medios_pago ?? []} onGuardar={guardarManual} onCerrar={() => setCargandoMano(null)} />
      )}

      {limpiezaCheckin && (
        <Modal titulo={`Confirmar limpieza · Hab. ${limpiezaCheckin.habitacion}`} onCerrar={limpiezaCheckin.confirmando ? () => {} : limpiezaCheckin.registrada ? () => setLimpiezaCheckin(null) : cancelarLimpiezaCheckin}>
          {limpiezaCheckin.cargando ? <p className="ayuda" role="status">Verificando la salida más reciente…</p> : limpiezaCheckin.registrada ? (
            <>
              <p className="ed-ok" role="status">La limpieza quedó registrada con usuario y hora. El check-in todavía no se inició.</p>
              <div className="btns modal-pie">
                <button type="button" className="btn" onClick={reintentarCheckinTrasLimpieza}>Reintentar check-in</button>
                <button type="button" className="btn claro" onClick={() => setLimpiezaCheckin(null)}>Volver sin iniciar</button>
              </div>
            </>
          ) : (
            <>
              <p className="aclara">El servidor bloqueó el check-in porque esta habitación tiene una salida registrada sin limpieza confirmada. Solo se registrará la limpieza; después vas a tener que reintentar el check-in. No se va a iniciar automáticamente.</p>
              {limpiezaCheckin.error && <p className="ed-error" role="alert">{limpiezaCheckin.error}</p>}
              <div className="btns modal-pie">
                <button type="button" className="btn" onClick={confirmarLimpiezaCheckin} disabled={!limpiezaCheckin.estadiaId || limpiezaCheckin.confirmando}>
                  {limpiezaCheckin.confirmando ? 'Registrando…' : 'Sí, ya está limpia'}
                </button>
                <button type="button" className="btn claro" onClick={cancelarLimpiezaCheckin} disabled={limpiezaCheckin.confirmando}>No, volver</button>
              </div>
            </>
          )}
        </Modal>
      )}

      {unificando && rol === 'admin' && (
        <Unificar par={unificando} onUnificar={unificarPar} onDescartar={descartarPar} onCerrar={() => setUnificando(null)} />
      )}

      {cronologia && <Cronologia clave={clave} tipo={cronologia.tipo} id={cronologia.id} onCerrar={() => setCronologia(null)} salir={salir} />}

      {cobrando && <CobrarExtension salida={cobrando.salida} extension={cobrando.extension} medios={estado?.medios_pago ?? []} dueno={rol === 'admin'} onGuardar={cobrarExtension} onCerrar={() => setCobrando(null)} />}

      {completando && rol === 'admin' && <CompletarSalida salida={completando} onGuardar={completarSalida} onCerrar={() => setCompletando(null)} />}

        {extendiendo && (
        <ExtenderEstadia salida={extendiendo} medios={estado?.medios_pago ?? []} clave={clave} dueno={rol === 'admin'} onGuardar={extenderEstadia} onGuardarMedia={guardarMediaJornada} onGuardarMediaNoche={guardarMediaJornadaNoche}
          onCerrar={() => { setResolucionExtension(null); setExtendiendo(null); }} resolucion={resolucionExtension}
          onResolverCampo={(campo, valor) => setResolucionExtension((x) => {
            if (!x) return x;
            const cambiaPayload = ['destino', 'motivo'].includes(campo) && x[campo] !== valor;
            return { ...x, [campo]: valor, ...(cambiaPayload ? { solicitud: globalThis.crypto?.randomUUID?.() ?? null } : {}) };
          })}
          onResolverConfirmar={confirmarResolucionExtension} onResolverVolver={() => setResolucionExtension(null)} />
      )}

      {editandoMano && rol === 'admin' && <CheckinManual huesped={editandoMano} onGuardar={guardarManualEditar} onCerrar={() => setEditandoMano(null)} />}

      {fotos && <FotosHuesped modo="recepcion" clave={clave} fila={fotos} onCerrar={() => setFotos(null)} alCambiar={refrescar} />}

      {editandoReserva && (
        <Modal titulo={`Corregir la reserva de la ${editandoReserva.habitacion}`} onCerrar={() => setEditandoReserva(null)}>
          <ReservaForm inicial={editandoReserva} medios={estado?.medios_pago ?? []} canales={estado?.canales ?? []} categorias={estado?.categorias ?? []} cargarHabitaciones={inventarioActivo ? cargarOpcionesHabitacion : null} onGuardar={guardarReserva} onGuardarSoloHabitacion={guardarSoloHabitacion} texto="Guardar cambios" alCancelar={() => setEditandoReserva(null)} />
        </Modal>
      )}


      {editando && (
        <EditarHuesped
          fila={editando}
          venceEn={editando.venceEn}
          medios={estado?.medios_pago ?? null}
          permitirCorreccionReserva={rol === 'admin'}
          onGuardar={guardar}
          onCerrar={(guardado) => { setEditando(null); if (guardado) refrescar(); }}
        />
      )}
    </div>
  );
}
