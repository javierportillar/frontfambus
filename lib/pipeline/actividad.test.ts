import { describe, expect, it } from "vitest";
import { diaYHora, duracion, resumenNuevo, otrosCambios, textoEnvio, type CargaDatos } from "./actividad";

const CARGA: CargaDatos = {
  id: 11392,
  tipo: "completa",
  inicio: "2026-12-21T19:00:05",
  fin: "2026-12-21T19:06:07",
  estado: "success",
  duracion_segundos: 362,
  error: null,
  tablas: [
    { tabla: "silver_fact_ventas", antes: 5175, ahora: 5181, nuevas: 6 },
    { tabla: "silver_fact_ventas_detalle", antes: 11317, ahora: 11331, nuevas: 14 },
  ],
  facturas_nuevas: 6,
  ultima_factura: "2026-12-21 18:56:24",
  envio: null,
  desde: "2026-12-21T19:00:05",
  veces: 1,
};
const con = (cambios: Partial<CargaDatos>): CargaDatos => ({ ...CARGA, ...cambios });
const ENVIO = { inicio: "2026-12-21T19:06:08", fin: "2026-12-21T19:06:30", detalle: null, error: null };

describe("qué llegó en una carga", () => {
  it("cuenta facturas y productos, en singular y plural", () => {
    expect(resumenNuevo(CARGA)).toBe("6 facturas · 14 productos vendidos");
    expect(
      resumenNuevo(con({ facturas_nuevas: 1, tablas: [{ tabla: "silver_fact_ventas_detalle", antes: 1, ahora: 2, nuevas: 1 }] })),
    ).toBe("1 factura · 1 producto vendido");
  });

  it("distingue nada nuevo, sin conteo y falla", () => {
    expect(resumenNuevo(con({ facturas_nuevas: 0, tablas: [] }))).toBe("Nada nuevo");
    expect(resumenNuevo(con({ facturas_nuevas: null, tablas: [] }))).toBe("Sin conteo");
    expect(resumenNuevo(con({ facturas_nuevas: null, tablas: [], estado: "failed" }))).toBe("No alcanzó a leer datos");
  });

  it("nombra los cambios que no son ventas", () => {
    const tablas = [{ tabla: "silver_fact_egresos", antes: 10, ahora: 12, nuevas: 2 }];
    expect(resumenNuevo(con({ facturas_nuevas: 0, tablas }))).toBe("Sin ventas, pero cambiaron otros datos");
    expect(otrosCambios(con({ tablas }))).toBe("Comprobantes de egreso +2");
  });
});

describe("envío a la nube", () => {
  it("dice la hora o que falló", () => {
    expect(textoEnvio(con({ envio: { ...ENVIO, estado: "success" } }))).toEqual({ texto: "7:06 p. m.", tono: "bien" });
    expect(textoEnvio(con({ envio: { ...ENVIO, estado: "failed" } })).texto).toBe("Falló a las 7:06 p. m.");
  });

  it("no inventa un envío que no quedó anotado", () => {
    expect(textoEnvio(CARGA).texto).toBe("Sin registro");
    expect(textoEnvio(con({ tipo: "captura", facturas_nuevas: 0 })).texto).toBe("Nada que enviar");
    expect(textoEnvio(con({ estado: "failed" })).texto).toBe("No se envió");
  });
});

it("muestra las horas de Colombia tal como vienen", () => {
  expect(diaYHora("2026-12-21 19:27:18")).toBe("21 dic, 7:27 p. m.");
  expect(diaYHora("2026-12-22")).toBe("22 dic");
  expect(diaYHora("2026-12-22T00:05:00")).toBe("22 dic, 12:05 a. m.");
  expect(duracion(29)).toBe("29 s");
  expect(duracion(362)).toBe("6 min");
});
