import { describe, expect, it } from "vitest";
import {
  HERMES_NIT_ERROR,
  adminUsersErrorMessage,
  canManageAdminUser,
  hermesNitError,
  hermesNitsPayload,
  managedUserTenantError,
} from "./users";

describe("admin user errors", () => {
  it("does not expose upstream service names or raw response bodies", () => {
    const message = adminUsersErrorMessage(
      new Error('API error 404 on /api/admin/users: {"detail":"Error en Supabase (users get): 404"}'),
      "load",
    );

    expect(message).toBe("La gestión de usuarios todavía no está disponible. Reintentá en unos minutos.");
    expect(message).not.toMatch(/supabase|detail|users get/i);
  });

  it("provides a safe generic mutation error", () => {
    expect(adminUsersErrorMessage(new Error("secret backend failure"), "save")).toBe(
      "No se pudo guardar el usuario. Revisá los datos e intentá de nuevo.",
    );
  });
});

describe("managed user form contract", () => {
  it("requires at least one tenant for create and edit submissions", () => {
    expect(managedUserTenantError([])).toBe("Seleccioná al menos una empresa para este usuario.");
    expect(managedUserTenantError(["motoshop"])).toBeNull();
  });

  it("keeps legacy identities read-only", () => {
    expect(canManageAdminUser({ manageable: false })).toBe(false);
    expect(canManageAdminUser({ manageable: true })).toBe(true);
  });
});

describe("SgHermes seller NIT per business", () => {
  it("accepts a plain NIT and rejects the check digit or dots", () => {
    expect(hermesNitError("")).toBeNull();
    expect(hermesNitError(" 1116274616 ")).toBeNull();
    expect(hermesNitError("1085320887-9")).toBe(HERMES_NIT_ERROR);
    expect(hermesNitError("59.312.669")).toBe(HERMES_NIT_ERROR);
  });

  it("sends only the businesses the user can access, trimmed and without blanks", () => {
    expect(
      hermesNitsPayload(
        { motoshop: " 1116274616 ", masvital: "", otra: "123456" },
        ["motoshop", "masvital"],
      ),
    ).toEqual({ motoshop: "1116274616" });
  });
});
