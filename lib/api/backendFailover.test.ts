import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  fetchWithFailover,
  fetchWithFailoverDetailed,
  resolveTimeoutsForPath,
  bankNodeBaseForLabel,
  bankNodeLabelForBase,
  fetchFromBase,
  identifyNode,
  checkClusterStatus,
  clearClusterStatusCache,
  PRIMARY_API_BASE,
  MOTOSHOP_LOCAL_BASE,
  MASVITAL_LOCAL_BASE,
  FALLBACK_API_BASE,
  resolveFallbackUrls,
  resolveDistinctFailoverBase,
  resolveNodesFirstOrder,
  fetchNodesFirst,
} from "./backendFailover";

describe("identifyNode", () => {
  it("identifies Render primary node", () => {
    const node = identifyNode(PRIMARY_API_BASE);
    expect(node.id).toBe("render");
    expect(node.name).toBe("Render (Nube)");
    expect(node.isPrimary).toBe(true);
  });

  it("identifies MotoShop local node", () => {
    const node = identifyNode(MOTOSHOP_LOCAL_BASE);
    expect(node.id).toBe("motoshop");
    expect(node.name).toBe("PC MotoShop (Local)");
    expect(node.isPrimary).toBe(false);
  });

  it("identifies MasVital local node", () => {
    const node = identifyNode(MASVITAL_LOCAL_BASE);
    expect(node.id).toBe("masvital");
    expect(node.name).toBe("PC MasVital (Local)");
    expect(node.isPrimary).toBe(false);
  });

  it("identifies arbitrary URLs containing host keywords", () => {
    expect(identifyNode("https://motoshop-local.fragloesja.uk/health").id).toBe("motoshop");
    expect(identifyNode("https://masvital-local.fragloesja.uk/health").id).toBe("masvital");
    expect(identifyNode("https://api.fragloesja.uk/health").id).toBe("render");
  });

  it("identifies unknown URLs as custom", () => {
    const node = identifyNode("https://custom-backend.internal:8000");
    expect(node.id).toBe("custom");
    expect(node.name).toBe("Servidor Personalizado");
    expect(node.isPrimary).toBe(false);
  });
});

describe("resolveFallbackUrls", () => {
  it("prioritizes motoshop node when tenant is motoshop or unspecified", () => {
    const urls = resolveFallbackUrls("motoshop");
    expect(urls[0]).toBe(MOTOSHOP_LOCAL_BASE);
    expect(urls).toContain(MASVITAL_LOCAL_BASE);
  });

  it("prioritizes masvital node when tenant is masvital", () => {
    const urls = resolveFallbackUrls("masvital");
    expect(urls[0]).toBe(MASVITAL_LOCAL_BASE);
    expect(urls).toContain(MOTOSHOP_LOCAL_BASE);
  });
});

describe("fetchWithFailover", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    clearClusterStatusCache();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("returns primary response when primary succeeds with 200", async () => {
    const mockFetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    global.fetch = mockFetch;

    const result = await fetchWithFailover("/api/health", { method: "GET" });

    expect(result.isFallback).toBe(false);
    expect(result.activeNode.id).toBe("render");
    expect(result.resp.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0]?.[0]).toBe(`${PRIMARY_API_BASE}/api/health`);
  });

  it("fails over to MotoShop node when primary responds with 503", async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("Service Suspended", { status: 503 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: "ok", from: "motoshop" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    global.fetch = mockFetch;

    const result = await fetchWithFailover("/api/health", {
      method: "GET",
      headers: { "X-Tenant": "motoshop" },
    });

    expect(result.isFallback).toBe(true);
    expect(result.activeNode.id).toBe("motoshop");
    expect(result.resp.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[0]?.[0]).toBe(`${PRIMARY_API_BASE}/api/health`);
    expect(mockFetch.mock.calls[1]?.[0]).toBe(`${MOTOSHOP_LOCAL_BASE}/api/health`);
  });

  it("cascades to MasVital node if MotoShop PC is offline (network error)", async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("Service Suspended", { status: 503 }))
      .mockRejectedValueOnce(new Error("Connection refused (MotoShop PC offline)"))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: "ok", from: "masvital" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    global.fetch = mockFetch;

    const result = await fetchWithFailover("/api/health", {
      method: "GET",
      headers: { "X-Tenant": "motoshop" },
    });

    expect(result.isFallback).toBe(true);
    expect(result.activeNode.id).toBe("masvital");
    expect(result.resp.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(mockFetch.mock.calls[0]?.[0]).toBe(`${PRIMARY_API_BASE}/api/health`);
    expect(mockFetch.mock.calls[1]?.[0]).toBe(`${MOTOSHOP_LOCAL_BASE}/api/health`);
    expect(mockFetch.mock.calls[2]?.[0]).toBe(`${MASVITAL_LOCAL_BASE}/api/health`);
  });

  it("fails over to MotoShop node when primary responds with 500 Internal Server Error", async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("Internal Server Error", {
          status: 500,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: "tok" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    global.fetch = mockFetch;

    const result = await fetchWithFailover("/api/auth/login", {
      method: "POST",
    });

    expect(result.isFallback).toBe(true);
    expect(result.activeNode.id).toBe("motoshop");
    expect(result.resp.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[0]?.[0]).toBe(`${PRIMARY_API_BASE}/api/auth/login`);
    expect(mockFetch.mock.calls[1]?.[0]).toBe(`${MOTOSHOP_LOCAL_BASE}/api/auth/login`);
  });

  it("prioritizes MasVital node when X-Tenant is masvital", async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("Service Suspended", { status: 503 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: "ok", from: "masvital" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    global.fetch = mockFetch;

    const result = await fetchWithFailover("/api/health", {
      method: "GET",
      headers: { "X-Tenant": "masvital" },
    });

    expect(result.isFallback).toBe(true);
    expect(result.activeNode.id).toBe("masvital");
    expect(result.resp.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[1]?.[0]).toBe(`${MASVITAL_LOCAL_BASE}/api/health`);
  });
});

describe("fetchWithFailoverDetailed", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("returns the base that answered on the primary", async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const result = await fetchWithFailoverDetailed("/api/health", {
      method: "GET",
    });

    expect(result.base).toBe(PRIMARY_API_BASE);
    expect(result.isFallback).toBe(false);
    expect(result.response.status).toBe(200);
  });

  it("returns the fallback base that answered", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("Service Suspended", { status: 503 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: "ok" }), { status: 200 }),
      );

    const result = await fetchWithFailoverDetailed("/api/health", {
      method: "GET",
      headers: { "X-Tenant": "motoshop" },
    });

    expect(result.base).toBe(MOTOSHOP_LOCAL_BASE);
    expect(result.isFallback).toBe(true);
  });

  it("keeps fetchWithFailover output compatible by delegating", async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );

    const result = await fetchWithFailover("/api/health", { method: "GET" });

    expect(result.resp.status).toBe(200);
    expect(result.activeNode.id).toBe("render");
    expect(result.isFallback).toBe(false);
  });
});

describe("bank node labels", () => {
  it("maps known base URLs to stable labels and back", () => {
    expect(bankNodeLabelForBase(PRIMARY_API_BASE)).toBe("primary");
    expect(bankNodeLabelForBase(MOTOSHOP_LOCAL_BASE)).toBe("motoshop-local");
    expect(bankNodeLabelForBase(MASVITAL_LOCAL_BASE)).toBe("masvital-local");
    expect(bankNodeLabelForBase(FALLBACK_API_BASE)).toBe("fallback");
    expect(bankNodeLabelForBase("https://unknown.example")).toBeNull();

    expect(bankNodeBaseForLabel("motoshop-local")).toBe(MOTOSHOP_LOCAL_BASE);
    expect(bankNodeBaseForLabel("PRIMARY")).toBe(PRIMARY_API_BASE);
    expect(bankNodeBaseForLabel("nope")).toBeNull();
    expect(bankNodeBaseForLabel(null)).toBeNull();
  });
});

describe("resolveDistinctFailoverBase", () => {
  it("skips the pinned base and returns the next candidate in tenant order", () => {
    expect(resolveDistinctFailoverBase("motoshop", MOTOSHOP_LOCAL_BASE)).toBe(
      PRIMARY_API_BASE,
    );
    expect(resolveDistinctFailoverBase("masvital", MASVITAL_LOCAL_BASE)).toBe(
      PRIMARY_API_BASE,
    );
    expect(resolveDistinctFailoverBase("motoshop", PRIMARY_API_BASE)).toBe(
      MOTOSHOP_LOCAL_BASE,
    );
    expect(resolveDistinctFailoverBase("masvital", PRIMARY_API_BASE)).toBe(
      MASVITAL_LOCAL_BASE,
    );
  });

  it("returns null when every configured candidate is the skipped base", () => {
    const original = process.env.FALLBACK_API_URLS;
    process.env.FALLBACK_API_URLS = PRIMARY_API_BASE;
    try {
      expect(resolveDistinctFailoverBase("motoshop", PRIMARY_API_BASE)).toBeNull();
    } finally {
      if (original === undefined) {
        delete process.env.FALLBACK_API_URLS;
      } else {
        process.env.FALLBACK_API_URLS = original;
      }
    }
  });
});

describe("fetchFromBase", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("calls only the requested base with the path and query", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    global.fetch = fetchMock;

    const resp = await fetchFromBase(MOTOSHOP_LOCAL_BASE, "/api/x?y=1", {
      method: "GET",
    });

    expect(resp.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `${MOTOSHOP_LOCAL_BASE}/api/x?y=1`,
    );
  });
});

describe("checkClusterStatus", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    clearClusterStatusCache();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("con todo online, cada negocio va en su propio PC y Render queda en standby", async () => {
    global.fetch = vi.fn().mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify({ status: "ok" }), { status: 200 })),
    );

    const status = await checkClusterStatus("motoshop");

    // Orden real del tráfico: nodo propio -> otro nodo -> Render.
    expect(status.activeNode?.id).toBe("motoshop");
    expect(status.nodes).toHaveLength(3);
    expect(status.tenantHosts?.motoshop?.id).toBe("motoshop");
    expect(status.tenantHosts?.masvital?.id).toBe("masvital");

    const motoshopNode = status.nodes.find((n) => n.id === "motoshop");
    const masvitalNode = status.nodes.find((n) => n.id === "masvital");
    const renderNode = status.nodes.find((n) => n.id === "render");
    expect(motoshopNode?.hostedTenants).toEqual(["motoshop"]);
    expect(masvitalNode?.hostedTenants).toEqual(["masvital"]);
    expect(masvitalNode?.freshnessTenant).toBe("masvital");
    expect(renderNode?.status).toBe("online");
    expect(renderNode?.hostedTenants).toEqual([]);
    expect(renderNode?.isActive).toBe(false);
  });

  it("si un PC local está apagado, el otro PC online aloja ambos negocios", async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes("masvital-local")) {
        return Promise.reject(new Error("offline"));
      }
      return Promise.resolve(new Response(JSON.stringify({ status: "ok" }), { status: 200 }));
    });

    const status = await checkClusterStatus("masvital");

    expect(status.activeNode?.id).toBe("motoshop");
    expect(status.tenantHosts?.motoshop?.id).toBe("motoshop");
    expect(status.tenantHosts?.masvital?.id).toBe("motoshop");
    expect(status.nodes.find((n) => n.id === "motoshop")?.hostedTenants).toEqual([
      "masvital",
      "motoshop",
    ]);
    expect(status.nodes.find((n) => n.id === "masvital")?.hostedTenants).toEqual([]);
    expect(status.nodes.find((n) => n.id === "render")?.hostedTenants).toEqual([]);
  });

  it("si los nodos están caídos, Render aloja ambos negocios", async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes(PRIMARY_API_BASE)) {
        return Promise.resolve(new Response(JSON.stringify({ status: "ok" }), { status: 200 }));
      }
      return Promise.reject(new Error("offline"));
    });

    const status = await checkClusterStatus("motoshop");

    expect(status.activeNode?.id).toBe("render");
    expect(status.tenantHosts?.motoshop?.id).toBe("render");
    expect(status.tenantHosts?.masvital?.id).toBe("render");
    expect(status.nodes.find((n) => n.id === "render")?.isActive).toBe(true);
    expect(status.nodes.find((n) => n.id === "render")?.hostedTenants).toEqual([
      "masvital",
      "motoshop",
    ]);
  });

  it("falls back to MotoShop PC when Render is suspended and tenant is motoshop", async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes("api.fragloesja.uk")) {
        return Promise.resolve(new Response("Suspended", { status: 503 }));
      }
      if (url.includes("motoshop-local")) {
        return Promise.resolve(new Response(JSON.stringify({ status: "ok" }), { status: 200 }));
      }
      return Promise.reject(new Error("offline"));
    });

    const status = await checkClusterStatus("motoshop");

    expect(status.activeNode?.id).toBe("motoshop");
    const renderNode = status.nodes.find((n) => n.id === "render");
    expect(renderNode?.status).toBe("suspended");
    expect(renderNode?.isActive).toBe(false);

    const motoshopNode = status.nodes.find((n) => n.id === "motoshop");
    expect(motoshopNode?.status).toBe("online");
    expect(motoshopNode?.isActive).toBe(true);

    const masvitalNode = status.nodes.find((n) => n.id === "masvital");
    expect(masvitalNode?.status).toBe("offline");
    expect(masvitalNode?.isActive).toBe(false);
  });

  it("prioritizes MasVital PC when Render is suspended and tenant is masvital", async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes("api.fragloesja.uk")) {
        return Promise.resolve(new Response("Suspended", { status: 503 }));
      }
      // Both local PCs are online
      return Promise.resolve(new Response(JSON.stringify({ status: "ok" }), { status: 200 }));
    });

    const status = await checkClusterStatus("masvital");

    expect(status.activeNode?.id).toBe("masvital");
    const masvitalNode = status.nodes.find((n) => n.id === "masvital");
    expect(masvitalNode?.isActive).toBe(true);
    const motoshopNode = status.nodes.find((n) => n.id === "motoshop");
    expect(motoshopNode?.isActive).toBe(false);
  });

  it("returns null activeNode when all nodes are offline", async () => {
    global.fetch = vi.fn().mockRejectedValue(new Error("Network timeout"));

    const status = await checkClusterStatus("motoshop");

    expect(status.activeNode).toBeNull();
    status.nodes.forEach((n) => {
      expect(n.status).toBe("offline");
      expect(n.isActive).toBe(false);
    });
  });

  it("caches cluster status within TTL window to avoid redundant probes", async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: "ok" }), { status: 200 }),
    );
    global.fetch = mockFetch;

    const first = await checkClusterStatus("motoshop");
    const second = await checkClusterStatus("motoshop");

    expect(first.checkedAt).toBe(second.checkedAt);
    // 3 candidate nodes probed once for health + once for data-freshness
    expect(mockFetch).toHaveBeenCalledTimes(6);
  });

  it("propagates client abort signal to fallback requests", async () => {
    const controller = new AbortController();
    controller.abort();

    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("Suspended", { status: 503 }))
      .mockImplementationOnce((_url, init: RequestInit) => {
        expect(init.signal?.aborted).toBe(true);
        return Promise.reject(new DOMException("The operation was aborted", "AbortError"));
      });

    global.fetch = mockFetch;

    await expect(
      fetchWithFailover("/api/health", { method: "GET", signal: controller.signal }),
    ).rejects.toThrow();
  });
});

describe("resolveTimeoutsForPath", () => {
  it("la venta del POS espera más que el resto (el insert legacy es lento)", () => {
    const venta = resolveTimeoutsForPath("/api/pos/sales", 8000, 5000);
    const comun = resolveTimeoutsForPath("/api/metrics/sales-summary", 8000, 5000);
    expect(venta.fallbackTimeout).toBe(30000);
    expect(venta.timeout).toBe(30000);
    expect(comun.fallbackTimeout).toBe(5000);
  });

  it("el LLM conserva su ventana larga", () => {
    const llm = resolveTimeoutsForPath("/api/llm/chat", 8000, 5000);
    expect(llm.timeout).toBe(60000);
    expect(llm.fallbackTimeout).toBe(50000);
  });

  it("un timeout explícito del llamador manda", () => {
    const propio = resolveTimeoutsForPath("/api/pos/sales", 1000, 2000);
    expect(propio.timeout).toBe(1000);
    expect(propio.fallbackTimeout).toBe(2000);
  });
});

describe("failover · 5xx con cuerpo de aplicación", () => {
  it("devuelve el JSON del nodo en vez del HTML del primario", async () => {
    const nodo = new Response(
      JSON.stringify({ detail: { message: "El ERP no pudo guardar", code: "erp_save_failed" } }),
      { status: 503, headers: { "content-type": "application/json" } },
    );
    const primarioHtml = new Response("<html>Service Unavailable</html>", {
      status: 503,
      headers: { "content-type": "text/html" },
    });

    globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => {
      const destino = String(url);
      if (destino.includes("api.fragloesja.uk")) return primarioHtml.clone();
      return nodo.clone();
    }) as unknown as typeof fetch;

    const resultado = await fetchWithFailoverDetailed("/api/pos/sales", {
      method: "POST",
      headers: { "X-Tenant": "masvital" },
      body: "{}",
    });

    const cuerpo = await resultado.response.json();
    expect(cuerpo.detail.code).toBe("erp_save_failed");
    expect(resultado.isFallback).toBe(true);
  });

  it("si el nodo devuelve HTML, se queda con el primario", async () => {
    globalThis.fetch = vi.fn(async () => new Response("<html>caído</html>", {
      status: 503,
      headers: { "content-type": "text/html" },
    })) as unknown as typeof fetch;

    const resultado = await fetchWithFailoverDetailed("/api/pos/sales", {
      method: "POST",
      headers: { "X-Tenant": "masvital" },
      body: "{}",
    });

    expect(resultado.isFallback).toBe(false);
    expect(resultado.response.status).toBe(503);
  });
});


describe("failover · nodo de otro negocio (tenant_no_servido)", () => {
  const noServido = () =>
    new Response(
      JSON.stringify({
        detail: {
          code: "tenant_no_servido",
          error_codigo: "tenant_no_servido",
          message: "Esta PC tiene la base de 'motoshop'",
          retryable: true,
        },
      }),
      { status: 503, headers: { "content-type": "application/json" } },
    );

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("no se queda con la PC del otro negocio si hay otro nodo que atiende", async () => {
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => {
      const destino = String(url);
      if (destino.startsWith(PRIMARY_API_BASE)) {
        return new Response("<html>parked</html>", { status: 503, headers: { "content-type": "text/html" } });
      }
      if (destino.startsWith(MASVITAL_LOCAL_BASE)) throw new TypeError("fetch failed");
      if (destino.startsWith(MOTOSHOP_LOCAL_BASE)) return noServido();
      return new Response(JSON.stringify({ ventas: [1] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const resultado = await fetchWithFailoverDetailed("/api/pos/sales?fecha=2026-12-12", {
      method: "GET",
      headers: { "X-Tenant": "masvital" },
    });

    expect(resultado.response.status).toBe(200);
    expect(resultado.base).toBe(FALLBACK_API_BASE);
  });

  it("si nadie más atiende, devuelve el 503 honesto en vez de datos ajenos o el HTML del primario", async () => {
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => {
      const destino = String(url);
      if (destino.startsWith(MOTOSHOP_LOCAL_BASE)) return noServido();
      if (destino.startsWith(PRIMARY_API_BASE)) {
        return new Response("<html>parked</html>", { status: 503, headers: { "content-type": "text/html" } });
      }
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;

    const resultado = await fetchWithFailoverDetailed("/api/pos/sales?fecha=2026-12-12", {
      method: "GET",
      headers: { "X-Tenant": "masvital" },
    });

    expect(resultado.response.status).toBe(503);
    expect(resultado.base).toBe(MOTOSHOP_LOCAL_BASE);
    const cuerpo = await resultado.response.json();
    expect(cuerpo.detail.code).toBe("tenant_no_servido");
  });
});

describe("resolveNodesFirstOrder", () => {
  it("puts the business PC first, the other PC next and Render last", () => {
    const orden = resolveNodesFirstOrder("masvital");
    expect(orden[0]).toBe(MASVITAL_LOCAL_BASE);
    expect(orden[1]).toBe(MOTOSHOP_LOCAL_BASE);
    expect(orden.at(-1)).toBe(PRIMARY_API_BASE);
    expect(orden.filter((b) => b === PRIMARY_API_BASE)).toHaveLength(1);
  });

  it("starts with MotoShop when there is no business yet", () => {
    expect(resolveNodesFirstOrder(null)[0]).toBe(MOTOSHOP_LOCAL_BASE);
  });

  it("keeps Render last even when FALLBACK_API_URLS lists it first", () => {
    const original = process.env.FALLBACK_API_URLS;
    process.env.FALLBACK_API_URLS = `${PRIMARY_API_BASE},${MOTOSHOP_LOCAL_BASE}`;
    try {
      expect(resolveNodesFirstOrder("masvital")).toEqual([
        MASVITAL_LOCAL_BASE,
        MOTOSHOP_LOCAL_BASE,
        PRIMARY_API_BASE,
      ]);
    } finally {
      if (original === undefined) {
        delete process.env.FALLBACK_API_URLS;
      } else {
        process.env.FALLBACK_API_URLS = original;
      }
    }
  });
});

describe("fetchNodesFirst", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  const urls = (fetchMock: ReturnType<typeof vi.fn>) =>
    fetchMock.mock.calls.map(([url]) => String(url));

  it("returns the first node that answers and never touches Render", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response("{}", { status: 200 }));
    global.fetch = fetchMock;

    const resultado = await fetchNodesFirst("/api/auth/me", {}, { tenant: "motoshop" });

    expect(resultado.base).toBe(MOTOSHOP_LOCAL_BASE);
    expect(resultado.isFallback).toBe(true);
    expect(urls(fetchMock)).toEqual([`${MOTOSHOP_LOCAL_BASE}/api/auth/me`]);
  });

  it("skips nodes that fail, time out or answer 5xx", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.startsWith(MASVITAL_LOCAL_BASE)) throw new Error("timeout");
      if (url.startsWith(MOTOSHOP_LOCAL_BASE)) return new Response("", { status: 530 });
      if (url.startsWith(FALLBACK_API_BASE)) throw new Error("ENOTFOUND");
      return new Response("{}", { status: 200 });
    });
    global.fetch = fetchMock;

    const resultado = await fetchNodesFirst("/api/auth/me", {}, { tenant: "masvital" });

    expect(resultado.base).toBe(PRIMARY_API_BASE);
    expect(resultado.isFallback).toBe(false);
  });

  it("keeps looking after a non-final answer and returns it if nobody does better", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) =>
      url.startsWith(PRIMARY_API_BASE)
        ? new Response("", { status: 503 })
        : new Response(JSON.stringify({ detail: "no" }), { status: 401 }),
    );
    global.fetch = fetchMock;

    const resultado = await fetchNodesFirst("/api/auth/me", {}, {
      tenant: "masvital",
      esDefinitiva: (r) => r.status !== 401,
    });

    expect(resultado.response.status).toBe(401);
    expect(resultado.base).toBe(MASVITAL_LOCAL_BASE);
    expect(urls(fetchMock).at(-1)).toBe(`${PRIMARY_API_BASE}/api/auth/me`);
  });

  it("returns the last 5xx when every node answers with an error", async () => {
    global.fetch = vi.fn().mockImplementation(async () => new Response("", { status: 503 }));

    const resultado = await fetchNodesFirst("/api/auth/login", { method: "POST" }, { tenant: null });

    expect(resultado.response.status).toBe(503);
    expect(resultado.base).toBe(PRIMARY_API_BASE);
  });

  it("throws when no node answers at all", async () => {
    global.fetch = vi.fn().mockRejectedValue(new Error("sin red"));

    await expect(
      fetchNodesFirst("/api/auth/login", { method: "POST" }, { tenant: "motoshop" }),
    ).rejects.toThrow("sin red");
  });
});
