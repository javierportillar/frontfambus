"use client";

import { useState } from "react";
import {
  type VendedoresVentasResponse,
  hoyColombiaISO,
  useVendedoresVentasDiarias,
  useVendedoresVentasMensuales,
} from "@/lib/api/hooks";
import { Card } from "@/components/ui/Card";
import { ErrorState } from "@/components/ui/ErrorState";
import { Skeleton } from "@/components/ui/Skeleton";
import { formatMoneyFull } from "@/lib/format/currency";
import {
  SIN_ASIGNAR,
  dayLabel,
  facturasLabel,
  monthLabel,
  shiftMonth,
  shortMonthLabel,
  sinAsignarPorcentaje,
  ventasPorPeriodo,
} from "@/lib/vendedores/ventas";

type Vista = "dia" | "mes";

const MESES_HISTORIA = 12;

/** Ventas en $ por vendedor: por día dentro de un mes, o por mes. */
export function VentasPorVendedor(): JSX.Element {
  const hoy = hoyColombiaISO();
  const mesActual = hoy.slice(0, 7);
  const [vista, setVista] = useState<Vista>("dia");
  const [mes, setMes] = useState(mesActual);

  const diarias = useVendedoresVentasDiarias(mes, vista === "dia");
  const mensuales = useVendedoresVentasMensuales(MESES_HISTORIA, vista === "mes");
  const activa = vista === "dia" ? diarias : mensuales;

  return (
    <Card
      header={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold text-text-primary">Ventas por vendedor</h2>
          <div className="flex gap-1" role="group" aria-label="Agrupar ventas">
            {(["dia", "mes"] as const).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setVista(v)}
                aria-pressed={vista === v}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                  vista === v
                    ? "bg-surface-dark text-text-inverse"
                    : "bg-surface-alt text-text-secondary hover:bg-surface-dark/10"
                }`}
              >
                {v === "dia" ? "Por día" : "Por mes"}
              </button>
            ))}
          </div>
        </div>
      }
    >
      {vista === "dia" ? (
        <div className="mb-3 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setMes(shiftMonth(mes, -1))}
            aria-label="Mes anterior"
            className="rounded-lg border border-border px-2.5 py-1 text-sm text-text-secondary hover:bg-surface-alt"
          >
            ‹
          </button>
          <span className="min-w-[9rem] text-center text-sm font-semibold capitalize text-text-primary">
            {monthLabel(mes)}
          </span>
          <button
            type="button"
            onClick={() => setMes(shiftMonth(mes, 1))}
            disabled={mes >= mesActual}
            aria-label="Mes siguiente"
            className="rounded-lg border border-border px-2.5 py-1 text-sm text-text-secondary hover:bg-surface-alt disabled:opacity-40"
          >
            ›
          </button>
        </div>
      ) : (
        <p className="mb-3 text-sm text-text-muted">Últimos {MESES_HISTORIA} meses</p>
      )}

      {activa.isLoading ? (
        <Skeleton className="h-64 w-full rounded-xl" />
      ) : activa.error || !activa.data ? (
        <ErrorState
          title="Sin datos"
          message="No se pudieron cargar las ventas por vendedor."
          severity="warning"
        />
      ) : (
        <VentasTabla
          data={activa.data}
          vista={vista}
          hoy={hoy}
          titulo={vista === "dia" ? monthLabel(mes) : `${MESES_HISTORIA} meses`}
        />
      )}
    </Card>
  );
}

function VentasTabla({
  data,
  vista,
  hoy,
  titulo,
}: {
  data: VendedoresVentasResponse;
  vista: Vista;
  hoy: string;
  titulo: string;
}): JSX.Element {
  if (data.vendedores.length === 0) {
    return <p className="py-6 text-center text-sm text-text-muted">Sin ventas en {titulo}.</p>;
  }
  const filas = ventasPorPeriodo(data);
  const sinAsignar = sinAsignarPorcentaje(data);
  const actual = vista === "dia" ? hoy : hoy.slice(0, 7);
  // The day column stays visible while scrolling sideways on a phone, so it
  // needs an opaque background: rows are separated by lines, not stripes.
  const stickyCell = "sticky left-0 z-10 bg-surface";
  const rowLine = "border-b border-border/50";

  return (
    <>
      <div className="overflow-x-auto">
        <table className="min-w-full border-separate border-spacing-0 text-sm">
          <thead>
            <tr>
              <th className={`${stickyCell} border-b border-border px-2 py-2 text-left text-xs font-semibold text-text-muted`}>
                {vista === "dia" ? "Día" : "Mes"}
              </th>
              {data.vendedores.map((v) => (
                <th
                  key={v.nombre_vendedor}
                  title={v.nit_vendedor ? `NIT ${v.nit_vendedor}` : undefined}
                  className={`max-w-[11rem] border-b border-border px-2 py-2 text-right align-bottom text-xs font-semibold ${
                    v.nombre_vendedor === SIN_ASIGNAR ? "text-text-muted" : "text-text-primary"
                  }`}
                >
                  {v.nombre_vendedor}
                </th>
              ))}
              <th className="border-b border-border px-2 py-2 text-right align-bottom text-xs font-semibold text-text-primary">
                Total
              </th>
            </tr>
          </thead>
          <tbody>
            {filas.map((fila) => {
              const esActual = fila.periodo === actual;
              return (
                <tr key={fila.periodo} className={esActual ? "font-semibold" : undefined}>
                  <td className={`${stickyCell} ${rowLine} whitespace-nowrap px-2 py-1.5 text-text-secondary`}>
                    {vista === "dia" ? dayLabel(fila.periodo) : shortMonthLabel(fila.periodo)}
                    {esActual && <span className="ml-1 text-xs font-semibold text-accent">{vista === "dia" ? "hoy" : "actual"}</span>}
                  </td>
                  {fila.celdas.map((celda, i) => (
                    <td
                      key={data.vendedores[i]?.nombre_vendedor ?? i}
                      title={facturasLabel(celda)}
                      className={`${rowLine} whitespace-nowrap px-2 py-1.5 text-right tabular-nums text-text-primary`}
                    >
                      {celda && celda.num_facturas > 0 ? formatMoneyFull(celda.total_ventas) : <span className="text-text-muted">—</span>}
                    </td>
                  ))}
                  <td
                    title={facturasLabel(fila.total)}
                    className={`${rowLine} whitespace-nowrap px-2 py-1.5 text-right font-semibold tabular-nums text-text-primary`}
                  >
                    {fila.total.num_facturas > 0 ? formatMoneyFull(fila.total.total_ventas) : <span className="font-normal text-text-muted">—</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="font-semibold">
              <td className={`${stickyCell} border-t border-border px-2 py-2 text-text-primary`}>Total</td>
              {data.vendedores.map((v) => (
                <td
                  key={v.nombre_vendedor}
                  title={facturasLabel(v)}
                  className="whitespace-nowrap border-t border-border px-2 py-2 text-right tabular-nums text-text-primary"
                >
                  {formatMoneyFull(v.total_ventas)}
                </td>
              ))}
              <td
                title={facturasLabel(data.totales)}
                className="whitespace-nowrap border-t border-border px-2 py-2 text-right tabular-nums text-text-primary"
              >
                {formatMoneyFull(data.totales.total_ventas)}
              </td>
            </tr>
            <tr className="text-xs text-text-muted">
              <td className={`${stickyCell} px-2 py-1`}>% del total</td>
              {data.vendedores.map((v) => (
                <td key={v.nombre_vendedor} className="px-2 py-1 text-right tabular-nums">
                  {v.porcentaje !== null ? `${v.porcentaje.toFixed(1)}%` : "—"}
                </td>
              ))}
              <td className="px-2 py-1 text-right tabular-nums">100%</td>
            </tr>
          </tfoot>
        </table>
      </div>
      {sinAsignar !== null && (
        <p className="mt-3 text-xs text-text-muted">
          “{SIN_ASIGNAR}” ({sinAsignar.toFixed(1)}%) son facturas guardadas sin vendedor, casi siempre hechas directo en
          SgHermes. Las del POS quedan a nombre del cajero que factura.
        </p>
      )}
    </>
  );
}
