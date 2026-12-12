import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { usePOSStore } from "@/lib/pos/store";
import type { CartItem } from "@/lib/pos/types";
import { CartItemList } from "./CartItemList";

function linea(overrides: Partial<CartItem> & { unit?: string; catalogo?: number }): CartItem {
  const { unit, catalogo = 12900, ...rest } = overrides;
  return {
    id: "PT23TECI610",
    product: {
      sku: "PT23TECI610",
      name: "INFUSION LA TERESITA MUJER REFUGIO X 10",
      price: catalogo,
      vatPct: 0,
      unit,
    },
    candet: 1,
    valuni: catalogo,
    discountPct: 0,
    dctpes: 0,
    vatPct: 0,
    ivapes: 0,
    ipoPct: 0,
    ipopes: 0,
    totdet: catalogo,
    ...rest,
  };
}

beforeEach(() => {
  usePOSStore.setState({ cart: [] });
});

describe("CartItemList · unidad y precio de catálogo", () => {
  it("muestra la unidad del producto junto a la cantidad", () => {
    usePOSStore.setState({ cart: [linea({ unit: "GRAMOS" })] });
    render(<CartItemList />);

    expect(screen.getByLabelText("Cantidad en GRAMOS")).toHaveValue(1);
    expect(screen.getByTitle("Unidad de medida: GRAMOS")).toHaveTextContent("GRAMOS");
  });

  it("sin unidad registrada muestra UND", () => {
    usePOSStore.setState({ cart: [linea({ unit: "  " })] });
    render(<CartItemList />);

    expect(screen.getByTitle("Unidad de medida: UND")).toHaveTextContent("UND");
  });

  it("un precio de catálogo que llega como texto (12900.0) no se marca como cambiado ni muestra .0", () => {
    const base = linea({ unit: "UND" });
    usePOSStore.setState({
      cart: [{ ...base, product: { ...base.product, price: "12900.0" as unknown as number } }],
    });
    render(<CartItemList />);

    const precio = screen.getByLabelText(/Precio unitario de/);
    expect((precio as HTMLInputElement).value).toBe("12900");
    expect(precio.className).not.toMatch(/amber/);
    expect(screen.queryByRole("button", { name: /Restaurar precio de catálogo/ })).toBeNull();
  });

  it("el precio sólo se pinta en ámbar cuando difiere del catálogo", () => {
    usePOSStore.setState({ cart: [linea({ unit: "UND", valuni: 10000, totdet: 10000 })] });
    render(<CartItemList />);

    expect(screen.getByLabelText(/Precio unitario de/).className).toMatch(/border-amber-400/);
  });

  it("restaurar el precio de catálogo es un botón de ícono que sólo aparece si el precio cambió", () => {
    usePOSStore.setState({ cart: [linea({ unit: "UND", valuni: 10000, totdet: 10000 })] });
    render(<CartItemList />);

    const restaurar = screen.getByRole("button", { name: /Restaurar precio de catálogo/ });
    expect(restaurar).toHaveTextContent("");
    expect(restaurar).toHaveAttribute("title", expect.stringMatching(/12\.900/));
    expect(screen.queryByText(/Catálogo:/)).toBeNull();

    fireEvent.click(restaurar);

    expect(usePOSStore.getState().cart[0]?.valuni).toBe(12900);
    expect(screen.queryByRole("button", { name: /Restaurar precio de catálogo/ })).toBeNull();
  });
});
