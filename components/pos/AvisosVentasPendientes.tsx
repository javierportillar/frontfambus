"use client";

import { useState } from "react";
import { usePendientesDeEstaCaja } from "@/lib/pos/ventasPendientes";

/**
 * Comparte con el admin las ventas pendientes de esta caja y avisa cuando una
 * sale sola de la lista porque ya estaba en SgHermes.
 */
export function AvisosVentasPendientes({ tenant }: { tenant: string }): JSX.Element | null {
  const [aviso, setAviso] = useState<string | null>(null);
  usePendientesDeEstaCaja(tenant, setAviso);

  if (!aviso) return null;
  return (
    <div
      role="status"
      className="flex items-start justify-between gap-3 bg-emerald-700 px-4 py-2 text-xs font-semibold text-white"
    >
      <span>{aviso}</span>
      <button
        type="button"
        onClick={() => setAviso(null)}
        className="shrink-0 rounded border border-white/40 px-2 py-0.5 text-[11px] font-bold hover:bg-white/15"
      >
        Entendido
      </button>
    </div>
  );
}
