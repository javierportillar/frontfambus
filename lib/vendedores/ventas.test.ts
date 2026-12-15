import { describe, expect, it } from "vitest";
import type { VendedoresVentasResponse } from "@/lib/api/hooks";
import {
  dayLabel,
  facturasLabel,
  monthLabel,
  shiftMonth,
  shortMonthLabel,
  sinAsignarPorcentaje,
  ventasPorPeriodo,
} from "./ventas";

const DATA: VendedoresVentasResponse = {
  periodos: ["2026-12-11", "2026-12-12"],
  vendedores: [
    {
      nombre_vendedor: "KAROLINA MOSQUERA CABRERA",
      nit_vendedor: "59312669",
      total_ventas: 255050,
      num_facturas: 10,
      porcentaje: 46.96,
      por_periodo: { "2026-12-12": { total_ventas: 255050, num_facturas: 10 } },
    },
    {
      nombre_vendedor: "(sin asignar)",
      nit_vendedor: null,
      total_ventas: 288050,
      num_facturas: 15,
      porcentaje: 53.04,
      por_periodo: {
        "2026-12-11": { total_ventas: 100000, num_facturas: 4 },
        "2026-12-12": { total_ventas: 188050, num_facturas: 11 },
      },
    },
  ],
  totales: {
    total_ventas: 543100,
    num_facturas: 25,
    por_periodo: {
      "2026-12-11": { total_ventas: 100000, num_facturas: 4 },
      "2026-12-12": { total_ventas: 443100, num_facturas: 21 },
    },
  },
};

describe("seller sales table", () => {
  it("puts one row per period and one cell per seller", () => {
    const rows = ventasPorPeriodo(DATA);

    expect(rows.map((r) => r.periodo)).toEqual(["2026-12-11", "2026-12-12"]);
    expect(rows[0]?.celdas).toEqual([null, { total_ventas: 100000, num_facturas: 4 }]);
    expect(rows[1]?.total).toEqual({ total_ventas: 443100, num_facturas: 21 });
  });

  it("reports the share without seller", () => {
    expect(sinAsignarPorcentaje(DATA)).toBe(53.04);
    expect(sinAsignarPorcentaje({ ...DATA, vendedores: DATA.vendedores.slice(0, 1) })).toBeNull();
  });

  it("names days and months in Spanish", () => {
    expect(dayLabel("2026-12-12")).toBe("sáb 12");
    expect(monthLabel("2026-12")).toBe("diciembre 2026");
    expect(shortMonthLabel("2027-01")).toBe("ene 2027");
  });

  it("moves across years when changing month", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(shiftMonth("2026-06", -12)).toBe("2025-06");
  });

  it("explains how many invoices a cell adds up", () => {
    expect(facturasLabel(null)).toBe("Sin ventas");
    expect(facturasLabel({ total_ventas: 10, num_facturas: 1 })).toBe("1 factura");
    expect(facturasLabel({ total_ventas: 10, num_facturas: 3 })).toBe("3 facturas");
  });
});
