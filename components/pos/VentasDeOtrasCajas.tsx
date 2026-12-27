"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAuthStore } from "@/lib/auth/store";
import { formatMoneyFull } from "@/lib/format/currency";
import { puedeTraerVenta, usePOSStore, type VentaAbierta } from "@/lib/pos/store";
import {
  INTERVALO_MS,
  listarVentasDeOtrasCajas,
  traerVenta,
  type VentaDeOtraCaja,
} from "@/lib/pos/ventasCompartidas";
import { nombreDeVenta, resumenDeVenta } from "@/components/pos/VentasAbiertas";
import { CLASE_ACCION_POS, CLASE_CONTADOR_CERO } from "./estilos";

/** "hace un momento", "hace 5 min", "hace 2 h". */
export function haceCuanto(iso: string, ahora: number = Date.now()): string {
  const ms = ahora - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 60_000) return "hace un momento";
  const minutos = Math.floor(ms / 60_000);
  if (minutos < 60) return `hace ${minutos} min`;
  return `hace ${Math.floor(minutos / 60)} h`;
}

function esVentaAbierta(valor: unknown): valor is VentaAbierta {
  const v = valor as VentaAbierta | null;
  return Boolean(
    v && typeof v.id === "string" && Array.isArray(v.cart) && v.customer && typeof v.customer.nit === "string",
  );
}

/** Ventas de otras cajeras agrupadas por cajera, en el orden en que llegaron. */
function porCajera(ventas: readonly VentaDeOtraCaja[]): [string, VentaDeOtraCaja[]][] {
  const grupos = new Map<string, VentaDeOtraCaja[]>();
  for (const venta of ventas) {
    const lista = grupos.get(venta.nombre_usuario) ?? [];
    lista.push(venta);
    grupos.set(venta.nombre_usuario, lista);
  }
  return [...grupos.entries()];
}

/**
 * Ventas en espera de las otras cajas, sólo para el admin: las ve con sus
 * productos y puede traer una a su caja para cobrarla. La venta sale de las
 * pestañas de la cajera y a ella le llega el aviso.
 */
export function VentasDeOtrasCajas(): JSX.Element | null {
  const role = useAuthStore((s) => s.role);
  const usuario = useAuthStore((s) => s.user);
  if (role !== "admin" || !usuario) return null;
  return <PanelVentasDeOtrasCajas usuario={usuario} />;
}

function PanelVentasDeOtrasCajas({ usuario }: { usuario: string }): JSX.Element {
  const [ventas, setVentas] = useState<VentaDeOtraCaja[] | null>(null);
  const [sinPc, setSinPc] = useState(false);
  const [abierto, setAbierto] = useState(false);
  const [trayendo, setTrayendo] = useState<string | null>(null);
  const [mensaje, setMensaje] = useState<{ texto: string; error: boolean } | null>(null);
  const botonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const cargar = useCallback(async (): Promise<void> => {
    try {
      const todas = await listarVentasDeOtrasCajas();
      setVentas(todas.filter((v) => v.usuario !== usuario && esVentaAbierta(v.venta)));
      setSinPc(false);
    } catch {
      // PC apagada, sin red o todavía con la versión anterior: se dice, y la
      // lista se queda con lo último que se leyó.
      setSinPc(true);
      setVentas((previas) => previas ?? []);
    }
  }, [usuario]);

  useEffect(() => {
    void cargar();
    const intervalo = setInterval(() => {
      if (document.visibilityState === "visible") void cargar();
    }, abierto ? 8_000 : INTERVALO_MS);
    return () => clearInterval(intervalo);
  }, [cargar, abierto]);

  useEffect(() => {
    if (!abierto) return;
    panelRef.current?.querySelector<HTMLElement>("button")?.focus();
    function alTeclado(e: KeyboardEvent): void {
      if (e.key === "Escape") {
        e.preventDefault();
        cerrar();
      }
    }
    window.addEventListener("keydown", alTeclado);
    return () => window.removeEventListener("keydown", alTeclado);
  }, [abierto]);

  function cerrar(): void {
    setAbierto(false);
    setMensaje(null);
    requestAnimationFrame(() => botonRef.current?.focus());
  }

  async function traer(item: VentaDeOtraCaja): Promise<void> {
    if (!puedeTraerVenta(usePOSStore.getState())) {
      setMensaje({
        texto: "Ya tienes 6 ventas abiertas. Cobra o descarta una antes de traer otra.",
        error: true,
      });
      return;
    }
    setTrayendo(item.venta_id);
    setMensaje(null);
    try {
      const traida = await traerVenta(item.venta_id);
      if (!esVentaAbierta(traida.venta) || !usePOSStore.getState().agregarVentaTraida(traida.venta)) {
        setMensaje({ texto: "La venta llegó incompleta; pídele a la cajera que la revise.", error: true });
        return;
      }
      setAbierto(false);
      setMensaje(null);
      requestAnimationFrame(() => document.getElementById("cart-product-search")?.focus());
    } catch (error) {
      setMensaje({
        texto: error instanceof Error ? error.message : "No se pudo traer la venta.",
        error: true,
      });
    } finally {
      setTrayendo(null);
      void cargar();
    }
  }

  const cantidad = ventas?.length ?? 0;

  return (
    <>
      <button
        ref={botonRef}
        type="button"
        onClick={() => setAbierto(true)}
        aria-haspopup="dialog"
        title={
          sinPc
            ? "Se ven con la PC del negocio encendida"
            : "Ventas en espera de las otras cajas"
        }
        className={`${CLASE_ACCION_POS} disabled:cursor-not-allowed disabled:opacity-50`}
      >
        <span>
          En espera<span className="sr-only lg:not-sr-only"> en otras cajas</span>
        </span>
        <span
          className={`rounded-full px-1.5 text-[11px] ${
            cantidad > 0 ? "bg-amber-400 text-slate-900" : CLASE_CONTADOR_CERO
          }`}
        >
          {cantidad}
        </span>
      </button>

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
            aria-labelledby="otras-cajas-titulo"
            className="max-h-[80dvh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-border bg-surface p-4 text-text-primary shadow-xl"
          >
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                <h2 id="otras-cajas-titulo" className="text-base font-bold">
                  Ventas en espera en otras cajas
                </h2>
                <p className="text-xs text-text-muted">
                  Al traer una venta pasa a tu caja para cobrarla y sale de la caja de la cajera.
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

            {sinPc && (
              <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
                No hay conexión con la PC del negocio; la lista puede no estar al día.
              </p>
            )}

            {ventas === null ? (
              <p className="text-sm text-text-muted">Cargando…</p>
            ) : ventas.length === 0 ? (
              <p className="text-sm text-text-muted">Ninguna otra caja tiene ventas en espera.</p>
            ) : (
              <div className="space-y-4">
                {porCajera(ventas).map(([cajera, suyas]) => (
                  <section key={cajera} aria-label={`Ventas de ${cajera}`}>
                    <h3 className="mb-1 text-xs font-bold uppercase tracking-wide text-text-muted">
                      {cajera}
                    </h3>
                    <ul className="space-y-2">
                      {suyas.map((item) => (
                        <li key={item.venta_id} className="rounded-xl border border-border p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0">
                              <p className="truncate text-sm font-semibold">
                                {nombreDeVenta(item.venta)}
                                {item.en_cobro ? (
                                  <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                                    Cobrando
                                  </span>
                                ) : item.activa ? (
                                  <span className="ml-2 rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-bold text-sky-800">
                                    En pantalla
                                  </span>
                                ) : null}
                              </p>
                              <p className="text-xs text-text-muted">
                                {resumenDeVenta(item.venta)} · {haceCuanto(item.actualizada_en)}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => void traer(item)}
                              disabled={trayendo !== null || item.en_cobro}
                              title={
                                item.en_cobro
                                  ? `${cajera} tiene el cobro abierto; el cliente quizá ya pagó.`
                                  : undefined
                              }
                              className="rounded-lg bg-primary px-3 py-1.5 text-xs font-bold text-primary-fg hover:opacity-90 disabled:opacity-50"
                            >
                              {trayendo === item.venta_id ? "Trayendo…" : "Traer a mi caja"}
                            </button>
                          </div>
                          {item.venta.cart.length > 0 && (
                            <details className="mt-2 text-xs">
                              <summary className="cursor-pointer text-text-muted">Ver productos</summary>
                              <ul className="mt-1 space-y-0.5">
                                {item.venta.cart.map((linea) => (
                                  <li key={linea.id} className="flex justify-between gap-3">
                                    <span className="truncate">
                                      {linea.candet} × {linea.product?.name ?? linea.product?.sku}
                                    </span>
                                    <span className="shrink-0 tabular-nums">
                                      {formatMoneyFull(linea.totdet)}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            </details>
                          )}
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
