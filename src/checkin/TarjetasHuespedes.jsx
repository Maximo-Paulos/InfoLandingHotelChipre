// Solo se abre una ficha si ya forma parte de la respuesta autorizada de huéspedes.
export default function TarjetasHuespedes({ fichas = [], detalles = [], nombres = [], onFicha, dueno = false }) {
  const contados = new Map();
  fichas.forEach((h) => contados.set(h.nombre, (contados.get(h.nombre) ?? 0) + 1));
  const sinFicha = nombres.filter((nombre) => {
    const n = contados.get(nombre) ?? 0;
    if (n > 0) { contados.set(nombre, n - 1); return false; }
    return true;
  });
  if (!fichas.length && !sinFicha.length) return null;
  const porId = new Map(detalles.map((h) => [String(h.id), h]));
  return <div className="reserva-huespedes" aria-label="Huéspedes registrados">
    {fichas.map((h) => {
      const detalle = porId.get(String(h.id));
      return (detalle || dueno) && onFicha
        ? <button key={h.id} type="button" className="reserva-huesped" onClick={() => onFicha(detalle ?? { id: h.id })} aria-label={`Ver ficha de ${h.nombre}`}>{h.nombre}</button>
        : <span key={h.id} className="reserva-huesped">{h.nombre}</span>;
    })}
    {sinFicha.map((nombre, i) => <span key={`sin-ficha-${i}`} className="reserva-huesped">{nombre}</span>)}
  </div>;
}
