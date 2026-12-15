"use client";

import { useCallback, useState } from "react";
import { useVentasCompartidas } from "@/lib/pos/ventasCompartidas";

/**
 * Comparte las ventas en espera de esta caja con la PC del negocio y avisa a
 * la cajera cuando un admin se lleva una a su caja (la pestaña desaparece).
 */
export function AvisosVentasCompartidas({ tenant }: { tenant: string }): JSX.Element | null {
  const [avisos, setAvisos] = useState<{ id: number; texto: string }[]>([]);
  const avisar = useCallback((texto: string) => {
    setAvisos((previos) => [...previos.slice(-2), { id: Date.now() + Math.random(), texto }]);
  }, []);
  useVentasCompartidas(tenant, avisar);

  if (avisos.length === 0) return null;
  return (
    <div role="status" aria-live="polite" className="space-y-px">
      {avisos.map((aviso) => (
        <div
          key={aviso.id}
          className="flex items-start justify-between gap-3 bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-900"
        >
          <span>{aviso.texto}</span>
          <button
            type="button"
            onClick={() => setAvisos((previos) => previos.filter((a) => a.id !== aviso.id))}
            className="shrink-0 rounded border border-slate-900/30 px-2 py-0.5 text-[11px] font-bold hover:bg-slate-900/10"
          >
            Entendido
          </button>
        </div>
      ))}
    </div>
  );
}
