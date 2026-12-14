"use client";

import { useId, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { usePOSStore } from "@/lib/pos/store";
import { formatMoneyFull } from "@/lib/format/currency";

const formatoCantidad = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 });

/**
 * Una pistola escribe el código entero en pocos milisegundos y cierra con
 * Enter. Un Enter que llega justo después de caracteres es de la pistola, no
 * del cajero: no debe elegir una opción de este diálogo por él.
 */
const ENTER_DE_PISTOLA_MS = 150;

/**
 * Pregunta qué hacer cuando se agrega un producto que ya está en la venta:
 * sumar a la cantidad de la línea existente o agregarlo como otra línea
 * (productos como GEIKO no se venden por unidad: cada línea lleva su valor).
 *
 * Teclado: Enter elige la opción marcada (Sumar, al abrir), ← → o Tab
 * cambian de opción y Esc cancela sin agregar nada.
 */
export function DuplicateLineDialog(): JSX.Element | null {
  const pending = usePOSStore((s) => s.pendingDuplicate);
  const cart = usePOSStore((s) => s.cart);
  const resolveDuplicate = usePOSStore((s) => s.resolveDuplicate);
  const titleId = useId();
  const descId = useId();

  const dialogRef = useRef<HTMLDialogElement>(null);
  const sumarRef = useRef<HTMLButtonElement>(null);
  const nuevaRef = useRef<HTMLButtonElement>(null);
  const ultimaTeclaRef = useRef(0);

  const abierto = pending !== null;

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!abierto || !dialog) return;
    if (!dialog.open) dialog.showModal();
    ultimaTeclaRef.current = 0;
    sumarRef.current?.focus();
    return () => {
      // Al cerrar, volver al buscador del carrito para seguir escaneando.
      document.getElementById("cart-product-search")?.focus();
    };
  }, [abierto]);

  if (!pending) return null;

  const lineas = cart.filter((item) => item.product.sku === pending.product.sku);
  const ultima = lineas[lineas.length - 1];
  const unidad = pending.product.unit?.trim() || "UND";
  const cantidadAlSumar = (ultima?.candet ?? 0) + pending.quantity;

  function elegir(modo: "merge" | "new" | null): void {
    dialogRef.current?.close();
    resolveDuplicate(modo);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLDialogElement>): void {
    const ahora = performance.now();
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // Nada se escribe aquí: son teclas de la pistola o un descuido.
      ultimaTeclaRef.current = ahora;
      e.preventDefault();
      return;
    }
    if (e.key === "Enter" && ahora - ultimaTeclaRef.current < ENTER_DE_PISTOLA_MS) {
      e.preventDefault();
      return;
    }
    if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault();
      sumarRef.current?.focus();
    } else if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault();
      nuevaRef.current?.focus();
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={descId}
      className="fixed inset-0 z-[60] m-auto w-[94vw] max-w-lg overflow-hidden rounded-2xl border border-border/80 bg-surface p-0 text-text-primary shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-sm animate-in fade-in zoom-in-95 duration-150"
      onCancel={(e) => {
        e.preventDefault();
        elegir(null);
      }}
      onKeyDown={handleKeyDown}
    >
      <div className="border-b border-border bg-surface-alt px-5 py-4">
        <h2 id={titleId} className="text-base font-bold leading-tight text-text-primary">
          Este producto ya está en la venta
        </h2>
        <div id={descId} className="mt-2 flex min-w-0 items-center gap-2">
          <span className="shrink-0 rounded bg-surface px-1.5 py-0.5 font-mono text-[11px] font-bold text-text-secondary">
            {pending.product.sku}
          </span>
          <span className="min-w-0 truncate text-sm font-semibold text-text-primary">
            {pending.product.name}
          </span>
        </div>
        <ul className="mt-2 space-y-0.5 text-xs text-text-muted">
          {lineas.map((item, idx) => (
            <li key={item.id}>
              {lineas.length > 1 ? `Línea ${idx + 1}: ` : "En la venta: "}
              <span className="font-semibold text-text-secondary">
                {formatoCantidad.format(item.candet)} {unidad}
              </span>{" "}
              × {formatMoneyFull(item.valuni)}
            </li>
          ))}
        </ul>
      </div>

      <div className="grid gap-3 p-5 sm:grid-cols-2">
        <button
          ref={sumarRef}
          type="button"
          onClick={() => elegir("merge")}
          className="flex flex-col items-start gap-1 rounded-xl border-2 border-border bg-surface px-4 py-3 text-left hover:border-primary/60 focus:border-primary focus:bg-primary/5 focus:outline-none focus:ring-2 focus:ring-primary/20"
        >
          <span className="text-sm font-bold text-text-primary">Sumar a la cantidad</span>
          <span className="text-xs text-text-muted">
            {lineas.length > 1 ? "La última línea" : "La línea"} queda en{" "}
            <span className="font-semibold text-text-secondary">
              {formatoCantidad.format(cantidadAlSumar)} {unidad}
            </span>
          </span>
        </button>
        <button
          ref={nuevaRef}
          type="button"
          onClick={() => elegir("new")}
          className="flex flex-col items-start gap-1 rounded-xl border-2 border-border bg-surface px-4 py-3 text-left hover:border-primary/60 focus:border-primary focus:bg-primary/5 focus:outline-none focus:ring-2 focus:ring-primary/20"
        >
          <span className="text-sm font-bold text-text-primary">Agregar como línea nueva</span>
          <span className="text-xs text-text-muted">
            Otra línea con su propia cantidad y valor
          </span>
        </button>
      </div>

      <div className="flex items-center justify-between gap-3 border-t border-border bg-surface-alt px-5 py-3">
        <p className="text-[11px] text-text-muted">
          <kbd className="rounded border border-border bg-surface px-1 font-mono">Enter</kbd> elige ·{" "}
          <kbd className="rounded border border-border bg-surface px-1 font-mono">←</kbd>{" "}
          <kbd className="rounded border border-border bg-surface px-1 font-mono">→</kbd> cambian ·{" "}
          <kbd className="rounded border border-border bg-surface px-1 font-mono">Esc</kbd> cancela
        </p>
        <button
          type="button"
          onClick={() => elegir(null)}
          className="rounded-lg px-3 py-1.5 text-xs font-semibold text-text-muted hover:bg-surface hover:text-text-primary"
        >
          Cancelar
        </button>
      </div>
    </dialog>
  );
}
