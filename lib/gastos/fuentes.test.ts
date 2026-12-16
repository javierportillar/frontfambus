import { describe, expect, it } from "vitest";
import { gastosFuentesUrl, type CuentaEgresos, type GastosMes } from "@/lib/api/gastosFuentes";
import {
  cuentasDelMes,
  mesInicial,
  subtituloGastos,
  totalesPorTipo,
  valorCuenta,
} from "./fuentes";

function cuenta(parcial: Partial<CuentaEgresos>): CuentaEgresos {
  return {
    cuenta: "519525",
    nombre: "Elementos de aseo y cafetería",
    tipo: "gasto",
    categoria: "otros",
    motivo: "",
    regla: "defecto",
    total: 0,
    documentos: 1,
    por_mes: {},
    ...parcial,
  };
}

function mes(parcial: Partial<GastosMes>): GastosMes {
  return {
    mes: "2026-12",
    categorias: [],
    total: 0,
    total_sghermes: 0,
    total_manual: 0,
    no_gasto: 0,
    por_clasificar: 0,
    ...parcial,
  };
}

const dinero = (n: number) => `$${n}`;

describe("selector de una cuenta", () => {
  it("vacío mientras manda la regla por defecto", () => {
    expect(valorCuenta(cuenta({}))).toBe("");
  });

  it("muestra la regla del negocio", () => {
    expect(valorCuenta(cuenta({ regla: "usuario", categoria: "servicios" }))).toBe("servicios");
    expect(valorCuenta(cuenta({ regla: "usuario", tipo: "no_gasto", categoria: null }))).toBe("no_gasto");
  });
});

describe("mes que se abre primero", () => {
  it("el más reciente con algo, no un mes vacío al final", () => {
    const meses = [
      mes({ mes: "2026-10", total: 100 }),
      mes({ mes: "2026-11", por_clasificar: 30 }),
      mes({ mes: "2026-12" }),
    ];
    expect(mesInicial(meses)).toBe("2026-11");
  });

  it("sin datos, el último del rango", () => {
    expect(mesInicial([mes({ mes: "2026-11" }), mes({ mes: "2026-12" })])).toBe("2026-12");
    expect(mesInicial([])).toBeNull();
  });
});

describe("cuentas del mes", () => {
  const cuentas = [
    cuenta({ cuenta: "519525", por_mes: { "2026-11": 50000, "2026-12": 7020 } }),
    cuenta({ cuenta: "220505", tipo: "no_gasto", categoria: null, por_mes: { "2026-11": 1000000 } }),
    cuenta({ cuenta: "", tipo: "por_clasificar", categoria: null, por_mes: { "2026-12": 30000 } }),
  ];

  it("sólo las que se movieron, con el monto de ese mes", () => {
    const dic = cuentasDelMes(cuentas, "2026-12");
    expect(dic.map((c) => [c.cuenta, c.monto_mes])).toEqual([["519525", 7020], ["", 30000]]);
    expect(totalesPorTipo(dic)).toEqual({ gasto: 7020, no_gasto: 0, por_clasificar: 30000 });
  });
});

describe("subtítulo de gastos en el balance", () => {
  const fuentes = {
    sghermes: 1200, manual: 300, por_clasificar: 0, fuente_egresos: "mixto" as const, aviso: null,
  };

  it("parte por fuente sólo con el rango completo", () => {
    expect(subtituloGastos(fuentes, true, dinero)).toBe("SgHermes $1200 · manual $300");
    expect(subtituloGastos(fuentes, false, dinero)).toBe("SgHermes + manual");
  });

  it("sin egresos dice que son los cargados a mano", () => {
    expect(subtituloGastos(null, true, dinero)).toBe("cargados a mano");
    expect(subtituloGastos({ ...fuentes, sghermes: 0 }, true, dinero)).toBe("cargados a mano");
    expect(subtituloGastos({ ...fuentes, manual: 0 }, true, dinero)).toBe("de SgHermes $1200");
  });
});

describe("url de fuentes", () => {
  it("pide meses válidos y en orden", () => {
    expect(gastosFuentesUrl("2026-07", "2026-12")).toBe("/api/gastos/fuentes?desde=2026-07&hasta=2026-12");
    expect(gastosFuentesUrl("2026-12", "2026-07")).toBeNull();
    expect(gastosFuentesUrl("2026-13", "2026-12")).toBeNull();
  });
});
