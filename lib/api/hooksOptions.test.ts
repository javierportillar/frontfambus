import { describe, expect, it } from "vitest";
import {
  DEFAULT_METRICS_REFRESH_INTERVAL,
  LIVE_SALES_DEDUP_MS,
  LIVE_SALES_METRICS_OPTIONS,
  LIVE_SALES_REFRESH_INTERVAL,
  PURCHASES_DAY_METRICS_OPTIONS,
  buildComprasProveedorPerfilUrl,
  esFechaAbiertaVentas,
  esMesActualOAbierto,
  resolveMetricsDedupingInterval,
  resolveMetricsKeepPreviousData,
  resolveMetricsRefreshInterval,
} from "./hooks";

describe("metrics previous-data policy", () => {
  it("keeps previous data by default for existing metrics views", () => {
    expect(resolveMetricsKeepPreviousData()).toBe(true);
  });

  it("opts the grouped purchases-day hook out of previous data", () => {
    expect(PURCHASES_DAY_METRICS_OPTIONS.keepPreviousData).toBe(false);
    expect(resolveMetricsKeepPreviousData(PURCHASES_DAY_METRICS_OPTIONS)).toBe(
      false,
    );
  });

  it("builds the bounded supplier profile endpoint query in contract order", () => {
    expect(buildComprasProveedorPerfilUrl(
      "1116274616",
      "2025-09-27",
      "2026-09-27",
      1,
      20,
    )).toBe(
      "/api/metrics/compras-proveedor-perfil?nit_proveedor=1116274616&fecha_inicio=2025-09-27&fecha_fin=2026-09-27&page=1&page_size=20",
    );
  });
});

describe("metrics refresh interval policy", () => {
  it("defaults metrics refresh interval to 5 minutes (300_000ms)", () => {
    expect(DEFAULT_METRICS_REFRESH_INTERVAL).toBe(300_000);
    expect(resolveMetricsRefreshInterval()).toBe(300_000);
    expect(resolveMetricsRefreshInterval({})).toBe(300_000);
  });

  it("allows configuring custom refresh interval via options", () => {
    expect(resolveMetricsRefreshInterval({ refreshInterval: 60_000 })).toBe(60_000);
    expect(resolveMetricsRefreshInterval({ refreshInterval: 0 })).toBe(0);
  });

  it("enables fast refresh and short deduping only for live open sales dates and months", () => {
    const ref = new Date("2026-12-09T15:00:00Z"); // 10:00 Colombia
    expect(esFechaAbiertaVentas("2026-12-09", ref)).toBe(true);
    expect(esFechaAbiertaVentas("2026-12-08", ref)).toBe(true);
    expect(esFechaAbiertaVentas("2026-12-07", ref)).toBe(true);
    expect(esFechaAbiertaVentas("2026-12-06", ref)).toBe(false);
    expect(esMesActualOAbierto("2026-12", ref)).toBe(true);
    expect(esMesActualOAbierto("2026-11", ref)).toBe(false);

    expect(resolveMetricsRefreshInterval(LIVE_SALES_METRICS_OPTIONS)).toBe(
      LIVE_SALES_REFRESH_INTERVAL,
    );
    expect(resolveMetricsDedupingInterval(LIVE_SALES_METRICS_OPTIONS)).toBe(
      LIVE_SALES_DEDUP_MS,
    );
    expect(resolveMetricsDedupingInterval()).toBe(60_000);
  });
});
