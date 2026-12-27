"use client";

import { useEffect, useState } from "react";

/** Celular o tableta en vertical: el mismo corte (`lg`) que cambia barra lateral por barra inferior. */
const CONSULTA = "(max-width: 1023.98px)";

/** Falso en el servidor y en el primer render; se ajusta al montar y al girar la pantalla. */
export function useEsMovil(): boolean {
  const [esMovil, setEsMovil] = useState(false);

  useEffect(() => {
    const consulta = window.matchMedia?.(CONSULTA);
    if (!consulta) return;
    const actualizar = (): void => setEsMovil(consulta.matches);
    actualizar();
    consulta.addEventListener?.("change", actualizar);
    return () => consulta.removeEventListener?.("change", actualizar);
  }, []);

  return esMovil;
}
