"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePOSStore } from "@/lib/pos/store";
import { useAuthStore } from "@/lib/auth/store";
import { fetchMe } from "@/lib/api/hooks";
import {
  EVENTO_PENDIENTES,
  getActiveCashSession,
  getPendingSales,
  flushPendingSales,
} from "@/lib/api/pos";
import { formatMoneyFull } from "@/lib/format/currency";
import { BarcodeScannerListener } from "@/components/pos/BarcodeScannerListener";
import { ProductSearchModal } from "@/components/pos/ProductSearchModal";
import { CartItemList } from "@/components/pos/CartItemList";
import { CartCustomerEditor } from "@/components/pos/CartCustomerEditor";
import { CartProductSearch } from "@/components/pos/CartProductSearch";
import { DuplicateLineDialog } from "@/components/pos/DuplicateLineDialog";
import { VentasAbiertas, idPestanaVenta } from "@/components/pos/VentasAbiertas";
import { PaymentModal } from "@/components/pos/PaymentModal";
import { ReceiptPrint } from "@/components/pos/ReceiptPrint";
import { PendingSalesPanel } from "@/components/pos/PendingSalesPanel";
import { AvisosVentasCompartidas } from "@/components/pos/AvisosVentasCompartidas";
import { AvisosVentasPendientes } from "@/components/pos/AvisosVentasPendientes";
import { VentasDeOtrasCajas } from "@/components/pos/VentasDeOtrasCajas";
import { VentasSinEnviar } from "@/components/pos/VentasSinEnviar";
import { useCatalogoPOS } from "@/lib/pos/catalogo";
import { useVentasGuardadas } from "@/lib/pos/ventasGuardadas";
import { useCajeroVenta } from "@/lib/pos/cajero";
import { SelectorCajero } from "@/components/pos/SelectorCajero";
import { CLASE_ACCION_POS } from "@/components/pos/estilos";
import { documentoHabilitado } from "@/lib/pos/types";
import type { PaymentEntry, SalePayload } from "@/lib/pos/types";

export default function POSPage(): JSX.Element {
  const currentTenant = useAuthStore((s) => s.currentTenant) ?? "motoshop";
  // Copia local del catálogo: la pistola agrega sin esperar a la PC.
  useCatalogoPOS(currentTenant);
  const user = useAuthStore((s) => s.user);
  const displayName = useAuthStore((s) => s.displayName);
  const setDisplayName = useAuthStore((s) => s.setDisplayName);
  const nombreUsuario = displayName?.trim() || user || "Cajero Principal";
  // Cajero de la venta: el usuario con sesión o el que se eligió en esta caja.
  const cajeroVenta = useCajeroVenta(currentTenant, user, nombreUsuario);
  const cashierName = cajeroVenta.cajero.nombre;

  const setTenant = usePOSStore((s) => s.setTenant);

  // Sincronizar tenant en el store de POS para aislar el carrito y sesión
  useEffect(() => {
    setTenant(currentTenant);
  }, [currentTenant, setTenant]);
  // Ventas en espera: se recuperan al recargar (después de fijar el negocio).
  useVentasGuardadas(currentTenant);
  const ventaActivaId = usePOSStore((s) => s.ventaActivaId);
  // Un cobro por venta: el de la venta visible en pantalla, los demás
  // minimizados (su verificación bancaria sigue mientras se atiende otra).
  const cobros = usePOSStore((s) => s.cobros);
  const isPaymentModalOpen = usePOSStore((s) => s.isPaymentModalOpen);
  const hayCobrosMinimizados = cobros.some(
    (id) => !(isPaymentModalOpen && id === ventaActivaId),
  );

  // Al abrir el POS, refrescar el nombre visible desde el perfil autenticado.
  // Esto corrige sesiones persistidas que aún conservaban el usuario de login.
  useEffect(() => {
    let active = true;
    void fetchMe()
      .then((me) => {
        if (active) setDisplayName(me.display_name?.trim() || me.username);
      })
      .catch(() => {
        // El nombre persistido sigue disponible si la API está temporalmente caída.
      });
    return () => {
      active = false;
    };
  }, [currentTenant, setDisplayName]);

  const cart = usePOSStore((s) => s.cart);
  const openSearchModal = usePOSStore((s) => s.openSearchModal);
  const openPaymentModal = usePOSStore((s) => s.openPaymentModal);
  const session = usePOSStore((s) => s.session);
  const setSession = usePOSStore((s) => s.setSession);
  const lastSale = usePOSStore((s) => s.lastSale);
  const isReceiptOpen = usePOSStore((s) => s.isReceiptOpen);
  const openReceipt = usePOSStore((s) => s.openReceipt);
  const closeReceipt = usePOSStore((s) => s.closeReceipt);
  const customer = usePOSStore((s) => s.customer);
  const documentType = usePOSStore((s) => s.documentType);
  const setDocumentType = usePOSStore((s) => s.setDocumentType);
  const getTotals = usePOSStore((s) => s.getTotals);

  const totals = getTotals();

  const [pendingSalesCount, setPendingSalesCount] = useState<number>(0);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [panelAbierto, setPanelAbierto] = useState(false);
  // Borrador de factura para la previsualización antes de cobrar (view-only).
  const [previewSale, setPreviewSale] = useState<SalePayload | null>(null);

  // Cargar sesión activa y ventas offline pendientes
  useEffect(() => {
    async function initPOS(): Promise<void> {
      const activeSession = await getActiveCashSession(currentTenant);
      if (activeSession && activeSession.status === "OPEN") {
        setSession(activeSession);
      }

      const pending = await getPendingSales();
      setPendingSalesCount(pending.length);
    }
    void initPOS();
  }, [currentTenant, setSession]);

  // El contador sigue a la cola: una venta que queda pendiente se ve al momento.
  useEffect(() => {
    const contar = (): void => {
      void getPendingSales().then((cola) => setPendingSalesCount(cola.length));
    };
    window.addEventListener(EVENTO_PENDIENTES, contar);
    return () => window.removeEventListener(EVENTO_PENDIENTES, contar);
  }, []);

  // Sincronizar ventas offline
  async function handleSyncPending(): Promise<void> {
    setIsSyncing(true);
    setSyncError(null);
    try {
      const result = await flushPendingSales();
      const pending = await getPendingSales();
      setPendingSalesCount(pending.length);
      // Si el servidor rechaza la venta hay que decirlo: antes fallaba en
      // silencio y la venta quedaba cobrada sin llegar al ERP.
      if (result.failed > 0 && result.error) setSyncError(result.error);
    } finally {
      setIsSyncing(false);
    }
  }

  // Previsualizar la FACTURA DEL CARRITO ACTUAL antes de cobrar.
  // NO envía la venta, NO limpia el carrito y NO imprime: es solo un borrador
  // (provisional, sin número oficial) para que el cajero valide cómo se verá.
  function handlePreviewInvoice(): void {
    if (cart.length === 0) return;

    const draftTotals = getTotals();
    const draftPayments: PaymentEntry[] = [
      {
        id: `preview-pay-${Date.now()}`,
        method: "EFECTIVO",
        amount: draftTotals.total,
      },
    ];

    const draft: SalePayload = {
      id: `preview-${Date.now()}`,
      documentType,
      documentNumber: "",
      customer,
      items: [...cart],
      totals: draftTotals,
      payments: draftPayments,
      cashReceived: 0,
      changeGiven: 0,
      sessionId: session?.id,
      cashier: cashierName,
      tenant: currentTenant,
      createdAt: new Date().toISOString(),
      status: "COMPLETED",
      provisional: true,
    };

    setPreviewSale(draft);
  }

  // Al abrir el cobro se descarta cualquier previsualización abierta.
  function handleOpenPaymentModal(): void {
    setPreviewSale(null);
    openPaymentModal();
  }

  return (
    // En el celular va de borde a borde (anula el margen del armazón) y deja libre
    // el alto de la barra de cobro; la de secciones ya la descuenta el armazón.
    <div
      className={`ops-readable -mx-4 -mb-6 -mt-4 flex min-h-[calc(100dvh-var(--app-bottom))] flex-col bg-surface lg:mx-0 lg:mb-0 lg:bg-background lg:mt-0 lg:min-h-[calc(100vh-4rem)] lg:pb-6 ${
        cart.length > 0 ? "pb-16" : ""
      }`}
    >
      {/* Listener global de códigos de barras (HID < 35ms) y atajos F7/F9 */}
      <BarcodeScannerListener tenant={currentTenant} />

      {/* Ventas en espera compartidas con la PC; aviso si el admin se lleva una. */}
      <AvisosVentasCompartidas tenant={currentTenant} />

      {/* Ventas cobradas sin confirmar: copia para el admin y limpieza de las que ya entraron. */}
      <AvisosVentasPendientes tenant={currentTenant} />

      {syncError && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 bg-rose-600 px-4 py-2 text-xs font-semibold text-white"
        >
          <span>Ventas pendientes rechazadas: {syncError}</span>
          <button
            type="button"
            onClick={() => setSyncError(null)}
            className="shrink-0 rounded border border-white/40 px-2 py-0.5 text-[11px] font-bold hover:bg-white/15"
          >
            Cerrar
          </button>
        </div>
      )}

      {/* Barra Superior / Header de Estación de Trabajo POS */}
      <header className="border-b border-border bg-surface px-4 py-2.5 text-text-primary lg:sticky lg:top-0 lg:z-30 lg:bg-surface-dark lg:py-3 lg:text-text-inverse lg:shadow-sm">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-3 gap-y-2.5 lg:gap-y-3">
          {/* Título e Indicador de Sesión de Caja */}
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-primary-fg shadow-md">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} className="h-5 w-5">
                <rect x="2" y="3" width="20" height="14" rx="2" />
                <line x1="8" y1="21" x2="16" y2="21" />
                <line x1="12" y1="17" x2="12" y2="21" />
              </svg>
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-black tracking-tight">
                  Punto de Venta
                </h1>
                <span className="hidden lg:inline rounded-md bg-surface-dark-alt px-1.5 py-0.5 text-[10px] font-mono font-bold text-text-muted">
                  v2.0 POS
                </span>
              </div>

              {/* Estado de Caja */}
              <Link
                href="/pos/caja"
                className="group flex items-center gap-1.5 text-xs text-text-muted transition-colors lg:hover:text-text-inverse"
                title="Administrar turnos y arqueos de caja"
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    session?.status === "OPEN"
                      ? "bg-emerald-400 animate-pulse"
                      : "bg-amber-400"
                  }`}
                />
                <span className="group-hover:underline">
                  {session?.status === "OPEN"
                    ? `Caja Abierta: Base ${formatMoneyFull(session.initialCash)}`
                    : "Caja cerrada • Abrir turno"}
                </span>
                <span className="text-[10px] text-primary">→</span>
              </Link>
            </div>
          </div>

          {/* Acciones y Badges de la derecha */}
          <div className="flex w-full flex-wrap items-center gap-2 lg:w-auto">
            {lastSale && lastSale.tenant === currentTenant && (
              <button
                type="button"
                onClick={openReceipt}
                className="flex h-9 items-center rounded-xl border border-primary/50 bg-primary/10 px-3 text-xs font-bold text-primary hover:bg-primary/25 lg:h-auto lg:bg-primary/15 lg:py-1.5 lg:text-primary-fg"
                title="Reabrir el último recibo para imprimir"
              >
                🖨️ Último recibo
              </button>
            )}
            <Link
              href="/pos/facturas"
              className={CLASE_ACCION_POS}
            >
              Facturas
            </Link>
            {/* Sólo admin: ventas en espera de las otras cajas. */}
            <VentasDeOtrasCajas />
            {/* Sólo admin: ventas cobradas en cualquier caja que no llegaron a SgHermes. */}
            <VentasSinEnviar tenant={currentTenant} />
            {/* Indicador de ventas offline pendientes */}
            {pendingSalesCount > 0 && (
              <button
                type="button"
                onClick={() => setPanelAbierto(true)}
                disabled={isSyncing}
                className="flex h-9 items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 text-xs font-bold text-amber-800 transition-all hover:bg-amber-500/20 lg:h-auto lg:py-1.5 lg:text-amber-300"
                title="Sincronizar ventas offline encoladas"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className={`h-3.5 w-3.5 ${isSyncing ? "animate-spin" : ""}`}>
                  <path d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                </svg>
                <span>{pendingSalesCount} Offline</span>
              </button>
            )}

            {/* Selector de tipo de comprobante */}
            <div className="hidden items-center lg:flex">
              <label htmlFor="topDocTypeSelect" className="sr-only">Tipo de Documento</label>
              <select
                id="topDocTypeSelect"
                value={documentType}
                onChange={(e) => setDocumentType(e.target.value as typeof documentType)}
                className="h-9 rounded-xl border border-surface-dark-alt bg-surface-dark-alt px-2.5 text-xs font-bold text-text-inverse focus:border-primary focus:outline-none"
              >
                {/* Sólo Ticket POS es seleccionable: ver DOCUMENTOS_HABILITADOS. */}
                <option value="FACTURA_VENTA" disabled={!documentoHabilitado("FACTURA_VENTA")}>
                  Factura Electrónica (DIAN: no habilitada)
                </option>
                <option value="POS_TICKET" disabled={!documentoHabilitado("POS_TICKET")}>
                  Ticket POS
                </option>
                <option value="REMISION" disabled={!documentoHabilitado("REMISION")}>
                  Remisión (no habilitada)
                </option>
                <option value="COTIZACION" disabled={!documentoHabilitado("COTIZACION")}>
                  Cotización (no habilitada)
                </option>
              </select>
            </div>
          </div>
        </div>
      </header>

      <PendingSalesPanel
        open={panelAbierto}
        tenant={currentTenant}
        onClose={() => setPanelAbierto(false)}
        onCountChange={(count) => setPendingSalesCount(count)}
      />

      {/* Un solo panel: el carrito. El buscador vive en su cabecera, junto al
          cliente, y abre el modal de productos en tabla (el mismo de F7). */}
      <main className="mx-auto flex w-full min-w-0 max-w-7xl flex-1 flex-col lg:p-4">
        <section
          id="pos-venta-panel"
          role="tabpanel"
          aria-labelledby={idPestanaVenta(ventaActivaId)}
          className="flex min-h-[22rem] flex-col bg-surface p-4 pt-3 lg:rounded-3xl lg:border lg:border-border lg:shadow-sm"
        >
          <h2 className="sr-only">Productos en el carrito</h2>
          {/* Ventas abiertas (pestañas) y cajero. La venta visible es la que
              recibe la pistola, el buscador y el cobro. */}
          <div className="mb-3 flex flex-wrap items-end justify-between gap-x-4 gap-y-1 border-b border-border">
            <VentasAbiertas />
            {/* En pantallas angostas el espacio es de las pestañas. */}
            <div className="hidden sm:block">
              <SelectorCajero
                cajero={cajeroVenta.cajero}
                lista={cajeroVenta.lista}
                nombreUsuario={nombreUsuario}
                onElegir={cajeroVenta.elegir}
              />
            </div>
          </div>

          {/* Cobros abiertos. El de la venta visible es el diálogo de cobro;
              los minimizados quedan aquí como tarjetas con su estado. */}
          <div
            role={hayCobrosMinimizados ? "region" : undefined}
            aria-label={hayCobrosMinimizados ? "Cobros en espera" : undefined}
            className={hayCobrosMinimizados ? "mb-3 flex flex-wrap gap-2" : "contents"}
          >
            {cobros.map((id) => (
              <PaymentModal
                key={id}
                ventaId={id}
                tenant={currentTenant}
                cashierName={cashierName}
                cajeroNit={cajeroVenta.cajero.nitElegido}
                cajeroSesion={nombreUsuario}
                onSaleComplete={() => {
                  // Cerrar la previsualización (si quedó abierta) al completar la venta.
                  setPreviewSale(null);
                }}
              />
            ))}
          </div>

          {/* Cliente + buscador de productos en una sola fila (apilados en móvil) */}
          <div className="mb-3 lg:border-b lg:border-border lg:pb-4">
            <CartCustomerEditor>
              <CartProductSearch tenant={currentTenant} />
            </CartCustomerEditor>
          </div>

          {/* Listado de Productos en el Carrito */}
          <div className="flex-1 lg:max-h-[calc(100vh-20rem)] lg:overflow-y-auto lg:pr-1">
            <CartItemList onOpenSearch={() => openSearchModal()} />
          </div>

          {/* Desglose de totales: abajo a la derecha, junto al botón de cobro */}
          {cart.length > 0 && (
            <div className="mt-4 border-t border-border pt-4 lg:flex lg:justify-end">
              <div className="space-y-2 lg:w-[26rem]">
                <div className="flex justify-between text-xs text-text-secondary">
                  <span>Subtotal ({totals.itemCount} unds):</span>
                  <span className="font-semibold">{formatMoneyFull(totals.subtotal)}</span>
                </div>

                {totals.totalDiscount > 0 && (
                  <div className="flex justify-between text-xs text-amber-700">
                    <span>Descuentos aplicados:</span>
                    <span className="font-bold">-{formatMoneyFull(totals.totalDiscount)}</span>
                  </div>
                )}

                {totals.totalVat > 0 && (
                  <div className="flex justify-between text-xs text-text-secondary">
                    <span>IVA discriminado:</span>
                    <span className="font-semibold">+{formatMoneyFull(totals.totalVat)}</span>
                  </div>
                )}

                {/* En el celular el total, "Ver" y "Cobrar" están siempre a la
                    vista en la barra de cobro: no se repiten aquí. */}
                <div className="hidden items-baseline justify-between border-t border-border pt-2 lg:flex">
                  <span className="text-base font-black text-text-primary">
                    TOTAL A PAGAR:
                  </span>
                  <span className="text-2xl font-black text-primary">
                    {formatMoneyFull(totals.total)}
                  </span>
                </div>

                {/* Previsualizar la factura con el carrito actual (sin cobrar) */}
                <button
                  type="button"
                  onClick={handlePreviewInvoice}
                  disabled={cart.length === 0}
                  className="mt-3 hidden w-full items-center justify-center gap-2 rounded-2xl border border-border lg:flex bg-surface-alt py-2.5 text-xs font-bold text-primary hover:bg-surface-dark hover:text-text-inverse active:scale-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} className="h-4 w-4">
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                  <span>Previsualizar factura</span>
                </button>

                {/* Botón Principal de Cobro Desktop */}
                <button
                  type="button"
                  onClick={handleOpenPaymentModal}
                  className="mt-2 hidden w-full items-center justify-center gap-2 rounded-2xl bg-primary py-3.5 lg:flex text-base font-black text-primary-fg shadow-lg hover:bg-primary-dark active:scale-95 transition-all"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} className="h-5 w-5">
                    <rect x="2" y="5" width="20" height="14" rx="2" />
                    <line x1="2" y1="10" x2="22" y2="10" />
                  </svg>
                  <span>Cobrar {formatMoneyFull(totals.total)} [F9]</span>
                </button>
              </div>
            </div>
          )}
        </section>
      </main>

      {/* Barra de cobro en celular (< lg): encima de la barra de secciones. */}
      {cart.length > 0 && (
        <aside
          aria-label="Resumen de compra y pago rápido"
          className="fixed inset-x-0 bottom-[var(--app-bottom)] z-40 border-t border-border bg-surface px-4 py-2 shadow-[0_-6px_20px_rgba(0,0,0,0.06)] lg:hidden"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="truncate text-xs font-semibold text-text-muted">
                {cart.length} {cart.length === 1 ? "producto" : "productos"} · {totals.itemCount} unds
              </div>
              <div className="truncate text-xl font-black leading-tight tabular-nums text-text-primary">
                {formatMoneyFull(totals.total)}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={handlePreviewInvoice}
                disabled={cart.length === 0}
                className="h-12 rounded-2xl border border-border bg-surface-alt px-4 text-sm font-bold text-text-secondary transition-all active:scale-95 disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100"
                title="Previsualizar factura (sin imprimir)"
              >
                Ver
              </button>

              <button
                type="button"
                onClick={handleOpenPaymentModal}
                className="flex h-12 items-center gap-2 rounded-2xl bg-primary px-6 text-base font-black text-primary-fg transition-all active:scale-95"
              >
                <span>Cobrar</span>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} className="h-4 w-4">
                  <polyline points="9 18 15 12 9 6" />
                </svg>
              </button>
            </div>
          </div>
        </aside>
      )}

      {/* Modales Especializados */}
      <ProductSearchModal tenant={currentTenant} />
      {/* Después de la búsqueda: al cerrarse ésta, el diálogo toma el foco. */}
      <DuplicateLineDialog />
      {isReceiptOpen && lastSale && (
        <ReceiptPrint
          sale={lastSale}
          tenant={lastSale.tenant}
          cashier={cashierName}
          onClose={closeReceipt}
        />
      )}

      {/* Previsualización del carrito ANTES de cobrar: view-only, no imprime. */}
      {previewSale && (
        <ReceiptPrint
          sale={previewSale}
          tenant={previewSale.tenant}
          cashier={cashierName}
          preview
          onClose={() => setPreviewSale(null)}
        />
      )}
    </div>
  );
}
