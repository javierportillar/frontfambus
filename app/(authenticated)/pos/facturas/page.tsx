"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  anularVentaPOS,
  consultarVentasPOS,
  listarComprobantesFoto,
  ventaPosToSalePayload,
  type RespaldoVentasPOS,
  type VentaPOS,
} from "@/lib/api/pos";
import { listarVentasVerificadas, type VentaVerificada } from "@/lib/erp/bank";
import { useAuthStore } from "@/lib/auth/store";
import { generateIdempotencyKey } from "@/lib/erp/idempotency";
import { useToast } from "@/lib/ui/Toast";
import { ReceiptPrint } from "@/components/pos/ReceiptPrint";
import { VentasSinEnviar } from "@/components/pos/VentasSinEnviar";
import {
  ComprobanteFotoModal,
  type ComprobanteFotoTarget,
} from "@/components/sales/ComprobanteFotoModal";
import { formatMoneyFull } from "@/lib/format/currency";
import type { SalePayload } from "@/lib/pos/types";

function hoyISO(): string {
  const ahora = new Date();
  const mes = String(ahora.getMonth() + 1).padStart(2, "0");
  const dia = String(ahora.getDate()).padStart(2, "0");
  return `${ahora.getFullYear()}-${mes}-${dia}`;
}

/** "12 dic, 7:35 p. m." de la última factura que la PC subió a la nube. */
function horaDelRespaldo(iso: string | null): string | null {
  if (!iso) return null;
  const fecha = new Date(iso);
  if (Number.isNaN(fecha.getTime())) return null;
  return fecha.toLocaleString("es-CO", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Aviso de que la lista sale de la copia de la nube y no de la PC. */
function AvisoRespaldo({
  respaldo,
  listadas,
}: {
  respaldo: RespaldoVentasPOS;
  listadas: number;
}): JSX.Element {
  const ultima = horaDelRespaldo(respaldo.ultima_factura);
  return (
    <div
      role="status"
      data-testid="aviso-respaldo"
      className="space-y-1 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-950"
    >
      <p className="font-bold">
        {respaldo.motivo === "mysql_caida"
          ? "La base de SgHermes de la PC no responde: mostrando el respaldo de la nube."
          : "La PC del negocio está apagada o sin conexión: mostrando el respaldo de la nube."}
      </p>
      <p>
        {ultima
          ? `Llega hasta la última factura que la PC alcanzó a subir (${ultima}). `
          : "Tiene las facturas que la PC alcanzó a subir antes de apagarse. "}
        No distingue cuáles se hicieron en el POS web y no trae el detalle de pagos ni el
        cajero; para anular, la PC debe estar encendida.
      </p>
      {respaldo.total_facturas > listadas && (
        <p>
          Se muestran las {listadas} más recientes de {respaldo.total_facturas}.
        </p>
      )}
    </div>
  );
}

/**
 * Todas las facturas del día: las del POS web y las hechas en SgHermes.
 *
 * El journal de escritura del motor marca el origen (lo que se factura a mano
 * en el escritorio no deja fila ahí). Cada venta se puede expandir para ver
 * productos y pagos, y muestra si el pago fue verificado contra el banco (el
 * mismo dato que estampa la tarjeta del día).
 *
 * Con la PC apagada la lista sale del respaldo de la nube (todas las facturas
 * del día que la PC alcanzó a subir), con un aviso y sin acciones que
 * necesiten la PC.
 */
export default function PosFacturasPage(): JSX.Element {
  const currentTenant = useAuthStore((s) => s.currentTenant);
  return currentTenant
    ? <PosFacturas key={currentTenant} tenant={currentTenant} />
    : <p role="status">Selecciona un negocio para consultar sus facturas.</p>;
}

function PosFacturas({ tenant }: { tenant: string }): JSX.Element {
  const role = useAuthStore((s) => s.role);
  const allowedModules = useAuthStore((s) => s.allowedModules);
  const { addToast } = useToast();
  const [fecha, setFecha] = useState(hoyISO());
  const [ventas, setVentas] = useState<VentaPOS[]>([]);
  const [respaldo, setRespaldo] = useState<RespaldoVentasPOS | null>(null);
  const [verificadas, setVerificadas] = useState<Map<string, VentaVerificada>>(new Map());
  const [fotosSet, setFotosSet] = useState<Set<string>>(new Set());
  const [fotoModalTarget, setFotoModalTarget] = useState<ComprobanteFotoTarget | null>(null);
  const [reprintSale, setReprintSale] = useState<SalePayload | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [abierta, setAbierta] = useState<string | null>(null);
  const [facturaAnular, setFacturaAnular] = useState<VentaPOS | null>(null);
  const [motivoAnulacion, setMotivoAnulacion] = useState("");
  const [claveAnulacion, setClaveAnulacion] = useState<string | null>(null);
  const [anulando, setAnulando] = useState(false);
  const [errorAnulacion, setErrorAnulacion] = useState<string | null>(null);
  const puedeAnular =
    (role === "admin" || role === "gerente") &&
    (role === "admin" || allowedModules === null || allowedModules.includes("erp-anulaciones"));

  const cargar = useCallback(async (dia: string) => {
    setCargando(true);
    setError(null);
    try {
      const [listado, verificadasDia, fotosDia] = await Promise.all([
        consultarVentasPOS(dia),
        listarVentasVerificadas(dia),
        listarComprobantesFoto(dia),
      ]);
      setVentas(listado.ventas);
      setRespaldo(listado.respaldo);
      setVerificadas(
        new Map(
          verificadasDia.map((v) => [`${v.cod_clase}-${v.num_documento}`, v] as const),
        ),
      );
      setFotosSet(
        new Set(fotosDia.map((f) => `${f.cod_clase}-${f.num_documento}`)),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudieron cargar las ventas.");
      setVentas([]);
      setRespaldo(null);
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => {
    void cargar(fecha);
  }, [fecha, cargar]);

  function abrirAnulacion(venta: VentaPOS): void {
    setFacturaAnular(venta);
    setMotivoAnulacion("");
    setClaveAnulacion(generateIdempotencyKey());
    setErrorAnulacion(null);
  }

  async function confirmarAnulacion(): Promise<void> {
    if (!facturaAnular || !claveAnulacion || !motivoAnulacion.trim()) return;
    setAnulando(true);
    setErrorAnulacion(null);
    try {
      const resultado = await anularVentaPOS({
        codClase: facturaAnular.codclase,
        numDocumento: facturaAnular.numfven,
        motivo: motivoAnulacion,
        idempotencyKey: claveAnulacion,
      });
      setFacturaAnular(null);
      setClaveAnulacion(null);
      addToast(
        resultado.seguimientoPendiente
          ? `La factura ${facturaAnular.documento} quedó anulada en SgHermes; el seguimiento interno quedó pendiente. No la anules de nuevo.`
          : `La factura ${facturaAnular.documento} quedó anulada en SgHermes.`,
        resultado.seguimientoPendiente ? "info" : "success",
      );
      await cargar(fecha);
    } catch (err) {
      setErrorAnulacion(
        err instanceof Error ? err.message : "No se pudo anular la factura en SgHermes.",
      );
    } finally {
      setAnulando(false);
    }
  }

  return (
    <div className="ops-readable min-w-0 space-y-4">
      <Link href="/pos" className="text-sm text-accent hover:underline">
        ← Volver al POS
      </Link>

      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-xl font-bold text-text-primary">Facturas del POS</h1>
          <p className="text-sm text-text-muted">
            Todas las facturas del día, del POS web y de SgHermes, con productos y pagos.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="fecha" className="text-xs font-bold text-text-secondary">
            Día
          </label>
          <input
            id="fecha"
            type="date"
            value={fecha}
            max={hoyISO()}
            onChange={(e) => setFecha(e.target.value)}
            className="rounded-lg border border-border bg-surface px-2 py-1.5 text-xs font-semibold"
          />
          <button
            type="button"
            onClick={() => void cargar(fecha)}
            className="rounded-lg border border-border px-3 py-1.5 text-xs font-bold text-text-secondary hover:bg-surface-alt"
          >
            Actualizar
          </button>
        </div>
      </div>

      <VentasSinEnviar tenant={tenant} forma="aviso" onEnviada={() => void cargar(fecha)} />

      {error && (
        <p role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs font-semibold text-rose-900">
          {error}
        </p>
      )}

      {!cargando && respaldo && <AvisoRespaldo respaldo={respaldo} listadas={ventas.length} />}

      {cargando ? (
        <p className="text-sm text-text-muted">Cargando…</p>
      ) : ventas.length === 0 ? (
        <p className="rounded-xl border border-border bg-surface p-6 text-center text-sm text-text-muted">
          {respaldo
            ? "El respaldo de la nube no tiene facturas de ese día."
            : "No hay facturas en ese día."}
        </p>
      ) : (
        <div className="space-y-2">
          {ventas.map((venta) => {
            const verificada = verificadas.get(`${venta.codclase}-${venta.numfven}`);
            const pagoVerificado = verificada?.estado === "verificado" ? verificada : null;
            const claveVenta = `${venta.codclase}-${venta.numfven}`;
            const expandida = abierta === claveVenta;
            return (
              <div
                key={`${venta.codclase}-${venta.numfven}`}
                className="rounded-xl border border-border bg-surface"
              >
                <button
                  type="button"
                  onClick={() => setAbierta(expandida ? null : claveVenta)}
                  aria-expanded={expandida}
                  className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-left transition-colors hover:bg-surface-alt"
                >
                  <span className="text-sm font-bold text-text-primary">{venta.documento}</span>
                  <span className="text-xs text-text-muted">{venta.hora}</span>
                  <span className="max-w-[180px] truncate text-xs text-text-secondary">
                    {venta.cliente || "Consumidor Final"}
                  </span>
                  <span className="rounded-full bg-surface-alt px-2 py-0.5 text-[10px] font-semibold text-text-secondary">
                    {venta.formapago}
                  </span>
                  {venta.origen && (
                    <span
                      data-testid={`origen-${venta.numfven}`}
                      className={
                        venta.origen === "POS web"
                          ? "rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary"
                          : "rounded-full border border-border px-2 py-0.5 text-[10px] font-semibold text-text-muted"
                      }
                    >
                      {venta.origen}
                    </span>
                  )}
                  {venta.anulada && (
                    <span className="rounded-full bg-rose-500/10 px-2 py-0.5 text-[10px] font-bold text-rose-700">
                      ANULADA
                    </span>
                  )}
                  {pagoVerificado && (
                    <span
                      data-testid={`verificada-${venta.numfven}`}
                      className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-800"
                      title={`${pagoVerificado.pagador} · ${pagoVerificado.referencia}`}
                    >
                      ✓ Pago verificado
                    </span>
                  )}
                  {fotosSet.has(`${venta.codclase}-${venta.numfven}`) && (
                    <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary">
                      📷 Foto
                    </span>
                  )}
                  <span className="ml-auto text-sm font-bold text-text-primary">
                    {formatMoneyFull(Number(venta.total))}
                  </span>
                </button>

                {expandida && (
                  <div className="space-y-3 border-t border-border px-4 py-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="grid flex-1 grid-cols-2 gap-2 md:grid-cols-4">
                        <div>
                          <span className="text-text-muted">Cajero:</span>{" "}
                          <strong>{venta.cajero || "—"}</strong>
                          {venta.registro ? (
                            <span className="block text-[11px] text-text-muted">
                              Registró: {venta.registro}
                            </span>
                          ) : null}
                        </div>
                        <div>
                          <span className="text-text-muted">Caja:</span>{" "}
                          <strong>{venta.caja || "—"}</strong>
                        </div>
                        <div>
                          <span className="text-text-muted">NIT:</span>{" "}
                          <strong className="font-mono">{venta.nitter}</strong>
                        </div>
                        <div>
                          <span className="text-text-muted">Bodega:</span>{" "}
                          <strong className="font-mono">{venta.lineas[0]?.codbod ?? "—"}</strong>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setReprintSale(ventaPosToSalePayload(venta, tenant))
                        }
                        className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-xs font-bold text-primary-fg shadow-xs hover:bg-primary-dark"
                      >
                        🖨️ Imprimir tirilla
                      </button>
                    </div>

                    {puedeAnular && !respaldo && !venta.anulada && venta.origen !== "SgHermes" && (
                      <button
                        type="button"
                        onClick={() => abrirAnulacion(venta)}
                        className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-800 hover:bg-rose-100"
                      >
                        Anular factura en SgHermes
                      </button>
                    )}

                    {pagoVerificado && (
                      <p className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2 text-emerald-900">
                        Pago verificado: <strong>{pagoVerificado.pagador}</strong> ·{" "}
                        {formatMoneyFull(Number(pagoVerificado.valor))} · ref.{" "}
                        <span className="font-mono">{pagoVerificado.referencia}</span>
                      </p>
                    )}
                    {fotosSet.has(`${venta.codclase}-${venta.numfven}`) && (
                      <div className="flex items-center justify-between rounded-lg border border-border bg-surface-alt/50 p-2">
                        <span className="text-text-secondary">
                          📷 Foto del comprobante guardada
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setFotoModalTarget({
                              codClase: venta.codclase,
                              numDocumento: venta.numfven,
                              fecha: venta.fecha || fecha,
                              label: venta.documento,
                            })
                          }
                          className="rounded-lg border border-primary/40 bg-primary/10 px-2.5 py-1 text-xs font-bold text-primary hover:bg-primary/20"
                        >
                          Ver foto
                        </button>
                      </div>
                    )}

                    <table className="w-full">
                      <thead>
                        <tr className="border-b border-border text-left text-[0.65rem] uppercase tracking-wide text-text-muted">
                          <th className="py-1">Código</th>
                          <th className="py-1">Producto</th>
                          <th className="py-1 text-right">Cant.</th>
                          <th className="py-1 text-right">Unitario</th>
                          <th className="py-1 text-right">Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {venta.lineas.map((linea) => (
                          <tr key={`${venta.numfven}-${linea.numite}`} className="border-b border-border/40">
                            <td className="py-1 font-mono text-[11px]">{linea.codprod}</td>
                            <td className="py-1">{linea.nomdet}</td>
                            <td className="py-1 text-right">{linea.candet}</td>
                            <td className="py-1 text-right font-mono">
                              {formatMoneyFull(Number(linea.valuni))}
                            </td>
                            <td className="py-1 text-right font-mono">
                              {formatMoneyFull(Number(linea.totdet))}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>

                    {respaldo && venta.pagos.length === 0 && (
                      <p className="text-text-muted">
                        Forma de pago: <strong>{venta.formapago || "—"}</strong> (el respaldo no
                        trae el detalle de pagos).
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {venta.pagos.map((pago, i) => (
                        <span
                          key={`${venta.numfven}-pago-${i}`}
                          className="rounded-lg border border-border bg-surface-alt px-2 py-1 text-[11px]"
                        >
                          {pago.forpag || pago.codpag} · {formatMoneyFull(Number(pago.valpag))} · {pago.estado}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <ComprobanteFotoModal
        target={fotoModalTarget}
        onClose={() => setFotoModalTarget(null)}
      />

      {facturaAnular && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="pos-annul-title"
            className="ops-readable w-full max-w-lg space-y-4 rounded-2xl border border-rose-200 bg-surface p-5 shadow-2xl"
          >
            <div>
              <h2 id="pos-annul-title" className="text-lg font-bold text-rose-900">
                Anular {facturaAnular.documento} en SgHermes
              </h2>
              <p className="mt-1 text-sm text-text-secondary">
                La anulación revierte pagos, contabilidad e inventario y deja el motivo registrado.
                SgHermes la rechazará si el período está cerrado o la factura electrónica fue aceptada por DIAN.
              </p>
            </div>
            <label className="block space-y-1 text-sm font-semibold text-text-primary">
              Motivo de anulación
              <textarea
                autoFocus
                value={motivoAnulacion}
                onChange={(event) => setMotivoAnulacion(event.target.value)}
                maxLength={4000}
                rows={3}
                className="w-full rounded-lg border border-border bg-surface px-3 py-2 font-normal outline-none focus:border-rose-400"
                placeholder="Explica por qué se anula esta factura"
              />
            </label>
            {errorAnulacion && (
              <p role="alert" className="rounded-lg border border-rose-300 bg-rose-50 p-3 text-sm text-rose-800">
                {errorAnulacion}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={anulando}
                onClick={() => setFacturaAnular(null)}
                className="rounded-lg border border-border px-3 py-2 text-sm font-semibold text-text-secondary disabled:opacity-50"
              >
                Volver
              </button>
              <button
                type="button"
                disabled={anulando || !motivoAnulacion.trim()}
                onClick={() => void confirmarAnulacion()}
                className="rounded-lg bg-rose-700 px-3 py-2 text-sm font-bold text-white disabled:opacity-50"
              >
                {anulando ? "Anulando…" : "Confirmar anulación"}
              </button>
            </div>
          </section>
        </div>
      )}

      {reprintSale && (
        <ReceiptPrint
          sale={reprintSale}
          tenant={reprintSale.tenant}
          cashier={reprintSale.cashier}
          onClose={() => setReprintSale(null)}
        />
      )}
    </div>
  );
}
