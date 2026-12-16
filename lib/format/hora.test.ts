import { describe, expect, it } from "vitest";
import { etiquetaHora12, formatoHora12, minutosDelDia } from "./hora";

describe("formatoHora12", () => {
  it("convierte la tarde y la noche a p. m.", () => {
    expect(formatoHora12("14:35")).toBe("2:35 p. m.");
    expect(formatoHora12("23:59")).toBe("11:59 p. m.");
  });

  it("deja la mañana en a. m. sin cero a la izquierda", () => {
    expect(formatoHora12("09:05")).toBe("9:05 a. m.");
    expect(formatoHora12("11:14")).toBe("11:14 a. m.");
  });

  it("medianoche y mediodía son las 12", () => {
    expect(formatoHora12("00:05")).toBe("12:05 a. m.");
    expect(formatoHora12("12:00")).toBe("12:00 p. m.");
  });

  it("acepta segundos y los omite", () => {
    expect(formatoHora12("17:26:41")).toBe("5:26 p. m.");
  });

  it("devuelve tal cual lo que no es una hora", () => {
    expect(formatoHora12("")).toBe("");
    expect(formatoHora12(null)).toBe("");
    expect(formatoHora12("sin hora")).toBe("sin hora");
    expect(formatoHora12("25:00")).toBe("25:00");
  });
});

describe("etiquetaHora12", () => {
  it("etiqueta completa y corta", () => {
    expect(etiquetaHora12(14)).toBe("2:00 p. m.");
    expect(etiquetaHora12(14, true)).toBe("2 p. m.");
    expect(etiquetaHora12(0, true)).toBe("12 a. m.");
  });
});

describe("minutosDelDia", () => {
  it("cuenta desde medianoche", () => {
    expect(minutosDelDia("00:00")).toBe(0);
    expect(minutosDelDia("14:35")).toBe(875);
    expect(minutosDelDia("x")).toBeNull();
  });
});
