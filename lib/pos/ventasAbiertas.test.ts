import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { MAX_VENTAS_ABIERTAS, usePOSStore, ventasConActiva } from "./store";
import { useVentasGuardadas } from "./ventasGuardadas";
import { DEFAULT_CUSTOMER, type POSProduct } from "./types";

const GEIKO: POSProduct = { sku: "G01", name: "GEIKO 20W50", price: 12900, barcode: "7700001" };
const ACEITE: POSProduct = { sku: "A02", name: "ACEITE 2T", price: 8000, barcode: "7700002" };
const LIZETH = { id: "1085320887", nit: "1085320887", name: "LIZETH PORTILLA" };

const pos = () => usePOSStore.getState();
const todas = () => ventasConActiva(pos());

function reiniciar(): void {
  for (const venta of todas()) pos().descartarVenta(venta.id);
  pos().resetCustomer();
  pos().clearCart();
}

describe("ventas abiertas de la caja", () => {
  beforeEach(() => {
    pos().setTenant("motoshop");
    reiniciar();
  });

  it("abre otra venta y deja la actual en espera con su cliente y productos", () => {
    pos().setCustomer(LIZETH);
    pos().addItem(GEIKO, 2);
    const primera = pos().ventaActivaId;

    const segunda = pos().nuevaVenta();

    expect(segunda).not.toBe(primera);
    expect(pos().cart).toEqual([]);
    expect(pos().customer.nit).toBe(DEFAULT_CUSTOMER.nit);
    expect(todas().map((v) => v.numero)).toEqual([1, 2]);

    pos().addItem(ACEITE, 1);
    pos().cambiarVenta(primera);
    expect(pos().customer.nit).toBe(LIZETH.nit);
    expect(pos().cart.map((i) => [i.product.sku, i.candet])).toEqual([["G01", 2]]);
    pos().cambiarVenta(segunda!);
    expect(pos().cart.map((i) => i.product.sku)).toEqual(["A02"]);
  });

  it("no abre pestañas vacías de más", () => {
    expect(pos().nuevaVenta()).toBe(pos().ventaActivaId);
    expect(todas()).toHaveLength(1);

    pos().addItem(GEIKO, 1);
    const primera = pos().ventaActivaId;
    const vacia = pos().nuevaVenta();
    // Volver a la primera conserva la vacía (para pasarle productos)…
    pos().cambiarVenta(primera);
    expect(todas()).toHaveLength(2);
    // …y "Nueva venta" va a esa en vez de abrir una tercera.
    expect(pos().nuevaVenta()).toBe(vacia);
    expect(todas()).toHaveLength(2);
  });

  it(`no pasa de ${MAX_VENTAS_ABIERTAS} ventas abiertas`, () => {
    for (let i = 0; i < MAX_VENTAS_ABIERTAS - 1; i++) {
      pos().addItem(GEIKO, 1);
      expect(pos().nuevaVenta()).not.toBeNull();
    }
    pos().addItem(GEIKO, 1);
    expect(pos().nuevaVenta()).toBeNull();
    expect(todas()).toHaveLength(MAX_VENTAS_ABIERTAS);
  });

  it("mueve una línea completa o sólo parte de la cantidad a otra venta", () => {
    pos().addItem(GEIKO, 5);
    pos().addItem(ACEITE, 1);
    const primera = pos().ventaActivaId;
    const segunda = pos().nuevaVenta()!;
    pos().cambiarVenta(primera);

    // Parte: 2 de 5 pasan, 3 se quedan.
    expect(pos().moverLinea("G01", segunda, 2)).toBe(segunda);
    expect(pos().cart.find((i) => i.id === "G01")?.candet).toBe(3);
    expect(pos().cart.find((i) => i.id === "G01")?.totdet).toBe(3 * 12900);
    // Toda la línea.
    pos().moverLinea("A02", segunda);
    expect(pos().cart.map((i) => i.product.sku)).toEqual(["G01"]);

    const destino = todas().find((v) => v.id === segunda)!;
    expect(destino.cart.map((i) => [i.product.sku, i.candet, i.totdet])).toEqual([
      ["G01", 2, 2 * 12900],
      ["A02", 1, 8000],
    ]);
    expect(pos().ventaActivaId).toBe(primera);
    expect(pos().ultimoDestino?.ventaId).toBe(segunda);
  });

  it("en el destino suma a una línea igual y respeta las de otro precio (GEIKO)", () => {
    pos().addItem(GEIKO, 1);
    const primera = pos().ventaActivaId;
    const segunda = pos().nuevaVenta()!;
    pos().addItem(GEIKO, 1); // mismo precio
    pos().addItem(GEIKO, 1, "new");
    pos().updateUnitPrice("G01#2", 50000); // otra línea, otro valor
    pos().cambiarVenta(primera);

    pos().moverLinea("G01", segunda);

    const destino = todas().find((v) => v.id === segunda)!;
    expect(destino.cart.map((i) => [i.id, i.candet, i.valuni])).toEqual([
      ["G01", 2, 12900],
      ["G01#2", 1, 50000],
    ]);
  });

  it("separar la cuenta: a una venta nueva que queda en espera", () => {
    pos().addItem(GEIKO, 2);
    pos().addItem(ACEITE, 1);
    const primera = pos().ventaActivaId;

    const nueva = pos().moverLinea("A02", null);

    expect(nueva).not.toBeNull();
    expect(pos().ventaActivaId).toBe(primera);
    expect(todas().find((v) => v.id === nueva)?.cart.map((i) => i.product.sku)).toEqual(["A02"]);
  });

  it("descartar deja visible la de al lado y nunca deja la caja sin venta", () => {
    pos().addItem(GEIKO, 1);
    const primera = pos().ventaActivaId;
    pos().nuevaVenta();
    pos().addItem(ACEITE, 1);

    pos().descartarVenta(pos().ventaActivaId);
    expect(pos().ventaActivaId).toBe(primera);
    expect(pos().cart.map((i) => i.product.sku)).toEqual(["G01"]);

    pos().descartarVenta(primera);
    expect(todas()).toHaveLength(1);
    expect(pos().cart).toEqual([]);
    expect(todas()[0]?.numero).toBe(1);
  });

  it("al cobrar sale la venta facturada, las de espera siguen y la siguiente arranca limpia", () => {
    pos().setCustomer(LIZETH);
    pos().addItem(GEIKO, 1);
    const enEspera = pos().ventaActivaId;
    pos().nuevaVenta();
    pos().addItem(ACEITE, 1);
    const cobrada = pos().ventaActivaId;

    pos().cerrarVentaCobrada();

    const ids = todas().map((v) => v.id);
    expect(ids).toContain(enEspera);
    expect(ids).not.toContain(cobrada);
    expect(pos().ventaActivaId).not.toBe(enEspera);
    expect(pos().cart).toEqual([]);
    expect(pos().customer.nit).toBe(DEFAULT_CUSTOMER.nit);
  });

  it("cada negocio conserva sus propias ventas abiertas", () => {
    pos().addItem(GEIKO, 1);
    pos().nuevaVenta();
    pos().addItem(ACEITE, 1);

    pos().setTenant("masvital");
    expect(todas()).toHaveLength(1);
    expect(pos().cart).toEqual([]);

    pos().setTenant("motoshop");
    expect(todas()).toHaveLength(2);
    expect(pos().cart.map((i) => i.product.sku)).toEqual(["A02"]);
  });
});

describe("ventas en espera guardadas en el navegador", () => {
  const memoria = new Map<string, string>();

  beforeEach(() => {
    memoria.clear();
    // Node 25 deja localStorage sin definir en vitest: uno en memoria.
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => memoria.get(k) ?? null,
      setItem: (k: string, v: string) => memoria.set(k, v),
      removeItem: (k: string) => memoria.delete(k),
    });
    pos().setTenant("motoshop");
    reiniciar();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("se recuperan al recargar la caja", () => {
    const { unmount } = renderHook(() => useVentasGuardadas("motoshop"));
    pos().setCustomer(LIZETH);
    pos().addItem(GEIKO, 3);
    const enEspera = pos().ventaActivaId;
    pos().nuevaVenta();
    pos().addItem(ACEITE, 1);
    unmount();

    // "Recarga": la caja vuelve a una sola venta vacía.
    reiniciar();
    expect(todas()).toHaveLength(1);
    renderHook(() => useVentasGuardadas("motoshop"));

    expect(todas()).toHaveLength(2);
    expect(pos().cart.map((i) => i.product.sku)).toEqual(["A02"]);
    const recuperada = todas().find((v) => v.id === enEspera);
    expect(recuperada?.customer.nit).toBe(LIZETH.nit);
    expect(recuperada?.cart[0]?.candet).toBe(3);
  });

  it("no recupera ventas de hace más de 12 horas", () => {
    memoria.set(
      "motoshop:pos-ventas:motoshop",
      JSON.stringify({
        guardadoEn: Date.now() - 13 * 60 * 60_000,
        ventaActivaId: "v1",
        ventas: [{ id: "v1", numero: 1, cart: [{ id: "G01" }], customer: LIZETH }],
      }),
    );

    renderHook(() => useVentasGuardadas("motoshop"));

    expect(pos().cart).toEqual([]);
  });
});

describe("cobros minimizados", () => {
  beforeEach(() => {
    pos().setTenant("motoshop");
    reiniciar();
  });

  it("minimizar deja el cobro abierto y la caja pasa a otra venta; volver a ella lo reabre", () => {
    pos().addItem(GEIKO, 1);
    const enCobro = pos().ventaActivaId;
    pos().openPaymentModal();
    expect(pos().cobros).toEqual([enCobro]);

    const otra = pos().minimizarCobro();

    expect(otra).not.toBeNull();
    expect(otra).not.toBe(enCobro);
    expect(pos().ventaActivaId).toBe(otra);
    expect(pos().isPaymentModalOpen).toBe(false);
    expect(pos().cart).toEqual([]);
    // El cobro sigue abierto, con su venta intacta.
    expect(pos().cobros).toEqual([enCobro]);
    expect(todas().find((v) => v.id === enCobro)?.cart).toHaveLength(1);

    // La caja factura otra venta mientras tanto.
    pos().addItem(ACEITE, 1);
    pos().openPaymentModal();
    expect(pos().cobros).toEqual([enCobro, otra]);
    pos().cerrarVentaCobrada(otra!);
    expect(pos().cobros).toEqual([enCobro]);
    expect(pos().isPaymentModalOpen).toBe(false);

    // Ir a la venta en cobro vuelve a poner su cobro en pantalla.
    pos().cambiarVenta(enCobro);
    expect(pos().isPaymentModalOpen).toBe(true);
    expect(pos().cart.map((i) => i.product.sku)).toEqual(["G01"]);
  });

  it("sin cobro visible no minimiza nada", () => {
    pos().addItem(GEIKO, 1);
    expect(pos().minimizarCobro()).toBeNull();
    expect(pos().cart).toHaveLength(1);
  });

  it("con la caja llena minimiza hacia una venta en espera que no se esté cobrando", () => {
    pos().addItem(GEIKO, 1);
    const primera = pos().ventaActivaId;
    for (let i = 1; i < MAX_VENTAS_ABIERTAS; i += 1) {
      pos().nuevaVenta();
      pos().addItem(ACEITE, 1);
    }
    expect(todas()).toHaveLength(MAX_VENTAS_ABIERTAS);
    pos().cambiarVenta(primera);
    pos().openPaymentModal();

    const destino = pos().minimizarCobro();

    expect(destino).not.toBeNull();
    expect(destino).not.toBe(primera);
    expect(pos().cobros).toEqual([primera]);
    expect(todas()).toHaveLength(MAX_VENTAS_ABIERTAS);
  });

  it("una venta a medio cobrar no recibe líneas movidas", () => {
    pos().addItem(GEIKO, 1);
    const enCobro = pos().ventaActivaId;
    pos().openPaymentModal();
    pos().minimizarCobro();
    pos().addItem(ACEITE, 1);

    expect(pos().moverLinea("A02", enCobro)).toBeNull();
    expect(pos().cart.map((i) => i.product.sku)).toEqual(["A02"]);
    expect(todas().find((v) => v.id === enCobro)?.cart.map((i) => i.product.sku)).toEqual(["G01"]);
  });

  it("cobrar una venta que no está a la vista no cambia la venta visible", () => {
    pos().addItem(GEIKO, 1);
    const enCobro = pos().ventaActivaId;
    pos().openPaymentModal();
    pos().minimizarCobro();
    pos().addItem(ACEITE, 2);
    const visible = pos().ventaActivaId;

    pos().cerrarVentaCobrada(enCobro);

    expect(pos().ventaActivaId).toBe(visible);
    expect(pos().cart.map((i) => i.product.sku)).toEqual(["A02"]);
    expect(todas().map((v) => v.id)).not.toContain(enCobro);
    expect(pos().cobros).toEqual([]);
  });

  it("el cliente de una venta en espera se cambia sin tocar la visible", () => {
    pos().addItem(GEIKO, 1);
    const enCobro = pos().ventaActivaId;
    pos().openPaymentModal();
    pos().minimizarCobro();

    pos().setClienteDeVenta(enCobro, LIZETH);

    expect(pos().customer.nit).toBe(DEFAULT_CUSTOMER.nit);
    expect(todas().find((v) => v.id === enCobro)?.customer.nit).toBe(LIZETH.nit);
  });

  it("descartar una venta cancela su cobro; cambiar de negocio cierra los cobros", () => {
    pos().addItem(GEIKO, 1);
    const enCobro = pos().ventaActivaId;
    pos().openPaymentModal();
    pos().minimizarCobro();

    pos().descartarVenta(enCobro);
    expect(pos().cobros).toEqual([]);

    pos().addItem(ACEITE, 1);
    pos().openPaymentModal();
    pos().minimizarCobro();
    expect(pos().cobros).toHaveLength(1);
    pos().setTenant("masvital");
    expect(pos().cobros).toEqual([]);
    expect(pos().isPaymentModalOpen).toBe(false);
  });
});
