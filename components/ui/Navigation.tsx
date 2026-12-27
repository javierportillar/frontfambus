"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { MouseEventHandler, ReactNode } from "react";
import { LogoMark } from "@/components/Logo";
import { useAuthStore } from "@/lib/auth/store";
import { useUIStore } from "@/lib/ui/store";
import { getTenantDisplay } from "@/lib/tenant/config";
import { useInstalacion } from "@/lib/pwa/instalacion";
import { iconoApp } from "@/lib/pwa/manifest";

// ─── Tipos ──────────────────────────────────────────────────────

export interface NavItem {
  label: string;
  /** Nombre que cabe en la barra inferior del celular; por defecto, `label`. */
  shortLabel?: string;
  href: string;
  icon: ReactNode;
  /** Feature slug que habilita esta ruta (M2). undefined = siempre visible */
  feature?: string;
  /** Sólo visible para admin (gestión). No depende de feature/tenant. */
  adminOnly?: boolean;
}

function NavLink({
  href,
  className,
  title,
  ariaLabel,
  onClick,
  children,
}: {
  href: string;
  className: string;
  title?: string;
  ariaLabel?: string;
  onClick?: MouseEventHandler<HTMLAnchorElement>;
  children: ReactNode;
}): JSX.Element {
  if (href === "/chat") {
    return <a href={href} className={className} title={title} aria-label={ariaLabel} onClick={onClick}>{children}</a>;
  }
  return <Link href={href} className={className} title={title} aria-label={ariaLabel} onClick={onClick}>{children}</Link>;
}

interface NavigationProps {
  /** Items de navegación (ya filtrados por enabledFeatures fuera de este componente) */
  items: NavItem[];
  /** Rol del usuario (vendedor | admin | gerente) */
  role?: "vendedor" | "admin" | "gerente";
  /** Acción de logout */
  onLogout?: () => void;
  className?: string;
  hideBottomNav?: boolean;
}

// ─── Iconos inline SVG — sin dependencia de librería ────────────

const Icons = {
  instalar: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-5 w-5">
      <rect x="6" y="2" width="12" height="20" rx="2.5" />
      <path d="M12 7v7m0 0l-2.5-2.5M12 14l2.5-2.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  home: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-5 w-5">
      <path d="M3 9.5L12 3l9 6.5V20a1 1 0 01-1 1H4a1 1 0 01-1-1V9.5z" />
      <path d="M9 21V12h6v9" />
    </svg>
  ),
  ventas: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-5 w-5">
      <path d="M3 20h18M3 14l4-4 3 3 5-5 3 3" />
    </svg>
  ),
  inventario: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-5 w-5">
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
    </svg>
  ),
  productos: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-5 w-5">
      <path d="M20 7L12 3 4 7v10l8 4 8-4V7z" />
      <path d="M4 7l8 4 8-4M12 11v10" />
    </svg>
  ),
  catalogo: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-5 w-5">
      <path d="M4 5.5A2.5 2.5 0 016.5 3H20v16H6.5A2.5 2.5 0 014 16.5v-11z" />
      <path d="M4 16.5A2.5 2.5 0 016.5 14H20M8 7h8M8 10h5" />
    </svg>
  ),
  abc: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-5 w-5">
      <path d="M12 20V10M18 20V4M6 20v-6" />
    </svg>
  ),
  dormidos: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-5 w-5">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 3" />
    </svg>
  ),
  forecast: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-5 w-5">
      <path d="M3 3v18h18" />
      <path d="M7 16l4-5 3 2 4-6" />
    </svg>
  ),
  alerts: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-5 w-5">
      <path d="M18 8A6 6 0 006 8c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 01-3.46 0" />
    </svg>
  ),
  acciones: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-5 w-5">
      <path d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2" />
      <rect x="9" y="3" width="6" height="4" rx="1" />
      <path d="M9 14l2 2 4-4" />
    </svg>
  ),
  planCompras: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-5 w-5">
      <path d="M6 2L3 6v14a2 2 0 002 2h14a2 2 0 002-2V6l-3-4z" />
      <path d="M3 6h18" />
      <path d="M16 10a4 4 0 01-8 0" />
    </svg>
  ),
  compras: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-5 w-5">
      <path d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
    </svg>
  ),
  proveedores: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-5 w-5">
      <path d="M3 21h18" />
      <path d="M5 21V7l7-4 7 4v14" />
      <path d="M9 21v-5h6v5" />
    </svg>
  ),
  clientes: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-5 w-5">
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  ),
  logout: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-5 w-5">
      <path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4" />
      <path d="M16 17l5-5-5-5" />
      <path d="M21 12H9" />
    </svg>
  ),
  tenantSwitch: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-5 w-5">
      <path d="M8 7h12M8 12h12M8 17h12" />
      <circle cx="4" cy="7" r="1" fill="currentColor" />
      <circle cx="4" cy="12" r="1" fill="currentColor" />
      <circle cx="4" cy="17" r="1" fill="currentColor" />
    </svg>
  ),
  assistant: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-5 w-5">
      <path d="M12 3a7 7 0 0 0-7 7v3.5A3.5 3.5 0 0 0 8.5 17H10l2 3 2-3h1.5a3.5 3.5 0 0 0 3.5-3.5V10a7 7 0 0 0-7-7Z" />
      <path d="M9 10h.01M12 10h.01M15 10h.01" strokeLinecap="round" />
    </svg>
  ),
  pos: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-5 w-5">
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <line x1="8" y1="21" x2="16" y2="21" />
      <line x1="12" y1="17" x2="12" y2="21" />
      <path d="M7 8h10M7 12h4" />
    </svg>
  ),
  caja: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-5 w-5">
      <rect x="2" y="6" width="20" height="12" rx="2" />
      <circle cx="12" cy="12" r="2" />
      <path d="M6 12h.01M18 12h.01" />
    </svg>
  ),
  dian: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-5 w-5">
      <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <path d="M16 13H8" />
      <path d="M16 17H8" />
      <path d="M10 9H8" />
      <circle cx="17" cy="18" r="3" stroke="currentColor" strokeWidth={1.5} />
      <path d="m16 18 1 1 2-2" stroke="currentColor" strokeWidth={1.5} />
    </svg>
  ),
  maestros: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-5 w-5">
      <ellipse cx="12" cy="5" rx="8" ry="3" />
      <path d="M4 5v6c0 1.66 3.58 3 8 3s8-1.34 8-3V5" />
      <path d="M4 11v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6" />
    </svg>
  ),
};

const iconMap: Record<string, ReactNode> = {
  home: Icons.home,
  pos: Icons.pos,
  caja: Icons.caja,
  dian: Icons.dian,
  ventas: Icons.ventas,
  compras: Icons.compras,
  proveedores: Icons.proveedores,
  clientes: Icons.clientes,
  inventario: Icons.inventario,
  abc: Icons.abc,
  dormidos: Icons.dormidos,
  forecast: Icons.forecast,
  alerts: Icons.alerts,
  acciones: Icons.acciones,
  "plan-compras": Icons.planCompras,
  catalogo: Icons.catalogo,
  chat: Icons.assistant,
  maestros: Icons.maestros,
};

// ─── Sidebar Desktop (≥ lg) ─────────────────────────────────────

function Sidebar({
  items,
  role,
  onLogout,
  isActive,
  collapsed,
  onToggle,
}: {
  items: NavItem[];
  role?: string;
  onLogout?: () => void;
  isActive: (_href: string) => boolean;
  collapsed: boolean;
  onToggle: () => void;
}): JSX.Element {
  const router = useRouter();
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const availableTenants = useAuthStore((s) => s.availableTenants);
  const clearTenant = useAuthStore((s) => s.clearTenant);
  const tenantDisplay = currentTenant ? getTenantDisplay(currentTenant) : null;
  const sidebarHovered = useUIStore((s) => s.sidebarHovered);
  const setSidebarHovered = useUIStore((s) => s.setSidebarHovered);

  useEffect(() => {
    return () => setSidebarHovered(false);
  }, [setSidebarHovered]);

  function handleCambiarNegocio(): void {
    clearTenant();
    router.push("/select-tenant");
  }

  // Sidebar se expande si: está descolapsado (toggle explícito) O hay hover
  const expanded = !collapsed || sidebarHovered;

  function handleMouseEnter(): void {
    if (collapsed) setSidebarHovered(true);
  }

  function handleMouseLeave(): void {
    setSidebarHovered(false);
  }

  return (
    <aside
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      className={`hidden lg:flex lg:fixed lg:inset-y-0 lg:left-0 lg:z-50 flex-col transition-all duration-200 ${
        expanded ? "lg:w-60" : "lg:w-16"
      }`}
    >
      <div
        className={`flex grow flex-col gap-y-5 overflow-y-auto bg-surface-dark transition-all duration-200 ${
          expanded ? "px-4 py-6" : "px-2 py-6"
        }`}
      >
        {/* Marca — solo LogoMark cuando colapsado */}
        <div
          className={`flex items-center gap-3 ${
            expanded ? "px-2" : "justify-center px-0"
          }`}
        >
          <LogoMark size={28} />
          {expanded && (
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-bold text-text-inverse tracking-tight">
                {tenantDisplay?.name ?? "MotoShop"}
              </p>
              <p className="text-[0.625rem] text-text-muted uppercase tracking-widest">
                {role === "vendedor" ? "Vendedor" : "Gerencia"}
              </p>
              {currentTenant && (
                <p className="mt-0.5 truncate text-[0.6rem] text-text-muted/60">
                  {tenantDisplay?.description ?? currentTenant}
                </p>
              )}
            </div>
          )}
        </div>

        {/* Separador */}
        <div className="h-px bg-gradient-to-r from-surface-dark-alt via-border-strong/30 to-surface-dark-alt" />

        {/* Navegación */}
        <nav className="flex flex-1 flex-col gap-1">
          {items.map((item) => {
            const active = isActive(item.href);
            return (
              <NavLink
                key={item.href}
                href={item.href}
                title={!expanded ? item.label : undefined}
                className={`group flex items-center gap-3 rounded-lg text-sm font-medium transition-all duration-200 ${
                  expanded ? "px-3 py-2.5" : "justify-center px-2 py-2.5"
                } ${
                  active
                    ? "bg-primary text-primary-fg shadow-sm"
                    : "text-text-muted hover:bg-surface-dark-alt hover:text-text-inverse"
                }`}
              >
                <span
                  className={`transition-transform duration-200 ${
                    active ? "" : "group-hover:translate-x-0.5"
                  }`}
                >
                  {item.icon}
                </span>

                {expanded && (
                  <>
                    <span className="flex-1">{item.label}</span>
                    {active && (
                      <span className="ml-auto h-1.5 w-1.5 rounded-full bg-white/60" />
                    )}
                  </>
                )}
              </NavLink>
            );
          })}
        </nav>

        {/* Footer — tenant switch + logout + toggle */}
        <div className="space-y-1">
          <div className="h-px bg-surface-dark-alt" />

          {currentTenant && availableTenants.length > 1 && (
            <button
              onClick={handleCambiarNegocio}
              title={!expanded ? "Cambiar negocio" : undefined}
              className={`flex w-full items-center gap-3 rounded-lg text-sm font-medium transition-colors ${
                expanded
                  ? "px-3 py-2.5"
                  : "justify-center px-2 py-2.5"
              } text-text-muted hover:bg-surface-dark-alt hover:text-text-inverse`}
            >
              {Icons.tenantSwitch}
              {expanded && <span>Cambiar negocio</span>}
            </button>
          )}

          {onLogout && (
            <button
              onClick={onLogout}
              title={!expanded ? "Salir" : undefined}
              className={`flex w-full items-center gap-3 rounded-lg text-sm font-medium transition-colors ${
                expanded
                  ? "px-3 py-2.5"
                  : "justify-center px-2 py-2.5"
              } text-text-muted hover:bg-error/10 hover:text-error`}
            >
              {Icons.logout}
              {expanded && <span>Salir</span>}
            </button>
          )}

          {/* Toggle colapsar/expandir — "pin" permanente */}
          <button
            onClick={onToggle}
            title={collapsed ? "Fijar menú abierto" : "Soltar menú"}
            className="flex w-full items-center justify-center rounded-lg py-2 text-text-muted transition-colors hover:bg-surface-dark-alt hover:text-text-inverse"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.8}
              className={`h-4 w-4 transition-transform duration-300 ${
                collapsed ? "" : "rotate-180"
              }`}
            >
              <path d="M15 19l-7-7 7-7" />
            </svg>
          </button>
        </div>
      </div>
    </aside>
  );
}

// ─── Bottom Nav Mobile (< lg) ───────────────────────────────────

function BottomNav({
  items,
  isActive,
  onLogout,
}: {
  items: NavItem[];
  isActive: (_href: string) => boolean;
  onLogout?: () => void;
}): JSX.Element {
  const router = useRouter();
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const availableTenants = useAuthStore((s) => s.availableTenants);
  const clearTenant = useAuthStore((s) => s.clearTenant);
  const tenantDisplay = currentTenant ? getTenantDisplay(currentTenant) : null;

  const { ofrecer, instalar } = useInstalacion();
  const [open, setOpen] = useState(false);
  const primaryItems = items.slice(0, 4);
  const menuItems = items.slice(4);
  const hasMenuItems = menuItems.length > 0;
  const menuActive = menuItems.some((item) => isActive(item.href));
  const canSwitchTenant = currentTenant && availableTenants.length > 1;
  const showMasButton = hasMenuItems || canSwitchTenant || !!onLogout;

  function handleCambiarNegocio(): void {
    setOpen(false);
    clearTenant();
    router.push("/select-tenant");
  }

  function handleLogout(): void {
    setOpen(false);
    onLogout?.();
  }

  return (
    <>
      {open && showMasButton && (
        <div className="fixed inset-0 z-50 flex items-end bg-black/45 lg:hidden" onClick={() => setOpen(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="menu-secciones-titulo"
            className="app-sheet flex max-h-[85dvh] w-full flex-col rounded-t-3xl bg-surface text-text-primary shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex shrink-0 items-center justify-between gap-3 px-5 pb-3 pt-5">
              <h2 id="menu-secciones-titulo" className="text-lg font-black">
                {hasMenuItems ? "Todas las secciones" : "Tu negocio"}
              </h2>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="h-9 rounded-full bg-surface-alt px-4 text-sm font-semibold text-text-secondary active:bg-border"
              >
                Cerrar
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                {menuItems.map((item) => {
                  const active = isActive(item.href);
                  return (
                    <NavLink
                      key={item.href}
                      href={item.href}
                      onClick={() => {
                        setOpen(false);
                      }}
                      className={`flex min-h-[5rem] flex-col items-center justify-center gap-1.5 rounded-2xl px-1.5 py-2.5 text-center transition-colors ${
                        active
                          ? "bg-primary/10 text-primary"
                          : "bg-surface-alt text-text-secondary active:bg-border"
                      }`}
                    >
                      <span className={active ? "" : "text-primary"}>{item.icon}</span>
                      <span className="text-xs font-semibold leading-tight">{item.label}</span>
                    </NavLink>
                  );
                })}
              </div>

              {/* En móvil no hay barra lateral: el negocio activo, cambiarlo y
                  salir viven aquí. El botón "Más" aparece aunque el usuario no
                  tenga más secciones (ver showMasButton). */}
              <div className="mt-4 border-t border-border pt-3">
                {currentTenant && (
                  <div className="flex items-center gap-3 px-1 py-2">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={iconoApp(currentTenant)} alt="" className="h-10 w-10 shrink-0 rounded-xl border border-border" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-bold">{tenantDisplay?.name ?? currentTenant}</p>
                      <p className="truncate text-xs text-text-muted">
                        {tenantDisplay?.description ?? "Negocio activo"}
                      </p>
                    </div>
                  </div>
                )}
                {ofrecer && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      void instalar();
                    }}
                    className="flex min-h-12 w-full items-center gap-3 rounded-xl px-2 text-sm font-medium text-text-secondary active:bg-surface-alt"
                  >
                    {Icons.instalar}
                    <span>Instalar app</span>
                  </button>
                )}
                {canSwitchTenant && (
                  <button
                    type="button"
                    onClick={handleCambiarNegocio}
                    className="flex min-h-12 w-full items-center gap-3 rounded-xl px-2 text-sm font-medium text-text-secondary active:bg-surface-alt"
                  >
                    {Icons.tenantSwitch}
                    <span>Cambiar negocio</span>
                  </button>
                )}
                {onLogout && (
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="flex min-h-12 w-full items-center gap-3 rounded-xl px-2 text-sm font-medium text-error active:bg-error/10"
                  >
                    {Icons.logout}
                    <span>Salir</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Clara y opaca: en iPhone, Safari pinta su barra con el color de ésta. */}
      <nav
        aria-label="Secciones principales"
        className="fixed inset-x-0 bottom-0 z-40 select-none border-t border-border bg-surface pb-[var(--safe-bottom)] lg:hidden"
      >
        <div className="mx-auto flex h-[var(--app-tabbar-h)] max-w-xl items-stretch px-1">
          {primaryItems.map((item) => {
            const active = isActive(item.href);
            return (
              <NavLink key={item.href} href={item.href} ariaLabel={item.label} className={claseTab(active)}>
                {item.icon}
                <span className="app-tab-label max-w-full truncate text-[0.6875rem] font-semibold leading-tight">
                  {item.shortLabel ?? item.label}
                </span>
              </NavLink>
            );
          })}
          {showMasButton && (
            <button
              type="button"
              onClick={() => setOpen((value) => !value)}
              className={claseTab(open || menuActive)}
              aria-expanded={open}
              aria-label={hasMenuItems ? "Abrir menú de secciones" : "Abrir opciones de cuenta"}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-5 w-5">
                <path d="M4 7h16M4 12h16M4 17h16" />
              </svg>
              <span className="app-tab-label max-w-full truncate text-[0.6875rem] font-semibold leading-tight">Más</span>
            </button>
          )}
        </div>
      </nav>
    </>
  );
}

function claseTab(activa: boolean): string {
  return `flex min-w-0 flex-1 flex-col items-center justify-center gap-1 px-0.5 transition-colors active:opacity-60 ${
    activa ? "text-primary" : "text-text-muted"
  }`;
}

// ─── Navigation ─────────────────────────────────────────────────

/**
 * Navigation — sistema de navegación adaptable MotoShop.
 *
 * Mobile (< lg): bottom nav con 4 accesos rápidos + menú "Más" con todas las secciones.
 * Desktop (≥ lg): sidebar fijo izquierdo con items completos + logo + logout.
 *
 * Escritorio: fondo surface-dark #171717 y activo en el color del negocio.
 * Móvil: barra clara, para que el color del negocio (verde o vino oscuros) se lea.
 */
export function Navigation({
  items,
  role = "gerente",
  onLogout,
  className = "",
  hideBottomNav = false,
}: NavigationProps): JSX.Element {
  const pathname = usePathname();
  const sidebarCollapsed = useUIStore((s) => s.sidebarCollapsed);
  const toggleSidebar = useUIStore((s) => s.toggleSidebar);

  // Gana la sección más específica: en /pos/caja se marca Caja, no además Punto de Venta.
  const activeHref = items
    .map((item) => item.href)
    .filter((href) => pathname === href || (href !== "/" && pathname.startsWith(`${href}/`)))
    .sort((a, b) => b.length - a.length)[0];
  const isActive = (href: string): boolean => href === activeHref;

  // Enriquecer items con iconos del mapa
  const enrichedItems: NavItem[] = items.map((item) => ({
    ...item,
    icon: item.icon ?? iconMap[item.href.replace(/^\/|\/$/g, "")] ?? Icons.home,
  }));

  return (
    <div className={className}>
      {/* Sidebar desktop — colapsable */}
      <Sidebar
        items={enrichedItems}
        role={role}
        onLogout={onLogout}
        isActive={isActive}
        collapsed={sidebarCollapsed}
        onToggle={toggleSidebar}
      />

      {/* Bottom nav mobile */}
      {!hideBottomNav && <BottomNav items={enrichedItems} isActive={isActive} onLogout={onLogout} />}
    </div>
  );
}

// ─── Helpers para construir items ────────────────────────────────

/**
 * Define qué feature habilita cada ruta del menú de gerencia.
 * Si feature es undefined, la ruta es siempre visible.
 */
export function gerenteNavItems(): NavItem[] {
  // V1.24: Forecast → Decisiones (absorbe Comprar/Optimizar de Inventario).
  // V1.23: Ventas+Compras → Movimientos (toggle interno).
  //        Productos+Inventario → Inventario.
  //        Las rutas viejas redirigen automáticamente.
  return [
    { label: "Inicio", href: "/", icon: Icons.home },
    { label: "Punto de Venta", shortLabel: "Vender", href: "/pos", icon: Icons.pos },
    { label: "Caja", href: "/pos/caja", icon: Icons.caja },
    { label: "Consola DIAN", shortLabel: "DIAN", href: "/dian/consola", icon: Icons.dian },
    { label: "Asistente IA", shortLabel: "Asistente", href: "/chat", icon: Icons.assistant, feature: "chat-ia" },
    { label: "Catálogo", href: "/catalogo", icon: Icons.catalogo },
    { label: "Maestros · Terceros", href: "/maestros/terceros", icon: Icons.maestros },
    { label: "Maestros · Productos", href: "/maestros/productos", icon: Icons.maestros },
    { label: "Movimientos", href: "/dashboards/movimientos", icon: Icons.ventas, feature: "ventas-summary" },
    { label: "Proveedores", href: "/dashboards/proveedores", icon: Icons.proveedores, feature: "ventas-summary" },
    { label: "Clientes", href: "/dashboards/clientes", icon: Icons.clientes, feature: "ventas-summary" },
    { label: "Inventario", href: "/dashboards/inventario", icon: Icons.inventario, feature: "inventario" },
    { label: "Decisiones", href: "/dashboards/decisiones", icon: Icons.acciones, feature: "decisiones" },
    { label: "Análisis", href: "/dashboards/analisis", icon: Icons.forecast, feature: "analisis" },
    { label: "Alertas", href: "/alerts", icon: Icons.alerts, feature: "alerts" },
    { label: "Cohortes", href: "/cohortes", icon: Icons.home, feature: "cohortes" },
    { label: "Vendedores", href: "/vendedores", icon: Icons.home, feature: "vendedores" },
    { label: "Drift", href: "/drift", icon: Icons.alerts, feature: "drift" },
    { label: "Pipeline", href: "/admin/pipeline", icon: Icons.home, feature: "pipeline-observability" },
    { label: "Catálogo de datos", href: "/admin/data-catalog", icon: Icons.home, feature: "data-catalog" },
    { label: "Usuarios", href: "/admin/usuarios", icon: Icons.home, adminOnly: true },
  ];
}

export function vendedorNavItems(): NavItem[] {
  return [
    { label: "Inicio", href: "/", icon: Icons.home },
    { label: "Punto de Venta", shortLabel: "Vender", href: "/pos", icon: Icons.pos },
    { label: "Caja", href: "/pos/caja", icon: Icons.caja },
    { label: "Asistente IA", shortLabel: "Asistente", href: "/chat", icon: Icons.assistant, feature: "chat-ia" },
    { label: "Alertas", href: "/alerts", icon: Icons.alerts, feature: "alerts" },
    { label: "Acciones", href: "/acciones", icon: Icons.acciones, feature: "acciones" },
  ];
}
