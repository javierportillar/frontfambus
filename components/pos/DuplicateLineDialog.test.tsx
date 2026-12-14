import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { DuplicateLineDialog } from "./DuplicateLineDialog";
import { usePOSStore } from "@/lib/pos/store";
import type { POSProduct } from "@/lib/pos/types";

const GEIKO: POSProduct = { sku: "GEIKO", name: "PRODUCTOS GEIKO", price: 1, vatPct: 0 };

function repetirGeiko(): void {
  const store = usePOSStore.getState();
  store.addItem(GEIKO, 1);
  store.addItem(GEIKO, 1);
}

describe("DuplicateLineDialog", () => {
  beforeEach(() => {
    usePOSStore.getState().clearCart();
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

  it("no muestra nada si no hay producto repetido", () => {
    render(<DuplicateLineDialog />);
    expect(screen.queryByText(/ya está en la venta/i)).toBeNull();
  });

  it("pregunta y 'Agregar como línea nueva' deja dos líneas", () => {
    repetirGeiko();
    render(<DuplicateLineDialog />);

    expect(screen.getByText(/ya está en la venta/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /línea nueva/i }));

    const state = usePOSStore.getState();
    expect(state.cart).toHaveLength(2);
    expect(state.pendingDuplicate).toBeNull();
    expect(screen.queryByText(/ya está en la venta/i)).toBeNull();
  });

  it("'Sumar a la cantidad' suma a la línea existente y tiene el foco al abrir", () => {
    repetirGeiko();
    render(<DuplicateLineDialog />);

    const sumar = screen.getByRole("button", { name: /sumar a la cantidad/i });
    expect(sumar).toHaveFocus();
    fireEvent.click(sumar);

    const state = usePOSStore.getState();
    expect(state.cart).toHaveLength(1);
    expect(state.cart[0]!.candet).toBe(2);
  });

  it("Esc cancela sin agregar", () => {
    repetirGeiko();
    const { container } = render(<DuplicateLineDialog />);

    fireEvent(container.ownerDocument.querySelector("dialog")!, new Event("cancel", { cancelable: true }));

    const state = usePOSStore.getState();
    expect(state.cart).toHaveLength(1);
    expect(state.cart[0]!.candet).toBe(1);
    expect(state.pendingDuplicate).toBeNull();
  });

  it("un Enter pegado a caracteres (pistola) no elige opción", () => {
    repetirGeiko();
    render(<DuplicateLineDialog />);

    const dialog = document.querySelector("dialog")!;
    fireEvent.keyDown(dialog, { key: "7" });
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    dialog.dispatchEvent(enter);

    expect(enter.defaultPrevented).toBe(true);
  });
});
