import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TenantTheme } from "./TenantTheme";

const authState = { currentTenant: "motoshop" as string | null };

vi.mock("@/lib/auth/store", () => ({
  useAuthStore: (selector: (s: typeof authState) => unknown) => selector(authState),
}));

describe("TenantTheme", () => {
  beforeEach(() => {
    document.head.innerHTML = '<link rel="icon" href="/icons/icon-192.svg" type="image/svg+xml" />';
    document.title = "";
  });

  it("updates document.title and favicon to MotoShop when active", () => {
    authState.currentTenant = "motoshop";
    render(<TenantTheme />);

    expect(document.title).toBe("MotoShop");
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    expect(icon?.getAttribute("href")).toBe("/tenants/motoshop/favicon.png");
    expect(icon?.getAttribute("type")).toBe("image/png");
  });

  it("updates document.title and favicon to MasVital when active", () => {
    authState.currentTenant = "masvital";
    render(<TenantTheme />);

    expect(document.title).toBe("MasVital");
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    const shortcut = document.querySelector<HTMLLinkElement>('link[rel="shortcut icon"]');
    const apple = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
    expect(icon?.getAttribute("href")).toBe("/tenants/masvital/favicon.png");
    expect(shortcut?.getAttribute("href")).toBe("/tenants/masvital/favicon.png");
    expect(apple?.getAttribute("href")).toBe("/tenants/masvital/favicon.png");
  });
});
