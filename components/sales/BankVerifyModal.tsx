"use client";

import { useEffect, useState } from "react";
import type { BankCandidato, VentaVerificada } from "@/lib/erp/bank";
import { BankDiagnosticoPanel } from "@/components/sales/BankDiagnosticoPanel";
import {
  formatSpanishLongDate,
  formatoDuracionVerificacion,
  LABELS_POR_PASO,
} from "@/lib/erp/bankPresentation";
import { formatMoneyFull } from "@/lib/format/currency";
import type { EstadoSesion } from "@/components/sales/useColaVerificacion";

/**
 * Etapas que publica el nodo mientras raspa. `pct` es el umbral que marca la
 * etapa como cumplida; el orden es el del scrape.
 */
const ETAPAS: ReadonlyArray<{ paso: string; pct: number; label: string }> = [
  { paso: "credencial_lista", pct: 10, label: "Preparando credencial" },
  { paso: "navegador_abierto", pct: 20, label: "Abriendo navegador" },
  { paso: "escribiendo_credenciales", pct: 25, label: "Ingresando credenciales" },
  { paso: "validando_acceso", pct: 35, label: "Validando acceso en el banco" },
  { paso: "sesion_iniciada", pct: 45, label: "Sesión del banco iniciada" },
  { paso: "cuenta_abierta", pct: 65, label: "Cuenta encontrada" },
  { paso: "movimientos_leidos", pct: 85, label: "Movimientos leídos" },
  { paso: "buscando_el_pago", pct: 95, label: "Buscando el pago" },
  { paso: "listo", pct: 100, label: "Listo" },
];

export interface BankVerifyModalProps {
  open: boolean;
  onClose: () => void;
  /** Importe exacto a buscar en la cuenta del banco. */
  valor: number;
  /** Total de la factura si difiere del valor a verificar (pago mixto). */
  totalFactura?: number;
  /** Día a consultar (`AAAA-MM-DD`). */
  fecha: string;
  /** Identificación de la venta, sólo para el encabezado. */
  referencia: string;
  /** Estado de la cola para esta factura. `undefined` = todavía no se pidió. */
  sesion?: EstadoSesion;
  /** Resultado guardado previamente en Supabase (visible desde cualquier dispositivo). */
  verificada?: VentaVerificada | null;
  /** 1 = se está corriendo; 2 = primera en espera; `null` = no está en la cola. */
  posicion: number | null;
  /** Cuántas verificaciones hay en la cola en total. */
  total: number;
  /** Encola la verificación de esta factura. */
  onVerificar: () => void;
  /** Inicia inmediatamente esta verificación, desplazando procesos previos colgados. */
  onForzar?: () => void;
  /** Cancela la verificación o la quita de la cola. */
  onCancelar?: () => void;
}

/**
 * Verificación de un pago **para una venta que ya existe**.
 *
 * Es presentacional a propósito: el estado (job, etapa, cola) lo lleva
 * `useColaVerificacion` en la página. Así, cerrar esta factura y abrir otra no
 * pierde el progreso, y el nodo nunca recibe dos scrapes a la vez — el segundo
 * espera su turno en vez de fallar contra el turno de sesión.
 */
export function BankVerifyModal({
  open,
  onClose,
  valor,
  totalFactura,
  fecha,
  referencia,
  sesion,
  verificada,
  posicion,
  total,
  onVerificar,
  onForzar,
  onCancelar,
}: BankVerifyModalProps): JSX.Element | null {
  const enCola = sesion?.estado === "en_cola" || (sesion === undefined && posicion !== null && posicion > 1);
  const corriendo =
    sesion?.estado === "consultando" || sesion?.estado === "esperando_otp";
  const pct = Math.max(0, Math.min(100, sesion?.pct ?? 0));
  const etapaActual = ETAPAS.reduce(
    (indice, etapa, i) => (pct >= etapa.pct ? i : indice),
    -1,
  );
  const candidatoGuardado: BankCandidato | null =
    !sesion && verificada?.estado === "verificado"
      ? {
          id: verificada.job_id || `${verificada.cod_clase}-${verificada.num_documento}`,
          valor: verificada.valor,
          pagadorNombre: verificada.pagador,
          referencia: verificada.referencia,
          fecha: verificada.fecha_movimiento || verificada.fecha_venta,
        }
      : null;
  const candidato: BankCandidato | null =
    sesion?.estado === "resuelto"
      ? (sesion.candidato ?? null)
      : candidatoGuardado;
  const duracionConfirmada =
    sesion?.estado === "resuelto"
      ? sesion.duracionSegundos
      : !sesion && verificada?.estado === "verificado"
        ? (verificada.duracion_segundos ?? undefined)
        : undefined;
  const ambiguos: BankCandidato[] =
    sesion?.estado === "ambiguo" ? (sesion.candidatos ?? []) : [];

  const [segundosTranscurridos, setSegundosTranscurridos] = useState(0);

  useEffect(() => {
    if (!open || !corriendo) {
      setSegundosTranscurridos(0);
      return;
    }
    const inicio = sesion?.iniciadoAt ?? Date.now();
    setSegundosTranscurridos(
      Math.max(0, Math.floor((Date.now() - inicio) / 1000)),
    );

    const intervalo = setInterval(() => {
      setSegundosTranscurridos(
        Math.max(0, Math.floor((Date.now() - inicio) / 1000)),
      );
    }, 1000);

    return () => clearInterval(intervalo);
  }, [open, corriendo, sesion?.iniciadoAt]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="presentation"
      onClick={() => {
        if (!corriendo) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="bank-verify-title"
        data-testid="bank-verify-modal"
        className="ops-readable w-full max-w-md space-y-3 rounded-2xl border border-border bg-surface p-4 text-text-primary shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="bank-verify-title" className="text-base font-bold">
              Verificar pago
            </h2>
            <p className="text-xs text-text-muted">
              {referencia} ·{" "}
              {totalFactura && totalFactura !== valor
                ? `Transferencia: ${formatMoneyFull(valor)} (Factura: ${formatMoneyFull(totalFactura)})`
                : formatMoneyFull(valor)}{" "}
              · {formatSpanishLongDate(fecha) || fecha}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="rounded-lg border border-border px-2 py-1 text-xs font-bold text-text-secondary hover:bg-surface-alt"
          >
            ✕
          </button>
        </div>

        {sesion?.estado === "fallido" && (
          <div
            role="alert"
            className="space-y-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs font-medium text-rose-950"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="font-semibold text-rose-900">
                {sesion.error ?? "La consulta al banco falló."}
              </p>
              {sesion.duracionSegundos !== undefined && (
                <span className="shrink-0 font-mono text-[11px] text-rose-800/80">
                  ⏱️ {formatoDuracionVerificacion(sesion.duracionSegundos)}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={onVerificar}
                className="rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-800 transition-colors shadow-xs"
              >
                🔄 Reintentar verificación
              </button>
              {onCancelar && (
                <button
                  type="button"
                  onClick={onCancelar}
                  className="rounded-lg border border-rose-300 bg-white/70 px-2.5 py-1 text-xs font-bold text-rose-900 hover:bg-white transition-colors"
                >
                  ✕ Limpiar estado
                </button>
              )}
            </div>
            <BankDiagnosticoPanel
              diagnostico={sesion.diagnostico}
              falloPrevio={sesion.ultimoFallo}
            />
          </div>
        )}

        {enCola && (
          <div
            role="status"
            data-testid="bank-verify-en-cola"
            className="space-y-2 rounded-xl border border-sky-500/30 bg-sky-500/10 p-3 text-xs font-medium text-sky-950"
          >
            <p>
              Hay otra verificación en curso. Esta va a arrancar sola cuando
              termine — no hace falta que vuelvas a tocar nada.
            </p>
            {posicion !== null && (
              <p className="font-bold">
                Posición {posicion} de {Math.max(total, posicion)}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {onForzar && (
                <button
                  type="button"
                  onClick={onForzar}
                  className="rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-black text-white hover:bg-sky-800 transition-colors shadow-xs"
                >
                  ⚡ Iniciar esta verificación ahora
                </button>
              )}
              {onCancelar && (
                <button
                  type="button"
                  onClick={onCancelar}
                  className="rounded-lg border border-sky-300 bg-white/70 px-2.5 py-1 text-xs font-bold text-sky-900 hover:bg-white transition-colors"
                >
                  ✕ Quitar de la cola
                </button>
              )}
            </div>
          </div>
        )}

        {corriendo && (
          <div className="space-y-2" data-testid="bank-verify-progreso">
            <div className="h-2 w-full overflow-hidden rounded-full bg-surface-alt">
              <div
                className="h-full rounded-full bg-primary transition-all duration-500"
                style={{ width: `${pct}%` }}
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <p role="status" className="text-xs font-semibold">
                {sesion?.paso === "esperando_otp"
                  ? "El banco pide un código: ingrésalo en la consola del nodo."
                  : (sesion?.paso && LABELS_POR_PASO[sesion.paso]) ||
                    ETAPAS[etapaActual]?.label ||
                    "Consultando el banco…"}
                <span className="ml-1 font-normal text-text-muted">{pct}%</span>
              </p>
              <span
                data-testid="bank-verify-timer"
                className="shrink-0 font-mono text-xs font-semibold text-text-muted"
              >
                ⏱️ {formatoDuracionVerificacion(segundosTranscurridos) || "0 s"}
              </span>
            </div>
            <ol className="space-y-0.5 text-[11px] text-text-muted">
              {ETAPAS.map((etapa, i) => (
                <li
                  key={etapa.paso}
                  className={
                    i <= etapaActual ? "text-emerald-700 font-semibold" : ""
                  }
                >
                  {i <= etapaActual ? "✓" : "·"} {etapa.label}
                </li>
              ))}
            </ol>
            <p className="text-[11px] text-text-muted">
              Podés cerrar esta ventana: la consulta sigue y el resultado queda
              guardado en la factura.
            </p>
          </div>
        )}

        {sesion?.estado === "sin_coincidencia" && (
          <div
            role="status"
            className="space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs font-medium text-amber-900"
          >
            <p>
              No entró un pago de {formatMoneyFull(valor)} el{" "}
              {formatSpanishLongDate(fecha) || fecha}.
            </p>
            {sesion.duracionSegundos !== undefined && (
              <p className="font-mono text-[11px] text-amber-800/80">
                ⏱️ Tiempo de consulta:{" "}
                {formatoDuracionVerificacion(sesion.duracionSegundos)}
              </p>
            )}
          </div>
        )}

        {ambiguos.length > 0 && (
          <div
            role="status"
            className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs font-medium text-amber-900"
          >
            <div className="flex items-center justify-between gap-2">
              <p>El banco encontró varios pagos con este valor:</p>
              {sesion?.duracionSegundos !== undefined && (
                <span className="shrink-0 font-mono text-[11px] text-amber-800/80">
                  ⏱️ {formatoDuracionVerificacion(sesion.duracionSegundos)}
                </span>
              )}
            </div>
            <ul className="space-y-1">
              {ambiguos.map((item) => (
                <li key={item.id} className="rounded-lg bg-surface p-2">
                  <span className="block font-bold text-text-primary">
                    {item.pagadorNombre}
                  </span>
                  <span className="block font-mono text-[11px] text-text-muted">
                    ref. comercio {item.referencia}
                  </span>
                  <span className="block">
                    {formatMoneyFull(Number(item.valor))} ·{" "}
                    {formatSpanishLongDate(item.fecha) || item.fecha}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {candidato !== null && (
          <div
            data-testid="bank-verify-confirmation"
            className="space-y-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-950"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-bold text-emerald-900">
                Pago encontrado
              </p>
              {duracionConfirmada !== undefined &&
                formatoDuracionVerificacion(duracionConfirmada) && (
                <span
                  data-testid="bank-verify-duracion"
                  className="inline-flex items-center gap-1 rounded-md bg-emerald-600/15 px-2 py-0.5 font-mono text-[11px] font-bold text-emerald-800"
                >
                  ⏱️ Verificado en{" "}
                  {formatoDuracionVerificacion(duracionConfirmada)}
                </span>
              )}
            </div>
            <dl className="space-y-1">
              <div>
                <dt className="text-[10px] font-bold uppercase tracking-wide text-emerald-800/70">
                  Pagador
                </dt>
                <dd className="font-semibold">{candidato.pagadorNombre}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <div>
                  <dt className="text-[10px] font-bold uppercase tracking-wide text-emerald-800/70">
                    Valor
                  </dt>
                  <dd className="font-semibold">
                    {formatMoneyFull(Number(candidato.valor))}
                  </dd>
                </div>
                <div className="text-right">
                  <dt className="text-[10px] font-bold uppercase tracking-wide text-emerald-800/70">
                    Fecha
                  </dt>
                  <dd className="font-semibold">
                    {formatSpanishLongDate(candidato.fecha) || candidato.fecha}
                  </dd>
                </div>
              </div>
              <div>
                <dt className="text-[10px] font-bold uppercase tracking-wide text-emerald-800/70">
                  Referencia del comercio
                </dt>
                <dd className="font-mono font-semibold">
                  {candidato.referencia}
                </dd>
                <dd className="text-[10px] text-emerald-800/70">
                  Es la misma en todos los pagos QR de la tienda.
                </dd>
              </div>
            </dl>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-border px-3 py-1.5 text-xs font-bold text-text-secondary hover:bg-surface-alt"
          >
            Cerrar
          </button>
          <button
            type="button"
            onClick={onVerificar}
            disabled={corriendo || enCola}
            className="rounded-lg bg-primary px-3 py-1.5 text-xs font-bold text-primary-fg hover:bg-primary-dark disabled:opacity-50"
          >
            {enCola
              ? "En cola"
              : corriendo
                ? "Consultando…"
                : sesion?.estado === "resuelto" ||
                    (!sesion && verificada?.estado === "verificado")
                  ? "Verificar de nuevo"
                  : sesion?.estado === "fallido"
                    ? "Reintentar verificación"
                    : "Verificar en el banco"}
          </button>
        </div>

        {sesion?.estado !== "fallido" && (
          <div className="border-t border-border/60 pt-1">
            <BankDiagnosticoPanel
              diagnostico={sesion?.diagnostico}
              falloPrevio={sesion?.ultimoFallo}
              label="🔍 Ver diagnóstico técnico e historial del PC"
            />
          </div>
        )}
      </div>
    </div>
  );
}
