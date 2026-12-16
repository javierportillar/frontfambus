import { useCallback } from "react";
import useSWR, { type KeyedMutator } from "swr";
import { apiFetch, apiFetchJson } from "./client";
import { getCached, setCache } from "@/lib/offline/cache";
import { useAuthStore } from "@/lib/auth/store";
import { isValidBusinessDate, isValidSupplierNit } from "@/lib/compras/routes";
import { isValidCustomerId } from "@/lib/clientes/routes";
import { sendChatMessage, type ChatReply } from "./chat";
import {
  listarComprobantesFoto,
  listarVentasPOS,
  type ComprobanteFotoRef,
  type VentaPOS,
} from "./pos";
import {
  BankNodeError,
  esEstadoFinal,
  getBankVerification,
  listarVentasVerificadas,
  type BankJob,
  type VentaVerificada,
} from "@/lib/erp/bank";
import { ErpApiError } from "@/lib/erp/errors";
import {
  type ClusterStatus,
  type ClusterNodeStatus,
  type BackendNodeInfo,
  type BackendNodeId,
  type NodeHealthStatus,
} from "./backendFailover";

export type {
  ClusterStatus,
  ClusterNodeStatus,
  BackendNodeInfo,
  BackendNodeId,
  NodeHealthStatus,
};

interface Product {
  codprod: string;
  nomprod: string;
  codbar?: string;
  precio?: number;
  [key: string]: unknown;
}

interface ProductsResponse {
  items: Product[];
  total: number;
  limit: number;
  offset: number;
}

interface StockItem {
  codbod: string;
  nombod?: string;
  cantidad: number;
}

interface StockResponse {
  sku: string;
  total: number;
  by_bodega: StockItem[];
}

const CACHE_TTL_CATALOG = 60 * 60 * 1000; // 1 hour
const CACHE_TTL_STOCK = 5 * 60 * 1000; // 5 min

async function fetchWithOfflineFallback<T>(
  tenant: string,
  url: string,
  ttlMs: number,
): Promise<T> {
  try {
    const data = await apiFetchJson<T>(url);
    await setCache(tenant, url, data, ttlMs);
    return data;
  } catch {
    const cached = await getCached<T>(tenant, url);
    if (cached) return cached;
    throw new Error("Sin conexión y sin datos cacheados");
  }
}

export function useProducts(query: string, page = 1, limit = 20) {
  const offset = (page - 1) * limit;
  const url = `/api/products?q=${encodeURIComponent(query)}&limit=${limit}&offset=${offset}`;
  const tenant = useAuthStore((s) => s.currentTenant) ?? "_no_tenant";
  const swrKey: readonly [string, string] = [tenant, url];

  return useSWR<ProductsResponse>(
    swrKey,
    (k: readonly [string, string]) => fetchWithOfflineFallback<ProductsResponse>(k[0], k[1], CACHE_TTL_CATALOG),
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: true,
      refreshWhenHidden: false,
      refreshWhenOffline: false,
      dedupingInterval: 30_000,
      keepPreviousData: true, // mantener data al cambiar tabs/filtros (evita "sin datos" prematuro)
    },
  );
}

export function useStock(sku: string | null) {
  const url = sku ? `/api/products/${encodeURIComponent(sku)}/stock` : null;
  const tenant = useAuthStore((s) => s.currentTenant) ?? "_no_tenant";
  const swrKey: readonly [string, string] | null = url ? [tenant, url] : null;

  return useSWR<StockResponse>(
    swrKey,
    (k: readonly [string, string]) => fetchWithOfflineFallback<StockResponse>(k[0], k[1], CACHE_TTL_STOCK),
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: true,
      refreshWhenHidden: false,
      refreshWhenOffline: false,
      dedupingInterval: 10_000,
      keepPreviousData: true, // mantener data al cambiar tabs/filtros (evita "sin datos" prematuro)
    },
  );
}

// ── Metrics / Dashboards ─────────────────────────────────────────────────

interface TopSkuItem {
  cod_producto: string;
  nom_producto: string;
  cantidad_total: number;
  valor_total: number;
  porcentaje_ingreso?: number;
  /** V1.15: unidad real (u, g, kg, L, etc.) — default "u". */
  unidad_medida?: string;
  presentacion?: string | null;
}

interface SalesSummary {
  business_month: string;
  ventas_mes_actual: number;
  ventas_mes_anterior: number;
  delta_porcentual?: number;
  ticket_promedio: number;
  num_facturas: number;
  top_skus: TopSkuItem[];
}

interface BodegaItem {
  cod_bodega: string;
  nom_bodega: string;
  cantidad: number;
  porcentaje: number;
}

interface InventorySummary {
  stock_total: number;
  valor_total: number;
  num_productos: number;
  por_bodega: BodegaItem[];
}

interface AbcBucket {
  categoria: string;
  num_skus: number;
  valor_total: number;
  porcentaje_ingreso: number;
}

interface AbcSegmentation {
  business_month: string;
  total_skus: number;
  total_ingresos: number;
  bucket_a: AbcBucket;
  bucket_b: AbcBucket;
  bucket_c: AbcBucket;
}

interface DormidoItem {
  cod_producto: string;
  nom_producto: string;
  ultima_compra: string | null;
  dias_sin_venta: number;
  stock_actual: number | null;
}

interface DormidosResponse {
  total: number;
  productos: DormidoItem[];
}

interface CohorteItem {
  cohorte_mes: string;
  mes_observacion: string;
  num_clientes: number;
  ticket_promedio: number;
  tasa_recurrencia?: number | null;
  muestra_pequena?: boolean;
}

interface CohortesResponse {
  cohortes: CohorteItem[];
}

const DEDUP_METRICS = 60_000; // 1 min (DT-F3-10)
export const DEFAULT_METRICS_REFRESH_INTERVAL = 300_000; // 5 min default (DT-PERF-CACHE)
export const LIVE_SALES_REFRESH_INTERVAL = 10_000; // 10 s para facturas recién creadas en Hermes
export const LIVE_SALES_DEDUP_MS = 2_000;

export interface UseMetricsOptions {
  keepPreviousData?: boolean;
  refreshInterval?: number;
  dedupingInterval?: number;
  cache?: RequestCache;
}

export const PURCHASES_DAY_METRICS_OPTIONS = {
  keepPreviousData: false,
} satisfies UseMetricsOptions;

export const LIVE_SALES_METRICS_OPTIONS = {
  refreshInterval: LIVE_SALES_REFRESH_INTERVAL,
  dedupingInterval: LIVE_SALES_DEDUP_MS,
  cache: "no-store",
} satisfies UseMetricsOptions;

export function hoyColombiaISO(ahora: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Bogota",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(ahora);
}

export function esFechaAbiertaVentas(
  fecha: string | null | undefined,
  ahora: Date = new Date(),
): boolean {
  if (!fecha || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return false;
  const hoyMs = Date.parse(`${hoyColombiaISO(ahora)}T00:00:00Z`);
  const fechaMs = Date.parse(`${fecha}T00:00:00Z`);
  if (!Number.isFinite(hoyMs) || !Number.isFinite(fechaMs)) return false;
  const diffDias = (hoyMs - fechaMs) / 86_400_000;
  return diffDias <= 2 && diffDias >= -1;
}

export function esMesActualOAbierto(
  month: string | null | undefined,
  ahora: Date = new Date(),
): boolean {
  if (!month || !/^\d{4}-\d{2}$/.test(month)) return false;
  return month >= hoyColombiaISO(ahora).slice(0, 7);
}

export function resolveMetricsKeepPreviousData(options?: UseMetricsOptions): boolean {
  return options?.keepPreviousData ?? true;
}

export function resolveMetricsRefreshInterval(options?: UseMetricsOptions): number {
  return options?.refreshInterval ?? DEFAULT_METRICS_REFRESH_INTERVAL;
}

export function resolveMetricsDedupingInterval(options?: UseMetricsOptions): number {
  return options?.dedupingInterval ?? Math.max(DEDUP_METRICS, 10_000);
}

function useMetrics<T>(key: string | null, options?: UseMetricsOptions): {
  data: T | undefined;
  error: Error | undefined;
  isLoading: boolean;
  isValidating: boolean;
  mutate: KeyedMutator<T>;
} {
  // BUG-FIX 2026-06-16: la cache key de SWR era solo la URL, sin el tenant.
  // Al cambiar de negocio, SWR devolvia el response cacheado del tenant
  // anterior porque la key /api/metrics/foo es identica. Resultado: ~2 min
  // de datos congelados hasta el siguiente refresh.
  //
  // Fix: incluir currentTenant en la cache key como tupla [tenant, url].
  // SWR considera arrays como keys distintas → al cambiar tenant, la key
  // cambia → SWR refetch inmediato, no espera el dedupingInterval.
  // Las entradas viejas se mantienen en cache (no las purgamos) pero ya
  // no se devuelven, asi que volver al tenant original tampoco refetch.
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const swrKey: readonly [string, string] | null = key && currentTenant
    ? [currentTenant, key]
    : key
      ? ["_no_tenant", key]
      : null;

  const fetcher = (k: readonly [string, string]): Promise<T> =>
    apiFetchJson<T>(k[1], options?.cache ? { cache: options.cache } : undefined);

  const { data, error, isLoading, isValidating, mutate } = useSWR<T>(swrKey, fetcher, {
    revalidateOnFocus: true,
    revalidateOnReconnect: true,
    refreshWhenHidden: false,
    refreshWhenOffline: false,
    dedupingInterval: resolveMetricsDedupingInterval(options),
    refreshInterval: resolveMetricsRefreshInterval(options),
    // Sensitive views can opt out so data from a previous key/tenant is never retained.
    keepPreviousData: resolveMetricsKeepPreviousData(options),
    // RESILIENCIA COLD START (2026-06-16): Render Free duerme el servidor;
    // la 1ra request tras inactividad tarda 30-60s y puede fallar. Antes el
    // usuario veia error y tenia que recargar a mano. Ahora SWR reintenta
    // automaticamente hasta 6 veces cada 4s, asi se recupera solo cuando el
    // backend despierta.
    shouldRetryOnError: true,
    errorRetryCount: 6,
    errorRetryInterval: 4000,
  });
  // isLoadingOrRetrying: true mientras carga O reintenta sin data aun.
  // Los componentes lo usan para mostrar "cargando" en vez de vacio/error.
  const isLoadingOrRetrying = (isLoading || (isValidating && data === undefined));
  return { data, error, isLoading: isLoadingOrRetrying, isValidating, mutate };
}

export function useSalesSummary() {
  return useMetrics<SalesSummary>("/api/metrics/sales-summary");
}

// ── V1.8: Sales Summary V2 ────────────────────────────────────────────

interface SalesSummaryV2PrevWindow {
  from: string;
  to: string;
  amount: number;
  delta_pct: number;
}

interface SalesSummaryV2PrevYear {
  year: number;
  same_day_window_amount: number;
  full_month_amount: number;
  delta_same_window_pct: number | null;
}

interface SalesSummaryV2 {
  business_month: string;
  max_sales_date: string;
  current_month_accumulated: number;
  current_month_days_with_sales: number;
  previous_month_same_window: SalesSummaryV2PrevWindow;
  same_month_previous_years: SalesSummaryV2PrevYear[];
  ticket_promedio: number;
  num_facturas: number;
}

export function useSalesSummaryV2() {
  return useMetrics<SalesSummaryV2>("/api/metrics/sales-summary-v2", {
    refreshInterval: 15_000,
    dedupingInterval: LIVE_SALES_DEDUP_MS,
    cache: "no-store",
  });
}

// ── V1.8: Daily Month ─────────────────────────────────────────────────

interface SalesDailyDay {
  date: string;
  day: number;
  sales: number;
  invoices: number;
  avg_ticket: number;
  accumulated: number;
}

interface SalesDailyMonth {
  month: string;
  days: SalesDailyDay[];
  total_days_with_sales: number;
}

export function useSalesDailyMonth(month: string) {
  return useMetrics<SalesDailyMonth>(
    `/api/metrics/sales-daily-month?month=${month}`,
    esMesActualOAbierto(month)
      ? { refreshInterval: 15_000, dedupingInterval: LIVE_SALES_DEDUP_MS, cache: "no-store" }
      : undefined,
  );
}

// ── V1.8: Forecast Monthly ────────────────────────────────────────────

interface SalesForecastMonth {
  month: string;
  observed_amount?: number;
  projected_amount: number;
  initial_forecast_amount?: number;
  remaining_forecast_amount?: number;
  forecast_origin_date?: string | null;
  forecast_status?: "issued" | "reconstructed" | "provisional" | "frozen" | null;
  vintage_persisted?: boolean;
  forecast_model_version?: string | null;
  calibration_version?: string | null;
  daily_rate?: number;
  days_observed?: number;
  days_total: number;
  last_year_same_month?: number;
  confidence: string;
}

interface SalesForecastHistoryItem {
  month: string;
  actual_amount: number;
  projected_amount: number;
  error_pct: number | null;
  days_total: number;
}

interface SalesForecastStockAdjustedMonth {
  month: string;
  observed_amount: number;
  projected_amount: number;
  days_total: number;
}

interface SalesForecastDailyPoint {
  date: string;
  actual_amount: number | null;
  base_projected_amount: number | null;
  revised_projected_amount?: number | null;
  stock_adjusted_projected_amount: number | null;
}

interface SalesForecastDailyPattern {
  method: "weekday_week_of_month" | "flat_daily_fallback";
  history_days: number;
  days_with_sales: number;
  seasonal_window_days: number;
  note: string;
}

interface SalesForecastCalibration {
  status: "calibrated" | "baseline_retained" | "insufficient_history";
  training_months: number;
  holdout_months: number;
  monthly_level_factor: number;
  weekday_factors: number[];
  week_of_month_factors: number[];
  baseline_wape_pct: number | null;
  calibrated_wape_pct: number | null;
  last_training_month: string | null;
  note: string;
}

interface SalesForecastMonthly {
  current_month: SalesForecastMonth;
  next_month: SalesForecastMonth;
  stock_adjusted: {
    current_month: SalesForecastStockAdjustedMonth;
    next_month: SalesForecastStockAdjustedMonth;
    confidence: "high" | "medium" | "low";
    confidence_note: string;
    inventory_source: string;
    no_future_replenishment: boolean;
    inventory_controlled_skus: number;
    uncapped_service_skus: number;
    insufficient_evidence_skus: number;
  };
  daily_series: SalesForecastDailyPoint[];
  daily_pattern: SalesForecastDailyPattern;
  calibration?: SalesForecastCalibration | null;
  source_cutoffs: {
    sales_date: string | null;
    inventory_date: string | null;
    purchases_date: string | null;
  };
  staleness: {
    as_of_date: string;
    sales_days_behind: number | null;
    inventory_days_behind: number | null;
    purchases_days_behind: number | null;
    sales_is_stale: boolean;
    inventory_is_stale: boolean;
    purchases_are_stale: boolean;
  };
  business_timezone: string;
  model_version: string;
  drivers: string[];
  rate_basis?: "rolling_90d_complete" | "previous_month_complete" | "current_month_run_rate";
  rate_window?: {
    start: string;
    end: string;
    days_with_sales: number;
  } | null;
  backtest_accuracy?: {
    confidence: "high" | "medium" | "low";
    sample_months: number;
    median_absolute_error_pct: number | null;
    note: string;
  } | null;
  // V1.27: backtest de los últimos 6 meses cerrados para ver precisión del modelo
  history?: SalesForecastHistoryItem[];
}

export function useSalesForecastMonthly() {
  return useMetrics<SalesForecastMonthly>("/api/metrics/sales-forecast-monthly");
}

// ── V1.8: Data Status ─────────────────────────────────────────────────

interface DataStatus {
  sales_max_date: string;
  sales_days_lag: number;
  inventory_snapshot_date: string;
  invalid_future_sales_rows: number;
  latest_pipeline_run_status: string | null;
  duckdb_freshness_utc: string;
  duckdb_backend: string;
}

export function useDataStatus() {
  return useMetrics<DataStatus>("/api/admin/data/status");
}

export function useInventorySummary() {
  return useMetrics<InventorySummary>("/api/metrics/inventory-summary");
}

export function useAbcSegmentation() {
  return useMetrics<AbcSegmentation>("/api/metrics/abc-segmentation");
}

interface AbcDetalleItem {
  cod_producto: string;
  nom_producto: string;
  valor_total: number;
  porcentaje_bucket: number;
}

interface AbcDetalleResponse {
  bucket: string;
  total_skus: number;
  total_valor: number;
  items: AbcDetalleItem[];
}

export function useAbcDetalle(bucket: string | null, limit = 20) {
  const key = bucket
    ? `/api/metrics/abc-detalle?bucket=${bucket}&limit=${limit}`
    : null;
  return useMetrics<AbcDetalleResponse>(key);
}

export function useDormidos(page = 1, pageSize = 10) {
  return useMetrics<DormidosResponse>(
    `/api/metrics/dormidos?page=${page}&page_size=${pageSize}`,
  );
}

export function useCohortes() {
  return useMetrics<CohortesResponse>("/api/metrics/cohortes");
}

interface SalesTrendItem {
  year: number;
  month: number;
  total_ventas: number;
  num_facturas: number;
  ticket_promedio: number;
}

interface SalesTrendResponse {
  periods: number;
  items: SalesTrendItem[];
}

export function useSalesTrend(periods = 6) {
  return useMetrics<SalesTrendResponse>(
    `/api/metrics/sales-trend?periods=${periods}`,
  );
}

// F7-FIX1 bug 5.4: para comparativa año actual vs año anterior
export function useSalesTrendByYear(year: number, periods = 24) {
  return useMetrics<SalesTrendResponse>(
    `/api/metrics/sales-trend?periods=${periods}&year=${year}`,
  );
}

// ── Nuevos endpoints F7-D (Dev A2) ──────────────────────────────────────────

interface VendedorItem {
  nit_vendedor: string;
  nombre_vendedor: string;
  facturas: number;
  total_ventas: number;
  ticket_promedio: number;
}

interface VendedoresSummaryResponse {
  items: VendedorItem[];
}

export function useVendedoresSummary(period = "month") {
  return useMetrics<VendedoresSummaryResponse>(
    `/api/metrics/vendedores-summary?period=${period}`,
  );
}

/** Ventas netas de un vendedor (o del total) en un día o un mes. */
export interface VentasCelda {
  total_ventas: number;
  num_facturas: number;
}

export interface VendedorVentasFila {
  nombre_vendedor: string;
  nit_vendedor: string | null;
  total_ventas: number;
  num_facturas: number;
  porcentaje: number | null;
  /** Clave: día `YYYY-MM-DD` o mes `YYYY-MM`. Sin clave = sin ventas. */
  por_periodo: Record<string, VentasCelda>;
}

export interface VendedoresVentasResponse {
  periodos: string[];
  /** De mayor a menor venta; "(sin asignar)" siempre al final. */
  vendedores: VendedorVentasFila[];
  totales: VentasCelda & { por_periodo: Record<string, VentasCelda> };
}

export interface VendedoresVentasDiariasResponse extends VendedoresVentasResponse {
  mes: string;
}

export interface VendedoresVentasMensualesResponse extends VendedoresVentasResponse {
  desde: string;
  hasta: string;
}

/** Ventas en $ por vendedor y por día de un mes (`YYYY-MM`). */
export function useVendedoresVentasDiarias(mes: string, enabled = true) {
  return useMetrics<VendedoresVentasDiariasResponse>(
    enabled ? `/api/metrics/vendedores-ventas-diarias?mes=${mes}` : null,
  );
}

/** Ventas en $ por vendedor y por mes, los últimos `meses` meses. */
export function useVendedoresVentasMensuales(meses = 12, enabled = true) {
  return useMetrics<VendedoresVentasMensualesResponse>(
    enabled ? `/api/metrics/vendedores-ventas-mensuales?meses=${meses}` : null,
  );
}

interface VendedorCategoriaItem {
  categoria: string;
  total: number;
}

interface VendedorComparacion {
  actual: number;
  anterior: number;
  delta?: number;
}

interface VendedorDetailResponse {
  vendedor_id: string;
  nombre: string;
  ventas_total: number;
  ventas_por_categoria: VendedorCategoriaItem[];
  ticket_promedio: number;
  productos_vendidos: number;
  comparacion_mes_anterior: VendedorComparacion;
}

export function useVendedorDetail(vendedorId: string | null, period = "month") {
  const key = vendedorId
    ? `/api/metrics/vendedores-summary?vendedor_id=${encodeURIComponent(vendedorId)}&period=${period}`
    : null;
  return useMetrics<VendedorDetailResponse>(key);
}

// ── Sales Daily / Historical ────────────────────────────────────────────

export interface SalesDailyItem {
  sku: string;
  nombre: string;
  cantidad: number;
  valor: number;
  /** V1.15: unidad real (u, g, kg, L, etc.) — default "u". */
  unidad_medida?: string;
  presentacion?: string | null;
}

interface SalesDailyResponse {
  date: string;
  total_ventas: number;
  total_facturas: number;
  productos_vendidos: SalesDailyItem[];
}

export function useSalesDaily(date?: string) {
  const qs = date ? `?date=${date}` : "";
  return useMetrics<SalesDailyResponse>(`/api/metrics/sales-daily${qs}`);
}

// ── V1.9 — Sales day & month detail (popup calendario, mensual enriquecido) ──

export interface SalesHourBucket {
  hour: number;
  total_ventas: number;
  num_facturas: number;
  ticket_promedio: number;
}

export interface VendedorDayItem {
  nombre_vendedor: string;
  nit_vendedor: string | null;
  total_ventas: number;
  num_facturas: number;
  porcentaje: number | null;
}

export interface FormaPagoItem {
  cod_formapago: string;
  nombre: string;
  total_ventas: number;
  num_facturas: number;
  porcentaje: number;
}

export interface DayComparativa {
  label: string;
  fecha_comparada: string;
  total_ventas: number;
  delta_porcentaje: number | null;
}

export interface SalesDayDetailResponse {
  date: string;
  total_ventas: number;
  total_facturas: number;
  ticket_promedio: number;
  margen_bruto: number;
  margen_porcentaje: number | null;
  items_por_factura: number;
  ticket_mas_alto: number;
  distribucion_horaria: SalesHourBucket[];
  hora_pico: number | null;
  productos_top: SalesDailyItem[];
  vendedores_top: VendedorDayItem[];
  formas_pago: FormaPagoItem[];
  comparativas: DayComparativa[];
}

export function useSalesDayDetail(date: string | null) {
  return useMetrics<SalesDayDetailResponse>(
    date ? `/api/metrics/sales-day-detail?date=${date}` : null,
    esFechaAbiertaVentas(date) ? LIVE_SALES_METRICS_OPTIONS : undefined,
  );
}

// TopSkuItem ya definido arriba (linea ~79). Lo re-exportamos para que
// los componentes consumers (page.tsx) puedan tipar usando el mismo shape.
export type { TopSkuItem };

export interface SalesMonthDetailResponse {
  month: string;
  margen_bruto: number;
  margen_porcentaje: number | null;
  vendedores_top: VendedorDayItem[];
  formas_pago: FormaPagoItem[];
  mejor_dia: { date: string; total_ventas: number; num_facturas: number } | null;
  peor_dia: { date: string; total_ventas: number; num_facturas: number } | null;
  aceleradores: TopSkuItem[];
  frenadores: TopSkuItem[];
}

export function useSalesMonthDetail(month: string) {
  return useMetrics<SalesMonthDetailResponse>(
    `/api/metrics/sales-month-detail?month=${month}`,
  );
}

export interface SalesMonthlyForResponse {
  month: string;
  total_ventas: number;
  total_facturas: number;
  delta_porcentaje: number | null;
  productos_top: TopSkuItem[];
  // V1.33: total de SKUs distintos vendidos en el mes (para "Ver todos")
  total_productos?: number;
}

/**
 * Igual que sales-summary pero parametrizado por mes (el summary clasico
 * siempre devuelve el mes actual, este puede ser cualquiera). Lo usamos
 * para alimentar el card "Productos mas vendidos del mes" cuando el
 * usuario cambia el selector de mes.
 *
 * productsLimit: cuantos productos top traer. Default 10 para el preview.
 * Pasar un numero grande (ej 5000) para "ver todos" sin paginacion.
 */
export function useSalesMonthlyFor(month: string, productsLimit = 10) {
  return useMetrics<SalesMonthlyForResponse>(
    `/api/metrics/sales-monthly?month=${month}&products_limit=${productsLimit}`,
  );
}

export interface SalesHistoricalProductsResponse {
  items: TopSkuItem[];
  total_skus_con_venta: number;
}

/**
 * Top productos vendidos en TODO el histórico (agregado por SKU).
 * productsLimit: 10 para preview, 5000 para "ver todos".
 */
export function useSalesHistoricalProducts(productsLimit = 10) {
  return useMetrics<SalesHistoricalProductsResponse>(
    `/api/metrics/sales-historical-products?limit=${productsLimit}`,
  );
}

// ── V1.9.1 — Cash Closure & Payments History (tab Caja) ──────────────────

export interface CashClosureFormaPago {
  cod_formapago: string;
  nombre: string;
  total_ventas: number;
  num_facturas: number;
  ticket_promedio: number;
  porcentaje: number;
}

export interface CashClosureFactura {
  num_documento: string;
  cod_clase?: string;
  prefijo: string | null;
  hora: string;
  cliente: string;
  vendedor: string;
  cod_formapago: string;
  nombre_formapago: string;
  total: number;
  pagos?: DayInvoicePayment[];
}

export interface CashClosureResponse {
  date: string;
  total_dia: number;
  total_facturas: number;
  formas_pago: CashClosureFormaPago[];
  facturas: CashClosureFactura[];
  top_facturas_grandes: CashClosureFactura[];
}

export function useCashClosure(date: string | null) {
  return useMetrics<CashClosureResponse>(
    date ? `/api/metrics/cash-closure?date=${date}` : null,
    esFechaAbiertaVentas(date) ? LIVE_SALES_METRICS_OPTIONS : undefined,
  );
}

export interface PaymentsHistoryFormaSimple {
  cod_formapago: string;
  nombre: string;
  total_ventas: number;
}

export interface PaymentsHistoryMonth {
  month: string; // YYYY-MM
  total: number;
  formas_pago: PaymentsHistoryFormaSimple[];
}

export interface PaymentsVariacionItem {
  cod_formapago: string;
  nombre: string;
  pct_actual: number;
  pct_seis_meses_atras: number;
  delta_puntos: number;
}

export interface PaymentsHistoryResponse {
  months: number;
  formas_pago: { cod_formapago: string; nombre: string }[];
  series: PaymentsHistoryMonth[];
  variacion_seis_meses: PaymentsVariacionItem[];
}

export function usePaymentsHistory(months: number = 12) {
  return useMetrics<PaymentsHistoryResponse>(
    `/api/metrics/payments-history?months=${months}`,
  );
}

// ── V1.9.2 — Sales Day Invoices (página dedicada del día) ────────────────

export interface InvoiceItem {
  num_item: number;
  cod_producto: string;
  nombre: string;
  cantidad: number;
  valor_unitario: number;
  descuento_valor: number;
  iva_valor: number;
  total_detalle: number;
  costo_unitario: number;
  costo_total: number;
  ganancia: number | null;
  margen_pct: number | null;
  cod_bodega: string | null;
  tipo_movimiento?: string | null;
  documento_devolucion?: string | null;
}

export interface DayInvoicePayment {
  cod_formapago: string;
  nombre_formapago: string;
  valor: number;
  referencia?: string | null;
  es_transferencia?: boolean;
}

export interface DayInvoice {
  num_documento: string;
  cod_clase: string;
  prefijo: string | null;
  hora: string;
  cliente: string;
  vendedor: string;
  cod_formapago: string;
  nombre_formapago: string;
  subtotal: number;
  total_descuentos: number;
  total_iva: number;
  total: number;
  total_devoluciones?: number;
  costo_total: number;
  ganancia: number | null;
  margen_pct: number | null;
  items: InvoiceItem[];
  pagos?: DayInvoicePayment[];
  valor_transferencia?: number | null;
}

export interface SalesDayInvoicesResponse {
  date: string;
  total_facturas: number;
  total_dia: number;
  total_costo: number;
  total_ganancia: number | null;
  total_items: number;
  invoices: DayInvoice[];
}

export function useSalesDayInvoices(date: string | null) {
  return useMetrics<SalesDayInvoicesResponse>(
    date ? `/api/metrics/sales-day-invoices?date=${date}` : null,
    esFechaAbiertaVentas(date) ? LIVE_SALES_METRICS_OPTIONS : undefined,
  );
}

// ── V1.10 — Analítica de productos / inventario ──────────────────────────

export type ProductEstado =
  | "saludable" | "quiebre" | "agotado" | "sobrestock"
  | "dormido" | "sin_stock" | "sin_movimiento" | "servicio";
export type ProductAccion = "reabastecer" | "liquidar" | "revisar" | "ok" | "n/a";
export type ProductAbc = "A" | "B" | "C" | "sin_venta";

export interface ProductMetric {
  cod_producto: string;
  nombre: string;
  stock_source?: "catalog_snapshot" | "purchases_minus_sales_estimate";
  comprado_total?: number;
  vendido_total?: number;
  cantidad_actual: number;
  costo_unit: number;
  precio: number;
  valor_inventario: number;
  revenue_win: number;
  unidades_win: number;
  margen_win: number;
  margen_pct: number | null;
  velocidad_mensual: number;
  dias_stock: number | null;
  rotacion_anual: number | null;
  ultima_venta: string | null;
  dias_sin_venta: number | null;
  ultima_compra: string | null;
  dias_sin_compra: number | null;
  proveedor: string | null;
  pct_revenue: number;
  rank_rev: number | null;
  abc: ProductAbc;
  estado: ProductEstado;
  es_servicio: boolean;
  accion: ProductAccion;
}

export interface ProductDataFreshness {
  sales_cutoff: string | null;
  purchase_cutoff: string | null;
  inventory_snapshot: string | null;
  snapshot_generation: number;
  stock_source: "catalog_snapshot" | "purchases_minus_sales_estimate";
}

export interface DecisionList {
  total: number;
  valor: number;
  items: ProductMetric[];
}

export interface InventoryOverview {
  window_days: number;
  kpis: {
    valor_inventario_total: number;
    skus_con_stock: number;
    // V1.28: desglose transparente del universo de productos vendibles
    skus_vendibles?: number;              // con stock AND NOT servicio
    skus_vendibles_con_historia?: number; // con stock AND NOT servicio AND alguna venta histórica
    total_catalogo?: number;              // TODOS los SKUs registrados
    skus_activos: number;
    rotacion_promedio: number;
    revenue_total_win: number;
    margen_total_win: number;
  };
  pareto: {
    skus_activos: number;
    skus_para_80: number;
    skus_para_50: number;
    pct_para_80: number;
    curva: { pct_productos: number; pct_revenue_acum: number }[];
  };
  estados: { estado: string; n: number; valor: number }[];
  listas: {
    quiebre_inminente: DecisionList;
    capital_atrapado: DecisionList;
    importantes_sin_recompra: DecisionList;
    dormidos_premium: DecisionList;
  };
}

export function useInventoryOverview(window = 180) {
  return useMetrics<InventoryOverview>(`/api/metrics/inventory-overview?window=${window}`);
}

export interface ProductAnalyticsResponse {
  window_days: number;
  data_freshness?: ProductDataFreshness;
  page: number;
  page_size: number;
  total: number;
  items: ProductMetric[];
}

export interface ProductAnalyticsParams {
  window?: number;
  page?: number;
  pageSize?: number;
  q?: string;
  abc?: string;
  estado?: string;
  sort?: string;
  order?: "asc" | "desc";
  // V1.31: preset scopea al criterio EXACTO de una decision card
  preset?: "por_agotarse" | "capital_atrapado" | "importantes" | "dormidos";
  rotacion?: string;
}

export function useProductAnalytics(p: ProductAnalyticsParams = {}) {
  const qs = new URLSearchParams();
  qs.set("window", String(p.window ?? 180));
  qs.set("page", String(p.page ?? 1));
  qs.set("page_size", String(p.pageSize ?? 50));
  if (p.q) qs.set("q", p.q);
  if (p.abc) qs.set("abc", p.abc);
  if (p.estado) qs.set("estado", p.estado);
  if (p.preset) qs.set("preset", p.preset);
  if (p.rotacion) qs.set("rotacion", p.rotacion);
  qs.set("sort", p.sort ?? "revenue_win");
  qs.set("order", p.order ?? "desc");
  return useMetrics<ProductAnalyticsResponse>(`/api/metrics/product-analytics?${qs.toString()}`);
}

export interface ProductTimelineMonth {
  mes: string;
  unidades_vendidas: number;
  valor_vendido: number;
  unidades_compradas: number;
  valor_comprado: number;
}

export interface ProductMovimiento {
  fecha: string;
  tipo: "venta" | "compra";
  cantidad: number;
  valor: number;
  num_documento: string;
  cod_clase?: string | null;
}

export interface ProductDetailResponse {
  found: boolean;
  sku?: string;
  window_days?: number;
  data_freshness?: ProductDataFreshness;
  metrics?: ProductMetric;
  timeline?: ProductTimelineMonth[];
  movimientos?: ProductMovimiento[];
}

export function useProductDetail(sku: string | null, window = 180) {
  return useMetrics<ProductDetailResponse>(
    sku ? `/api/metrics/product-detail?sku=${encodeURIComponent(sku)}&window=${window}` : null,
  );
}

// ── MasVital: caducidad por lote (registro manual) ───────────────────────

/**
 * A lot is deliberately independent from the Hermes stock snapshot.  Its
 * remaining quantity is only changed by a privileged, audited adjustment;
 * this prevents the UI from pretending that it can infer FEFO allocations.
 */
export interface ExpiryLot {
  id: string;
  tenant: "masvital";
  product_sku: string;
  /** Catalog name when the backend can resolve it; legacy lots may not have one. */
  product_name?: string | null;
  purchase_order_ref: string;
  lot_code: string;
  expires_on: string;
  received_on: string;
  received_quantity: number;
  remaining_quantity: number;
  supplier: string | null;
  notes: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface ExpiryLotsResponse {
  items: ExpiryLot[];
  total: number;
  limit: number;
  offset: number;
}

/** Fetches the MasVital-only manual lot register. MotoShop never calls it. */
export function useExpiryLots(status: "active" | "depleted" | "all" = "active") {
  const tenant = useAuthStore((s) => s.currentTenant);
  const swrKey: readonly [string, string, string] | null = tenant === "masvital"
    ? [tenant, status, `/api/expiry/lots?limit=200&status=${status}`]
    : null;

  return useSWR<ExpiryLotsResponse>(
    swrKey,
    (key: readonly [string, string, string]) => apiFetchJson<ExpiryLotsResponse>(key[2]),
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: true,
      refreshWhenHidden: false,
      refreshWhenOffline: false,
      dedupingInterval: 15_000,
      keepPreviousData: true,
    },
  );
}

// ── V1.10.1 — Mapa ABC + historico extendido ─────────────────────────────

export interface AbcMapEntry {
  abc: ProductAbc;
  estado: ProductEstado;
  pct_revenue: number;
  rank: number | null;
}
export interface ProductAbcMap {
  window_days: number;
  productos: Record<string, AbcMapEntry>;
}
export function useProductAbcMap(window = 180) {
  return useMetrics<ProductAbcMap>(`/api/metrics/product-abc-map?window=${window}`);
}

export interface HistoryMonth {
  mes: string;
  revenue: number;
  margen: number;
  margen_pct: number | null;
  facturas: number;
  unidades: number;
  ticket_promedio: number;
}
export interface HistoryYoY {
  mes: string;
  revenue_actual: number;
  revenue_anterior: number;
  delta_pct: number | null;
}
export interface SalesHistoryExtended {
  serie: HistoryMonth[];
  mejor_mes: HistoryMonth | null;
  peor_mes: HistoryMonth | null;
  yoy: HistoryYoY[];
  total_revenue: number;
  total_margen: number;
}
export function useSalesHistoryExtended() {
  return useMetrics<SalesHistoryExtended>("/api/metrics/sales-history-extended");
}

interface SalesHistoricalResponse {
  total_ventas: number;
  total_facturas: number;
  meses: SalesTrendItem[];
  fecha_primera_venta?: string;
}

export function useSalesHistorical() {
  return useMetrics<SalesHistoricalResponse>("/api/metrics/sales-historical");
}

interface CohorteRetencionItem {
  mes_observacion: string;
  num_clientes: number;
  tasa_recurrencia: number;
}

interface CohorteDetailItem {
  cohorte_mes: string;
  total_clientes: number;
  ltv_promedio: number;
  retencion: CohorteRetencionItem[];
}

interface CohortesDetailResponse {
  cohortes: CohorteDetailItem[];
  total_cohortes: number;
  nuevos_este_mes: number;
  recurrentes_este_mes: number;
  top_recurrentes: number;
}

export function useCohortesDetail() {
  return useMetrics<CohortesDetailResponse>("/api/metrics/cohortes-detail");
}

interface DriftItem {
  metric_name: string;
  detected_at: string;
  drift_magnitude: number;
  threshold: number;
  status: string; // active | resolved | warning
  recommended_action: string;
}

interface DriftSummaryResponse {
  items: DriftItem[];
  total_alerts: number;
  active_count: number;
  warning_count: number;
  current_threshold: number;
}

export function useDriftSummary() {
  return useMetrics<DriftSummaryResponse>("/api/metrics/drift-summary");
}

interface PlanCompraItem {
  sku: string;
  nombre: string;
  stock_actual: number;
  demanda_7d: number;
  cantidad_a_comprar: number;
  abc: string; // A | B | C
  urgencia: string | null; // alta | media | baja
  dormido: boolean;
  supplier: string;
}

interface PlanComprasResponse {
  items: PlanCompraItem[];
  total_skus: number;
  total_unidades: number;
  total_valor_estimado: number;
  skus_urgentes: number;
  skus_dormidos: number;
}

export function usePlanCompras() {
  return useMetrics<PlanComprasResponse>("/api/metrics/plan-compras");
}

interface ForecastCategoriaItem {
  cod_grupo: string;
  demanda_real: number;
  demanda_predicha: number;
  desviacion_pct: number;
  metodo: string;
}

interface ForecastCategoriaResponse {
  items: ForecastCategoriaItem[];
  total_categorias: number;
  wape_promedio: number;
  cobertura_pct: number;
}

export function useForecastCategoria() {
  return useMetrics<ForecastCategoriaResponse>("/api/metrics/forecast-categoria");
}

// ── Forecast / Predicciones ────────────────────────────────────────────────

interface ForecastItem {
  sku: string;
  forecast_date: string;
  horizon: number;
  predicted_qty: number;
  model_version: string;
  confidence_lower?: number;
  confidence_upper?: number;
}

interface ForecastMetrics {
  model_version: string;
  mape?: number;
  smape?: number;
  training_date?: string;
}

interface ForecastResponse {
  sku: string;
  forecast: ForecastItem[];
  metrics?: ForecastMetrics;
}

const FORECAST_DEDUP = 60_000;

export function useForecast(sku: string | null, horizon: number) {
  const url = sku ? `/api/forecast/${encodeURIComponent(sku)}?horizon=${horizon}` : null;
  const tenant = useAuthStore((s) => s.currentTenant) ?? "_no_tenant";
  const swrKey: readonly [string, string] | null = url ? [tenant, url] : null;
  return useSWR<ForecastResponse>(swrKey, (k: readonly [string, string]) => apiFetchJson<ForecastResponse>(k[1]), {
    revalidateOnFocus: false,
    revalidateOnReconnect: true,
    refreshWhenHidden: false,
    refreshWhenOffline: false,
    dedupingInterval: FORECAST_DEDUP,
    refreshInterval: 5 * 60_000,
    keepPreviousData: true, // mantener data al cambiar tabs/filtros (evita "sin datos" prematuro)
  });
}

interface SemanticMatch {
  codprod: string;
  nomprod: string;
  score: number;
}

interface SemanticSearchResponse {
  query: string;
  results: SemanticMatch[];
  total: number;
}

export function useSemanticSearch(query: string, limit = 10) {
  const key = query.trim().length >= 2
    ? `/api/products/search-semantic?q=${encodeURIComponent(query)}&limit=${limit}`
    : null;
  return useMetrics<SemanticSearchResponse>(key);
}

// ── Alerts / Alertas ──────────────────────────────────────────────────────

interface AlertItem {
  sku: string;
  nom_producto: string;
  stock_actual: number;
  demanda_predicha: number;
  dias_hasta_quiebre: number;
  urgencia: "alta" | "media" | "baja";
}

interface AlertsResponse {
  alerts: AlertItem[];
  total: number;
  timestamp: string;
}

export function useAlerts(urgency?: string) {
  const qs = urgency ? `?urgency=${urgency}` : "";
  const tenant = useAuthStore((s) => s.currentTenant) ?? "_no_tenant";
  const swrKey: readonly [string, string] = [tenant, `/api/alerts/stockout${qs}`];
  return useSWR<AlertsResponse>(
    swrKey,
    (k: readonly [string, string]) => apiFetchJson<AlertsResponse>(k[1]),
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: true,
      refreshWhenHidden: false,
      refreshWhenOffline: false,
      dedupingInterval: FORECAST_DEDUP,
      refreshInterval: 5 * 60_000,
      keepPreviousData: true, // mantener data al cambiar tabs/filtros (evita "sin datos" prematuro)
    },
  );
}

// ── Forecast Narrative (V1.6 Sprint B) ──────────────────────────────────

interface ForecastNarrativeResponse {
  text: string;
  generated_at: string;
}

export function useForecastNarrative() {
  const tenant = useAuthStore((s) => s.currentTenant) ?? "_no_tenant";
  const swrKey: readonly [string, string] = [tenant, "/api/llm/forecast/explain"];
  return useSWR<ForecastNarrativeResponse>(
    swrKey,
    async (k: readonly [string, string]) => {
      const resp = await apiFetch(k[1], {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      if (!resp.ok) {
        const err = await resp.text();
        throw new Error(err);
      }
      return resp.json();
    },
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: true,
      refreshWhenHidden: false,
      refreshWhenOffline: false,
      dedupingInterval: 60 * 60 * 1000, // 1h cache cliente
      refreshInterval: 0, // no auto-refresh
      keepPreviousData: true, // mantener data al cambiar tabs/filtros (evita "sin datos" prematuro)
    },
  );
}

// ── Q&A Chat (governed envelope) ───────────────────────────────────────

export function useSendMessage(conversationId?: string) {
  return (message: string, signal?: AbortSignal): Promise<ChatReply> =>
    sendChatMessage(message, conversationId || undefined, crypto.randomUUID(), signal);
}

// ── Pipeline Observability (V1.7) ──────────────────────────────────────

export interface PipelineRun {
  id: number;
  pipeline_name: string;
  started_at: string;
  finished_at: string | null;
  status: "running" | "success" | "failed";
  duration_seconds: number | null;
  rows_processed: number | null;
  triggered_by: string;
  error_message: string | null;
}

export interface PipelineStep {
  id: number;
  run_id: number;
  step_order: number;
  step_name: string;
  started_at: string;
  finished_at: string | null;
  status: "running" | "success" | "failed";
  duration_seconds: number | null;
  rows_processed: number | null;
  log_excerpt: string | null;
  error_message: string | null;
}

export interface PipelineSummary {
  success_rate_30d_pct: number;
  avg_duration_seconds: number;
  total_runs_30d: number;
  last_run_status: "running" | "success" | "failed" | null;
  last_run_finished_at: string | null;
}

interface PipelineRunsResponse {
  runs: PipelineRun[];
  total: number;
}

interface PipelineRunDetail extends PipelineRun {
  steps: PipelineStep[];
  log_excerpt: string | null;
}

export function usePipelineRuns(limit = 30, pipeline?: string, status?: string) {
  const params = new URLSearchParams();
  params.set("limit", String(limit));
  if (pipeline) params.set("pipeline", pipeline);
  if (status) params.set("status", status);
  return useMetrics<PipelineRunsResponse>(`/api/admin/pipeline/runs?${params.toString()}`);
}

export function usePipelineRun(id: number | null) {
  return useMetrics<PipelineRunDetail>(id ? `/api/admin/pipeline/runs/${id}` : null);
}

export function usePipelineSummary() {
  return useMetrics<PipelineSummary>("/api/admin/pipeline/summary");
}

export function useBackendStatus() {
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const qs = currentTenant ? `?tenant=${encodeURIComponent(currentTenant)}` : "";
  const url = `/api/admin/backend-status${qs}`;
  const swrKey: readonly [string, string] = [currentTenant ?? "_no_tenant", url];

  const { data, error, isLoading, isValidating, mutate } = useSWR<ClusterStatus>(
    swrKey,
    (k: readonly [string, string]) => apiFetchJson<ClusterStatus>(k[1]),
    {
      refreshInterval: 30_000,
      refreshWhenHidden: false,
      revalidateOnFocus: true,
      dedupingInterval: 5_000,
    },
  );

  return {
    data,
    error,
    isLoading: isLoading || (isValidating && data === undefined),
    isValidating,
    mutate,
  };
}

// ── V1.8.1: Data Catalog ──────────────────────────────────────────────

export interface CatalogTable {
  table_name: string;
  layer: string;
  row_count: number;
  column_count: number;
  date_column: string | null;
  max_date: string | null;
  status: string;
  warnings: string[];
}

export interface CatalogDetail {
  table_name: string;
  layer: string;
  row_count: number;
  columns: { name: string; type: string; null_count: number; null_pct: number }[];
  sample_rows: Record<string, unknown>[];
  quality?: { null_counts?: Record<string,number>; max_date?: string|null; warnings?: string[] };
  max_date?: string | null;
  date_column?: string | null;
  status?: string;
  warnings?: string[];
}

export interface LineageEdge {
  from: string;
  to: string;
  transform: string;
}

export interface CatalogResponse {
  duckdb_freshness_utc?: string;
  layers?: { name: string; table_count: number; total_rows: number; max_date?: string; warnings?: number }[];
  tables: CatalogTable[];
}

export function useCatalog() {
  return useMetrics<CatalogResponse>("/api/admin/data/catalog");
}

export function useCatalogTable(name: string | null) {
  return useMetrics<CatalogDetail>(name ? `/api/admin/data/catalog/${encodeURIComponent(name)}` : null);
}

export function useLineage() {
  return useMetrics<LineageEdge[]>("/api/admin/data/lineage");
}

// ── V1.9: Inventory Detail + Discrepancies ────────────────────────────

interface InventoryItem {
  cod_producto: string;
  nom_producto: string;
  cod_bodega: string;
  nom_bodega: string;
  stock_actual: number;
  costo_unitario: number;
  valor_inventario: number;
  ultima_venta: string | null;
  dias_sin_venta: number;
  es_dormido: boolean;
  abc: string;
}

interface InventoryDetailResponse {
  items: InventoryItem[];
  total: number;
  page: number;
  page_size: number;
}

interface InventoryDiscrepancyItem {
  cod_producto: string;
  nom_producto: string;
  stock_dormidos: number;
  stock_inventario: number;
  diff: number;
  dias_sin_venta: number;
}

interface InventoryDiscrepanciesResponse {
  discrepancies: InventoryDiscrepancyItem[];
  total_discrepancies: number;
  summary: {
    dormidos_total_stock: number;
    inventario_total_stock: number;
    invariant_ok: boolean;
    invariant_msg: string;
  };
}

export function useInventoryDetail(
  page = 1,
  page_size = 30,
  q?: string,
  bodega?: string,
  sort?: string,
  stock?: "todos" | "con_stock" | "sin_stock",
  dormido?: "todos" | "true" | "false",
  abc?: string,
) {
  const params = new URLSearchParams();
  params.set("page", String(page));
  params.set("page_size", String(page_size));
  if (q) params.set("q", q);
  if (bodega) params.set("bodega", bodega);
  if (sort) params.set("sort", sort);
  if (stock) params.set("stock", stock);
  if (dormido) params.set("dormido", dormido);
  if (abc) params.set("abc", abc);
  return useMetrics<InventoryDetailResponse>(`/api/metrics/inventory-detail?${params.toString()}`);
}

export function useInventoryDiscrepancies() {
  return useMetrics<InventoryDiscrepanciesResponse>("/api/metrics/inventory-discrepancies");
}

// ── Product Movements (Inventario popup) ────────────────────────────────

export interface MovementItem {
  tipo: "venta" | "compra";
  fecha: string;
  documento: string;
  cantidad: number;
  valor_unitario: number;
  total: number;
}

export interface ProductMovementsResponse {
  sku: string;
  nom_producto: string | null;
  ventas: MovementItem[];
  compras: MovementItem[];
  stock_actual: number;
  total_ventas: number;
  total_compras: number;
  ultimo_costo_unitario: number | null;
  ultimo_precio_venta: number | null;
}

// ── Purchases Day Detail (V2.0) ───────────────────────────────────────────

export interface PurchaseDayDocument {
  num_documento: string;
  cod_producto: string;
  nom_producto: string;
  cantidad: number;
  valor_unitario: number;
  costo_producto: number | null;
  total: number;
}

export interface PurchasesDayDetailResponse {
  date: string;
  total_compras: number;
  total_documentos: number;
  items: PurchaseDayDocument[];
}

export function usePurchasesDayDetail(date: string | null) {
  return useMetrics<PurchasesDayDetailResponse>(
    date ? `/api/metrics/purchases-day-detail?date=${date}` : null,
  );
}

export function useProductMovements(sku: string | null) {
  const url = sku ? `/api/products/${encodeURIComponent(sku)}/movements` : null;
  const tenant = useAuthStore((s) => s.currentTenant) ?? "_no_tenant";
  const swrKey: readonly [string, string] | null = url ? [tenant, url] : null;

  return useSWR<ProductMovementsResponse>(
    swrKey,
    (k: readonly [string, string]) => apiFetchJson<ProductMovementsResponse>(k[1]),
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: true,
      refreshWhenHidden: false,
      refreshWhenOffline: false,
      dedupingInterval: 60_000,
      keepPreviousData: true, // mantener data al cambiar tabs/filtros (evita "sin datos" prematuro)
    },
  );
}

// ── Gastos operativos (V1.11 — Supabase) ─────────────────────────────────

export type GastoCategoria =
  | "arriendo"
  | "nomina"
  | "servicios"
  | "mantenimiento"
  | "marketing"
  | "impuestos"
  | "combustible"
  | "transporte"
  | "papeleria"
  | "seguros"
  | "otros";

export const CATEGORIA_LABELS: Record<GastoCategoria, string> = {
  arriendo: "Arriendo",
  nomina: "Nómina",
  servicios: "Servicios (luz/agua/internet/gas)",
  mantenimiento: "Mantenimiento",
  marketing: "Marketing",
  impuestos: "Impuestos",
  combustible: "Combustible",
  transporte: "Transporte",
  papeleria: "Papelería",
  seguros: "Seguros",
  otros: "Otros",
};

export interface Gasto {
  id: number;
  tenant: string;
  mes: string;
  categoria: GastoCategoria;
  monto: number;
  descripcion: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
}

export interface GastosListResponse {
  items: Gasto[];
  total: number;
}

export interface GastoCreatePayload {
  mes: string;
  categoria: GastoCategoria;
  monto: number;
  descripcion?: string | null;
}

export interface GastoUpdatePayload {
  mes?: string;
  categoria?: GastoCategoria;
  monto?: number;
  descripcion?: string | null;
}

export function useGastos(mes?: string) {
  const qs = mes ? `?mes=${mes}` : "";
  return useMetrics<GastosListResponse>(`/api/gastos${qs}`);
}

export async function createGasto(payload: GastoCreatePayload): Promise<Gasto> {
  return apiFetchJson<Gasto>("/api/gastos", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function updateGasto(id: number, payload: GastoUpdatePayload): Promise<Gasto> {
  return apiFetchJson<Gasto>(`/api/gastos/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function deleteGasto(id: number): Promise<void> {
  await apiFetch(`/api/gastos/${id}`, { method: "DELETE" });
}

export interface CopiarGastosPayload {
  mes_origen: string;
  mes_destino: string;
  ids?: number[] | null;
}

/** Copia gastos de un mes a otro (omite duplicados). Devuelve los creados. */
export async function copiarGastos(payload: CopiarGastosPayload): Promise<GastosListResponse> {
  return apiFetchJson<GastosListResponse>("/api/gastos/copiar", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}


// ── Análisis financiero (V1.11) ──────────────────────────────────────────

export interface HoraPicoItem {
  hour: number;
  total_ventas: number;
  num_facturas: number;
  ticket_promedio: number;
}

export interface HoraPicoResponse {
  fecha_inicio: string;
  fecha_fin: string;
  items: HoraPicoItem[];
  hora_pico_facturas: number | null;
  hora_pico_ventas: number | null;
}

export interface BalanceDiaItem {
  date: string;
  ventas: number;
  costo_mercancia: number;
  gastos_operativos: number;
  ganancia_bruta: number;
  ganancia_neta: number;
  balance_acumulado: number;
}

/** De dónde salieron los gastos operativos del balance (rango completo). */
export interface BalanceGastosFuentes {
  sghermes: number;
  manual: number;
  /** Egresos de SgHermes de los meses del rango que nadie clasificó: no se cuentan. */
  por_clasificar: number;
  fuente_egresos: "en_vivo" | "respaldo" | "mixto" | null;
  aviso: string | null;
}

export interface BalanceResponse {
  fecha_inicio: string;
  fecha_fin: string;
  items: BalanceDiaItem[];
  total_ventas: number;
  total_costo_mercancia: number;
  total_gastos_operativos: number;
  total_ganancia_bruta: number;
  total_ganancia_neta: number;
  margen_bruto_pct: number | null;
  margen_neto_pct: number | null;
  gastos_fuentes?: BalanceGastosFuentes | null;
}

export function useHorasPico(fechaInicio: string, fechaFin: string) {
  const ok = !!fechaInicio && !!fechaFin && fechaInicio <= fechaFin;
  return useMetrics<HoraPicoResponse>(
    ok ? `/api/metrics/horas-pico?fecha_inicio=${fechaInicio}&fecha_fin=${fechaFin}` : null,
  );
}

export function useAnalisisBalance(fechaInicio: string, fechaFin: string) {
  const ok = !!fechaInicio && !!fechaFin && fechaInicio <= fechaFin;
  return useMetrics<BalanceResponse>(
    ok ? `/api/metrics/analisis-balance?fecha_inicio=${fechaInicio}&fecha_fin=${fechaFin}` : null,
  );
}

// ── V1.16: zombie, salud, heatmap, vendor-flag (derivados del EDA) ──────

export interface ProductoZombieItem {
  cod_producto: string;
  nom_producto: string;
  stock_actual: number;
  costo_unitario: number;
  capital_invertido: number;
  ultima_compra: string | null;
  dias_en_catalogo: number | null;
  presentacion: string | null;
  unidad_medida: string;
}
export interface ProductosZombieResponse {
  page: number;
  page_size: number;
  total: number;
  capital_inmovilizado: number;
  items: ProductoZombieItem[];
}
export function useProductosZombie(page = 1, pageSize = 50) {
  return useMetrics<ProductosZombieResponse>(
    `/api/metrics/productos-zombie?page=${page}&page_size=${pageSize}`,
  );
}

export interface SaludCatalogoResponse {
  total_skus: number;
  activos: number;
  activos_pct: number;
  lentos: number;
  lentos_pct: number;
  dormidos: number;
  dormidos_pct: number;
  zombie: number;
  zombie_pct: number;
  salud_pct: number;
}
export function useSaludCatalogo() {
  return useMetrics<SaludCatalogoResponse>("/api/metrics/salud-catalogo");
}

export interface HeatmapCell {
  dow: number;
  dow_label: string;
  hora: number;
  num_facturas: number;
  total_ventas: number;
  ticket_promedio: number;
}
export interface HeatmapResponse {
  fecha_inicio: string;
  fecha_fin: string;
  cells: HeatmapCell[];
  max_facturas: number;
  max_ventas: number;
}
export function useHeatmapDiaHora(fechaInicio: string, fechaFin: string) {
  const ok = !!fechaInicio && !!fechaFin && fechaInicio <= fechaFin;
  return useMetrics<HeatmapResponse>(
    ok ? `/api/metrics/heatmap-dia-hora?fecha_inicio=${fechaInicio}&fecha_fin=${fechaFin}` : null,
  );
}

export interface VendorDataFlagResponse {
  has_vendor_data: boolean;
  facturas_sin_vendedor: number;
  facturas_totales: number;
  porcentaje_sin_vendedor: number;
}
export function useVendorDataFlag() {
  return useMetrics<VendorDataFlagResponse>("/api/metrics/vendor-data-flag");
}

// ── V1.17: Inventario inteligente (refactor /dashboards/inventario) ──────

export type InventarioAccion =
  | "comprar_ya"
  | "comprar_pronto"
  | "sobrestock"
  | "liquidar"
  | "zombie_con_stock"
  | "ok"
  | "sin_accion";

export interface InventarioItem {
  cod_producto: string;
  nom_producto: string;
  stock: number;
  uds_90d: number;
  rev_90d: number;
  rotacion_diaria: number;
  cobertura_dias: number | null;
  ultima_venta: string | null;
  ultima_compra: string | null;
  dias_desde_venta: number | null;
  costo_unit: number;
  precio_venta: number;
  capital_inmovilizado: number;
  sugerido_comprar: number;
  abc: string | null;
  presentacion: string | null;
  unidad_medida: string;
  accion: InventarioAccion;
  ingreso_perdido_estimado: number;
  /** V1.18: proveedor de la última compra. null si nunca se compró por canal trackeado. */
  nit_proveedor?: string | null;
  nombre_proveedor?: string | null;
}

export interface InventarioOverviewResponse {
  total_skus: number;
  lead_time_dias: number;
  colchon_dias: number;
  umbral_sobrestock_dias: number;
  valor_total_inventario: number;
  capital_ocioso: number;
  ingreso_perdido_estimado_mensual: number;
  buckets_count: Record<InventarioAccion, number>;
  items: InventarioItem[];
}

export function useInventarioOverview(leadTime = 7, colchon = 14, sobrestock = 180) {
  return useMetrics<InventarioOverviewResponse>(
    `/api/metrics/inventario-overview?lead_time_dias=${leadTime}&colchon_dias=${colchon}&umbral_sobrestock_dias=${sobrestock}`,
  );
}

// ── V1.19: Compras refactor ─────────────────────────────────────────────

export interface ComprasDia {
  date: string;
  day: number;
  total: number;
  num_documentos: number;
}
export interface ComprasProveedorRow {
  nit: string | null;
  nombre: string;
  num_documentos: number;
  total_compras: number;
  primera_compra?: string | null;
  ultima_compra?: string | null;
}
export interface ComprasProductoRow {
  cod_producto: string;
  nom_producto: string;
  cantidad_total: number;
  valor_total: number;
  presentacion?: string | null;
  unidad_medida?: string;
}
export interface ComprasOverviewResponse {
  month: string;
  total_compras: number;
  total_documentos: number;
  proveedores_unicos: number;
  ticket_promedio: number;
  dias: ComprasDia[];
  top_proveedores: ComprasProveedorRow[];
  top_productos: ComprasProductoRow[];
}
export interface ComprasHistoricoMes {
  mes: string;
  total: number;
  num_documentos: number;
  proveedores_unicos: number;
}
export interface ComprasHistoricoProveedor {
  nit: string;
  nombre: string;
  num_documentos: number;
  total_compras: number;
  primera_compra: string | null;
  ultima_compra: string | null;
}
export interface ComprasHistoricoProducto {
  cod_producto: string;
  nom_producto: string;
  cantidad_total: number;
  valor_total: number;
  veces_comprado: number;
  presentacion?: string | null;
  unidad_medida?: string;
}
export interface ComprasHistoricoResponse {
  total_compras: number;
  total_documentos: number;
  proveedores_totales: number;
  fecha_primera_compra: string | null;
  fecha_ultima_compra: string | null;
  serie: ComprasHistoricoMes[];
  /** V1.20: top proveedores del histórico (puede no venir en versiones viejas) */
  top_proveedores?: ComprasHistoricoProveedor[];
  /** V1.20: top productos del histórico */
  top_productos?: ComprasHistoricoProducto[];
}
export interface ComprasPorProveedorResponse {
  fecha_inicio: string;
  fecha_fin: string;
  proveedores: ComprasProveedorRow[];
}

export function useComprasOverview(month: string) {
  return useMetrics<ComprasOverviewResponse>(`/api/metrics/compras-overview?month=${month}`);
}
export function useComprasHistorico() {
  return useMetrics<ComprasHistoricoResponse>("/api/metrics/compras-historico");
}
export function useComprasPorProveedor(fechaInicio: string, fechaFin: string) {
  const ok = !!fechaInicio && !!fechaFin && fechaInicio <= fechaFin;
  return useMetrics<ComprasPorProveedorResponse>(
    ok ? `/api/metrics/compras-por-proveedor?fecha_inicio=${fechaInicio}&fecha_fin=${fechaFin}` : null,
  );
}

// V1.20: día agrupado por documento + proveedor detalle

export interface CompraItem {
  cod_producto: string;
  nom_producto: string;
  cantidad: number;
  valor_unitario: number;
  costo_producto?: number;
  total: number;
  presentacion?: string | null;
  unidad_medida?: string;
}
export interface CompraDocumento {
  num_documento: string;
  cod_clase: string;
  nit_proveedor?: string | null;
  nombre_proveedor?: string;
  total_factura: number;
  num_items: number;
  items: CompraItem[];
  fecha?: string;
}
export interface PurchasesDayGroupedResponse {
  date: string;
  total_compras: number;
  total_documentos: number;
  documentos: CompraDocumento[];
}
export function usePurchasesDayGrouped(date: string | null) {
  return useMetrics<PurchasesDayGroupedResponse>(
    date ? `/api/metrics/purchases-day-grouped?date=${date}` : null,
    PURCHASES_DAY_METRICS_OPTIONS,
  );
}

export interface PurchaseAssessment {
  id: string;
  business_date: string;
  cod_clase: string;
  num_documento: string;
  nit_proveedor: string | null;
  nombre_proveedor: string | null;
  content_fingerprint: string;
  assessment_fingerprint: string;
  status: "pending" | "processing" | "completed" | "fallback" | "failed";
  attempt_count: number;
  last_error_code: string | null;
  next_retry_at: string | null;
  deterministic_metrics: {
    invoice?: {
      total_factura_cop?: number | null;
      total_lineas_cop?: number | null;
    };
    totals?: {
      productos_distintos?: number;
      productos_omitidos?: number;
    };
    assessment_summary?: {
      senal_global: string;
      skus_evaluados: number;
      skus_con_evidencia_de_demanda_y_stock: number;
      skus_sin_historial_previo_180d: number;
      valor_lineas_compra_cop: number | null;
      valor_en_senales_de_revision_cop: number | null;
      porcentaje_valor_en_senales_de_revision: number | null;
    };
    products?: Array<Record<string, unknown>>;
    supplier_opportunities?: {
      nit_proveedor?: string | null;
      skus_catalogo_historico_proveedor?: number;
      skus_con_rotacion_omitidos?: number;
      total_oportunidades_omitidas?: number;
      costo_estimado_oportunidades_omitidas_cop?: number | null;
      ingresos_180d_oportunidades_omitidas_cop?: number | null;
      top_productos_omitidos?: Array<Record<string, unknown>>;
    };
  };
  markdown: string | null;
  source_cutoffs: Record<string, string | null>;
  generation_mode: "llm" | "deterministic_fallback" | null;
  provider: string | null;
  model: string | null;
  analyzer_revision: string;
  prompt_revision: string;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface PurchaseAssessmentListResponse {
  items: PurchaseAssessment[];
  date_from: string;
  date_to: string;
  limit: number;
}

export function usePurchaseAssessment(
  businessDate: string | null,
  classCode: string | null,
  documentNumber: string | null,
) {
  const params = businessDate && classCode && documentNumber
    ? new URLSearchParams({
        business_date: businessDate,
        cod_clase: classCode,
        num_documento: documentNumber,
      })
    : null;
  return useMetrics<PurchaseAssessment>(
    params ? `/api/purchase-assessments/invoice?${params.toString()}` : null,
    PURCHASES_DAY_METRICS_OPTIONS,
  );
}

export function retryPurchaseAssessment(assessmentId: string): Promise<PurchaseAssessment> {
  return apiFetchJson<PurchaseAssessment>(
    `/api/purchase-assessments/${encodeURIComponent(assessmentId)}/retry`,
    { method: "POST" },
  );
}

export function usePurchaseAssessments(
  dateFrom: string | null,
  dateTo: string | null,
  limit = 10,
) {
  const params = dateFrom && dateTo
    ? new URLSearchParams({
        date_from: dateFrom,
        date_to: dateTo,
        limit: String(limit),
      })
    : null;
  return useMetrics<PurchaseAssessmentListResponse>(
    params ? `/api/purchase-assessments?${params.toString()}` : null,
    PURCHASES_DAY_METRICS_OPTIONS,
  );
}

export interface ComprasBusquedaDocumento {
  business_date: string;
  cod_clase: string;
  num_documento: string;
  nit_proveedor: string | null;
  nombre_proveedor: string;
  total_factura: number;
  num_items: number;
  productos_coincidentes: string;
  tipo_coincidencia: "factura" | "proveedor" | "producto";
}

export interface ComprasBusquedaResponse {
  query: string;
  periodo: { fecha_inicio: string; fecha_fin: string };
  documentos: ComprasBusquedaDocumento[];
  paginacion: {
    page: number;
    page_size: number;
    total_documentos: number;
    has_more: boolean;
  };
}

export function buildComprasBuscarUrl(
  query: string,
  fechaInicio: string,
  fechaFin: string,
  page = 1,
  pageSize = 20,
): string {
  const params = new URLSearchParams({
    q: query.trim(),
    fecha_inicio: fechaInicio,
    fecha_fin: fechaFin,
    page: String(page),
    page_size: String(pageSize),
  });
  return `/api/metrics/compras-buscar?${params.toString()}`;
}

export function useComprasBuscar(
  query: string,
  fechaInicio: string,
  fechaFin: string,
  page = 1,
  pageSize = 20,
) {
  const normalizedQuery = query.trim();
  const ok = normalizedQuery.length >= 2
    && normalizedQuery.length <= 100
    && !/[\u0000-\u001f\u007f]/.test(normalizedQuery)
    && isValidBusinessDate(fechaInicio)
    && isValidBusinessDate(fechaFin)
    && fechaInicio <= fechaFin
    && Number.isInteger(page)
    && page >= 1
    && Number.isInteger(pageSize)
    && pageSize >= 1
    && pageSize <= 100;
  return useMetrics<ComprasBusquedaResponse>(
    ok ? buildComprasBuscarUrl(normalizedQuery, fechaInicio, fechaFin, page, pageSize) : null,
    { keepPreviousData: false },
  );
}

export interface ProductoResumenProveedor {
  cod_producto: string;
  nom_producto: string;
  cantidad_total: number;
  valor_total: number;
  veces_comprado: number;
  presentacion?: string | null;
  unidad_medida?: string;
}
export interface ComprasProveedorDetalleResponse {
  nit_proveedor: string;
  nombre_proveedor: string;
  fecha_inicio: string;
  fecha_fin: string;
  total_compras: number;
  total_documentos: number;
  documentos: CompraDocumento[];
  productos_resumen: ProductoResumenProveedor[];
}
export function useComprasProveedorDetalle(
  nit: string | null,
  fechaInicio: string,
  fechaFin: string,
) {
  const ok = !!nit && !!fechaInicio && !!fechaFin && fechaInicio <= fechaFin;
  return useMetrics<ComprasProveedorDetalleResponse>(
    ok
      ? `/api/metrics/compras-proveedor-detalle?nit_proveedor=${encodeURIComponent(nit)}&fecha_inicio=${fechaInicio}&fecha_fin=${fechaFin}`
      : null,
  );
}

export interface ComprasProveedorPerfilDocumento {
  business_date: string;
  cod_clase: string;
  num_documento: string;
  total_factura: number;
  num_items: number;
}

export interface ComprasProveedorPerfilProducto {
  cod_producto: string;
  nombre: string;
  unidades: number;
  total_compras: number;
  documentos: number;
}

export interface ComprasProveedorPerfilResponse {
  proveedor: { nit: string; nombre: string };
  periodo: { fecha_inicio: string; fecha_fin: string };
  compras: {
    total_compras: number;
    num_documentos: number;
    ticket_promedio: number;
    primera_compra: string | null;
    ultima_compra: string | null;
    skus_distintos: number;
    productos_top: ComprasProveedorPerfilProducto[];
  };
  ventas_estimadas: {
    revenue: number;
    revenue_with_cost: number;
    lineas_venta: number;
    lineas_con_costo: number;
    margen_cobertura_pct: number | null;
    margen: number | null;
    margen_pct: number | null;
    skus_vendidos: number;
    skus_con_costo: number;
    metodo_atribucion: { id: string; descripcion: string };
  };
  documentos: ComprasProveedorPerfilDocumento[];
  paginacion: {
    page: number;
    page_size: number;
    total_documentos: number;
    has_more: boolean;
  };
}

export function buildComprasProveedorPerfilUrl(
  nit: string,
  fechaInicio: string,
  fechaFin: string,
  page = 1,
  pageSize = 20,
): string {
  const params = new URLSearchParams({
    nit_proveedor: nit,
    fecha_inicio: fechaInicio,
    fecha_fin: fechaFin,
    page: String(page),
    page_size: String(pageSize),
  });
  return `/api/metrics/compras-proveedor-perfil?${params.toString()}`;
}

export function useComprasProveedorPerfil(
  nit: string | null,
  fechaInicio: string,
  fechaFin: string,
  page = 1,
  pageSize = 20,
) {
  const ok = !!nit
    && isValidSupplierNit(nit)
    && isValidBusinessDate(fechaInicio)
    && isValidBusinessDate(fechaFin)
    && fechaInicio <= fechaFin
    && Number.isInteger(page)
    && page >= 1
    && Number.isInteger(pageSize)
    && pageSize >= 1
    && pageSize <= 100;
  return useMetrics<ComprasProveedorPerfilResponse>(
    ok ? buildComprasProveedorPerfilUrl(nit, fechaInicio, fechaFin, page, pageSize) : null,
    { keepPreviousData: false },
  );
}

// ── V1.21: Análisis de productos y proveedores ──────────────────────────

export interface AnalisisProductoItem {
  cod_producto: string;
  nom_producto: string;
  unidades: number;
  revenue: number;
  costo: number;
  margen: number;
  margen_pct: number | null;
  num_facturas: number;
  presentacion?: string | null;
  unidad_medida?: string;
  revenue_prev?: number | null;
  delta_pct?: number | null;
  /** V1.22: lado compras */
  valor_comprado?: number;
  uds_compradas?: number;
  num_docs_compra?: number;
  ratio_venta_compra?: number | null;
}
export interface AnalisisProductosResponse {
  fecha_inicio: string;
  fecha_fin: string;
  total_skus_vendidos: number;
  /** V1.22 */
  total_skus_comprados?: number;
  total_revenue: number;
  total_margen: number;
  total_unidades: number;
  total_unidades_por_medida?: Record<string, number>;
  /** V1.22 */
  total_compras_periodo?: number;
  margen_promedio_pct: number | null;
  pareto: { skus_para_80_pct: number; pct_skus: number; total_skus: number };
  top_revenue: AnalisisProductoItem[];
  top_margen: AnalisisProductoItem[];
  top_unidades: AnalisisProductoItem[];
  /** V1.22: top productos más comprados */
  top_compras?: AnalisisProductoItem[];
  top_ganadores: AnalisisProductoItem[];
  top_perdedores: AnalisisProductoItem[];
  periodo_comparado: { inicio: string | null; fin: string | null } | null;
}
export function useAnalisisProductos(fechaInicio: string, fechaFin: string, limit = 50) {
  const ok = !!fechaInicio && !!fechaFin && fechaInicio <= fechaFin;
  return useMetrics<AnalisisProductosResponse>(
    ok ? `/api/metrics/analisis-productos?fecha_inicio=${fechaInicio}&fecha_fin=${fechaFin}&limit=${limit}` : null,
  );
}

export interface ProveedorAnalisis {
  nit: string;
  nombre: string;
  num_documentos: number;
  total_compras: number;
  pct_del_total: number;
  primera_compra: string | null;
  ultima_compra: string | null;
  dias_desde_ultima_compra: number | null;
  frecuencia_dias_promedio: number | null;
  ticket_promedio: number;
  /** V1.22: lado ventas (de los productos asociados a este proveedor) */
  revenue_periodo?: number;
  margen_periodo?: number;
  margen_pct?: number | null;
  skus_vendidos?: number;
  ratio_venta_compra?: number | null;
  pct_ventas_asociadas?: number;
}
export interface AlertaProveedor {
  tipo: string;
  severidad: "alta" | "media" | "baja";
  mensaje: string;
}
export interface AnalisisProveedoresResponse {
  fecha_inicio: string;
  fecha_fin: string;
  total_proveedores: number;
  total_compras: number;
  /** V1.22 */
  total_ventas_de_proveedores?: number;
  total_margen_de_proveedores?: number;
  concentracion: {
    top1_pct: number;
    top3_pct: number;
    top5_pct: number;
    hhi: number;
    riesgo: "crítico" | "alto" | "medio" | "diversificado" | "n/a";
  };
  pareto: { prov_para_80_pct: number; pct_prov: number; total_prov: number };
  alertas: AlertaProveedor[];
  proveedores: ProveedorAnalisis[];
}
export function useAnalisisProveedores(fechaInicio: string, fechaFin: string) {
  const ok = !!fechaInicio && !!fechaFin && fechaInicio <= fechaFin;
  return useMetrics<AnalisisProveedoresResponse>(
    ok ? `/api/metrics/analisis-proveedores?fecha_inicio=${fechaInicio}&fecha_fin=${fechaFin}` : null,
  );
}



// ── Multi-tenant (M2): /api/auth/me ──────────────────────────────────────

export interface MeResponse {
  username: string;
  display_name?: string;
  email: string;
  role: string;
  tenants_allowed: string[];
  current_tenant: string;
  enabled_features: string[];
  // null = sin restricción de módulos (admin / usuario heredado). Lista = restringe.
  allowed_modules: string[] | null;
  // enabled_features ∩ allowed_modules (admin ve todo). El front lo usa de referencia.
  effective_modules: string[];
  // Ve costo, ganancia y margen en Ventas (ajuste por rol; admin siempre).
  // Ausente en un backend anterior a este ajuste = sí lo ve.
  ve_margen?: boolean;
}

/**
 * Hook que obtiene /api/auth/me con el X-Tenant activo y popula el store.
 * Se invoca después del login o al cambiar de tenant.
 *
 * El fetcher manual (no SWR) porque se llama una vez por flujo de
 * login / change-tenant, no periódicamente.
 */
export async function fetchMe(): Promise<MeResponse> {
  return apiFetchJson<MeResponse>("/api/auth/me");
}


// ── Gestión de usuarios (RBAC, admin-only) ───────────────────────────────

export type UserRole = "admin" | "gerente" | "vendedor";

export interface AdminUser {
  username: string;
  display_name?: string;
  email: string;
  role: UserRole;
  tenants_allowed: string[];
  allowed_modules: string[];
  active: boolean;
  /** NIT de SgHermes (terceros.nitter) con el que vende en cada empresa. */
  hermes_nits?: Record<string, string>;
  source: "supabase" | "legacy";
  manageable: boolean;
  created_by?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface AdminUsersResponse {
  items: AdminUser[];
  total: number;
}

export interface ModuleItem {
  key: string;
  label: string;
}

export interface ModulesResponse {
  modules: ModuleItem[];
  roles: UserRole[];
}

export interface UserCreatePayload {
  username: string;
  display_name?: string;
  password: string;
  email?: string;
  role: UserRole;
  tenants_allowed: string[];
  allowed_modules: string[];
  hermes_nits?: Record<string, string>;
}

export interface UserUpdatePayload {
  display_name?: string;
  password?: string;
  email?: string;
  role?: UserRole;
  tenants_allowed?: string[];
  allowed_modules?: string[];
  active?: boolean;
  hermes_nits?: Record<string, string>;
}

export function useAdminUsers() {
  return useMetrics<AdminUsersResponse>("/api/admin/users");
}

export function useAssignableModules() {
  return useMetrics<ModulesResponse>("/api/admin/users/modules");
}

export async function createUser(payload: UserCreatePayload): Promise<AdminUser> {
  return apiFetchJson<AdminUser>("/api/admin/users", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function updateUser(username: string, payload: UserUpdatePayload): Promise<AdminUser> {
  return apiFetchJson<AdminUser>(`/api/admin/users/${encodeURIComponent(username)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

/** Soft delete: desactiva el usuario (reversible). */
export async function deactivateUser(username: string): Promise<AdminUser> {
  return apiFetchJson<AdminUser>(`/api/admin/users/${encodeURIComponent(username)}`, {
    method: "DELETE",
  });
}

// ── V1.22: Directorio y perfiles de clientes ─────────────────────────────
//
// "Mejores clientes" = clientes identificados ordenados por ventas facturadas
// válidas del período. El consumidor genérico (NIT 222222222) y los
// identificadores vacíos quedan fuera del ranking y solo aparecen agregados en
// el resumen (ventas_sin_identificar / facturas_sin_identificar).

export type ClienteSortBy = "ventas" | "facturas" | "ticket_promedio" | "ultima_compra";
export type ClienteSortOrder = "asc" | "desc";

export const CLIENTE_SORT_FIELDS: readonly ClienteSortBy[] = [
  "ventas",
  "facturas",
  "ticket_promedio",
  "ultima_compra",
];

export interface ClienteItem {
  customer_id: string;
  nombre_canonico: string;
  ventas_total: number;
  facturas: number;
  ticket_promedio: number;
  primera_compra: string | null;
  ultima_compra: string | null;
}

export interface ClientesResumen {
  clientes_identificados: number;
  ventas_totales_validas: number;
  ventas_identificadas: number;
  facturas_totales: number;
  ticket_promedio_global: number;
  top10_ventas_suma: number;
  /** Ratio 0..1 sobre TODAS las ventas válidas (incluye no identificados). */
  top10_participacion: number;
  ventas_sin_identificar: number;
  facturas_sin_identificar: number;
}

export interface ClientesPaginacion {
  pagina: number;
  tamano_pagina: number;
  total_filas: number;
  total_paginas: number;
}

export interface ClientesResponse {
  periodo: { fecha_inicio: string; fecha_fin: string };
  resumen: ClientesResumen;
  items: ClienteItem[];
  paginacion: ClientesPaginacion;
}

export interface ClientePerfilResumen {
  ventas_total: number;
  facturas: number;
  ticket_promedio: number;
  primera_compra: string | null;
  ultima_compra: string | null;
  unidades_vendidas: number;
}

export interface ClienteProductoTop {
  sku: string | null;
  nombre_producto: string;
  unidades: number;
  ventas_valor: number;
  facturas: number;
}

export interface ClientePerfilResponse {
  cliente: { customer_id: string; nombre_canonico: string };
  resumen: ClientePerfilResumen;
  productos_top: ClienteProductoTop[];
  periodo: { fecha_inicio: string; fecha_fin: string };
}

export interface ClienteFacturaItem {
  fecha_negocio: string;
  cod_clase: string;
  num_documento: string;
  total_factura: number;
  lineas: number;
}

export interface ClienteFacturasResponse {
  items: ClienteFacturaItem[];
  total: number;
  total_lineas: number;
  total_paginas: number;
  pagina: number;
  tamano_pagina: number;
}

export const CLIENTES_DEFAULT_PAGE_SIZE = 20;
const CLIENTES_MAX_PAGE_SIZE = 100;
const CLIENTES_MAX_QUERY = 100;

function isValidClientesQuery(query: string): boolean {
  return query.length <= CLIENTES_MAX_QUERY && !/[\u0000-\u001f\u007f]/.test(query);
}

function isValidClientesPaging(page: number, pageSize: number): boolean {
  return Number.isInteger(page)
    && page >= 1
    && Number.isInteger(pageSize)
    && pageSize >= 1
    && pageSize <= CLIENTES_MAX_PAGE_SIZE;
}

function isValidClientesPeriod(fechaInicio: string, fechaFin: string): boolean {
  return isValidBusinessDate(fechaInicio)
    && isValidBusinessDate(fechaFin)
    && fechaInicio <= fechaFin;
}

export function buildClientesUrl(
  fechaInicio: string,
  fechaFin: string,
  options: {
    query?: string;
    page?: number;
    pageSize?: number;
    sortBy?: ClienteSortBy;
    sortOrder?: ClienteSortOrder;
  } = {},
): string {
  const {
    query = "",
    page = 1,
    pageSize = CLIENTES_DEFAULT_PAGE_SIZE,
    sortBy = "ventas",
    sortOrder = "desc",
  } = options;
  const params = new URLSearchParams({
    fecha_inicio: fechaInicio,
    fecha_fin: fechaFin,
    page: String(page),
    page_size: String(pageSize),
    sort_by: sortBy,
    sort_order: sortOrder,
  });
  const normalized = query.trim();
  if (normalized) params.set("q", normalized);
  return `/api/metrics/clientes?${params.toString()}`;
}

export function useClientes(
  fechaInicio: string,
  fechaFin: string,
  options: {
    query?: string;
    page?: number;
    pageSize?: number;
    sortBy?: ClienteSortBy;
    sortOrder?: ClienteSortOrder;
  } = {},
) {
  const {
    query = "",
    page = 1,
    pageSize = CLIENTES_DEFAULT_PAGE_SIZE,
    sortBy = "ventas",
    sortOrder = "desc",
  } = options;
  const ok = isValidClientesPeriod(fechaInicio, fechaFin)
    && isValidClientesQuery(query.trim())
    && isValidClientesPaging(page, pageSize);
  return useMetrics<ClientesResponse>(
    ok ? buildClientesUrl(fechaInicio, fechaFin, { query, page, pageSize, sortBy, sortOrder }) : null,
    { keepPreviousData: false },
  );
}

export function buildClientePerfilUrl(
  customerId: string,
  fechaInicio: string,
  fechaFin: string,
): string {
  const params = new URLSearchParams({ fecha_inicio: fechaInicio, fecha_fin: fechaFin });
  return `/api/metrics/clientes/${encodeURIComponent(customerId)}/perfil?${params.toString()}`;
}

export function useClientePerfil(
  customerId: string | null,
  fechaInicio: string,
  fechaFin: string,
) {
  const ok = !!customerId
    && isValidCustomerId(customerId)
    && isValidClientesPeriod(fechaInicio, fechaFin);
  return useMetrics<ClientePerfilResponse>(
    ok ? buildClientePerfilUrl(customerId, fechaInicio, fechaFin) : null,
    { keepPreviousData: false },
  );
}

export function buildClienteFacturasUrl(
  customerId: string,
  fechaInicio: string,
  fechaFin: string,
  page = 1,
  pageSize = CLIENTES_DEFAULT_PAGE_SIZE,
): string {
  const params = new URLSearchParams({
    fecha_inicio: fechaInicio,
    fecha_fin: fechaFin,
    page: String(page),
    page_size: String(pageSize),
  });
  return `/api/metrics/clientes/${encodeURIComponent(customerId)}/facturas?${params.toString()}`;
}

export function useClienteFacturas(
  customerId: string | null,
  fechaInicio: string,
  fechaFin: string,
  page = 1,
  pageSize = CLIENTES_DEFAULT_PAGE_SIZE,
) {
  const ok = !!customerId
    && isValidCustomerId(customerId)
    && isValidClientesPeriod(fechaInicio, fechaFin)
    && isValidClientesPaging(page, pageSize);
  return useMetrics<ClienteFacturasResponse>(
    ok ? buildClienteFacturasUrl(customerId, fechaInicio, fechaFin, page, pageSize) : null,
    { keepPreviousData: false },
  );
}

// ── Banco: verificación de transferencias ────────────────────────────────

/** Cadencia del sondeo mientras el nodo local trabaja (2 s, spec S8). */
export const BANK_VERIFICATION_POLL_MS = 2_000;

export interface UseBankVerificationOptions {
  refreshInterval?: number;
}

/**
 * Estado de un job de verificación bancaria.
 *
 * El nodo local scrapea el portal del banco en segundo plano, así que el front
 * no puede esperar la respuesta en el POST: crea el job, recibe su id y lo
 * sondea con este hook hasta que llega a un estado final.
 *
 * - `jobId === null` → no hay job que sondear: el hook queda inerte.
 * - En cuanto el job llega a un estado final se deja de sondear (`refreshInterval: 0`).
 *
 * La cache key incluye el tenant: al cambiar de negocio no se reusa el job de
 * otro tenant (mismo criterio que `useMetrics`).
 */
/**
 * Verificaciones ya estampadas de un día (Supabase, vía backend).
 *
 * Una sola consulta por pantalla: el detalle del día cruza el mapa con las
 * facturas que ya trajo, sin pedir nada por fila. `null` = día sin cargar, y
 * el hook queda inerte.
 */
export function useVentasVerificadas(fecha: string | null) {
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const swrKey: readonly [string, string] | null = fecha
    ? [currentTenant ?? "_no_tenant", `bank-ventas-verificadas:${fecha}`]
    : null;

  return useSWR<VentaVerificada[]>(
    swrKey,
    () => listarVentasVerificadas(fecha as string),
    {
      // La factura puede aparecer antes que su verificación persistida en
      // otra sesión. Reconsulta el día operativo como el resto de ventas en
      // vivo, y al volver a la pestaña refresca inmediatamente.
      revalidateOnFocus: true,
      revalidateOnReconnect: true,
      refreshWhenHidden: false,
      refreshWhenOffline: false,
      refreshInterval: fecha && esFechaAbiertaVentas(fecha) ? LIVE_SALES_REFRESH_INTERVAL : 0,
      dedupingInterval: LIVE_SALES_DEDUP_MS,
      shouldRetryOnError: false,
    },
  );
}

export function useComprobantesFoto(fecha: string | null) {
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const swrKey: readonly [string, string] | null = fecha
    ? [currentTenant ?? "_no_tenant", `pos-comprobantes-foto:${fecha}`]
    : null;

  return useSWR<ComprobanteFotoRef[]>(
    swrKey,
    () => listarComprobantesFoto(fecha as string),
    {
      revalidateOnFocus: true,
      revalidateOnReconnect: true,
      refreshWhenHidden: false,
      refreshWhenOffline: false,
      dedupingInterval: 15_000,
      shouldRetryOnError: false,
    },
  );
}

/** Ventas POS y documentos anulados por SgHermes para una fecha del detalle. */
export function useVentasPOS(fecha: string | null) {
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const swrKey: readonly [string, string] | null = fecha
    ? [currentTenant ?? "_no_tenant", `pos-sales:${fecha}`]
    : null;

  return useSWR<VentaPOS[]>(
    swrKey,
    () => listarVentasPOS(fecha as string),
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: true,
      refreshWhenHidden: false,
      refreshWhenOffline: false,
      dedupingInterval: 30_000,
      shouldRetryOnError: false,
    },
  );
}

export function useBankVerification(
  jobId: string | null,
  options?: UseBankVerificationOptions,
) {
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const swrKey: readonly [string, string] | null = jobId
    ? [currentTenant ?? "_no_tenant", `bank-verification:${jobId}`]
    : null;
  const pollIntervalMs = options?.refreshInterval ?? BANK_VERIFICATION_POLL_MS;
  // Referencia estable: en SWR, una función nueva en cada render reinicia el
  // timer de sondeo (`useEffect([refreshInterval, ...])`) y mata el polling si
  // el componente padre re-renderiza más rápido que el intervalo (p. ej. el
  // cronómetro de 1 s en PaymentModal con poll de 2 s).
  const resolveRefreshInterval = useCallback(
    (latest?: BankJob) =>
      latest && esEstadoFinal(latest.estado) ? 0 : pollIntervalMs,
    [pollIntervalMs],
  );

  const { data, error, isLoading, isValidating, mutate } = useSWR<BankJob>(
    swrKey,
    async () => {
      try {
        return await getBankVerification(jobId as string);
      } catch (err) {
        const esClienteTerminal =
          err instanceof BankNodeError ||
          (err instanceof ErpApiError && err.status < 500);
        if (esClienteTerminal) {
          throw err;
        }
        // Corte transitorio de red o 502/530 del túnel mientras Chrome corre:
        // reintenta una vez tras breve pausa antes de abortar el sondeo.
        await new Promise((listo) => setTimeout(listo, 700));
        return getBankVerification(jobId as string);
      }
    },
    {
      revalidateOnFocus: true,
      revalidateOnReconnect: true,
      refreshWhenHidden: true,
      refreshWhenOffline: false,
      dedupingInterval: 0,
      keepPreviousData: false,
      shouldRetryOnError: true,
      errorRetryCount: 3,
      errorRetryInterval: 4_000,
      // Mientras el job vive se sondea; al terminar, se apaga solo.
      refreshInterval: resolveRefreshInterval,
    },
  );

  return { data, error, isLoading, isValidating, mutate };
}
