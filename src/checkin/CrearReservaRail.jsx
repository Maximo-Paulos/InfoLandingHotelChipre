import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

// El rail vive fuera del contenido que se desplaza; en móvil ocupa su propia franja
// entre la pantalla y la navegación inferior.
export default function CrearReservaRail({ onClick }) {
  const [host, setHost] = useState(null);
  useEffect(() => {
    setHost(document.querySelector('.page.personal'));
  }, []);
  if (!host) return null;
  return createPortal(
    <div className="crear-reserva-rail">
      <button type="button" className="crear-fab" aria-label="Crear reserva" onClick={(e) => { e.stopPropagation(); onClick?.(); }}>
        <span aria-hidden="true">+</span>
      </button>
    </div>,
    host
  );
}
