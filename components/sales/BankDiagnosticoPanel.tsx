"use client";

import { useState } from "react";
import {
  getBankDiagnostico,
  type BankDiagnosticoCorrida,
  type BankDiagnosticoResponse,
} from "@/lib/erp/bank";

export interface BankDiagnosticoPanelProps {
  /** Traza estructural de la corrida actual del job (si el nodo la adjuntó). */
  diagnostico?: BankDiagnosticoCorrida | null;
  /** Fallo previo del reintento manual en la misma sesión (si existió). */
  falloPrevio?: {
    error: string;
    duracionSegundos?: number;
    diagnostico?: BankDiagnosticoCorrida;
  } | null;
  /** Error al crear el job: el scraper no devolvió un ID para esta solicitud. */
  falloInicio?: string | null;
  /** Etiqueta del botón que despliega el panel. */
  label?: string;
}

function formatMs(ms: number | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "—";
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)} s (${ms} ms)`;
  return `${ms} ms`;
}

function CorridaCard({ corrida }: { corrida: BankDiagnosticoCorrida }): JSX.Element {
  const esOk = corrida.estado === "ok" || corrida.estado === "ok_cache";
  return (
    <div className="space-y-1.5 rounded-lg border border-border/80 bg-surface p-2 text-[11px] text-text-primary">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5">
          <span
            className={`inline-block rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
              esOk
                ? "bg-emerald-500/15 text-emerald-800"
                : corrida.estado === "reintentado"
                  ? "bg-amber-500/15 text-amber-800"
                  : "bg-rose-500/15 text-rose-800"
            }`}
          >
            {corrida.estado ?? "—"}
          </span>
          <span className="font-mono font-semibold">
            paso: {corrida.paso_final ?? "—"}
          </span>
        </div>
        <span className="font-mono text-[10px] text-text-muted">
          {formatMs(corrida.duracion_total_ms)}
        </span>
      </div>

      {(corrida.error_codigo || corrida.error_tipo || corrida.error_detalle) && (
        <div className="rounded bg-rose-500/10 px-2 py-1 font-mono text-[10px] text-rose-900 break-words">
          <span className="font-bold">
            {corrida.error_codigo ?? "error"}
            {corrida.error_tipo ? ` (${corrida.error_tipo})` : ""}:
          </span>{" "}
          {corrida.error_detalle ?? "Sin detalle adicional."}
        </div>
      )}

      {corrida.dom_snapshot && (
        <div className="rounded bg-surface-alt px-2 py-1 text-[10px] text-text-secondary space-y-0.5">
          <div>
            <span className="font-semibold">DOM:</span>{" "}
            <span className="font-mono">
              {corrida.dom_snapshot.url_path || "(sin ruta)"}
            </span>
            {corrida.dom_snapshot.title ? ` · "${corrida.dom_snapshot.title}"` : ""}
          </div>
          {corrida.dom_snapshot.botones && corrida.dom_snapshot.botones.length > 0 && (
            <div className="flex flex-wrap gap-1 pt-0.5">
              {corrida.dom_snapshot.botones.map((btn, idx) => (
                <span
                  key={`${btn.text ?? "btn"}-${idx}`}
                  className="inline-flex items-center gap-1 rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px]"
                >
                  [{btn.text || "sin texto"}]{" "}
                  {btn.disabled ? "disabled" : "enabled"}
                  {btn.visible === false ? " · hidden" : ""}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {corrida.pasos && corrida.pasos.length > 0 && (
        <details className="pt-0.5">
          <summary className="cursor-pointer font-semibold text-[10px] text-text-secondary hover:text-text-primary">
            Ver {corrida.pasos.length} etapas y tiempos
          </summary>
          <ul className="mt-1 space-y-0.5 border-l border-border pl-2 font-mono text-[10px] text-text-secondary">
            {corrida.pasos.map((paso, idx) => (
              <li key={`${paso.paso}-${idx}`} className="flex justify-between gap-2">
                <span>
                  {paso.estado === "error" ? "✕" : paso.estado === "retry" || paso.estado === "warn" ? "!" : "·"}{" "}
                  {paso.paso}
                </span>
                <span className="shrink-0 text-text-muted">{paso.duracion_ms} ms</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/**
 * Panel técnico colapsable para inspeccionar en producción qué pasó en el
 * navegador del PC local sin exponer credenciales ni datos de clientes.
 */
export function BankDiagnosticoPanel({
  diagnostico,
  falloPrevio,
  falloInicio,
  label = "🔍 Ver diagnóstico técnico del PC",
}: BankDiagnosticoPanelProps): JSX.Element {
  const [abierto, setAbierto] = useState(false);
  const [cargandoHistorial, setCargandoHistorial] = useState(false);
  const [historial, setHistorial] = useState<BankDiagnosticoResponse | null>(null);
  const [errorHistorial, setErrorHistorial] = useState<string | null>(null);

  async function cargarHistorial(): Promise<void> {
    setCargandoHistorial(true);
    setErrorHistorial(null);
    try {
      const data = await getBankDiagnostico(10);
      setHistorial(data);
    } catch (err) {
      setErrorHistorial(
        err instanceof Error
          ? err.message
          : "No se pudo consultar el historial del nodo.",
      );
    } finally {
      setCargandoHistorial(false);
    }
  }

  const intentosPrevios = diagnostico?.intentos_previos ?? [];

  return (
    <div className="ops-readable pt-1">
      <button
        type="button"
        onClick={() => {
          const siguiente = !abierto;
          setAbierto(siguiente);
          if (siguiente && !historial && !cargandoHistorial) {
            void cargarHistorial();
          }
        }}
        data-testid="bank-diagnostico-toggle"
        className="text-[11px] font-semibold underline underline-offset-2 text-current/80 hover:text-current"
      >
        {abierto ? "Ocultar diagnóstico técnico" : label}
      </button>

      {abierto && (
        <div
          data-testid="bank-diagnostico-panel"
          className="mt-2 space-y-2 rounded-xl border border-border bg-surface-alt/90 p-2.5 text-left text-xs text-text-primary"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wide text-text-secondary">
              Diagnóstico del scraper en PC local
            </span>
            <button
              type="button"
              onClick={() => void cargarHistorial()}
              disabled={cargandoHistorial}
              className="rounded border border-border bg-surface px-2 py-0.5 text-[11px] font-semibold hover:bg-surface-alt disabled:opacity-50"
            >
              {cargandoHistorial ? "Consultando PC…" : "Actualizar historial del PC"}
            </button>
          </div>

          {diagnostico ? (
            <CorridaCard corrida={diagnostico} />
          ) : falloInicio ? (
            <div className="space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-[11px] text-amber-950">
              <p className="font-semibold">No se recibió un ID de verificación.</p>
              <p>
                El intento falló al iniciar y no tiene traza individual. El motivo
                devuelto fue: {falloInicio}
              </p>
              <p>
                Si el historial muestra 0 corridas, la PC no registró una
                ejecución reciente del scraper. El rechazo o la pérdida de
                conexión pudo ocurrir antes de que empezara.
              </p>
            </div>
          ) : (
            <p className="text-[11px] text-text-muted">
              Este intento no incluyó traza individual (revisa el historial reciente del PC abajo).
            </p>
          )}

          {intentosPrevios.length > 0 && (
            <div className="space-y-1.5 border-t border-border/70 pt-2">
              <p className="text-[11px] font-semibold text-amber-800">
                Reintentos automáticos previos en esta consulta ({intentosPrevios.length}):
              </p>
              {intentosPrevios.map((prev, idx) => (
                <CorridaCard
                  key={`prev-${prev.job_id ?? "run"}-${prev.iniciado_en ?? idx}`}
                  corrida={prev}
                />
              ))}
            </div>
          )}

          {falloPrevio && (
            <div className="space-y-1.5 border-t border-border/70 pt-2">
              <p className="text-[11px] font-semibold text-rose-800">
                Intento anterior fallido antes de reintentar: {falloPrevio.error}
              </p>
              {falloPrevio.diagnostico && (
                <CorridaCard corrida={falloPrevio.diagnostico} />
              )}
            </div>
          )}

          {errorHistorial && (
            <p className="rounded bg-rose-500/10 px-2 py-1 text-[11px] text-rose-800">
              {errorHistorial}
            </p>
          )}

          {historial && (
            <div className="space-y-1.5 border-t border-border pt-2">
              <div className="flex items-center justify-between text-[11px] text-text-secondary">
                <span className="font-semibold">
                  Historial reciente del PC ({historial.tenant})
                </span>
                <span className="font-mono text-[10px]">
                  {historial.total_registradas} corridas
                </span>
              </div>

              {Object.keys(historial.resumen_tiempos).length > 0 && (
                <div className="rounded-lg border border-border/70 bg-surface p-2 text-[10px]">
                  <p className="mb-1 font-bold text-text-secondary">
                    Tiempos por etapa (promedio / máx):
                  </p>
                  <div className="grid grid-cols-1 gap-0.5 font-mono sm:grid-cols-2">
                    {Object.entries(historial.resumen_tiempos).map(([paso, stats]) => (
                      <div key={paso} className="flex justify-between gap-2">
                        <span className="truncate">{paso}</span>
                        <span className="shrink-0 text-text-muted">
                          {stats.promedio_ms} / {stats.max_ms} ms
                          {stats.errores > 0 ? ` (${stats.errores} err)` : ""}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {historial.ultimas_corridas.length === 0 ? (
                <p className="text-[11px] text-text-muted">
                  Aún no hay corridas registradas desde el último reinicio del PC.
                </p>
              ) : (
                <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                  {historial.ultimas_corridas.slice(0, 5).map((item, idx) => (
                    <CorridaCard
                      key={`${item.job_id ?? "run"}-${item.iniciado_en ?? idx}`}
                      corrida={item}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
