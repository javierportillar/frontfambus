import { describe, expect, it } from "vitest";
import { egresosResumenUrl, egresosUrl } from "@/lib/api/egresos";
import {
  importe,
  mesCorto,
  mesLargo,
  puedeVerEgresos,
  rangoDelMes,
  rangoDoceMeses,
} from "./presentacion";

describe("rangos", () => {
  const hoy = new Date(2026, 11, 15); // 15 dic 2026

  it("el mes en curso va hasta hoy", () => {
    expect(rangoDelMes("2026-12", hoy)).toEqual({ desde: "2026-12-01", hasta: "2026-12-15" });
  });

  it("un mes pasado va completo, febrero incluido", () => {
    expect(rangoDelMes("2026-02", hoy)).toEqual({ desde: "2026-02-01", hasta: "2026-02-28" });
    expect(rangoDelMes("2026-10", hoy)).toEqual({ desde: "2026-10-01", hasta: "2026-10-31" });
  });

  it("doce meses calendario con el actual", () => {
    expect(rangoDoceMeses(hoy)).toEqual({ desde: "2026-01-01", hasta: "2026-12-15" });
    expect(rangoDoceMeses(new Date(2026, 4, 3))).toEqual({ desde: "2025-06-01", hasta: "2026-05-03" });
  });
});

describe("etiquetas e importes", () => {
  it("formatea meses", () => {
    expect(mesCorto("2026-06")).toBe("Jun 26");
    expect(mesLargo("2026-12")).toBe("diciembre de 2026");
  });

  it("convierte los importes de texto", () => {
    expect(importe("52400.00")).toBe(52400);
    expect(importe("x")).toBe(0);
    expect(importe(undefined)).toBe(0);
  });
});

describe("urls", () => {
  it("arma la consulta sólo con un rango válido", () => {
    expect(egresosUrl("2026-12-01", "2026-12-15")).toBe(
      "/api/erp/cash/egresos?desde=2026-12-01&hasta=2026-12-15&limit=1000",
    );
    expect(egresosResumenUrl("2026-01-01", "2026-12-15")).toBe(
      "/api/erp/cash/egresos/resumen?desde=2026-01-01&hasta=2026-12-15",
    );
    expect(egresosUrl("2026-12-15", "2026-12-01")).toBeNull();
    expect(egresosUrl("", "2026-12-01")).toBeNull();
  });
});

describe("puedeVerEgresos", () => {
  it("admin siempre; gerente con erp-cash", () => {
    expect(puedeVerEgresos("admin", [])).toBe(true);
    expect(puedeVerEgresos("gerente", ["erp-cash"])).toBe(true);
    expect(puedeVerEgresos("gerente", ["ventas-summary"])).toBe(false);
  });

  it("el cajero con erp-cash no", () => {
    expect(puedeVerEgresos("vendedor", ["erp-cash"])).toBe(false);
    expect(puedeVerEgresos(null, null)).toBe(false);
  });
});
