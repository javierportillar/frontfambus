import { describe, expect, it } from "vitest";
import { puedeVerMargen } from "./margen";

// La regla del front: el admin siempre ve costo, ganancia y margen; los demás
// según el ajuste de su rol que trae /auth/me (`ve_margen`).
describe("puedeVerMargen", () => {
  it("el admin lo ve aunque el ajuste diga que no", () => {
    expect(puedeVerMargen("admin", false)).toBe(true);
    expect(puedeVerMargen("admin", true)).toBe(true);
  });

  it("gerencia y vendedores lo ven sólo si su rol tiene el ajuste", () => {
    expect(puedeVerMargen("gerente", true)).toBe(true);
    expect(puedeVerMargen("gerente", false)).toBe(false);
    expect(puedeVerMargen("vendedor", true)).toBe(true);
    expect(puedeVerMargen("vendedor", false)).toBe(false);
  });

  it("sin sesión o con un rol desconocido manda el ajuste, nunca el nombre del rol", () => {
    expect(puedeVerMargen(null, false)).toBe(false);
    expect(puedeVerMargen("", false)).toBe(false);
    expect(puedeVerMargen("Admin", false)).toBe(false);
    expect(puedeVerMargen("cajero", false)).toBe(false);
  });
});
