"use client";

import { useEffect, useState } from "react";
import { getTenantDisplay, getTenantReceipt } from "@/lib/tenant/config";
import type { SalePayload } from "@/lib/pos/types";

interface ReceiptPrintProps {
  sale: SalePayload | null;
  onClose?: () => void;
  /**
   * Slug del tenant. Requerido a propósito: SIN default. Si falta o es
   * desconocido, la tirilla cae en fail-closed y NO imprime identidad legal
   * de ningún negocio (jamás la de MotoShop por defecto).
   */
  tenant: string;
  /**
   * Nombre del cajero (usuario actual). Cae a sale.cashier si no se pasa.
   *
   * LIMITACIÓN DOCUMENTADA: el modelo de usuario (`/auth/me` = username,
   * email, role) y la sesión de caja solo tienen el username del login; no
   * existe un campo de nombre de display (nombre_completo / full_name). Por
   * eso se mantiene el username hasta que backend/perfil expongan ese campo.
   */
  cashier?: string;
  /**
   * Modo previsualización (antes de cobrar). Es SOLO lectura: no muestra un
   * número oficial, no imprime (ni con Ctrl+P) y no deja huella en el backend.
   */
  preview?: boolean;
}

/** Zona horaria oficial del negocio (Colombia). */
const RECEIPT_TIME_ZONE = "America/Bogota";

// Formatters hoisted a nivel de módulo para no reasignarlos en cada render.
const _receiptMoney = new Intl.NumberFormat("es-CO", {
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

const _receiptQty = new Intl.NumberFormat("es-CO", {
  maximumFractionDigits: 3,
});

const _receiptDate = new Intl.DateTimeFormat("es-CO", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  timeZone: RECEIPT_TIME_ZONE,
});

const _receiptTime = new Intl.DateTimeFormat("es-CO", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  timeZone: RECEIPT_TIME_ZONE,
});

const _receiptPrintTime = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
  hourCycle: "h12",
  timeZone: RECEIPT_TIME_ZONE,
});

function money(value: number | null | undefined): string {
  if (value === null || value === undefined) return "0";
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "0";
  return _receiptMoney.format(numeric);
}

function qty(value: number | null | undefined): string {
  if (value === null || value === undefined) return "0";
  const numeric = Number(value);
  if (Number.isNaN(numeric)) return "0";
  return _receiptQty.format(numeric);
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return _receiptDate.format(date);
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return _receiptTime.format(date);
}

function formatPrintTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return _receiptPrintTime.format(date);
}

/**
 * Normaliza un número de documento con las 4 cifras configuradas en SgHermes.
 * Se usa como respaldo cuando el backend entrega `documentNumber` pero no el
 * par `prefven`/`numfven` desagregado.
 */
function numeroDesdeDocumento(documento: string | null | undefined): string {
  const texto = (documento ?? "").trim();
  if (!texto) return "";
  const partes = /^(.*?)(\d+)$/.exec(texto);
  if (partes === null) return texto;
  return `${partes[1] ?? ""}${(partes[2] ?? "").padStart(4, "0")}`;
}

const SEPARATOR_STYLE = { borderTop: "1px dashed #000", margin: "3px 0" } as const;

const FOOTER_LITERAL =
  "Impreso por Software JavierPortillaR - NIT 1151970853-6 javierandres.008@hotmail.com";

export function ReceiptPrint({
  sale,
  onClose,
  tenant,
  cashier,
  preview = false,
}: ReceiptPrintProps): JSX.Element | null {
  const [paperWidth, setPaperWidth] = useState<"80mm" | "58mm">("80mm");
  // Fecha de impresión: se fija al montar (el modal ya se abrió en cliente).
  const [printedAt] = useState<Date>(() => new Date());

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent): void {
      if (e.key === "Escape") {
        onClose?.();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  if (!sale) return null;

  // Fail-closed: sin identidad de tenant no se imprime identidad de otro tenant.
  const receipt = getTenantReceipt(tenant);
  const tenantDisplay = receipt ? getTenantDisplay(tenant) : undefined;

  // Modo previsualización: view-only, sin número oficial y sin imprimir.
  const isPreview = preview === true;

  // El cajero real de la venta tiene prioridad; nunca se inventa la caja.
  // La caja SOLO se imprime desde el `codcaj` REAL del ERP (p. ej. "C1"): si no
  // viene, la línea se omite por completo.
  const cashierName =
    (sale.cashier && sale.cashier.trim()) ||
    (cashier && cashier.trim()) ||
    "Cajero";
  const cajaCode = sale.codcaj?.trim() ?? "";

  const docPrefix = sale.prefven?.trim() ?? "";
  const docNumber = sale.numfven?.trim() ?? "";
  const hasOfficialNumber =
    !sale.provisional && docPrefix !== "" && docNumber !== "";
  // Respaldo: si el backend solo entrega `documentNumber`, se respeta como
  // fuente real en lugar de marcar la venta como provisional.
  const fallbackDocumentLabel =
    !sale.provisional && !hasOfficialNumber
      ? numeroDesdeDocumento(sale.documentNumber)
      : "";
  const hasDocumentLabel = hasOfficialNumber || fallbackDocumentLabel !== "";
  const documentLabel = hasOfficialNumber
    ? `${docPrefix} ${docNumber.padStart(4, "0")}`
    : fallbackDocumentLabel || "PROVISIONAL";
  // Se prefiere el timestamp del servidor si está disponible.
  const expedIso = sale.serverCreatedAt ?? sale.createdAt;
  const expedDate = formatDate(expedIso);
  const expedTime = formatTime(expedIso);
  const prinDate = formatDate(printedAt.toISOString());
  const prinTime = formatPrintTime(printedAt.toISOString());

  // El Total grande sale de los totales autoritativos del servidor.
  const serverTotal = sale.serverTotals?.totfven;
  const displayTotal =
    typeof serverTotal === "number" && Number.isFinite(serverTotal)
      ? serverTotal
      : sale.totals.total;

  // En 58mm se angosta Cant./Total para no aplastar "Detalle".
  const cantWidth = paperWidth === "58mm" ? "10mm" : "14mm";
  const totalWidth = paperWidth === "58mm" ? "14mm" : "20mm";

  function handlePrint(): void {
    // En previsualización NUNCA se imprime.
    if (isPreview) return;
    if (!receipt) return;
    if (typeof window !== "undefined") {
      window.print();
    }
  }

  return (
    <>
      {/* Estilos dedicados para impresión térmica en rollo continuo (1 sola hoja) */}
      <style jsx global>{`
        @media print {
          html,
          body {
            height: auto !important;
            min-height: 0 !important;
            max-height: none !important;
            overflow: visible !important;
            margin: 0 !important;
            padding: 0 !important;
            background: #ffffff !important;
          }

          /* Oculta y colapsa todo el resto de la app para no generar hojas vacías */
          body *:not(:has(#thermal-receipt-container)):not(#thermal-receipt-container):not(#thermal-receipt-container *) {
            display: none !important;
          }

          /* Neutraliza overlays, flexbox y max-height de los contenedores del modal */
          body *:has(#thermal-receipt-container) {
            position: static !important;
            display: block !important;
            width: auto !important;
            height: auto !important;
            min-height: 0 !important;
            max-height: none !important;
            overflow: visible !important;
            margin: 0 !important;
            padding: 0 !important;
            border: none !important;
            box-shadow: none !important;
            background: transparent !important;
            backdrop-filter: none !important;
          }

          #thermal-receipt-container {
            position: static !important;
            box-sizing: border-box !important;
            width: ${paperWidth === "80mm" ? "68mm" : "46mm"} !important;
            max-width: ${paperWidth === "80mm" ? "68mm" : "46mm"} !important;
            margin: 0 !important;
            padding: 1.5mm 2mm !important;
            border: none !important;
            box-shadow: none !important;
            border-radius: 0 !important;
            font-family: Arial, "Arial CE", sans-serif !important;
            color: #000000 !important;
            background: #ffffff !important;
            line-height: 1.25 !important;
            font-size: ${paperWidth === "80mm" ? "9.5pt" : "8.5pt"} !important;
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }

          /* En modo previsualización, Ctrl+P produce una hoja EN BLANCO: no se
             puede imprimir un borrador como si fuera una factura real. */
          #thermal-receipt-container[data-preview="true"] {
            display: none !important;
          }

          @page {
            size: auto;
            margin: 0;
          }

          /* Ocultar controles de pantalla al imprimir */
          .no-print {
            display: none !important;
          }
        }
      `}</style>

      {/* Modal / Overlay en Pantalla */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Comprobante de venta para impresión"
        onClick={(e) => {
          if (isPreview && e.target === e.currentTarget) onClose?.();
        }}
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm animate-in fade-in duration-150"
      >
        <div className="flex max-h-[92vh] w-full max-w-md flex-col overflow-hidden rounded-3xl border border-border bg-surface shadow-2xl">
          {/* Barra de control superior (no se imprime) */}
          <div className="no-print flex items-center justify-between border-b border-border bg-surface-dark px-5 py-3.5 text-text-inverse">
            <div className="flex items-center gap-2">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-5 w-5 text-primary">
                <path d="M6 9V2h12v7M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2" />
                <path d="M6 14h12v8H6z" />
              </svg>
              <span className="text-sm font-black">Comprobante de Venta</span>
            </div>

            {/* Selector de ancho de rollo térmico */}
            <div className="flex items-center gap-1 rounded-xl bg-surface-dark-alt p-1 text-xs">
              <button
                type="button"
                onClick={() => setPaperWidth("80mm")}
                className={`rounded-lg px-2.5 py-1 font-bold transition-all ${
                  paperWidth === "80mm"
                    ? "bg-primary text-primary-fg shadow-xs"
                    : "text-text-muted hover:text-text-inverse"
                }`}
              >
                80mm
              </button>
              <button
                type="button"
                onClick={() => setPaperWidth("58mm")}
                className={`rounded-lg px-2.5 py-1 font-bold transition-all ${
                  paperWidth === "58mm"
                    ? "bg-primary text-primary-fg shadow-xs"
                    : "text-text-muted hover:text-text-inverse"
                }`}
              >
                58mm
              </button>
            </div>
          </div>

          {/* Vista previa del ticket térmico con scroll */}
          <div className="flex-1 overflow-y-auto bg-surface-alt/60 p-6 flex justify-center">
            <div
              id="thermal-receipt-container"
              data-preview={isPreview ? "true" : undefined}
              style={{
                width: paperWidth === "80mm" ? "257px" : "174px",
                boxSizing: "border-box",
                fontFamily: 'Arial, "Arial CE", sans-serif',
                position: "relative",
              }}
              className="bg-white p-2 text-black shadow-lg border border-neutral-300 rounded-sm leading-snug"
            >
              {receipt ? (
                <>
                  {/* 1. Encabezado del negocio (logo + identidad real por tenant) */}
                  <div style={{ textAlign: "center" }}>
                    {tenantDisplay?.logo && (
                      <div
                        style={{
                          marginBottom: "6px",
                          display: "flex",
                          justifyContent: "center",
                        }}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={tenantDisplay.logo}
                          alt={tenantDisplay.name}
                          style={{
                            maxHeight: paperWidth === "58mm" ? "38px" : "48px",
                            maxWidth: "85%",
                            width: "auto",
                            objectFit: "contain",
                            borderRadius: "4px",
                          }}
                        />
                      </div>
                    )}
                      {receipt.showName !== false && (
                        <div style={{ fontSize: "13pt", fontWeight: 700, lineHeight: 1.15 }}>
                          {receipt.name}
                        </div>
                      )}
                    {receipt.lines.map((line, idx) => (
                      <div key={idx} style={{ fontSize: "9pt", lineHeight: 1.2 }}>
                        {line}
                      </div>
                    ))}
                    <div style={{ fontSize: "9pt", lineHeight: 1.2 }}>Nit: {receipt.nit}</div>
                  </div>

                  <div style={SEPARATOR_STYLE} />

                  {/* 2. Línea del documento: número REAL del ERP o título limpio antes de emitir */}
                  <div style={{ textAlign: "center", fontWeight: 700, fontSize: "10.5pt" }}>
                    {isPreview
                      ? receipt.docTitle
                      : `${receipt.docTitle} No.  ${documentLabel}`}
                  </div>
                  {!isPreview && !hasDocumentLabel && (
                    <div style={{ textAlign: "center", fontSize: "8pt", fontStyle: "italic" }}>
                      Pendiente de sincronización
                    </div>
                  )}

                  <div style={SEPARATOR_STYLE} />

                  {/* 3. Datos de expedición */}
                  <div style={{ fontSize: "9pt", lineHeight: 1.25 }}>
                    <div>Cajero: {cashierName}</div>
                    {cajaCode ? <div>Caja: {cajaCode}</div> : null}
                    <div>Fecha de expedición: {expedDate}</div>
                    <div>Hora de expedición: {expedTime}</div>
                  </div>

                  <div style={SEPARATOR_STYLE} />

                  {/* 4 + 5. Detalle: producto / cantidad / total de línea */}
                  <table
                    style={{
                      width: "100%",
                      borderCollapse: "collapse",
                      tableLayout: "fixed",
                      fontSize: "9pt",
                    }}
                  >
                    <thead>
                      <tr>
                        <th style={{ textAlign: "left", fontWeight: 700, padding: "1px 0" }}>
                          Detalle
                        </th>
                        <th
                          style={{
                            textAlign: "right",
                            fontWeight: 700,
                            padding: "1px 0",
                            width: cantWidth,
                          }}
                        >
                          Cant.
                        </th>
                        <th
                          style={{
                            textAlign: "right",
                            fontWeight: 700,
                            padding: "1px 0",
                            width: totalWidth,
                          }}
                        >
                          Total
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {sale.items.map((it) => (
                        <tr key={it.id}>
                          <td style={{ verticalAlign: "top", padding: "1px 0", wordBreak: "break-word" }}>
                            {it.product.name}
                          </td>
                          <td style={{ verticalAlign: "top", textAlign: "right", padding: "1px 0" }}>
                            {qty(it.candet)}
                          </td>
                          <td style={{ verticalAlign: "top", textAlign: "right", padding: "1px 0" }}>
                            {money(it.totdet)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  <div style={SEPARATOR_STYLE} />

                  {/* 6. Totales consolidados (sin subtotal/IVA/descuento) */}
                  <div style={{ fontSize: "9pt", lineHeight: 1.3 }}>
                    <div>Items: {sale.items.length}</div>
                    <div>Unidades: {qty(sale.totals.itemCount)}</div>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        fontSize: "14pt",
                        fontWeight: 700,
                        lineHeight: 1.2,
                        marginTop: "2px",
                      }}
                    >
                      <span>Total:</span>
                      <span>{money(displayTotal)}</span>
                    </div>
                  </div>

                  <div style={SEPARATOR_STYLE} />

                  {/* 7. Forma y medio de pago (etiqueta verbatim del método) */}
                  <div style={{ fontSize: "9pt", lineHeight: 1.3 }}>
                    <div style={{ textAlign: "center", fontWeight: 700 }}>
                      ----FORMA Y MEDIO DE PAGO----
                    </div>
                    {sale.payments.map((p, idx) => (
                      <div
                        key={p.id || idx}
                        style={{ display: "flex", justifyContent: "space-between" }}
                      >
                        <span>{p.method}</span>
                        <span>{money(p.amount)}</span>
                      </div>
                    ))}
                    {sale.changeGiven > 0 && (
                      <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700 }}>
                        <span>Cambio:</span>
                        <span>{money(sale.changeGiven)}</span>
                      </div>
                    )}
                  </div>

                  <div style={SEPARATOR_STYLE} />

                  {/* 8. Pie literal (idéntico para ambos tenants) */}
                  <div
                    style={{
                      textAlign: "center",
                      fontSize: "8pt",
                      lineHeight: 1.3,
                      whiteSpace: "pre-wrap",
                    }}
                  >
                    {FOOTER_LITERAL}
                  </div>

                  <div style={SEPARATOR_STYLE} />

                  {/* 9. Bloque de impresión */}
                  <div style={{ textAlign: "center", fontSize: "8pt", lineHeight: 1.3 }}>
                    <div style={{ fontWeight: 700 }}>Fecha de Impresión</div>
                    <div>{prinDate}</div>
                    <div>{prinTime}</div>
                  </div>
                </>
              ) : (
                <div
                  role="alert"
                  style={{
                    textAlign: "center",
                    fontWeight: 700,
                    fontSize: "10pt",
                    lineHeight: 1.4,
                    padding: "12mm 2mm",
                  }}
                >
                  Identidad del tenant no disponible — no imprimir
                </div>
              )}
            </div>
          </div>

          {/* Botones de acción inferiores (no se imprimen) */}
          <div className="no-print border-t border-border bg-surface px-5 py-3.5 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-border bg-surface px-4 py-2.5 text-xs font-bold text-text-secondary hover:bg-surface-alt"
            >
              Cerrar
            </button>

            {!isPreview && (
              <button
                type="button"
                onClick={handlePrint}
                disabled={!receipt}
                title={!receipt ? "Identidad del tenant no disponible" : "Imprimir ticket"}
                className="flex items-center gap-2 rounded-xl bg-primary px-6 py-2.5 text-xs font-black text-primary-fg shadow-md hover:bg-primary-dark active:scale-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} className="h-4 w-4">
                  <path d="M6 9V2h12v7M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2" />
                  <path d="M6 14h12v8H6z" />
                </svg>
                <span>Imprimir Ticket (Ctrl+P)</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
