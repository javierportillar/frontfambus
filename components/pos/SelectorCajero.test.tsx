import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SelectorCajero } from "./SelectorCajero";
import type { CajeroDeLaVenta, ListaCajerosPOS } from "@/lib/pos/cajero";

const KAROL = { nit: "1116274616", nombre: "KAROL NATALIA BURGOS BUSTOS" };
const PAOLA = { nit: "59678982", nombre: "PAOLA ANDREA OTEGA E" };
const HAROL = { nit: "87940622", nombre: "HAROL CAICEDO" };
const LISTA: ListaCajerosPOS = { cajeros: [HAROL, KAROL, PAOLA], propio: KAROL.nit };

const DEL_USUARIO: CajeroDeLaVenta = { nombre: "CAJA PRINCIPAL", nitElegido: null };

function abrir(onElegir = vi.fn(), cajero = DEL_USUARIO): ReturnType<typeof vi.fn> {
  render(
    <SelectorCajero cajero={cajero} lista={LISTA} nombreUsuario="CAJA PRINCIPAL" onElegir={onElegir} />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Cajero: CAJA PRINCIPAL|Cajero:/ }));
  return onElegir;
}

describe("SelectorCajero", () => {
  it("sin lista de la PC es texto, como antes", () => {
    render(
      <SelectorCajero cajero={DEL_USUARIO} lista={null} nombreUsuario="CAJA PRINCIPAL" onElegir={vi.fn()} />,
    );
    expect(screen.getByText("CAJA PRINCIPAL")).toBeDefined();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("lista a los demás cajeros; el NIT propio es el usuario con sesión", () => {
    abrir();
    const dialogo = screen.getByRole("dialog", { name: "Elegir cajero" });
    expect(dialogo.textContent).toContain("PAOLA ANDREA OTEGA E");
    expect(dialogo.textContent).toContain("HAROL CAICEDO");
    // Karol es el NIT del usuario: aparece como «usuario con sesión», no repetida.
    expect(dialogo.textContent).not.toContain("KAROL NATALIA");
    expect(dialogo.textContent).toContain("usuario con sesión");
  });

  it("elegir a alguien lo guarda", () => {
    const onElegir = abrir();
    fireEvent.click(screen.getByRole("button", { name: /PAOLA ANDREA/ }));
    expect(onElegir).toHaveBeenCalledWith(PAOLA);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("volver al usuario con sesión borra la elección", () => {
    const onElegir = abrir(vi.fn(), { nombre: PAOLA.nombre, nitElegido: PAOLA.nit });
    fireEvent.click(screen.getByRole("button", { name: /usuario con sesión/ }));
    expect(onElegir).toHaveBeenCalledWith(null);
  });

  it("busca por nombre y Enter elige el primero", () => {
    const onElegir = abrir();
    const buscador = screen.getByRole("searchbox", { name: /Buscar cajero/ });
    fireEvent.change(buscador, { target: { value: "harol" } });
    expect(screen.queryByRole("button", { name: /PAOLA/ })).toBeNull();
    fireEvent.keyDown(buscador, { key: "Enter" });
    expect(onElegir).toHaveBeenCalledWith(HAROL);
  });

  it("Escape cierra sin cambiar nada", () => {
    const onElegir = abrir();
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onElegir).not.toHaveBeenCalled();
  });

  it("el admin ve aparte los usuarios de la app y los vendedores de SgHermes", () => {
    const socia = { nit: "12345678", nombre: "SOCIA", origen: "app" as const, login: "socia" };
    const lista: ListaCajerosPOS = {
      cajeros: [socia, { ...HAROL, origen: "sghermes" }, { ...PAOLA, origen: "sghermes" }],
      propio: null,
    };
    const onElegir = vi.fn();
    render(<SelectorCajero cajero={DEL_USUARIO} lista={lista} nombreUsuario="ADMIN" onElegir={onElegir} />);
    fireEvent.click(screen.getByRole("button", { name: /Cajero:/ }));

    const usuarios = screen.getByRole("list", { name: "Usuarios de la app" });
    expect(usuarios.textContent).toContain("SOCIA");
    expect(usuarios.textContent).toContain("socia · 12345678");
    const sghermes = screen.getByRole("list", { name: "Vendedores de SgHermes" });
    expect(sghermes.textContent).toContain("HAROL CAICEDO");
    expect(sghermes.textContent).toContain("PAOLA ANDREA OTEGA E");
    expect(sghermes.textContent).not.toContain("SOCIA");

    // Se busca también por el login, y Enter elige.
    const buscador = screen.getByRole("searchbox", { name: /Buscar cajero/ });
    fireEvent.change(buscador, { target: { value: "socia" } });
    expect(screen.queryByRole("list", { name: "Vendedores de SgHermes" })).toBeNull();
    fireEvent.keyDown(buscador, { key: "Enter" });
    expect(onElegir).toHaveBeenCalledWith(socia);
  });

  it("el vendedor ve una sola lista, sin grupos", () => {
    abrir();
    expect(screen.queryByRole("list", { name: "Usuarios de la app" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Vendedores de SgHermes" })).toBeNull();
  });

  it("con otro cajero elegido el botón lo dice", () => {
    render(
      <SelectorCajero
        cajero={{ nombre: PAOLA.nombre, nitElegido: PAOLA.nit }}
        lista={LISTA}
        nombreUsuario="CAJA PRINCIPAL"
        onElegir={vi.fn()}
      />,
    );
    const boton = screen.getByRole("button", { name: /Cajero: PAOLA ANDREA OTEGA E/ });
    expect(boton.getAttribute("title")).toContain("registrada por CAJA PRINCIPAL");
  });
});
