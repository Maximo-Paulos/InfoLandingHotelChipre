import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../components/Icon.jsx';
import { recepcionProximas, textoCodigo } from './checkinApi.js';
import { diaTexto } from './cronologia.js';
import { candidatasDe, cierreTexto, clasificarEstadiasActivas, clasificarHub, controlLlegadas, dudaTexto, indicadoresEstadia, motivosTexto, parecidaTexto, parecidas, pestanasPara, repetidas } from './hub.js';
import Historial from './Historial.jsx';
import CrearReservaMenu from './CrearReservaMenu.jsx';
import CrearReservaRail from './CrearReservaRail.jsx';
import { cuando, fechaCorta } from './Llegadas.jsx';
import { agruparPorDia, ingresoTexto, numeroTexto } from './proximas.js';
import { nochesTexto, plata } from './ReservaForm.jsx';

const CADA_MS = 15000;
const personas = (n) => `${n} ${n === 1 ? 'huésped' : 'huéspedes'}`;

// La pantalla «Reservas»: todo lo de las reservas en un solo lugar.
//   · Arriba, un cartel que dice si todavía falta llegar alguien («estar atento») o si ya llegaron todas las de hoy («quedarse tranquilo»).
//   · Para crear: anotar una reserva a nombre de alguien o abrir una reserva rápida (sin nombre); al crearla se da el código para el huésped.
//   · DUEÑO: Próximas · Falta llegar · En estadía (con el indicador «falta cerrar» cuando el registro de huéspedes está abierto) · Historial único con filtros y vistas de Repetidas y Eliminadas.
//   · RECEPCIÓN (vista mínima, operativa): Falta llegar · En estadía · Próximas. Sin historial, sin duplicados ni eliminadas (y la base tampoco se los da).
//   Cerrar el registro de huéspedes (cierre administrativo: «ya no vienen los que faltan») NO es la salida física: la reserva sigue «en estadía» hasta que se marca «Ya salió» en Salidas.
//   Cada reserva muestra su NÚMERO («N.º 41»). Cronología queda en «Más opciones»; el dueño puede eliminar con confirmación.
//   Resolver duplicados es otra cosa: está en «Historial → Repetidas» (Unificar / No son la misma).
//   clave · version (sube cuando algo cambió y la lista se vuelve a pedir) · salir() · dueno · apagado · trabajando (id de la reserva a la que se le está haciendo algo)
//   onAbrir(anotada) · onAnotar() · onRapida() · onDarCodigo(estadiaId) · onCerrar(estadia) · onReabrir(estadia) · onCronologia({ tipo, id }) · onCheckinMano({ tipo, …reserva })
//   solo el dueño: onEliminar({ tipo, …reserva }) · onRestaurar({ tipo, …lo eliminado }) · onUnificar(pareja) · onDescartar(pareja)
export default function Reservas({ clave, version = 0, salir, dueno = false, edicionActiva = false, edicionMin = 10, apagado = false, trabajando = null, onAbrir, onAnotar, onRapida, onEditarAnotada, onDarCodigo, onCerrar, onReabrir, onEliminar, onRestaurar, onUnificar, onDescartar, onCheckinMano, onCronologia, onEditarReserva }) {
  const [datos, setDatos] = useState(null); // la última respuesta de la base
  const [error, setError] = useState('');
  const [buscar, setBuscar] = useState('');
  const [pestana, setPestana] = useState('faltan');
  const [vistaHistorial, setVistaHistorial] = useState('todas');
  const [crearAbierto, setCrearAbierto] = useState(false);
  const elegirPestana = (id) => { setPestana(id); setVistaHistorial('todas'); };
  const elegirVistaHistorial = (id) => { setVistaHistorial(id); setBuscar(''); };
  const reloj = useRef(null);
  const botones = useRef({});

  const cargar = useCallback(async () => {
    try {
      const r = await recepcionProximas(clave);
      if (!r.ok) {
        if (r.error === 'clave_incorrecta') { salir(); return; }
        setError(textoCodigo(r.error));
        return;
      }
      setDatos(r);
      setError('');
    } catch {
      setError('Sin conexión. Reintentando…');
    }
  }, [clave, salir]);

  // Se pide al abrir, cada tanto mientras la pantalla se ve (para que aparezcan las que cargan los demás) y cada vez que `version` cambia.
  useEffect(() => {
    let vivo = true;
    const vuelta = async () => {
      if (document.visibilityState !== 'hidden') await cargar();
      if (vivo) reloj.current = setTimeout(vuelta, CADA_MS);
    };
    vuelta();
    const alVolver = () => { if (document.visibilityState === 'visible') { clearTimeout(reloj.current); vuelta(); } };
    document.addEventListener('visibilitychange', alVolver);
    return () => { vivo = false; clearTimeout(reloj.current); document.removeEventListener('visibilitychange', alVolver); };
  }, [cargar, version]);

  const c = useMemo(() => clasificarHub(datos, buscar), [datos, buscar]);
  const habitacionesEstadia = useMemo(() => clasificarEstadiasActivas(c.enEstadia).habitacionesVigentes, [c.enEstadia]);
  const k = useMemo(() => controlLlegadas(datos), [datos]);
  const pares = useMemo(() => repetidas(datos), [datos]); // parejas que pueden ser la misma reserva cargada dos veces
  const par = useMemo(() => parecidas(datos), [datos]); // para cada reserva, con cuáles se parece
  const pestanas = pestanasPara(dueno);
  const enHistorial = pestana === 'historial' && dueno;
  const historialCompleto = enHistorial && vistaHistorial === 'todas';
  const buscando = buscar.trim() !== '';
  const hayAlgo = (datos?.reservas?.length ?? 0) + (datos?.estadias?.length ?? 0) > 0;
  const total = Object.entries(c.conteo).filter(([id]) => id !== 'eliminadas' && id !== 'repetidas').reduce((s, [, x]) => s + x, 0);

  // Flechas para pasar de una pestaña a otra, como en las estadísticas.
  const alTecla = (e) => {
    const i = pestanas.findIndex((p) => p.id === pestana);
    const ir = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: pestanas.length - 1 }[e.key];
    if (ir == null) return;
    e.preventDefault();
    const sig = pestanas[(ir + pestanas.length) % pestanas.length].id;
    elegirPestana(sig);
    botones.current[sig]?.focus();
  };

  // Acciones secundarias conservan la cronología y eliminación recuperable; la edición queda a la vista en la tarjeta.
  const puedeCorregirHabitacion = (x) => dueno || (edicionActiva && x.creado && Date.now() <= Date.parse(x.creado) + edicionMin * 60_000);
  const motivoBloqueoHabitacion = (x) => dueno ? '' : !edicionActiva
    ? 'La edición está desactivada para recepción; solo el dueño puede corregir.'
    : !x.creado
      ? 'No hay una fecha de alta confiable; solo el dueño puede corregir.'
      : `Pasaron los ${edicionMin} minutos para recepción; solo el dueño puede corregir.`;
  const puedeEditarReserva = (x) => dueno || (edicionActiva && x.creado && Number.isFinite(Date.parse(x.creado)) && Date.now() <= Date.parse(x.creado) + edicionMin * 60_000);
  const motivoBloqueoReserva = (x) => dueno ? '' : !edicionActiva
    ? 'La edición está desactivada para recepción; solo el dueño puede corregir.'
    : !x.creado || !Number.isFinite(Date.parse(x.creado))
      ? 'No hay una fecha de alta confiable; solo el dueño puede corregir.'
      : `Pasaron los ${edicionMin} minutos para recepción; solo el dueño puede corregir.`;
  const botonEdicion = (x, tipo) => {
    if (!dueno) return null;
    const habilitado = puedeEditarReserva(x);
    const motivo = motivoBloqueoReserva(x);
    const editar = tipo === 'anotada' ? onEditarAnotada : onEditarReserva;
    return (
      <button type="button" className="reserva-icono reserva-editar" aria-label="Corregir reserva"
        title={!habilitado ? motivo : 'Corregir reserva'} onClick={() => editar?.(x)} disabled={!editar || !habilitado || trabajando === (tipo === 'anotada' ? `a${x.id}` : x.id)}>
        <Icon name="lapiz" size={22} sw={1.9} />
      </button>
    );
  };
  const cabeceraReserva = (x, tipo, estado) => (
    <header className="reserva-caja-cab">
      <div className="reserva-caja-identidad">
        <b className="pp-hab">Hab. {x.habitacion}</b>
        {x.numero != null && <span className="pp-num">{numeroTexto(x)}</span>}
        <span className="reserva-caja-estado">{estado}</span>
      </div>
      {botonEdicion(x, tipo)}
    </header>
  );
  const contextuales = (x, tipo, claveTrab) => (
    <footer className="reserva-caja-pie">
      <button type="button" className="reserva-icono reserva-cronologia" aria-label={`Ver cronología de ${x.numero != null ? numeroTexto(x) : 'la reserva'}`}
        title="Cronología" onClick={() => onCronologia({ tipo: tipo === 'anotada' ? 'a' : 'e', id: x.id })}>
        <Icon name="diario" size={22} sw={1.8} />
      </button>
      {dueno && (
        <button type="button" className="reserva-icono reserva-eliminar" aria-label={`Eliminar ${x.numero != null ? numeroTexto(x) : 'reserva'}`}
          title={trabajando === claveTrab ? 'Eliminando…' : 'Eliminar'} onClick={() => onEliminar({ tipo, ...x })} disabled={trabajando === claveTrab}>
          <Icon name="papelera" size={22} sw={1.8} />
        </button>
      )}
    </footer>
  );

  // Cada reserva es una tarjeta autocontenida. Los huéspedes previstos no se inventan: se muestran solo los nombres que ya constan.
  const filaAnotada = (a) => {
    const candidatas = candidatasDe(a, pares);
    const otras = par[`a${a.id}`] ?? [];
    return (
      <li key={a.id} className={`pp-item reserva-caja${candidatas.length || otras.length ? ' duda' : ''}`}>
        {cabeceraReserva(a, 'anotada', a.dias_para < 0 ? 'Llegada pendiente' : 'Próxima')}
        <div className="reserva-caja-cuerpo">
          <b className="reserva-caja-titular">{a.titular || 'Reserva anotada'}</b>
          <span className="pp-det">{[nochesTexto(a.noches), a.categoria].filter(Boolean).join(' · ')}</span>
          <span className="pp-det">Llegada prevista {fechaCorta(a.fecha_ingreso)}</span>
          <span className="pp-det">{Number(a.esperados) === 1 ? '1 huésped previsto' : `${a.esperados} huéspedes previstos`} · Sin check-in</span>
          {a.dias_para < 0 && <span className="pp-estado">Todavía no llegó</span>}
          {candidatas.length > 0 && <span className="pp-duda">{dudaTexto(candidatas, a.habitacion)} Revisá las reservas parecidas.</span>}
          {candidatas.length === 0 && otras.length > 0 && <span className="pp-duda">{parecidaTexto(otras, dueno)}</span>}
          <div className="reserva-caja-acciones">
            <button type="button" className="btn mini" onClick={() => onAbrir({ ...a, candidatas })} disabled={apagado}>Dar código</button>
            {dueno && <button type="button" className="btn mini claro" onClick={() => onCheckinMano({ tipo: 'anotada', ...a })} disabled={trabajando === `a${a.id}`}>Check-in a mano</button>}
          </div>
        </div>
        {contextuales(a, 'anotada', `a${a.id}`)}
      </li>
    );
  };

  const filaSinIngreso = (e) => {
    const ocupado = trabajando === e.id;
    const otras = par[`e${e.id}`] ?? [];
    return (
      <li key={e.id} className="pp-card nadie reserva-caja">
        {cabeceraReserva(e, 'estadia', 'En estadía')}
        <div className="reserva-caja-cuerpo">
          <b className="reserva-caja-titular">{e.titular || 'Reserva rápida'}</b>
          <span className="pp-det">{[nochesTexto(e.noches), personas(e.esperados), e.categoria].filter(Boolean).join(' · ')}</span>
          <span className="pp-ingreso nadie">Todavía no ingresó nadie</span>
          <span className="pp-det">{personas(e.esperados)} previstos · 0 ingresaron</span>
          {otras.length > 0 && <span className="pp-duda">{parecidaTexto(otras, dueno)}</span>}
          {!dueno && <span className="pp-det">Si se cargó por error, avisale al dueño: solo él elimina reservas.</span>}
          <div className="reserva-caja-acciones">
            <button type="button" className="btn mini" onClick={() => onDarCodigo(e.id)} disabled={ocupado || apagado}>{ocupado ? 'Un momento…' : 'Dar código'}</button>
            {dueno && <button type="button" className="btn mini claro" onClick={() => onCheckinMano({ tipo: 'estadia', ...e })} disabled={ocupado}>Check-in a mano</button>}
          </div>
        </div>
        {contextuales(e, 'estadia', e.id)}
      </li>
    );
  };

  const filaEstadia = (e) => {
    const ocupado = trabajando === e.id;
    const ind = indicadoresEstadia(e);
    const otras = par[`e${e.id}`] ?? [];
    const atrasada = ind.diasParaSalida != null && ind.diasParaSalida < 0;
    return (
      <li key={e.id} className={`pp-card reserva-caja ${ind.faltaCerrar ? 'faltan' : 'completa'}${atrasada ? ' atrasada' : ''}`}>
        {cabeceraReserva(e, 'estadia', ind.faltaCerrar ? 'En estadía · falta cerrar' : 'En estadía')}
        <div className="reserva-caja-cuerpo">
          <b className="reserva-caja-titular">{e.titular || 'Reserva rápida'}</b>
          <span className="pp-det">{[nochesTexto(e.noches != null ? e.noches + (e.noches_extra ?? 0) : null), personas(e.esperados), e.categoria].filter(Boolean).join(' · ')}</span>
          <span className="hist-chips">
            {ind.faltaCerrar && <span className="cro-chip registro-abierto">Falta cerrar</span>}
            {ind.registroCerrado && <span className="cro-chip registro-cerrado">Registro cerrado (administrativo)</span>}
            {e.a_mano > 0 && <span className="cro-chip mano">{e.a_mano === e.con_checkin ? 'Cargado a mano' : `${e.a_mano} a mano`}</span>}
            {e.extensiones > 0 && <span className="cro-chip ext">{e.extensiones} {e.extensiones === 1 ? 'extensión' : 'extensiones'}</span>}
          </span>
          <span className={`pp-ingreso ${ind.faltaCerrar ? 'faltan' : 'completa'}`}>{ind.faltaCerrar ? ingresoTexto(e) : cierreTexto(e)}</span>
          <span className="pp-det">{e.con_checkin ?? 0} de {e.esperados} huéspedes registrados{Math.max(0, Number(e.esperados ?? 0) - Number(e.con_checkin ?? 0)) > 0 ? ` · faltan ${Math.max(0, Number(e.esperados ?? 0) - Number(e.con_checkin ?? 0))}` : ''}</span>
          {e.ingresaron?.length > 0 && <span className="pp-nombres" aria-label="Huéspedes que ya ingresaron">{e.ingresaron.join(', ')}</span>}
          <span className={`pp-det sal-linea${atrasada ? ' atrasada' : ''}`}>
            {ind.salidaDesconocida ? 'Salida desconocida (reserva vieja sin noches)' : `${atrasada ? 'Salida no registrada · prevista' : 'Sale'} ${diaTexto(e.salida)} (${ind.salidaFuente === 'conocida' ? 'dato completado por el dueño' : 'calculada: llegada + noches'})`}
          </span>
          {otras.length > 0 && <span className="pp-duda">{parecidaTexto(otras, dueno)}</span>}
          <div className="reserva-caja-acciones">
            {ind.faltaCerrar && <button type="button" className="btn mini" onClick={() => onDarCodigo(e.id)} disabled={ocupado || apagado}>{ocupado ? 'Un momento…' : 'Dar código'}</button>}
            {ind.faltaCerrar && <button type="button" className="btn mini claro" onClick={() => onCerrar(e)} disabled={ocupado}>Cerrar registro</button>}
            {ind.registroCerrado && dueno && <button type="button" className="btn mini claro" onClick={() => onReabrir(e)} disabled={ocupado}>Reabrir registro</button>}
            {ind.faltaCerrar && dueno && <button type="button" className="btn mini claro" onClick={() => onCheckinMano({ tipo: 'estadia', ...e })} disabled={ocupado}>Check-in a mano</button>}
          </div>
        </div>
        {contextuales(e, 'estadia', e.id)}
      </li>
    );
  };

  // Una de las dos reservas de una pareja, como se muestra en «Repetidas»: número, nombre, de qué tipo es, cuándo llega y quién ingresó.
  const lado = (x) => (
    <div className="rep-lado">
      <span className="pp-cab"><b>{x.numero != null ? numeroTexto(x) : 'Sin número'}</b><span className="pp-titular">{x.titular || 'Reserva rápida'}</span></span>
      <span className="pp-det">{[x.tipo === 'anotada' ? 'Reserva anotada' : x.anotada_id ? 'Reserva armada (de una anotada)' : 'Reserva armada', x.desde && `llega ${fechaCorta(x.desde)}`, nochesTexto(x.noches), x.tipo === 'estadia' && x.monto != null && `cobro ${plata(x.monto, x.moneda)}`].filter(Boolean).join(' · ')}</span>
      <span className="pp-det">{x.tipo === 'estadia' ? (x.con > 0 ? `Ingresaron ${x.con} de ${x.esperados}: ${(x.ingresaron ?? []).join(', ')}` : 'Todavía no ingresó nadie') : 'Todavía no llegó'}</span>
    </div>
  );

  const grupo = (titulo, items, fila, ayuda) => items.length > 0 && (
    <div className="pp-dia">
      <h3 className="pp-dia-tit"><b>{titulo}</b> ({items.length})</h3>
      {ayuda && <p className="sec-ayuda">{ayuda}</p>}
      <ul className="ll-lista">{items.map(fila)}</ul>
    </div>
  );
  const vacio = (texto) => <p className="ab-vacio" role="status">{buscando ? `Nada en esta sección coincide con «${buscar.trim()}».` : texto}</p>;

  return (
    <div className="reservas-hub">
      {datos && (
      <div className="hub-tabs" role="tablist" aria-label="Secciones de reservas" onKeyDown={alTecla}>
            {pestanas.map((p) => (
              <button key={p.id} type="button" role="tab" id={`hub-tab-${p.id}`} aria-selected={pestana === p.id} aria-controls="hub-panel" tabIndex={pestana === p.id ? 0 : -1}
                ref={(el) => { botones.current[p.id] = el; }} className={pestana === p.id ? 'activa' : ''} onClick={() => elegirPestana(p.id)}>
                {p.texto}{p.id !== 'historial' && <span className="hub-n">{p.id === 'estadia' ? habitacionesEstadia : c.conteo[p.id]}</span>}
              </button>
            ))}
          </div>
      )}
      {datos && (
        <section className={`hub-resumen ${k.estado}`} aria-label="Llegadas de hoy">
          {k.estado === 'esperando' ? (
            <>
              <b>Faltan llegar {k.faltan} {k.faltan === 1 ? 'reserva' : 'reservas'}</b>
              <span>{[k.hoy > 0 && `${k.hoy} de hoy`, k.atrasadas > 0 && `${k.atrasadas} ${k.atrasadas === 1 ? 'atrasada' : 'atrasadas'}`, k.sinIngresos > 0 && `${k.sinIngresos} con el código dado y nadie adentro`].filter(Boolean).join(' · ')}</span>
              <span className="hub-quienes">Estate atento: {k.quienes.join(' · ')}{k.faltan > k.quienes.length ? ' y más' : ''}</span>
            </>
          ) : (
            <>
              <b>Ya llegaron todas las de hoy</b>
              <span>Podés quedarte tranquilo.{k.manana > 0 ? ` Mañana ${k.manana === 1 ? 'llega 1 reserva' : `llegan ${k.manana} reservas`}.` : ''}</span>
            </>
          )}
          {k.faltaCerrar > 0 && <span className="hub-aparte">{k.faltaCerrar} {k.faltaCerrar === 1 ? 'reserva en estadía con el registro de huéspedes por cerrar' : 'reservas en estadía con el registro de huéspedes por cerrar'} (pestaña «En estadía»)</span>}
        </section>
      )}

      {apagado && <p className="in-aviso" role="status">El check-in digital está apagado: no se pueden dar códigos. Lo prende el dueño desde su panel.</p>}

      {datos?.limitada && <p className="pp-rango" role="note">Se ven las reservas desde hace <b>{datos.dias} {datos.dias === 1 ? 'día' : 'días'}</b> hasta dentro de <b>{datos.dias} {datos.dias === 1 ? 'día' : 'días'}</b>.</p>}
      {!historialCompleto && (
        <div className="campo pp-buscar">
          <label htmlFor="pp-buscar">Buscar por nombre, habitación o N.º de reserva</label>
          <input id="pp-buscar" type="search" value={buscar} onChange={(e) => setBuscar(e.target.value)} autoComplete="off" placeholder="Ej. Pérez, 107 o 41" enterKeyHint="search" />
        </div>
      )}
      {error && <p className="ed-error" role="alert">{error}</p>}
      {!datos && !error && <p className="intro" role="status">Cargando…</p>}
      {buscando && !enHistorial && datos && <p className="pp-cuenta" role="status">{total} {total === 1 ? 'reserva encontrada' : 'reservas encontradas'} en total</p>}
      {buscando && !enHistorial && datos && total === 0 && hayAlgo && <p className="ab-vacio" role="status">Ninguna reserva coincide con «{buscar.trim()}». Probá con solo el apellido o con la habitación.{datos.limitada ? ` Si la reserva es de otra fecha (más de ${datos.dias} ${datos.dias === 1 ? 'día' : 'días'} atrás o adelante), no se muestra: avisale al dueño.` : ''}</p>}

      {datos && (
          <div id="hub-panel" role="tabpanel" aria-labelledby={`hub-tab-${pestana}`} className="hub-panel">
            {pestana === 'proximas' && (
              <>
                <p className="sec-ayuda">Las que llegan de mañana en adelante.</p>
                {c.proximas.length === 0 && vacio('No hay reservas anotadas para los próximos días.')}
                {agruparPorDia(c.proximas).map((g) => (
                  <div key={g.fecha} className="pp-dia">
                    <h3 className="pp-dia-tit"><b>{cuando(g.dias)}</b> · {fechaCorta(g.fecha)}</h3>
                    <ul className="ll-lista">{g.items.map(filaAnotada)}</ul>
                  </div>
                ))}
              </>
            )}
            {pestana === 'faltan' && (
              <>
                <p className="sec-ayuda">Todavía no llegó nadie. Tocá una para ver la habitación, cobrar y hacer el check-in.</p>
                {c.conteo.faltan === 0 && vacio('No falta llegar nadie.')}
                {grupo('Hoy', c.faltan.hoy, filaAnotada)}
                {grupo('Con el código dado', c.faltan.sinIngresos, filaSinIngreso, 'Se empezó el check-in pero todavía no entró ningún huésped.')}
                {grupo('Llegadas previas pendientes', c.faltan.atrasadas, filaAnotada, 'Su llegada estaba prevista antes de hoy y no hay check-in registrado.')}
              </>
            )}
            {pestana === 'estadia' && (
              <>
                <p className="sec-ayuda">Reservas con ingreso y sin salida confirmada. Primero se ven las salidas de hoy y las próximas; las fechas previas quedan para revisar. «Falta cerrar» quiere decir que faltan huéspedes por registrar; cerrar el registro NO es la salida: eso se marca en Salidas.</p>
                {(() => {
                  const agrupadas = clasificarEstadiasActivas(c.enEstadia);
                  return <>
                    <p className="estadia-ocupacion" role="status">Habitaciones con estadía vigente: <b>{agrupadas.habitacionesVigentes}</b><small>Cuenta habitaciones únicas con salida prevista hoy o futura; no representa el inventario físico.</small></p>
                    {agrupadas.confirmadas.length === 0 && agrupadas.porVerificar.length === 0 && vacio('No hay reservas en estadía.')}
                    {agrupadas.confirmadas.length > 0 && <><h3 className="pp-dia-tit">En estadía</h3><ul className="ll-lista">{agrupadas.confirmadas.map(filaEstadia)}</ul></>}
                    {agrupadas.porVerificar.length > 0 && <><h3 className="pp-dia-tit">Por verificar ({agrupadas.porVerificar.length})</h3><p className="sec-ayuda">La salida prevista ya pasó o no se conoce. Confirmá el estado antes de actualizarlo.</p><ul className="ll-lista">{agrupadas.porVerificar.map(filaEstadia)}</ul></>}
                  </>;
                })()}
              </>
            )}
            {enHistorial && (
              <div className="hub-vistas" role="group" aria-label="Vistas del historial">
                {[['todas', 'Todas las reservas'], ['repetidas', 'Repetidas'], ['eliminadas', 'Eliminadas']].map(([id, texto]) => (
                  <button key={id} type="button" className="btn mini claro" aria-pressed={vistaHistorial === id} onClick={() => elegirVistaHistorial(id)}>
                    {texto}{id === 'repetidas' && pares.length > 0 ? ` (${pares.length})` : ''}
                  </button>
                ))}
              </div>
            )}
            {historialCompleto && <Historial clave={clave} version={version} salir={salir} onEditar={dueno ? (f) => f.tipo === 'anotada' ? onEditarAnotada?.(f) : onEditarReserva?.(f) : null} onCronologia={onCronologia} onEliminar={(f) => onEliminar({ tipo: f.tipo, ...f })} trabajando={trabajando} />}
            {enHistorial && vistaHistorial === 'repetidas' && (
              <>
                <p className="sec-ayuda">Parecen la misma reserva cargada dos veces: la misma habitación usada el mismo día y, si se puede comparar, el mismo nombre. Mirá las dos y, si son la misma, tocá «Unificar»: queda una sola y no se pierde nada. Si no lo son, tocá «No son la misma».</p>
                {c.repetidas.length === 0 && vacio('No hay reservas que parezcan repetidas.')}
                {c.repetidas.length > 0 && (
                  <ul className="ll-lista">
                    {c.repetidas.map((p) => (
                      <li key={p.id} className={`rep-card ${p.nivel}`}>
                        <div className="rep-cab">
                          <b className="pp-hab">Hab. {p.a.habitacion}</b>
                          <span className={`rep-nivel ${p.nivel}`}>{p.nivel === 'alta' ? 'Casi seguro' : 'Posible'}</span>
                        </div>
                        <ul className="rep-motivos" aria-label="Por qué parecen la misma">
                          {motivosTexto(p).map((m) => <li key={m.texto} className={m.bien ? 'bien' : 'duda'}>{m.texto}</li>)}
                        </ul>
                        <div className="rep-par">{lado(p.a)}{lado(p.b)}</div>
                        <div className="rep-acciones">
                          <button type="button" className="btn mini" onClick={() => onUnificar(p)} disabled={trabajando === p.id}>Unificar…</button>
                          <button type="button" className="btn mini claro" onClick={() => onDescartar(p)} disabled={trabajando === p.id}>No son la misma</button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
            {enHistorial && vistaHistorial === 'eliminadas' && (
              <>
                <p className="sec-ayuda">Lo que eliminaste en los últimos 60 días. No se borró nada: tocá «Restaurar» y vuelve a su lugar (con sus huéspedes y su número).</p>
                {c.eliminadas.length === 0 && vacio('No hay reservas eliminadas.')}
                {c.eliminadas.length > 0 && (
                  <ul className="ll-lista">
                    {c.eliminadas.map((x) => {
                      const ocupado = trabajando === (x.tipo === 'anotada' ? `a${x.id}` : x.id);
                      return (
                        <li key={`${x.tipo}${x.id}`} className="pp-card eliminada">
                          <div className="pp-datos">
                            <span className="pp-cab"><b className="pp-hab">Hab. {x.habitacion}</b><span className="pp-titular">{x.titular || 'Reserva rápida'}</span>{x.numero != null && <span className="pp-num">{numeroTexto(x)}</span>}</span>
                            <span className="pp-det">{[x.tipo === 'anotada' ? 'Reserva anotada' : 'Reserva armada', nochesTexto(x.noches), personas(x.esperados), x.llegada && `llegada ${fechaCorta(x.llegada)}`].filter(Boolean).join(' · ')}</span>
                            <span className="pp-det">{x.unificada != null ? 'Unificada' : 'Eliminada'}{x.por ? ` por ${x.por}` : ''}{x.cuando ? ` el ${fechaCorta(String(x.cuando).slice(0, 10))}` : ''}{x.huespedes > 0 ? ` · se fueron con ella ${personas(x.huespedes)}` : ''}{x.unificada != null ? ` · unificada con la N.º ${x.unificada}` : ''}</span>
                          </div>
                          <div className="pp-acciones">
                            <button type="button" className="btn mini" onClick={() => onRestaurar(x)} disabled={ocupado}>{ocupado ? 'Un momento…' : 'Restaurar'}</button>
                            <button type="button" className="btn mini claro" onClick={() => onCronologia({ tipo: x.tipo === 'anotada' ? 'a' : 'e', id: x.id })}>Cronología</button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </>
            )}
          </div>
      )}

      {datos?.mas > 0 && <p className="ayuda">Se muestran las 300 más cercanas; hay {datos.mas} más.</p>}
      <CrearReservaRail onClick={() => setCrearAbierto(true)} />
      {crearAbierto && <CrearReservaMenu onCerrar={() => setCrearAbierto(false)} onAnotar={() => { setCrearAbierto(false); onAnotar(); }} onRapida={() => { setCrearAbierto(false); onRapida(); }} rapidaDeshabilitada={apagado} />}
    </div>
  );
}
