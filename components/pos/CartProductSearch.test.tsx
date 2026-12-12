import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CartProductSearch } from "./CartProductSearch";
import { ProductSearchModal } from "./ProductSearchModal";
import { usePOSStore } from "@/lib/pos/store";
import type { POSProduct } from "@/lib/pos/types";

const PRODUCTOS: POSProduct[] = [
  { sku: "LL-01", name: "Llanta Sellomatic 90/90", price: 120000, barcode: "770999888111", stock: 4 },
  { sku: "AC-02", name: "Aceite Castrol Actevo", price: 38000, barcode: "770111222333", stock: 12 },
];

vi.mock("@/lib/api/pos", () => ({
  searchPOSProducts: vi.fn(async (q: string) => {
    const clean = q.trim().toLowerCase();
    return clean
      ? PRODUCTOS.filter((p) => p.name.toLowerCase().includes(clean) || p.sku.toLowerCase().includes(clean))
      : PRODUCTOS;
  }),
  findPOSProductByBarcode: vi.fn(async (code: string) =>
    PRODUCTOS.find((p) => p.barcode === code || p.sku === code) ?? null,
  ),
}));

describe("CartProductSearch", () => {
  beforeEach(() => {
    usePOSStore.getState().clearCart();
    usePOSStore.getState().closeSearchModal();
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
