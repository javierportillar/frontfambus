import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ProductSearchModal } from "./ProductSearchModal";
import { usePOSStore } from "@/lib/pos/store";
import type { POSProduct } from "@/lib/pos/types";

const PRODUCTOS: POSProduct[] = [
  {
    sku: "LL-01",
    name: "Llanta Sellomatic 90/90",
    price: 120000,
    barcode: "770999888111",
    stock: 4,
  },
];

vi.mock("@/lib/api/pos", () => ({
  searchPOSProducts: vi.fn(async () => PRODUCTOS),
  findPOSProductByBarcode: vi.fn(async (code: string) =>
    PRODUCTOS.find((p) => p.barcode === code || p.sku === code) ?? null,
  ),
}));

describe("ProductSearchModal", () => {
  beforeEach(() => {
    usePOSStore.getState().clearCart();
    usePOSStore.getState().openSearchModal();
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

  it("al presionar Enter agrega al carrito y cierra la busqueda para ver el carrito", async () => {
    render(<ProductSearchModal tenant="motoshop" />);

    const input = await screen.findByPlaceholderText(/escribe para buscar/i);
    expect(input.getAttribute("data-pos-search")).toBe("true");

    fireEvent.change(input, { target: { value: "770999888111" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      const cart = usePOSStore.getState().cart;
      expect(cart).toHaveLength(1);
      expect(cart[0]?.product.sku).toBe("LL-01");
    });
    expect(usePOSStore.getState().isSearchModalOpen).toBe(false);
    expect(screen.queryByPlaceholderText(/escribe para buscar/i)).toBeNull();
  });

  it("al hacer clic en una fila agrega el producto y cierra la busqueda", async () => {
    render(<ProductSearchModal tenant="motoshop" />);

    fireEvent.click(await screen.findByText("Llanta Sellomatic 90/90"));

    expect(usePOSStore.getState().cart[0]?.product.sku).toBe("LL-01");
    expect(usePOSStore.getState().isSearchModalOpen).toBe(false);
  });
});
