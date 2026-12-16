"use client";

import { useCallback, useMemo, useState, type ClipboardEvent as EventoCopiar } from "react";
import { useRouter } from "next/navigation";
import {
  useComprobantesFoto,
  useSalesDayDetail,
  useSalesDayInvoices,
  useProductAbcMap,
  useVentasVerificadas,
  useVentasPOS,
  type DayInvoice,
  type InvoiceItem,
  type SalesDailyItem,
  type FormaPagoItem,
  type VendedorDayItem,
  type ProductAbcMap,
} from "@/lib/api/hooks";
import { formatMoneyFull } from "@/lib/format/currency";
import { etiquetaHora12, formatoHora12 } from "@/lib/format/hora";
import { ordenarFacturasRecientesPrimero } from "@/lib/sales/movimientos";
import {
  copiarTablaAlPortapapeles,
  ponerTablaEnEventoCopiar,
  tablaFacturas,
} from "@/lib/sales/facturasExcel";
import { useVeMargen } from "@/lib/auth/margen";
import { Card } from "@/components/ui/Card";
import { Stat } from "@/components/ui/Stat";
import { Skeleton } from "@/components/ui/Skeleton";
import { Table } from "@/components/ui/Table";
import { Collapsible } from "@/components/ui/Collapsible";
import { BankVerifyModal } from "@/components/sales/BankVerifyModal";
import {
  ComprobanteFotoModal,
  type ComprobanteFotoTarget,
} from "@/components/sales/ComprobanteFotoModal";
import {
  guardarVerificacionVenta,
  resultadoDelJob,
  type BankJob,
  type VentaVerificada,
} from "@/lib/erp/bank";
import {
  collectInvoiceFormasPago,
  diasAtras,
  formatoDuracionVerificacion,
  invoiceIncludesFormaPago,
  puedeVerificarPago,
  valorVerificacionFactura,
} from "@/lib/erp/bankPresentation";
import {
  useColaVerificacion,
  type EstadoSesion,
  type PedidoVerificacion,
} from "@/components/sales/useColaVerificacion";
import { AbcChip } from "@/components/productos/Chips";
import { ProductosVendidosTabla } from "@/components/ventas/ProductosVendidosTabla";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from "recharts";

const PAY_COLORS = ["#0EA5E9", "#10B981", "#F59E0B", "#EF4444", "#8B5CF6", "#EC4899", "#84CC16", "#6B7280"];

function formatDateLong(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  const dayNames = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
  const monthNames = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
  return `${dayNames[d.getDay()]}, ${d.getDate()} de ${monthNames[d.getMonth()]} de ${d.getFullYear()}`;
}

function hourLabel(hour: number): string {
  return etiquetaHora12(hour);
}

export interface DayDetailContentProps {
  date: string;
  onRefreshOverview?: () => Promise<unknown> | unknown;
  isOverviewRefreshing?: boolean;
}

export function DayDetailContent({
  date,
  onRefreshOverview,
  isOverviewRefreshing = false,
}: DayDetailContentProps): JSX.Element {
  const router = useRouter();
  const detail = useSalesDayDetail(date || null);
  const invoices = useSalesDayInvoices(date || null);
  const abcMap = useProductAbcMap(180);

  const [searchProducto, setSearchProducto] = useState("");
  const [filterFormaPago, setFilterFormaPago] = useState<string | null>(null);

  const productosFiltrados = useMemo(() => {
    if (!detail.data) return [];
    const q = searchProducto.trim().toLowerCase();
    if (!q) return detail.data.productos_top;
    return detail.data.productos_top.filter(
      (p) => p.nombre.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q),
    );
  }, [detail.data, searchProducto]);

  // La última factura ingresada arriba, la primera del día abajo.
  const facturasFiltradas = useMemo(() => {
    if (!invoices.data) return [];
    const recientesPrimero = ordenarFacturasRecientesPrimero(invoices.data.invoices);
    if (!filterFormaPago) return recientesPrimero;
    return recientesPrimero.filter((inv) =>
      invoiceIncludesFormaPago(inv, filterFormaPago),
    );
  }, [invoices.data, filterFormaPago]);

  if (!date) {
    return <div className="rounded-lg border border-dashed border-border bg-surface-alt p-8 text-center text-sm text-text-muted">Seleccioná un día para ver el detalle.</div>;
  }

  if (detail.isLoading) {
    return (
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-20 rounded-xl" />)}
      </div>
    );
  }

  if (detail.error) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
        No se pudieron cargar los detalles del día.
      </div>
    );
  }

  if (!detail.data) return <DayDetailSkeleton />;

  return (
    <DayContent
      detail={detail.data}
      invoices={invoices}
      productosFiltrados={productosFiltrados}
      facturasFiltradas={facturasFiltradas}
      searchProducto={searchProducto}
      setSearchProducto={setSearchProducto}
      filterFormaPago={filterFormaPago}
      setFilterFormaPago={setFilterFormaPago}
      abcMap={abcMap.data}
      onProductClick={(sku) => router.push(`/dashboards/productos/${encodeURIComponent(sku)}`)}
      onRefresh={() => {
        void Promise.all([
          detail.mutate(),
          invoices.mutate(),
          onRefreshOverview?.(),
        ]);
      }}
      isRefreshing={
        detail.isValidating || invoices.isValidating || isOverviewRefreshing
      }
    />
  );
}

function DayDetailSkeleton(): JSX.Element {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-20 rounded-xl" />)}
      </div>
      <Skeleton className="h-64 rounded-xl" />
    </div>
  );
}

// ── DayContent (inner) ──────────────────────────────────────────────────

interface DayContentProps {
  detail: NonNullable<ReturnType<typeof useSalesDayDetail>["data"]>;
  invoices: ReturnType<typeof useSalesDayInvoices>;
  productosFiltrados: SalesDailyItem[];
  facturasFiltradas: DayInvoice[];
  searchProducto: string;
  setSearchProducto: (v: string) => void;
  filterFormaPago: string | null;
  setFilterFormaPago: (v: string | null) => void;
  abcMap?: ProductAbcMap;
  onProductClick: (sku: string) => void;
  onRefresh?: () => void;
  isRefreshing?: boolean;
}

function DayContent({
  detail,
  invoices,
  productosFiltrados,
  facturasFiltradas,
  searchProducto,
  setSearchProducto,
  filterFormaPago,
  setFilterFormaPago,
  abcMap,
  onProductClick,
  onRefresh,
  isRefreshing,
}: DayContentProps): JSX.Element {
  // Costo y ganancia: el admin siempre; gerencia y vendedores según su rol.
  const veMargen = useVeMargen();
  const [verificando, setVerificando] = useState<DayInvoice | null>(null);
  const [fotoModalTarget, setFotoModalTarget] = useState<ComprobanteFotoTarget | null>(null);
  // Una sola consulta por día: el mapa se cruza con las facturas ya cargadas.
  const verificadas = useVentasVerificadas(invoices.data?.date ?? null);
  const fotosComprobante = useComprobantesFoto(invoices.data?.date ?? null);
  const ventasPOS = useVentasPOS(invoices.data?.date ?? null);
  const facturasAnuladas = useMemo(
    () => ordenarFacturasRecientesPrimero((ventasPOS.data ?? []).filter((venta) => venta.anulada)),
    [ventasPOS.data],
  );
  const mapaVerificadas = useMemo(() => {
    const mapa = new Map<string, VentaVerificada>();
    for (const item of verificadas.data ?? []) {
      mapa.set(`${item.cod_clase}-${item.num_documento}`, item);
    }
    return mapa;
  }, [verificadas.data]);
  const setFotosComprobante = useMemo(() => {
    const set = new Set<string>();
    for (const item of fotosComprobante.data ?? []) {
      set.add(`${item.cod_clase}-${item.num_documento}`);
    }
    return set;
  }, [fotosComprobante.data]);

  // Excel: las tarjetas son texto suelto y se pegaban en una sola columna.
  const [copiadoExcel, setCopiadoExcel] = useState<"ok" | "error" | null>(null);
  const copiarParaExcel = async (): Promise<void> => {
    const ok = await copiarTablaAlPortapapeles(
      tablaFacturas(facturasFiltradas, { conGanancia: veMargen }),
    );
    setCopiadoExcel(ok ? "ok" : "error");
    window.setTimeout(() => setCopiadoExcel(null), 2500);
  };
  // Ctrl+C sobre varias facturas seleccionadas con el mouse: se copian como
  // tabla (una fila por factura). Dentro de una sola factura se copia normal.
  const copiarSeleccion = (evento: EventoCopiar<HTMLDivElement>): void => {
    const seleccion = window.getSelection();
    if (!seleccion || seleccion.isCollapsed) return;
    const tocadas = new Set(
      Array.from(evento.currentTarget.querySelectorAll<HTMLElement>("[data-factura]"))
        .filter((tarjeta) => seleccion.containsNode(tarjeta, true))
        .map((tarjeta) => tarjeta.dataset.factura),
    );
    if (tocadas.size < 2) return;
    const filas = facturasFiltradas.filter((inv) => tocadas.has(claveFactura(inv)));
    ponerTablaEnEventoCopiar(evento.clipboardData, tablaFacturas(filas, { conGanancia: veMargen }));
    evento.preventDefault();
  };

  const estampar = useCallback(
    (pedido: PedidoVerificacion, job: BankJob) => {
      const candidato = resultadoDelJob(job)?.candidato ?? null;
      const estado =
        job.estado === "resuelto"
          ? "verificado"
          : job.estado === "ambiguo"
            ? "ambiguo"
            : "sin_coincidencia";
      let duracionSegundos =
        typeof job.duracion_segundos === "number" &&
        Number.isFinite(job.duracion_segundos)
          ? Math.max(1, Math.round(job.duracion_segundos))
          : undefined;
      if (duracionSegundos === undefined && job.creado_en && job.actualizado_en) {
        const diff = Math.round(
          (new Date(job.actualizado_en).getTime() -
            new Date(job.creado_en).getTime()) /
            1000,
        );
        if (Number.isFinite(diff) && diff >= 0) {
          duracionSegundos = Math.max(1, diff);
        }
      }
      void guardarVerificacionVenta({
        codClase: pedido.codClase,
        numDocumento: pedido.numDocumento,
        fechaVenta: pedido.fecha,
        valor: pedido.valor,
        estado,
        jobId: job.job_id,
        pagador: candidato?.pagadorNombre,
        referencia: candidato?.referencia,
        fechaMovimiento: candidato?.fecha,
        duracionSegundos,
      }).then((guardado) => {
        if (guardado) void verificadas.mutate();
      });
    },
    [verificadas],
  );

  // El nodo raspa de a una: acá se encola y se respeta el turno.
  const cola = useColaVerificacion(estampar);

  const pedidoDe = (venta: DayInvoice): PedidoVerificacion => ({
    clave: claveFactura(venta),
    codClase: venta.cod_clase,
    numDocumento: venta.num_documento,
    fecha: invoices.data?.date ?? "",
    valor: valorVerificacionFactura(venta),
    referencia: `${venta.prefijo ?? ""}-${venta.num_documento}`,
    nombreEsperado: venta.cliente || undefined,
  });

  const hourPico = detail.hora_pico !== null ? hourLabel(detail.hora_pico) : "—";
  const ventasHoraPico = detail.hora_pico !== null
    ? detail.distribucion_horaria.find((h) => h.hour === detail.hora_pico)?.total_ventas ?? 0
    : 0;
  const pctHoraPico = detail.total_ventas > 0 ? (ventasHoraPico / detail.total_ventas) * 100 : 0;

  return (
    <>
      {/* KPIs */}
      <div className={`grid grid-cols-2 gap-3 ${veMargen ? "md:grid-cols-4" : "md:grid-cols-3"}`}>
        <Card><Stat label="Ventas del día" value={formatMoneyFull(detail.total_ventas)} subtitle={`${detail.total_facturas} facturas`} /></Card>
        <Card><Stat label="Ticket promedio" value={formatMoneyFull(detail.ticket_promedio)} subtitle={`Max ${formatMoneyFull(detail.ticket_mas_alto)}`} /></Card>
        {veMargen && (
          <Card>
            <Stat
              label="Ganancia del día"
              value={formatMoneyFull(detail.margen_bruto)}
              subtitle={detail.margen_porcentaje !== null ? `${detail.margen_porcentaje.toFixed(1)}% de margen` : "venta − costo"}
            />
          </Card>
        )}
        <Card><Stat label="Ítems por factura" value={detail.items_por_factura.toFixed(1)} subtitle={`Hora pico ${hourPico}`} /></Card>
      </div>

      {/* Insight box hora pico */}
      {detail.hora_pico !== null && (
        <div className="rounded-lg border border-primary/30 bg-primary/5 px-4 py-3 text-sm">
          <span className="font-semibold text-primary">Tu pico fue {hourPico}</span>
          <span className="text-text-secondary"> — {pctHoraPico.toFixed(0)}% del día se vendió en esa hora.</span>
        </div>
      )}

      {/* Distribución horaria */}
      <Card header={<h3 className="font-semibold text-text-primary">Distribución por hora</h3>}>
        {detail.distribucion_horaria.length === 0 ? (
          <p className="py-6 text-center text-sm text-text-muted">Sin registros de hora en este día.</p>
        ) : (
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={detail.distribucion_horaria}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
              <XAxis dataKey="hour" tickFormatter={(h: number) => etiquetaHora12(h, true)} tick={{ fontSize: 10 }} stroke="#a3a3a3" />
              <YAxis tick={{ fontSize: 10 }} stroke="#a3a3a3" tickFormatter={(v: number) => `$${(v / 1e6).toFixed(1)}M`} />
              <Tooltip
                formatter={(value) => formatMoneyFull(Number(value))}
                labelFormatter={(h) => hourLabel(Number(h))}
                contentStyle={{ borderRadius: "8px", fontSize: "12px" }}
              />
              <Bar dataKey="total_ventas" fill="var(--color-primary, #C83828)" name="Ventas" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        )}
      </Card>

      {/* V1.13: TODOS los productos vendidos del día — sortable + buscable */}
      <Collapsible
        header={
          <div>
            <div className="text-sm font-semibold text-text-primary">Productos vendidos del día</div>
            <div className="text-xs text-text-muted">{detail.productos_top.length} productos · ordenable por columnas</div>
          </div>
        }
        badge={`${detail.productos_top.length} productos`}
      >
        <input
          type="search"
          value={searchProducto}
          onChange={(e) => setSearchProducto(e.target.value)}
          placeholder="Buscar producto o SKU…"
          className="mb-3 block w-full max-w-md rounded-lg border border-border bg-surface px-3 py-2 text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/15"
        />
        {productosFiltrados.length === 0 ? (
          <p className="py-4 text-center text-sm text-text-muted">Sin resultados.</p>
        ) : (
          <ProductosVendidosTabla
            productos={productosFiltrados}
            abcMap={abcMap}
            initialLimit={10}
            isFullDataset={true}
          />
        )}
      </Collapsible>

      {/* Facturas del día con sus items — todas colapsables */}
      <Collapsible
        header={
          <div>
            <div className="text-sm font-semibold text-text-primary">Facturas del día con sus productos</div>
            <div className="text-xs text-text-muted">
              {invoices.data ? `${invoices.data.total_facturas} facturas · ${invoices.data.total_items} items` : "cargando…"}
            </div>
          </div>
        }
        badge={invoices.data ? `${invoices.data.total_facturas}` : ""}
        defaultOpen
      >
        {invoices.isLoading ? (
          <Skeleton className="h-32 rounded-lg" />
        ) : invoices.error ? (
          <p className="py-4 text-sm text-red-600 text-center">No se pudieron cargar las facturas.</p>
        ) : invoices.data && invoices.data.invoices.length > 0 ? (
          <>
            {/* Filtro por forma de pago (contempla pagos mixtos) */}
            <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
              <span className="text-text-muted">Filtrar por forma de pago:</span>
              {collectInvoiceFormasPago(invoices.data.invoices).map(({ cod_formapago: cod, nombre_formapago: label }) => {
                const active = filterFormaPago === cod;
                return (
                  <button
                    key={cod}
                    type="button"
                    onClick={() => setFilterFormaPago(active ? null : cod)}
                    className={`rounded-full border px-2.5 py-1 transition-colors ${active ? "border-primary bg-primary/10 text-primary" : "border-border bg-surface text-text-secondary hover:bg-surface-alt"}`}
                  >
                    {label}
                  </button>
                );
              })}
              {filterFormaPago && (
                <button type="button" onClick={() => setFilterFormaPago(null)} className="text-primary underline">
                  Quitar filtro
                </button>
              )}
              <span className="ml-auto flex items-center gap-2 text-text-muted">
                <span>
                  {facturasFiltradas.length} de {invoices.data.invoices.length}
                </span>
                {onRefresh && (
                  <button
                    type="button"
                    onClick={() => {
                      onRefresh();
                      void verificadas.mutate();
                      void fotosComprobante.mutate();
                    }}
                    disabled={isRefreshing}
                    className="rounded-lg border border-border bg-surface px-2.5 py-1 text-[11px] font-semibold text-text-secondary hover:bg-surface-alt disabled:opacity-50"
                  >
                    {isRefreshing ? "Actualizando…" : "↻ Actualizar"}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void copiarParaExcel()}
                  disabled={facturasFiltradas.length === 0}
                  title="Copia las facturas de la lista como tabla, lista para pegar en Excel"
                  className="rounded-lg border border-border bg-surface px-2.5 py-1 text-[11px] font-semibold text-text-secondary hover:bg-surface-alt disabled:opacity-50"
                >
                  {copiadoExcel === "ok"
                    ? "✓ Copiado"
                    : copiadoExcel === "error"
                      ? "No se pudo copiar"
                      : "Copiar para Excel"}
                </button>
              </span>
            </div>

            <div className="space-y-2" onCopy={copiarSeleccion}>
              {facturasFiltradas.map((inv) => (
                <div key={claveFactura(inv)} data-factura={claveFactura(inv)}>
                  <InvoiceCard
                    invoice={inv}
                    abcMap={abcMap}
                    onProductClick={onProductClick}
                    fechaDia={invoices.data?.date}
                    onVerify={setVerificando}
                    verificada={mapaVerificadas.get(claveFactura(inv)) ?? null}
                    sesionVerificacion={cola.sesiones[claveFactura(inv)]}
                    posicionEnCola={cola.posicion(claveFactura(inv))}
                    tieneFoto={setFotosComprobante.has(claveFactura(inv))}
                    onVerFoto={(venta) => {
                      if (!invoices.data?.date) return;
                      setFotoModalTarget({
                        codClase: venta.cod_clase,
                        numDocumento: venta.num_documento,
                        fecha: invoices.data.date,
                        label: `${venta.prefijo ?? ""}-${venta.num_documento}`,
                      });
                    }}
                  />
                </div>
              ))}
            </div>
          </>
        ) : (
          <div className="flex flex-col items-center gap-2 py-4 text-center text-sm text-text-muted">
            <p>Sin facturas en este día.</p>
            {onRefresh && (
              <button
                type="button"
                onClick={() => {
                  onRefresh();
                  void verificadas.mutate();
                }}
                disabled={isRefreshing}
                className="rounded-lg border border-border bg-surface px-3 py-1 text-xs font-semibold text-text-secondary hover:bg-surface-alt disabled:opacity-50"
              >
                {isRefreshing ? "Actualizando…" : "↻ Actualizar"}
              </button>
            )}
          </div>
        )}
      </Collapsible>

      <Collapsible
        className="border-rose-300"
        header={
          <div>
            <div className="text-sm font-semibold text-rose-800">Facturas anuladas</div>
            <div className="text-xs text-text-muted">
              {ventasPOS.isLoading
                ? "Cargando anulaciones…"
                : ventasPOS.error
                  ? "No se pudieron consultar las anulaciones"
                  : `${facturasAnuladas.length} anuladas · excluidas de las ventas vigentes`}
            </div>
          </div>
        }
        badge={`${facturasAnuladas.length}`}
      >
        {ventasPOS.error ? (
          <p role="alert" className="text-sm text-rose-700">
            No se pudieron consultar las anulaciones de SgHermes. Actualiza el detalle para reintentar.
          </p>
        ) : facturasAnuladas.length === 0 ? (
          <p className="text-sm text-text-muted">No hay facturas anuladas para esta fecha.</p>
        ) : (
          <div className="space-y-2">
            {facturasAnuladas.map((venta) => (
              <div
                key={`${venta.codclase}-${venta.numfven}`}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm"
              >
                <span className="min-w-[4.25rem] text-xs tabular-nums text-text-secondary">{formatoHora12(venta.hora)}</span>
                <span className="font-bold text-rose-900">{venta.documento}</span>
                <span className="text-xs text-rose-800">ANULADA</span>
                {venta.fecha_anulacion && (
                  <span className="text-xs text-rose-700">Anulada: {venta.fecha_anulacion.slice(0, 10)}</span>
                )}
                <span className="min-w-0 flex-1 truncate text-xs text-text-secondary">
                  {venta.cliente || "Consumidor Final"}
                </span>
                <span className="text-xs text-text-muted">{venta.origen ?? "SgHermes"}</span>
                <span className="font-semibold text-rose-900">{formatMoneyFull(Number(venta.total))}</span>
              </div>
            ))}
          </div>
        )}
      </Collapsible>

      <BankVerifyModal
        open={verificando !== null}
        onClose={() => setVerificando(null)}
        valor={verificando ? valorVerificacionFactura(verificando) : 0}
        totalFactura={verificando?.total}
        fecha={invoices.data?.date ?? ""}
        referencia={
          verificando
            ? `${verificando.prefijo ?? ""}-${verificando.num_documento}`
            : ""
        }
        sesion={
          verificando ? cola.sesiones[claveFactura(verificando)] : undefined
        }
        verificada={
          verificando ? (mapaVerificadas.get(claveFactura(verificando)) ?? null) : null
        }
        posicion={verificando ? cola.posicion(claveFactura(verificando)) : null}
        total={cola.total}
        onVerificar={() => {
          if (verificando) cola.encolar(pedidoDe(verificando));
        }}
        onForzar={() => {
          if (verificando) cola.forzarPrioridad(pedidoDe(verificando));
        }}
        onCancelar={() => {
          if (verificando) cola.cancelar(claveFactura(verificando));
        }}
      />

      <ComprobanteFotoModal
        target={fotoModalTarget}
        onClose={() => setFotoModalTarget(null)}
      />

      {/* Vendedores + Formas de pago + Comparativas */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {/* Vendedores */}
        <Collapsible
          header={<div className="text-sm font-semibold text-text-primary">Vendedores del día</div>}
          badge={`${detail.vendedores_top.length}`}
        >
          {detail.vendedores_top.length === 0 ? (
            <p className="py-4 text-center text-sm text-text-muted">Sin datos de vendedor.</p>
          ) : (
            <Table
              columns={[
                { header: "#", cell: (_: VendedorDayItem, idx?: number) => String((idx ?? 0) + 1), align: "right" },
                { header: "Vendedor", cell: (r: VendedorDayItem) => <span className="text-xs">{r.nombre_vendedor}</span> },
                { header: "Ventas", cell: (r: VendedorDayItem) => formatMoneyFull(r.total_ventas), align: "right" },
                { header: "Fact.", cell: (r: VendedorDayItem) => r.num_facturas.toString(), align: "right" },
                { header: "%", cell: (r: VendedorDayItem) => (r.porcentaje !== null ? `${r.porcentaje.toFixed(1)}%` : "—"), align: "right" },
              ]}
              data={detail.vendedores_top}
              keyFn={(r: VendedorDayItem, idx?: number) => `${r.nit_vendedor ?? ""}-${idx ?? 0}`}
              striped
            />
          )}
        </Collapsible>

        {/* Forma de pago */}
        <Collapsible
          header={<div className="text-sm font-semibold text-text-primary">Forma de pago</div>}
          badge={`${detail.formas_pago.length}`}
        >
          {detail.formas_pago.length === 0 ? (
            <p className="py-4 text-center text-sm text-text-muted">Sin datos.</p>
          ) : (
            <div className="flex min-w-0 flex-col gap-4 sm:flex-row sm:items-center">
              <div className="shrink-0" style={{ width: 130, height: 130 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={detail.formas_pago} dataKey="total_ventas" nameKey="nombre" cx="50%" cy="50%" outerRadius={55} innerRadius={28} paddingAngle={2}>
                      {detail.formas_pago.map((_, idx) => (
                        <Cell key={idx} fill={PAY_COLORS[idx % PAY_COLORS.length]} />
                      ))}
                    </Pie>
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <ul className="min-w-0 w-full flex-1 space-y-1.5 text-xs">
                {detail.formas_pago.map((f: FormaPagoItem, idx: number) => (
                  <li key={f.cod_formapago} className="flex min-w-0 items-center gap-2">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: PAY_COLORS[idx % PAY_COLORS.length] }} />
                    <span className="min-w-0 flex-1 truncate text-text-secondary">{f.nombre}</span>
                    <span className="shrink-0 font-semibold text-text-primary">{f.porcentaje.toFixed(0)}%</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Collapsible>
      </div>

      {/* Comparativas */}
      {detail.comparativas.length > 0 && (
        <Card header={<h3 className="font-semibold text-text-primary">Comparativa</h3>}>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {detail.comparativas.map((c) => {
              const positive = c.delta_porcentaje !== null && c.delta_porcentaje > 0;
              const negative = c.delta_porcentaje !== null && c.delta_porcentaje < 0;
              return (
                <div key={c.label} className="rounded-lg border border-border bg-surface-alt/40 px-3 py-2">
                  <div className="text-xs text-text-muted capitalize">{c.label}</div>
                  <div className="text-[10px] text-text-muted">{c.fecha_comparada}</div>
                  <div className="mt-1 text-base font-semibold text-text-primary">{formatMoneyFull(c.total_ventas)}</div>
                  <div className={`text-xs font-medium ${positive ? "text-green-600" : negative ? "text-red-600" : "text-text-muted"}`}>
                    {c.delta_porcentaje === null ? "—" : `${positive ? "+" : ""}${c.delta_porcentaje.toFixed(1)}%`}
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}
    </>
  );
}

// ── InvoiceCard ─────────────────────────────────────────────────────────

/** Clave con la que la cola y el mapa de verificadas identifican una factura. */
function claveFactura(invoice: DayInvoice): string {
  return `${invoice.cod_clase}-${invoice.num_documento}`;
}

export function InvoiceCard({
  invoice, abcMap, onProductClick, fechaDia, onVerify, verificada,
  sesionVerificacion, posicionEnCola, tieneFoto, onVerFoto,
}: {
  invoice: DayInvoice;
  abcMap?: ProductAbcMap;
  onProductClick?: (sku: string) => void;
  fechaDia?: string;
  onVerify?: (invoice: DayInvoice) => void;
  /** Lo que ya está guardado en el servidor para esta factura, si hay algo. */
  verificada?: VentaVerificada | null;
  /** Estado de la verificación en curso (cola, progreso o resultado). */
  sesionVerificacion?: EstadoSesion;
  /** 1 = corriendo, 2 = primera en espera…, `null` = fuera de la cola. */
  posicionEnCola?: number | null;
  tieneFoto?: boolean;
  onVerFoto?: (invoice: DayInvoice) => void;
}): JSX.Element {
  // Costo y ganancia: el admin siempre; gerencia y vendedores según su rol.
  const veMargen = useVeMargen();
  const verificar = onVerify !== undefined && puedeVerificarPago(invoice, fechaDia);
  const valorVerificar = valorVerificacionFactura(invoice);
  const tienePagoMixto = Boolean(invoice.pagos && invoice.pagos.length > 1);
  const pagoConfirmado = verificada?.estado === "verificado" ? verificada : null;
  const yaConsultada = verificada?.estado === "sin_coincidencia" ? verificada : null;
  const duracionVerificacion = formatoDuracionVerificacion(
    pagoConfirmado?.duracion_segundos,
  );
  const duracionSinCoincidencia = formatoDuracionVerificacion(
    yaConsultada?.duracion_segundos,
  );
  return (
    <Collapsible
      className="bg-surface-alt/30"
      header={
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="min-w-[4.25rem] text-xs tabular-nums text-text-muted">{formatoHora12(invoice.hora)}</span>
          <span className="text-sm font-semibold text-text-primary">
            {invoice.prefijo ?? ""}-{invoice.num_documento}
          </span>
          <span className="text-xs text-text-secondary truncate max-w-[160px]">{invoice.cliente}</span>
          {tienePagoMixto ? (
            <div className="flex flex-wrap items-center gap-1">
              {invoice.pagos!.map((p, idx) => (
                <span
                  key={idx}
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] ${
                    p.es_transferencia
                      ? "bg-primary/10 text-primary font-bold border border-primary/20"
                      : "bg-surface text-text-secondary border border-border"
                  }`}
                >
                  {p.nombre_formapago}: {formatMoneyFull(p.valor)}
                </span>
              ))}
            </div>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full bg-surface px-2 py-0.5 text-[10px] text-text-secondary border border-border">
              {invoice.nombre_formapago}
            </span>
          )}
          <span className="ml-auto flex items-center gap-2">
            {veMargen && invoice.ganancia !== null && (
              <span className="rounded-full bg-green-50 px-2 py-0.5 text-[10px] font-semibold text-green-700">
                gana {formatMoneyFull(invoice.ganancia)}
              </span>
            )}
            {Boolean(invoice.total_devoluciones) && invoice.total_devoluciones! > 0 && (
              <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                Devuelto {formatMoneyFull(invoice.total_devoluciones!)}
              </span>
            )}
            <span className="text-sm font-bold text-text-primary">{formatMoneyFull(invoice.total)}</span>
          </span>
        </div>
      }
      badge={`${invoice.items.length} item${invoice.items.length === 1 ? "" : "s"}`}
    >
      {pagoConfirmado && (
        <div
          data-testid="venta-verificada"
          className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-900"
        >
          <span className="font-bold">✓ Pago verificado</span>
          <span className="font-semibold">{pagoConfirmado.pagador}</span>
          <span className="font-mono">
            {formatMoneyFull(Number(pagoConfirmado.valor))}
          </span>
          {duracionVerificacion && (
            <span
              data-testid="venta-verificada-duracion"
              className="font-mono text-emerald-800/80"
            >
              ⏱️ {duracionVerificacion}
            </span>
          )}
          {pagoConfirmado.verificado_por && (
            <span className="text-emerald-800/70">
              por {pagoConfirmado.verificado_por}
            </span>
          )}
        </div>
      )}
      {tieneFoto && onVerFoto && (
        <div className="mb-2 flex items-center justify-between rounded-lg border border-border bg-surface px-2.5 py-1.5 text-[11px]">
          <span className="text-text-secondary">
            📷 Foto del comprobante guardada
          </span>
          <button
            type="button"
            onClick={() => onVerFoto(invoice)}
            className="rounded-md border border-primary/40 bg-primary/10 px-2.5 py-0.5 font-bold text-primary hover:bg-primary/20"
          >
            Ver foto
          </button>
        </div>
      )}
      {verificar && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface px-2.5 py-1.5">
          <div className="space-y-0.5">
            <span className="text-[11px] text-text-muted">
              {sesionVerificacion?.estado === "consultando"
                ? `Consultando el banco… ${sesionVerificacion.pct ?? 0}%`
                : sesionVerificacion?.estado === "en_cola" ||
                    (posicionEnCola ?? 0) > 1
                  ? `En cola (${posicionEnCola ?? 2}) — arranca cuando termine la anterior`
                  : sesionVerificacion?.estado === "fallido"
                    ? `✕ ${sesionVerificacion.error ?? "La verificación falló."}${sesionVerificacion.duracionSegundos ? ` (⏱️ ${formatoDuracionVerificacion(sesionVerificacion.duracionSegundos)})` : ""}`
                    : pagoConfirmado
                      ? "Ya verificado. Podés volver a consultar el banco."
                      : yaConsultada
                        ? `Se consultó el banco y no había pago ese día${duracionSinCoincidencia ? ` (⏱️ ${duracionSinCoincidencia})` : ""}.`
                        : "¿El pago entró a la cuenta? Se consulta el día de la venta."}
            </span>
            {tienePagoMixto && valorVerificar !== invoice.total && (
              <p className="text-[10px] font-semibold text-primary">
                Se verificará el pago en transferencia de {formatMoneyFull(valorVerificar)} (total factura: {formatMoneyFull(invoice.total)})
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => onVerify?.(invoice)}
            className={`shrink-0 rounded-lg border px-2.5 py-1 text-[11px] font-bold ${
              sesionVerificacion?.estado === "fallido"
                ? "border-rose-500/40 bg-rose-500/10 text-rose-800 hover:bg-rose-500/20"
                : "border-primary/40 bg-primary/10 text-primary hover:bg-primary/20"
            }`}
          >
            {sesionVerificacion?.estado === "consultando"
              ? "Consultando…"
              : sesionVerificacion?.estado === "fallido"
                ? "Reintentar verificación"
                : pagoConfirmado
                  ? "Verificar de nuevo"
                  : tienePagoMixto && valorVerificar !== invoice.total
                    ? `Verificar transferencia (${formatMoneyFull(valorVerificar)})`
                    : "Verificar pago"}
          </button>
        </div>
      )}
      <div className={`mb-2 grid grid-cols-2 gap-2 text-xs ${veMargen ? "md:grid-cols-5" : "md:grid-cols-2"}`}>
        <div><span className="text-text-muted">Vendedor:</span> <strong>{invoice.vendedor}</strong></div>
        <div><span className="text-text-muted">Subtotal:</span> <strong>{formatMoneyFull(invoice.subtotal)}</strong></div>
        {veMargen && (
          <>
            <div><span className="text-text-muted">Costo:</span> <strong>{invoice.costo_total > 0 ? formatMoneyFull(invoice.costo_total) : "—"}</strong></div>
            <div><span className="text-text-muted">Ganancia:</span> <strong className="text-green-700">{invoice.ganancia !== null ? formatMoneyFull(invoice.ganancia) : "—"}</strong></div>
            <div><span className="text-text-muted">Margen:</span> <strong>{invoice.margen_pct !== null ? `${invoice.margen_pct}%` : "—"}</strong></div>
          </>
        )}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-border text-left text-[0.65rem] uppercase tracking-wide text-text-muted">
              <th className="py-1 pr-1 text-center">Tipo</th>
              <th className="px-1">Producto</th>
              <th className="px-1 text-right">Cant.</th>
              {veMargen && <th className="px-1 text-right">Se compró</th>}
              <th className="px-1 text-right">Se vendió</th>
              {veMargen && <th className="px-1 text-right">Ganancia</th>}
            </tr>
          </thead>
          <tbody>
            {invoice.items.map((r: InvoiceItem) => {
              const abc = abcMap?.productos[r.cod_producto]?.abc;
              return (
                <tr key={`${r.num_item}-${r.cod_producto}-${r.documento_devolucion ?? "venta"}`} className="border-b border-border/40">
                  <td className="py-1 pr-1 text-center">{abc ? <AbcChip abc={abc} /> : <span className="text-text-muted">—</span>}</td>
                  <td className="px-1">
                    <button
                      type="button"
                      onClick={() => onProductClick?.(r.cod_producto)}
                      className="text-left text-text-primary hover:text-primary hover:underline"
                    >
                      {r.nombre}
                      <span className="block text-[0.6rem] text-text-muted">{r.cod_producto}</span>
                      {r.tipo_movimiento === "devolucion" && (
                        <span className="mt-0.5 inline-flex rounded-full bg-amber-500/10 px-1.5 py-0.5 text-[0.6rem] font-semibold text-amber-800">
                          Devolución {r.documento_devolucion ? `· ${r.documento_devolucion}` : ""}
                        </span>
                      )}
                    </button>
                  </td>
                  <td className="px-1 text-right tabular-nums">{r.cantidad.toLocaleString("es-CO")}</td>
                  {veMargen && (
                    <td className="px-1 text-right tabular-nums text-text-secondary">{Math.abs(r.costo_total ?? 0) > 0 ? formatMoneyFull(r.costo_total) : "—"}</td>
                  )}
                  <td className="px-1 text-right tabular-nums font-medium">{formatMoneyFull(r.total_detalle)}</td>
                  {veMargen && (
                    <td className="px-1 text-right tabular-nums">
                      {r.ganancia !== null ? (
                        <span className="text-green-700 font-semibold">{formatMoneyFull(r.ganancia)}<span className="block text-[0.6rem] font-normal text-text-muted">{r.margen_pct}%</span></span>
                      ) : "—"}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Collapsible>
  );
}
