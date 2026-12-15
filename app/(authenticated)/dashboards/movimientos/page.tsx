"use client";

import { useState, useEffect, Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Skeleton } from "@/components/ui/Skeleton";
import { VentasView } from "@/components/movimientos/VentasView";
import { ComprasView } from "@/components/movimientos/ComprasView";
import { EgresosView } from "@/components/movimientos/EgresosView";
import { useAuthStore } from "@/lib/auth/store";
import { puedeVerEgresos } from "@/lib/egresos/presentacion";

// V1.23: Movimientos unificado (absorbe Ventas y Compras)
// Toggle Ventas|Compras|Egresos en el header; cada modo conserva sus tabs internos.
// Egresos (comprobantes de egreso de SgHermes) sólo para admin/gerente con
// el módulo Caja y bancos (erp-cash); el servidor aplica la misma regla.

type Modo = "ventas" | "compras" | "egresos";

function modoInicial(param: string | null, verEgresos: boolean): Modo {
  if (param === "compras") return "compras";
  if (param === "egresos" && verEgresos) return "egresos";
  return "ventas";
}

function MovimientosInner(): JSX.Element {
  const searchParams = useSearchParams();
  const role = useAuthStore((s) => s.role);
  const allowedModules = useAuthStore((s) => s.allowedModules);
  const verEgresos = puedeVerEgresos(role, allowedModules);
  const [modo, setModo] = useState<Modo>(() => modoInicial(searchParams.get("modo"), verEgresos));

  // El rol llega después del primer render: abrir Egresos si el enlace lo pedía,
  // y salir de Egresos si el usuario no puede verlo.
  useEffect(() => {
    if (verEgresos && searchParams.get("modo") === "egresos") setModo("egresos");
    if (!verEgresos) setModo((actual) => (actual === "egresos" ? "ventas" : actual));
  }, [verEgresos, searchParams]);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("modo") !== modo) {
      url.searchParams.set("modo", modo);
      window.history.replaceState({}, "", url);
    }
  }, [modo]);

  return (
    <div className="ops-readable min-w-0 space-y-4">
      <Link href="/" className="text-sm text-accent hover:underline">← Volver a inicio</Link>

      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-xl font-bold text-text-primary">Movimientos</h1>
          <p className="text-sm text-text-muted">
            {verEgresos
              ? "Tus entradas y salidas — alterná entre lo que vendiste, lo que compraste y lo que pagaste."
              : "Tus entradas y salidas — alterná entre lo que vendiste y lo que compraste."}
          </p>
        </div>

        {/* Toggle Ventas | Compras | Egresos — full width en mobile para tap fácil */}
        <div
          role="tablist"
          aria-label="Modo de movimiento"
          className={`grid ${verEgresos ? "grid-cols-3" : "grid-cols-2"} rounded-xl border border-border bg-surface-alt p-1 shadow-sm md:inline-flex`}
        >
          <button
            type="button"
            role="tab"
            aria-selected={modo === "ventas"}
            onClick={() => setModo("ventas")}
            className={`rounded-lg px-4 py-2 text-sm font-semibold transition-colors ${
              modo === "ventas"
                ? "bg-primary text-primary-fg shadow"
                : "text-text-secondary hover:text-text-primary"
            }`}
          >
            📈 Ventas
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={modo === "compras"}
            onClick={() => setModo("compras")}
            className={`rounded-lg px-4 py-2 text-sm font-semibold transition-colors ${
              modo === "compras"
                ? "bg-accent text-text-inverse shadow"
                : "text-text-secondary hover:text-text-primary"
            }`}
          >
            📦 Compras
          </button>
          {verEgresos && (
            <button
              type="button"
              role="tab"
              aria-selected={modo === "egresos"}
              onClick={() => setModo("egresos")}
              className={`rounded-lg px-4 py-2 text-sm font-semibold transition-colors ${
                modo === "egresos"
                  ? "bg-surface-dark text-text-inverse shadow"
                  : "text-text-secondary hover:text-text-primary"
              }`}
            >
              💸 Egresos
            </button>
          )}
        </div>
      </div>

      {modo === "ventas" && <VentasView />}
      {modo === "compras" && <ComprasView />}
      {modo === "egresos" && verEgresos && <EgresosView />}
    </div>
  );
}

export default function MovimientosPage(): JSX.Element {
  return (
    <Suspense fallback={<Skeleton className="h-96 rounded-xl" />}>
      <MovimientosInner />
    </Suspense>
  );
}
