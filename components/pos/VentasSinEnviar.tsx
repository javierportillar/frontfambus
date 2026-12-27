"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAuthStore } from "@/lib/auth/store";
import { EVENTO_PENDIENTES } from "@/lib/api/pos";
import { formatMoneyFull } from "@/lib/format/currency";
import {
  enviarPendiente,
  listarPendientes,
  REVISION_MS,
  type PendienteDeCaja,
} from "@/lib/pos/ventasPendientes";
import { CLASE_ACCION_POS, CLASE_CONTADOR_CERO } from "./estilos";

function total(p: PendienteDeCaja): number {
  return Number(p.venta.totals?.total ?? 0);
}

function esDeHoy(iso: string): boolean {
  return new Date(iso).toDateString() === new Date().toDateString();
}

const NOMBRE_DEL_PAGO: Record<string, string> = {
  EFECTIVO: "Efectivo",
  DATAFONO: "Datáfono",
  TRANSFERENCIA: "Transferencia",
  CREDITO: "Crédito",
};

function formasDePago(p: PendienteDeCaja): string {
  const metodos = (p.venta.payments ?? []).map((pago) => NOMBRE_DEL_PAGO[pago.method] ?? pago.method);
  return [...new Set(metodos)].join(" + ");
}

/**
 * Ventas ya cobradas en cualquier caja que no llegaron a SgHermes, sólo para el
 * admin: las ve desde su PC y las envía. La factura sale a nombre de quien
 * vendió. En la caja es un botón; en Facturas, un aviso que sólo sale si hay.
 */
export function VentasSinEnviar({
  tenant,
  forma = "boton",
  onEnviada,
}: {
  tenant: string;
  forma?: "boton" | "aviso";
  onEnviada?: () => void;
}): JSX.Element | null {
  const role = useAuthStore((s) => s.role);
  if (role !== "admin") return null;
  return <PanelSinEnviar key={tenant} tenant={tenant} forma={forma} onEnviada={onEnviada} />;
}

function PanelSinEnviar({
  tenant,
  forma,
  onEnviada,
}: {
  tenant: string;
  forma: "boton" | "aviso";
  onEnviada?: () => void;
}): JSX.Element | null {
  const [ventas, setVentas] = useState<PendienteDeCaja[] | null>(null);
  const [problema, setProblema] = useState<"sin-lista" | "sin-pc" | null>(null);
  const [abierto, setAbierto] = useState(false);
  const [enviando, setEnviando] = useState<string | null>(null);
  const [mensaje, setMensaje] = useState<{ texto: string; error: boolean } | null>(null);
  const botonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const cargar = useCallback(async (): Promise<void> => {
    try {
      const lista = await listarPendientes(tenant);
      setVentas(lista.ventas);
      setProblema(lista.confirmadas ? null : "sin-pc");
    } catch {
      // Se queda con lo último que se leyó y se dice.
      setProblema("sin-lista");
    }
  }, [tenant]);

  useEffect(() => {
    void cargar();
    const siSeVe = (): void => {
      if (document.visibilityState === "visible") void cargar();
    };
    const intervalo = setInterval(siSeVe, abierto ? 15_000 : REVISION_MS);
    window.addEventListener(EVENTO_PENDIENTES, siSeVe);
    return () => {
      clearInterval(intervalo);
      window.removeEventListener(EVENTO_PENDIENTES, siSeVe);
    };
  }, [cargar, abierto]);

  const cerrar = useCallback((): void => {
    setAbierto(false);
    setMensaje(null);
    requestAnimationFrame(() => botonRef.current?.focus());
  }, []);

  useEffect(() => {
    if (!abierto) return;
    panelRef.current?.querySelector<HTMLElement>("button")?.focus();
    function alTeclado(e: KeyboardEvent): void {
      if (e.key !== "Escape") return;
      e.preventDefault();
      cerrar();
    }
    window.addEventListener("keydown", alTeclado);
    return () => window.removeEventListener("keydown", alTeclado);
  }, [abierto, cerrar]);

  async function enviar(p: PendienteDeCaja): Promise<void> {
    setEnviando(p.venta_id);
    setMensaje(null);
    try {
      const { documento, cajero } = await enviarPendiente(tenant, p.venta_id);
      setVentas((previas) => (previas ?? []).filter((v) => v.venta_id !== p.venta_id));
      setMensaje({
        texto: `${formatMoneyFull(total(p))} quedó en SgHermes como ${documento}${cajero ? `, vendió ${cajero}` : ""}.`,
        error: false,
      });
      onEnviada?.();
    } catch (error) {
      setMensaje({
        texto: error instanceof Error ? error.message : "No se pudo enviar la venta.",
        error: true,
      });
    } finally {
      setEnviando(null);
      void cargar();
    }
  }

  const lista = ventas ?? [];
  const cantidad = lista.length;
  const suma = lista.reduce((acumulado, p) => acumulado + total(p), 0);
  if (forma === "aviso" && cantidad === 0 && !abierto) return null;

  return (
    <>
      {forma === "aviso" ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-950">
          <p>
            <strong>
              {cantidad === 1
                ? "1 venta cobrada no llegó a SgHermes"
                : `${cantidad} ventas cobradas no llegaron a SgHermes`}
            </strong>{" "}
            ({formatMoneyFull(suma)}).{" "}
            {cantidad === 1
              ? "No sale en esta lista hasta que se envíe."
              : "No salen en esta lista hasta que se envíen."}
          </p>
          <button
            ref={botonRef}
            type="button"
            onClick={() => setAbierto(true)}
            aria-haspopup="dialog"
            className="rounded-lg bg-rose-700 px-3 py-1.5 font-bold text-white hover:bg-rose-800"
          >
            Ver y enviar
          </button>
        </div>
      ) : (
        <button
          ref={botonRef}
          type="button"
          onClick={() => setAbierto(true)}
          aria-haspopup="dialog"
          title="Ventas cobradas en cualquier caja que no llegaron a SgHermes"
          className={CLASE_ACCION_POS}
        >
          <span>
            Sin enviar<span className="sr-only lg:not-sr-only"> a SgHermes</span>
          </span>
          <span
            className={`rounded-full px-1.5 text-[11px] ${
              cantidad > 0 ? "bg-rose-600 text-white" : CLASE_CONTADOR_CERO
            }`}
          >
            {ventas === null && problema ? "?" : cantidad}
          </span>
        </button>
      )}

      {abierto && createPortal(
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-16"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) cerrar();
          }}
        >
          <div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="sin-enviar-titulo"
            className="max-h-[80dvh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-border bg-surface p-4 text-text-primary shadow-xl"
          >
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                <h2 id="sin-enviar-titulo" className="text-base font-bold">
                  Ventas cobradas sin enviar a SgHermes
                </h2>
                <p className="text-xs text-text-muted">
                  {cantidad > 0 && (
                    <strong className="text-text-primary">
                      {cantidad} por {formatMoneyFull(suma)}.{" "}
                    </strong>
                  )}
                  Son de todas las cajas. La factura sale a nombre de quien vendió y, si la
                  envías el mismo día, con la hora en que se cobró.
                </p>
              </div>
              <button
                type="button"
                onClick={cerrar}
                className="rounded-lg border border-border px-2 py-1 text-xs font-semibold hover:bg-surface-alt"
              >
                Cerrar
              </button>
            </div>

            {mensaje && (
              <p
                role={mensaje.error ? "alert" : "status"}
                className={`mb-3 rounded-lg px-3 py-2 text-xs font-semibold ${
                  mensaje.error ? "bg-rose-50 text-rose-800" : "bg-emerald-50 text-emerald-800"
                }`}
              >
                {mensaje.texto}
              </p>
            )}

            {problema && (
              <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
                {problema === "sin-pc"
                  ? "La PC del negocio no responde: alguna puede haber entrado ya. Se podrán enviar cuando vuelva, sin riesgo de duplicarlas."
                  : "No se pudo actualizar la lista; puede no estar al día."}
              </p>
            )}

            {ventas === null ? (
              <p className="text-sm text-text-muted">{problema ? "Sin datos por ahora." : "Cargando…"}</p>
            ) : cantidad === 0 ? (
              <p className="text-sm text-text-muted">
                Ninguna caja reporta ventas sin enviar. Una caja las reporta al abrir o recargar el Punto de Venta, con internet.
              </p>
            ) : (
              <ul className="space-y-2">
                {lista.map((p) => (
                  <li
                    key={p.venta_id}
                    data-testid={`sin-enviar-${p.venta_id}`}
                    className="rounded-xl border border-border p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-bold">
                          {formatMoneyFull(total(p))}
                          <span className="ml-2 text-xs font-normal text-text-muted">
                            {new Date(p.venta.createdAt).toLocaleString("es-CO", {
                              dateStyle: "short",
                              timeStyle: "short",
                            })}
                          </span>
                        </p>
                        <p className="text-xs text-text-secondary">
                          {[
                            p.venta.cashier || p.nombre_usuario,
                            p.venta.customer?.name || "Consumidor Final",
                            formasDePago(p),
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void enviar(p)}
                        disabled={enviando !== null}
                        className="rounded-lg bg-primary px-3 py-1.5 text-xs font-bold text-primary-fg hover:opacity-90 disabled:opacity-50"
                      >
                        {enviando === p.venta_id ? "Enviando…" : "Enviar a SgHermes"}
                      </button>
                    </div>
                    <ul className="mt-2 space-y-0.5 text-xs">
                      {p.venta.items.map((item, i) => (
                        <li key={item.id ?? i} className="flex justify-between gap-3">
                          <span className="truncate">
                            {item.candet} × {item.product?.name ?? item.product?.sku}
                          </span>
                          <span className="shrink-0 tabular-nums">
                            {formatMoneyFull(Number(item.totdet ?? 0))}
                          </span>
                        </li>
                      ))}
                    </ul>
                    {!esDeHoy(p.venta.createdAt) && (
                      <p className="mt-2 text-xs font-semibold text-amber-900">
                        Se cobró otro día: la factura quedará con la fecha de hoy y la hora del cobro en las observaciones.
                      </p>
                    )}
                    {p.venta.syncError && (
                      <p className="mt-2 rounded-lg bg-rose-500/10 px-2 py-1 text-xs text-rose-800">
                        Último intento en la caja: {p.venta.syncError}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
