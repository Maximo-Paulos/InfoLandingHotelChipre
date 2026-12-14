import { fechaCorta } from './Llegadas.jsx';

// Panel dentro del mismo diálogo de ExtenderEstadia: evita una segunda capa modal.
// El contexto llega del RPC owner-only y contiene datos de reserva sin nombres.
export default function ResolverExtension({ conflicto, onConfirmar, onVolver, confirmando = false, error = '' }) {
  const conflictos = conflicto?.conflictos ?? [];
  const destinos = conflicto?.destinos ?? [];
  const unico = conflicto && !conflicto.multiple && conflictos.length === 1;

  return (
    <section className="ext-resolucion" aria-label="Resolver cruce de habitación">
      <p className="aclara">La extensión cruza una reserva de llegada. Esta operación moverá esa reserva y extenderá la estadía actual juntas. Si algo cambió o el destino ya no está libre, el servidor cancela ambas partes.</p>
      <div className="ext-conflictos">
        {conflictos.map((x) => (
          <article className="ext-conflicto" key={x.id}>
            <b>Reserva N.º {x.numero ?? x.id} · Hab. {x.habitacion}</b>
            <span>Ingreso {fechaCorta(x.fecha_ingreso)} · salida {fechaCorta(x.fecha_salida)} · {x.noches} {x.noches === 1 ? 'noche' : 'noches'}</span>
          </article>
        ))}
      </div>
      {conflicto?.multiple ? (
        <p className="ed-error" role="alert">Hay varias reservas que se cruzan. Esta resolución no puede moverlas todas en una sola operación; no se guardó ningún cambio. Pedile al dueño que revise cada cruce.</p>
      ) : !destinos.length ? (
        <p className="ed-error" role="alert">No hay otra habitación verificada y libre durante todo el tramo de la reserva entrante. No se guardó ningún cambio.</p>
      ) : (
        <>
          <label className="campo">
            <span className="etq">Habitación para la reserva entrante</span>
            <select value={conflicto.destino ?? ''} disabled={confirmando} onChange={(e) => conflicto.onDestino(e.target.value)}>
              {destinos.map((d) => <option key={d.habitacion} value={d.habitacion}>Hab. {d.habitacion} · {d.estado === 'ocupada' ? 'ocupación futura validada' : 'verificada'}</option>)}
            </select>
            <small className="ayuda">La lista se valida para todas las noches de esa reserva. No cambia su identidad, categoría comercial ni cobros.</small>
          </label>
          <label className="campo">
            <span className="etq">Motivo del dueño</span>
            <textarea value={conflicto.motivo ?? ''} disabled={confirmando} onChange={(e) => conflicto.onMotivo(e.target.value)} minLength={8} maxLength={300} required placeholder="Ej. Se prioriza la continuidad de la estadía actual" />
          </label>
          {!conflicto.solicitud && <p className="ed-error" role="alert">Este navegador no permite generar una solicitud segura. No se guardó ningún cambio; actualizá Salidas para volver a consultar el cruce.</p>}
          {error && <p className="ed-error" role="alert">{error}</p>}
        </>
      )}
      <div className="btns modal-pie">
        {unico && destinos.length > 0 && <button type="button" className="btn" disabled={confirmando || !conflicto.solicitud || !conflicto.destino || (conflicto.motivo ?? '').trim().length < 8} onClick={onConfirmar}>{confirmando ? 'Verificando y guardando…' : 'Mover y extender juntas'}</button>}
        <button type="button" className="btn claro" disabled={confirmando} onClick={onVolver}>Volver a la extensión</button>
      </div>
    </section>
  );
}
