"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api/client";
import { urlComprobanteFoto } from "@/lib/api/pos";

export interface ComprobanteFotoTarget {
  codClase: string;
  numDocumento: string;
  fecha: string;
  label?: string;
}

interface ComprobanteFotoModalProps {
  target: ComprobanteFotoTarget | null;
  onClose: () => void;
}

/**
 * Visor modal para la foto opcional del comprobante de transferencia guardada
 * en una venta POS. Carga vía `apiFetch` para enviar `X-Tenant` y cookies.
 */
export function ComprobanteFotoModal({
  target,
  onClose,
}: ComprobanteFotoModalProps): JSX.Element | null {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) {
      setObjectUrl(null);
      setError(null);
      return;
    }

    let cancelled = false;
    let createdUrl: string | null = null;
    setLoading(true);
    setError(null);
    setObjectUrl(null);

    const url = urlComprobanteFoto(
      target.codClase,
      target.numDocumento,
      target.fecha,
    );

    void apiFetch(url, { method: "GET" })
      .then(async (resp) => {
        if (!resp.ok) {
          throw new Error("No se pudo cargar la foto del comprobante.");
        }
        const blob = await resp.blob();
        createdUrl = URL.createObjectURL(blob);
        if (!cancelled) {
          setObjectUrl(createdUrl);
        } else {
          URL.revokeObjectURL(createdUrl);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : "No se pudo cargar la foto del comprobante.",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [target]);

  if (!target) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Comprobante ${target.label ?? target.numDocumento}`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-border bg-surface p-4 shadow-2xl space-y-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-text-primary">
              Foto del comprobante {target.label ?? `#${target.numDocumento}`}
            </h3>
            <p className="text-[11px] text-text-muted">{target.fecha}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-border px-2.5 py-1 text-xs font-bold text-text-secondary hover:bg-surface-alt"
          >
            Cerrar
          </button>
        </div>

        {loading && (
          <p className="py-10 text-center text-xs text-text-muted">
            Cargando imagen…
          </p>
        )}
        {error && (
          <p
            role="alert"
            className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs font-medium text-rose-900"
          >
            {error}
          </p>
        )}
        {objectUrl && (
          <div className="overflow-hidden rounded-xl border border-border bg-surface-alt flex items-center justify-center max-h-[70vh]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={objectUrl}
              alt={`Comprobante ${target.label ?? target.numDocumento}`}
              className="max-h-[70vh] w-auto object-contain"
            />
          </div>
        )}
      </div>
    </div>
  );
}
