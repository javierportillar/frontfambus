import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CartProductSearch } from "./CartProductSearch";
import { ProductSearchModal } from "./ProductSearchModal";
import { usePOSStore } from "@/lib/pos/store";
import { reiniciarCatalogoParaPruebas, sincronizarCatalogo } from "@/lib/pos/catalogo";
import { searchPOSProducts } from "@/lib/api/pos";
import type { POSProduct } from "@/lib/pos/types";

const PRODUCTOS: POSProduct[] = [
  { sku: "LL-01", name: "Llanta Sellomatic 90/90", price: 120000, barcode: "770999888111", stock: 4 },
  { sku: "AC-02", name: "Aceite Castrol Actevo", price: 38000, barcode: "770111222333", stock: 12 },
];

// Igual que el backend: nombre, código interno o código de barras.
vi.mock("@/lib/api/pos", () => ({
  searchPOSProducts: vi.fn(async (q: string) => {
    const clean = q.trim().toLowerCase();
    return clean
      ? PRODUCTOS.filter(
          (p) =>
            p.name.toLowerCase().includes(clean) ||
            p.sku.toLowerCase().includes(clean) ||
            Boolean(p.barcode?.includes(clean)),
        )
      : PRODUCTOS;
  }),
}));

// Por defecto la PC aún no tiene las rutas del catálogo (backend anterior).
const apiFetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response("{}", { status: 404 }));
vi.mock("@/lib/api/client", () => ({
  apiFetch: (url: string, init?: RequestInit) => apiFetch(url, init),
}));
vi.mock("idb-keyval", () => ({ get: async () => undefined, set: async () => {} }));

describe("CartProductSearch", () => {
  beforeEach(() => {
    reiniciarCatalogoParaPruebas();
    apiFetch.mockClear();
    vi.mocked(searchPOSProducts).mockClear();
    usePOSStore.getState().clearCart();
    usePOSStore.getState().closeSearchModal();
    usePOSStore.getState().closePaymentModal();
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function () {
        this.setAttribute("open", "");
      };
    }
    if (!HTMLDialogElement.prototype.close) {
      HTMLDialogElement.prototype.close = function () {
        this.removeAttribute("open");
      };
    }
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("con un código exacto y Enter agrega directo sin abrir el modal", async () => {
    render(<CartProductSearch tenant="motoshop" />);
    const input = screen.getByLabelText(/agregar producto/i);

    fireEvent.change(input, { target: { value: "770999888111" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(usePOSStore.getState().cart).toHaveLength(1);
    });
    expect(usePOSStore.getState().cart[0]?.product.sku).toBe("LL-01");
    expect(usePOSStore.getState().isSearchModalOpen).toBe(false);
    expect((input as HTMLInputElement).value).toBe("");
  });

  it("con el catálogo guardado la pistola agrega al instante, sin esperar a la red", async () => {
    apiFetch.mockImplementationOnce(
      async () =>
        new Response(
          JSON.stringify({
            fuente: "mysql",
            columnas: ["sku", "name", "barcode", "price", "stock", "tax_rate", "category"],
            filas: PRODUCTOS.map((p) => [p.sku, p.name, p.barcode, p.price, p.stock, 19, "GENERAL"]),
          }),
          { status: 200 },
        ),
    );
    await sincronizarCatalogo("motoshop");
    apiFetch.mockClear();
    render(<CartProductSearch tenant="motoshop" />);
    const input = screen.getByLabelText(/agregar producto/i);

    fireEvent.change(input, { target: { value: "770111222333" } });
    fireEvent.keyDown(input, { key: "Enter" });

    // Sin waitFor: ya está en el carrito en el mismo evento.
    expect(usePOSStore.getState().cart[0]?.product.sku).toBe("AC-02");
    expect((input as HTMLInputElement).value).toBe("");
    expect(screen.queryByText(/Buscando/)).toBeNull();
    expect(apiFetch).not.toHaveBeenCalled();
    expect(searchPOSProducts).not.toHaveBeenCalled();
  });

  it("Enter con el campo vacío y productos en el carrito cobra, igual que F9", () => {
    usePOSStore.getState().addItem(PRODUCTOS[0]!, 1);
    render(<CartProductSearch tenant="motoshop" />);
    const input = screen.getByLabelText(/agregar producto/i);
    expect((input as HTMLInputElement).placeholder).toMatch(/Enter para cobrar/);

    fireEvent.keyDown(input, { key: "Enter" });

    expect(usePOSStore.getState().isPaymentModalOpen).toBe(true);
    expect(usePOSStore.getState().isSearchModalOpen).toBe(false);
  });

  it("Enter sostenido (repetición) con el campo vacío no cobra", () => {
    usePOSStore.getState().addItem(PRODUCTOS[0]!, 1);
    render(<CartProductSearch tenant="motoshop" />);
    const input = screen.getByLabelText(/agregar producto/i);

    fireEvent.keyDown(input, { key: "Enter", repeat: true });

    expect(usePOSStore.getState().isPaymentModalOpen).toBe(false);
  });

  it("Enter con el campo vacío y el carrito vacío abre el catálogo, no el cobro", () => {
    render(<CartProductSearch tenant="motoshop" />);
    const input = screen.getByLabelText(/agregar producto/i);

    fireEvent.keyDown(input, { key: "Enter" });

    expect(usePOSStore.getState().isPaymentModalOpen).toBe(false);
    expect(usePOSStore.getState().isSearchModalOpen).toBe(true);
  });

  it("después de agregar con la pistola, el siguiente Enter cobra", async () => {
    render(<CartProductSearch tenant="motoshop" />);
    const input = screen.getByLabelText(/agregar producto/i);

    fireEvent.change(input, { target: { value: "770999888111" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(usePOSStore.getState().cart).toHaveLength(1);
    });
    expect(usePOSStore.getState().isPaymentModalOpen).toBe(false);

    fireEvent.keyDown(input, { key: "Enter" });
    expect(usePOSStore.getState().isPaymentModalOpen).toBe(true);
  });

  it("al dejar de escribir abre la tabla de productos con lo escrito", async () => {
    vi.useFakeTimers();
    render(
      <>
        <CartProductSearch tenant="motoshop" />
        <ProductSearchModal tenant="motoshop" />
      </>,
    );
    const input = screen.getByLabelText(/agregar producto/i);

    fireEvent.change(input, { target: { value: "acei" } });
    expect(usePOSStore.getState().isSearchModalOpen).toBe(false);

    act(() => {
      vi.advanceTimersByTime(250);
    });

    expect(usePOSStore.getState().isSearchModalOpen).toBe(true);
    const campoModal = screen.getByRole("combobox", { name: /buscar producto/i });
    expect((campoModal as HTMLInputElement).value).toBe("acei");
    expect(document.activeElement).toBe(campoModal);
    expect((input as HTMLInputElement).value).toBe("");
  });
});
