"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { DragEvent, KeyboardEvent } from "react";
import { calculateCartTotals } from "@/lib/pos/calculations";
import { formatMoneyFull } from "@/lib/format/currency";
import {
  MAX_VENTAS_ABIERTAS,
  usePOSStore,
  ventasConActiva,
  ventaVacia,
  type VentaAbierta,
} from "@/lib/pos/store";
import { DEFAULT_CUSTOMER } from "@/lib/pos/types";

/** Tipo de dato del arrastre de una línea del carrito hacia otra venta. */
export const MIME_LINEA = "application/x-pos-linea";

/** Nombre corto de la venta: el cliente si ya lo tiene, si no "Venta N". */
export function nombreDeVenta(venta: Pick<VentaAbierta, "numero" | "customer">): string {
  return venta.customer.nit === DEFAULT_CUSTOMER.nit ? `Venta ${venta.numero}` : venta.customer.name;
}

export function resumenDeVenta(venta: Pick<VentaAbierta, "cart">): string {
  if (venta.cart.length === 0) return "Vacía";
  const total = calculateCartTotals(venta.cart).total;
  const lineas = venta.cart.length;
  return `${lineas} ${lineas === 1 ? "producto" : "productos"} · ${formatMoneyFull(total)}`;
}

function enfocarBuscador(): void {
  // Tras cambiar de venta el cajero sigue escaneando en la venta visible.
  requestAnimationFrame(() => document.getElementById("cart-product-search")?.focus());
}

function esArrastreDeLinea(e: DragEvent): boolean {
  return Array.from(e.dataTransfer.types).includes(MIME_LINEA);
}

/** Id del elemento pestaña de una venta (el panel del carrito lo referencia). */
export function idPestanaVenta(ventaId: string): string {
  return `pos-pestana-${ventaId}`;
}

/**
 * Pestañas de las ventas abiertas de la caja.
 *
 * - La venta visible es la que recibe la pistola, el buscador y F9 (cobrar).
 * - Las demás quedan en espera tal cual, con su cliente y sus productos.
 * - Una línea se pasa a otra venta con su botón "Mover" o arrastrándola por
 *   el asa hasta la pestaña (o hasta "Nueva venta" para separar la cuenta).
 * - F2 abre una venta nueva.
 */
export function VentasAbiertas(): JSX.Element {
  const ventasGuardadas = usePOSStore((s) => s.ventas);
  const ventaActivaId = usePOSStore((s) => s.ventaActivaId);
  const cart = usePOSStore((s) => s.cart);
  const customer = usePOSStore((s) => s.customer);
  const documentType = usePOSStore((s) => s.documentType);
  const ultimoDestino = usePOSStore((s) => s.ultimoDestino);
  const nuevaVenta = usePOSStore((s) => s.nuevaVenta);
  const cambiarVenta = usePOSStore((s) => s.cambiarVenta);
  const descartarVenta = usePOSStore((s) => s.descartarVenta);
  const moverLinea = usePOSStore((s) => s.moverLinea);
  const cobros = usePOSStore((s) => s.cobros);

  const ventas = useMemo(
    () =>
      ventasConActiva({ ventas: ventasGuardadas, ventaActivaId, cart, customer, documentType }),
    [ventasGuardadas, ventaActivaId, cart, customer, documentType],
  );

  const [porDescartar, setPorDescartar] = useState<string | null>(null);
  const [arrastrando, setArrastrando] = useState(false);
  const [sobre, setSobre] = useState<string | null>(null);
  const [resaltada, setResaltada] = useState<string | null>(null);
  const pestanasRef = useRef<HTMLDivElement>(null);

  // La pestaña que recibe productos movidos parpadea un momento.
  useEffect(() => {
    if (!ultimoDestino) return;
    setResaltada(ultimoDestino.ventaId);
    const t = window.setTimeout(() => setResaltada(null), 1500);
    return () => window.clearTimeout(t);
  }, [ultimoDestino]);

  // La pestaña visible siempre a la vista (con muchas ventas la tira hace scroll).
  useEffect(() => {
    document
      .getElementById(idPestanaVenta(ventaActivaId))
      ?.scrollIntoView?.({ block: "nearest", inline: "center" });
    // cart.length: la pestaña se ensancha al pasar de "Vacía" a tener productos.
  }, [ventaActivaId, cart.length]);

  // Mientras se arrastra una línea, las pestañas muestran dónde soltarla.
  useEffect(() => {
    const inicio = (e: globalThis.DragEvent): void => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes(MIME_LINEA)) {
        setArrastrando(true);
      }
    };
    const fin = (): void => {
      setArrastrando(false);
      setSobre(null);
    };
    document.addEventListener("dragstart", inicio);
    document.addEventListener("dragend", fin);
    document.addEventListener("drop", fin);
    return () => {
      document.removeEventListener("dragstart", inicio);
      document.removeEventListener("dragend", fin);
      document.removeEventListener("drop", fin);
    };
  }, []);

  const lleno = ventas.length >= MAX_VENTAS_ABIERTAS;
  const soloUnaVacia = ventas.length === 1 && ventaVacia(ventas[0]!);
  const ventaPorDescartar = ventas.find((v) => v.id === porDescartar) ?? null;

  function abrirNueva(): void {
    setPorDescartar(null);
    if (nuevaVenta()) enfocarBuscador();
  }

  function irA(ventaId: string): void {
    setPorDescartar(null);
    cambiarVenta(ventaId);
    enfocarBuscador();
  }

  function pedirDescartar(venta: VentaAbierta): void {
    if (ventaVacia(venta)) {
      descartarVenta(venta.id);
      enfocarBuscador();
      return;
    }
    setPorDescartar(venta.id);
  }

  function confirmarDescartar(): void {
    if (!porDescartar) return;
    descartarVenta(porDescartar);
    setPorDescartar(null);
    enfocarBuscador();
  }

  // Flechas entre pestañas (patrón WAI-ARIA de tabs con activación manual).
  function alTeclear(e: KeyboardEvent<HTMLButtonElement>, indice: number): void {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") {
      return;
    }
    e.preventDefault();
    const botones = pestanasRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    if (!botones?.length) return;
    const ultimo = botones.length - 1;
    const destino =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? ultimo
          : e.key === "ArrowRight"
            ? (indice + 1) % botones.length
            : (indice - 1 + botones.length) % botones.length;
    botones[destino]?.focus();
  }

  function soltarEn(e: DragEvent, destinoId: string | null): void {
    if (!esArrastreDeLinea(e)) return;
    e.preventDefault();
    const lineaId = e.dataTransfer.getData(MIME_LINEA);
    setSobre(null);
    setArrastrando(false);
    if (lineaId) moverLinea(lineaId, destinoId);
  }

  function permitirSoltar(e: DragEvent, destinoId: string): void {
    if (!esArrastreDeLinea(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (sobre !== destinoId) setSobre(destinoId);
  }

  return (
    <div className="min-w-0 flex-1">
      <div
        ref={pestanasRef}
        role="tablist"
        aria-label="Ventas abiertas"
        className="-mb-px flex min-w-0 items-end gap-1 overflow-x-auto"
      >
        {ventas.map((venta, indice) => {
          const activa = venta.id === ventaActivaId;
          const nombre = nombreDeVenta(venta);
          // A medio cobrar: abrir la pestaña vuelve a su cobro, y no recibe
          // líneas (cambiaría el total que se está cobrando o verificando).
          const enCobro = cobros.includes(venta.id);
          const aceptaLineas = !activa && !enCobro;
          const destinoPosible = arrastrando && aceptaLineas;
          const enEspera = !activa && venta.cart.length > 0;
          return (
            <div
              key={venta.id}
              onDragOver={aceptaLineas ? (e) => permitirSoltar(e, venta.id) : undefined}
              onDragLeave={() => setSobre((s) => (s === venta.id ? null : s))}
              onDrop={aceptaLineas ? (e) => soltarEn(e, venta.id) : undefined}
              className={`group relative flex max-w-[15rem] shrink-0 items-stretch rounded-t-xl border transition-colors ${
                activa
                  ? "border-border border-b-surface bg-surface"
                  : "border-transparent bg-surface-alt hover:bg-surface-alt/70"
              } ${destinoPosible ? "border-dashed !border-primary/60" : ""} ${
                sobre === venta.id ? "!bg-primary/10" : ""
              } ${resaltada === venta.id ? "ring-2 ring-emerald-500/60" : ""}`}
            >
              {activa && (
                <span aria-hidden="true" className="absolute inset-x-2 top-0 h-0.5 rounded-full bg-primary" />
              )}
              <button
                type="button"
                role="tab"
                id={idPestanaVenta(venta.id)}
                aria-selected={activa}
                aria-controls="pos-venta-panel"
                tabIndex={activa ? 0 : -1}
                onClick={() => irA(venta.id)}
                onKeyDown={(e) => alTeclear(e, indice)}
                title={
                  enCobro && !activa
                    ? `${nombre} — cobro en espera: ábrela para terminar de cobrar`
                    : `${nombre} — ${resumenDeVenta(venta)}`
                }
                className="min-w-0 py-1.5 pl-3 pr-1 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                <span
                  className={`flex items-center gap-1.5 truncate text-xs font-bold ${
                    activa ? "text-text-primary" : "text-text-secondary"
                  }`}
                >
                  {enEspera && (
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${enCobro ? "bg-primary" : "bg-amber-500"}`}
                      aria-hidden="true"
                    />
                  )}
                  <span className="truncate">{nombre}</span>
                  {enEspera && (
                    <span className="sr-only">{enCobro ? "(cobro en espera)" : "(en espera)"}</span>
                  )}
                </span>
                <span className="block truncate text-[11px] tabular-nums text-text-muted">
                  {destinoPosible
                    ? "Soltar aquí"
                    : enCobro && !activa
                      ? `En cobro · ${resumenDeVenta(venta)}`
                      : resumenDeVenta(venta)}
                </span>
              </button>
              {!soloUnaVacia && (
                <button
                  type="button"
                  onClick={() => pedirDescartar(venta)}
                  aria-label={`Descartar ${nombre}`}
                  title="Descartar esta venta (no se factura)"
                  className="flex h-9 w-9 shrink-0 items-center justify-center self-center rounded-md text-sm leading-none max-lg:text-lg lg:mr-1 lg:h-auto lg:w-auto lg:px-1.5 lg:py-1 text-text-muted hover:bg-rose-50 hover:text-rose-600"
                >
                  ×
                </button>
              )}
            </div>
          );
        })}

        <button
          type="button"
          onClick={abrirNueva}
          disabled={lleno}
          onDragOver={(e) => permitirSoltar(e, "nueva")}
          onDragLeave={() => setSobre((s) => (s === "nueva" ? null : s))}
          onDrop={(e) => soltarEn(e, null)}
          title={
            lleno
              ? `Máximo ${MAX_VENTAS_ABIERTAS} ventas abiertas: cobra o descarta una`
              : "Abrir otra venta; la actual queda en espera (F2)"
          }
          className={`mb-1 ml-1 flex shrink-0 items-center gap-1.5 self-center rounded-lg border px-3 py-2 text-xs font-bold lg:px-2.5 lg:py-1.5 transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
            arrastrando
              ? "border-dashed border-primary/60 text-primary"
              : "border-border text-primary hover:border-primary/50 hover:bg-surface-alt"
          } ${sobre === "nueva" ? "bg-primary/10" : "bg-surface"}`}
        >
          <span aria-hidden="true">+</span>
          <span>{arrastrando ? "Separar en venta nueva" : "Nueva venta"}</span>
          <kbd className="hidden rounded border border-border bg-surface-alt px-1 font-mono text-[10px] text-text-muted lg:inline">
            F2
          </kbd>
        </button>
      </div>

      {ventaPorDescartar && (
        <div
          role="alertdialog"
          aria-labelledby="pos-descartar-titulo"
          className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-300 bg-rose-50 px-3 py-2"
        >
          <p id="pos-descartar-titulo" className="text-xs font-semibold text-rose-800">
            ¿Descartar {nombreDeVenta(ventaPorDescartar)} ({resumenDeVenta(ventaPorDescartar)})? No
            se factura y los productos salen de la caja.
            {cobros.includes(ventaPorDescartar.id) && " Su cobro en espera también se cancela."}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              // La opción segura recibe el foco: un Enter de más no borra la venta.
              autoFocus
              onClick={() => setPorDescartar(null)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setPorDescartar(null);
              }}
              className="rounded-lg border border-border bg-surface px-2.5 py-1 text-xs font-bold text-text-secondary"
            >
              Conservar
            </button>
            <button
              type="button"
              onClick={confirmarDescartar}
              className="rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-bold text-white hover:bg-rose-700"
            >
              Descartar venta
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
