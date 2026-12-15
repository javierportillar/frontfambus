import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { MAX_VENTAS_ABIERTAS, puedeTraerVenta, usePOSStore, ventasConActiva, type VentaAbierta } from "./store";
import { DEFAULT_CUSTOMER, type POSProduct } from "./types";

const apiFetch = vi.fn();
vi.mock("@/lib/api/client", () => ({ apiFetch: (...args: unknown[]) => apiFetch(...args) }));

import { PAUSA_MS, fotoDeMisVentas, traerVenta, useVentasCompartidas } from "./ventasCompartidas";

const GEIKO: POSProduct = { sku: "G01", name: "GEIKO 20W50", price: 12900, barcode: "7700001" };
const ACEITE: POSProduct = { sku: "A02", name: "ACEITE 2T", price: 8000, barcode: "7700002" };

const pos = () => usePOSStore.getState();
const todas = () => ventasConActiva(pos());

function reiniciar(): void {
  for (const venta of todas()) pos().descartarVenta(venta.id);
  pos().closePaymentModal();
  pos().resetCustomer();
  pos().clearCart();
}

function json(cuerpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(cuerpo), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Venta de Karo tal como llega de la PC al traerla. */
function ventaDeKaro(id = "venta-karo-1"): VentaAbierta {
  return {
    id,
    numero: 3,
    cart: [],
    customer: { id: "1085320887", nit: "1085320887", name: "LIZETH PORTILLA" },
    documentType: "POS_TICKET",
    creadaEn: Date.now(),
  } as VentaAbierta;
}

beforeEach(() => {
  pos().setTenant("motoshop");
  reiniciar();
  apiFetch.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("quitar las ventas que otra caja se llevó", () => {
  it("quita la venta en espera y deja la visible como estaba", () => {
    pos().addItem(GEIKO, 1);
    const primera = pos().ventaActivaId;
    pos().nuevaVenta();
    pos().addItem(ACEITE, 2);

    const quitadas = pos().quitarVentas([primera]);

    expect(quitadas.map((v) => v.numero)).toEqual([1]);
    expect(todas()).toHaveLength(1);
    expect(pos().cart.map((i) => i.product.sku)).toEqual(["A02"]);
  });

  it("si se llevan la visible, cierra su cobro y muestra la siguiente", () => {
    pos().addItem(GEIKO, 1);
    const enEspera = pos().ventaActivaId;
    pos().nuevaVenta();
    pos().addItem(ACEITE, 1);
    const visible = pos().ventaActivaId;
    pos().openPaymentModal();
    expect(pos().cobros).toContain(visible);

    pos().quitarVentas([visible]);

    expect(pos().ventaActivaId).toBe(enEspera);
    expect(pos().cobros).not.toContain(visible);
    expect(pos().isPaymentModalOpen).toBe(false);
    expect(pos().cart.map((i) => i.product.sku)).toEqual(["G01"]);
  });

  it("nunca deja la caja sin venta", () => {
    pos().addItem(GEIKO, 1);

    pos().quitarVentas([pos().ventaActivaId]);

    expect(todas()).toHaveLength(1);
    expect(pos().cart).toEqual([]);
  });

  it("ignora ids que no son de esta caja", () => {
    pos().addItem(GEIKO, 1);
    expect(pos().quitarVentas(["venta-de-otra"])).toEqual([]);
    expect(pos().cart).toHaveLength(1);
  });
});

describe("traer una venta de otra caja", () => {
  it("la venta vacía de la caja le cede su lugar y la traída queda visible", () => {
    expect(pos().agregarVentaTraida(ventaDeKaro())).toBe(true);

    expect(todas()).toHaveLength(1);
    expect(pos().ventaActivaId).toBe("venta-karo-1");
    expect(pos().customer.name).toBe("LIZETH PORTILLA");
    // Toma el menor número libre de esta caja, no el que tenía en la de Karo.
    expect(todas()[0]!.numero).toBe(1);
  });

  it("deja en espera lo que el admin estaba atendiendo", () => {
    pos().addItem(GEIKO, 1);
    const mia = pos().ventaActivaId;

    pos().agregarVentaTraida(ventaDeKaro());

    expect(todas().map((v) => v.id)).toEqual([mia, "venta-karo-1"]);
    expect(pos().customer.nit).not.toBe(DEFAULT_CUSTOMER.nit);
    pos().cambiarVenta(mia);
    expect(pos().cart.map((i) => i.product.sku)).toEqual(["G01"]);
  });

  it(`con ${MAX_VENTAS_ABIERTAS} ventas ocupadas no cabe otra`, () => {
    for (let i = 0; i < MAX_VENTAS_ABIERTAS; i++) {
      if (i > 0) pos().nuevaVenta();
      pos().addItem(GEIKO, 1);
    }

    expect(puedeTraerVenta(pos())).toBe(false);
    expect(pos().agregarVentaTraida(ventaDeKaro())).toBe(false);
    expect(todas()).toHaveLength(MAX_VENTAS_ABIERTAS);
  });

  it("muestra el error del servidor tal cual", async () => {
    apiFetch.mockResolvedValue(
      json({ detail: { message: "Karo está cobrando esa venta en este momento.", code: "venta_en_cobro" } }, 409),
    );

    await expect(traerVenta("venta-a")).rejects.toMatchObject({
      message: "Karo está cobrando esa venta en este momento.",
      status: 409,
      code: "venta_en_cobro",
    });
  });
});

describe("compartir las ventas de la caja con la PC", () => {
  it("manda sólo las ventas con algo, cuál está en pantalla y cuáles se están cobrando", () => {
    pos().addItem(GEIKO, 1);
    const primera = pos().ventaActivaId;
    pos().openPaymentModal();
    pos().nuevaVenta();

    const foto = fotoDeMisVentas();

    expect(foto.ventas.map((v) => v.id)).toEqual([primera]);
    expect(foto.en_cobro).toEqual([primera]);
    expect(foto.activa_id).toBe(pos().ventaActivaId);
    // Siempre el mismo id para este navegador.
    expect(foto.dispositivo).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(fotoDeMisVentas().dispositivo).toBe(foto.dispositivo);
  });

  it("al enterarse de que el admin se llevó una venta la quita y avisa a la cajera", async () => {
    vi.useFakeTimers();
    pos().addItem(GEIKO, 1);
    const primera = pos().ventaActivaId;
    pos().nuevaVenta();
    pos().addItem(ACEITE, 1);
    apiFetch.mockResolvedValue(
      json({
        tomadas: [
          { venta_id: primera, numero: 1, por_nombre: "Javier", tomada_en: "2026-12-15T10:00:00Z" },
        ],
      }),
    );
    const onAviso = vi.fn();

    renderHook(() => useVentasCompartidas("motoshop", onAviso));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PAUSA_MS + 10);
    });

    const [url, init] = apiFetch.mock.calls[0]!;
    expect(url).toBe("/api/pos/ventas-abiertas/mias");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body).ventas).toHaveLength(2);
    expect(todas().map((v) => v.id)).not.toContain(primera);
    expect(onAviso).toHaveBeenCalledWith("Javier se llevó la Venta 1 a su caja para cobrarla.");
  });

  it("sin la PC la caja sigue igual", async () => {
    vi.useFakeTimers();
    pos().addItem(GEIKO, 1);
    apiFetch.mockResolvedValue(json({ detail: { code: "ventas_abiertas_sin_nodo" } }, 503));
    const onAviso = vi.fn();

    renderHook(() => useVentasCompartidas("motoshop", onAviso));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PAUSA_MS + 10);
    });

    expect(apiFetch).toHaveBeenCalled();
    expect(pos().cart).toHaveLength(1);
    expect(onAviso).not.toHaveBeenCalled();
  });
});
