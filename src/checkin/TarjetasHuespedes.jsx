// Solo se abre una ficha si ya forma parte de la respuesta autorizada de huéspedes.
export default function TarjetasHuespedes({ fichas = [], detalles = [], onFicha, dueno = false }) {
  if (!fichas.length) return null;
  const porId = new Map(detalles.map((h) => [String(h.id), h]));
  return <div className="reserva-huespedes" aria-label="Huéspedes registrados">
    {fichas.map((h) => {
      const detalle = porId.get(String(h.id));
      return (detalle || dueno) && onFicha
        ? <button key={h.id} type="button" className="reserva-huesped" onClick={() => onFicha(detalle ?? { id: h.id })} aria-label={`Ver ficha de ${h.nombre}`}>{h.nombre}</button>
        : <span key={h.id} className="reserva-huesped">{h.nombre}</span>;
    })}
  </div>;
}
