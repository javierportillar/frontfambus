import { describe, expect, it } from "vitest";
import {
  gastosFuentesUrl,
  type CuentaEgresos,
  type GastosMes,
  type TerceroEgresos,
} from "@/lib/api/gastosFuentes";
import {
  claveCuenta,
  cuentaEditable,
  cuentasDelMes,
  mesInicial,
  subtituloGastos,
  tercerosDelMes,
  totalesPorTipo,
  valorCuenta,
  valorTercero,
} from "./fuentes";

function tercero(parcial: Partial<TerceroEgresos>): TerceroEgresos {
  return {
    nit: "100",
    nombre: "FAMILIA MASVITAL",
    valor: null,
    tipo: null,
    categoria: null,
    total: 0,
    documentos: 1,
    por_mes: {},
    por_clasificar_por_mes: {},
    ...parcial,
  };
}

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

describe("terceros y filas sin cuenta de gasto", () => {
  it("lista los terceros del mes, primero los que tienen algo por clasificar", () => {
    const lista = tercerosDelMes([
      tercero({ nit: "1", nombre: "MILDAN", por_mes: { "2026-10": 92000 } }),
      tercero({
        nit: "2", nombre: "JENNY ARMERO", por_mes: { "2026-10": 14300 },
        por_clasificar_por_mes: { "2026-10": 14300 },
      }),
      tercero({ nit: "3", nombre: "SANTO SANO", por_mes: { "2026-11": 73000 } }),
    ], "2026-10");
    expect(lista.map((t) => t.nit)).toEqual(["2", "1"]);
    expect(lista[0]).toMatchObject({ monto_mes: 14300, pendiente_mes: 14300 });
    expect(tercerosDelMes(undefined, "2026-10")).toEqual([]);
  });

  it("el selector del tercero parte de su regla", () => {
    expect(valorTercero(tercero({ valor: "no_gasto" }))).toBe("no_gasto");
    expect(valorTercero(tercero({}))).toBe("");
  });

  it("la fila de lo que sale y entra a la misma caja no se edita como cuenta", () => {
    const misma = cuenta({ cuenta: "11050501", clave: "misma:11050501", editable: false });
    expect(claveCuenta(misma)).toBe("misma:11050501");
    expect(cuentaEditable(misma)).toBe(false);
    // Respuestas de antes de este cambio: sin clave ni editable.
    expect(claveCuenta(cuenta({}))).toBe("519525");
    expect(cuentaEditable(cuenta({}))).toBe(true);
    expect(cuentaEditable(cuenta({ cuenta: "" }))).toBe(false);
  });
});
