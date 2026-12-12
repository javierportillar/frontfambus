"use client";

import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useSWRConfig } from "swr";
import {
  type AdminUser,
  type UserRole,
  createUser,
  deactivateUser,
  updateUser,
  useAdminUsers,
  useAssignableModules,
} from "@/lib/api/hooks";
import { useAuthStore } from "@/lib/auth/store";
import { getAllTenantDisplays, getTenantDisplay } from "@/lib/tenant/config";
import {
  adminUsersErrorMessage,
  canManageAdminUser,
  hermesNitError,
  hermesNitsPayload,
  managedUserTenantError,
} from "@/lib/admin/users";
import { Card } from "@/components/ui/Card";
import { Skeleton } from "@/components/ui/Skeleton";

const ROLE_LABELS: Record<UserRole, string> = {
  admin: "Admin",
  gerente: "Gerencia",
  vendedor: "Vendedor",
};

type FormState = {
  username: string;
  display_name: string;
  password: string;
  email: string;
  role: UserRole;
  tenants_allowed: string[];
  allowed_modules: string[];
  active: boolean;
  hermes_nits: Record<string, string>;
};

const EMPTY_FORM: FormState = {
  username: "",
  display_name: "",
  password: "",
  email: "",
  role: "vendedor",
  tenants_allowed: [],
  allowed_modules: [],
  active: true,
  hermes_nits: {},
};

type PermissionModule = { key: string; label: string };
type PermissionGroupDefinition = {
  key: string;
  label: string;
  description: string;
  moduleKeys: readonly string[];
};

const PERMISSION_GROUPS: PermissionGroupDefinition[] = [
  {
    key: "pos",
    label: "Punto de venta",
    description: "Facturar ventas, consultar el historial y reimprimir comprobantes.",
    moduleKeys: ["erp-invoicing", "pos"],
  },
  {
    key: "cash",
    label: "Caja y bancos",
    description: "Movimientos de caja, arqueos y verificación de pagos.",
    moduleKeys: ["erp-cash"],
  },
  {
    key: "masters",
    label: "Productos y terceros",
    description: "Consulta y edición del maestro de productos y terceros.",
    moduleKeys: ["erp-masters", "erp-masters-write"],
  },
  {
    key: "sales",
    label: "Ventas, compras y clientes",
    description: "Movimientos, facturas, compras, proveedores, clientes y vendedores.",
    moduleKeys: ["ventas-summary", "vendedores"],
  },
  {
    key: "inventory",
    label: "Inventario",
    description: "Existencias, vencimientos, análisis ABC y productos sin movimiento.",
    moduleKeys: ["inventario", "expiry-lots", "abc", "dormidos"],
  },
  {
    key: "analysis",
    label: "Análisis y planificación",
    description: "Pronósticos, decisiones, acciones y cohortes.",
    moduleKeys: ["decisiones", "analisis", "forecast", "acciones", "cohortes"],
  },
  {
    key: "tools",
    label: "Herramientas y seguimiento",
    description: "Asistente, alertas, monitoreo del sistema y catálogo de datos.",
    moduleKeys: ["alerts", "drift", "chat-ia", "pipeline-observability", "data-catalog"],
  },
  {
    key: "documents",
    label: "Documentos especiales",
    description: "Anulación de documentos, disponible solo para Gerencia o Admin.",
    moduleKeys: ["erp-anulaciones"],
  },
];

const MODULE_HELP: Record<string, string> = {
  "erp-invoicing": "Facturar ventas desde el POS.",
  pos: "Da acceso al historial. La vista de facturas y la reimpresión requieren también Facturar ventas.",
  "erp-cash": "Incluye verificación de pagos desde el POS.",
  "erp-masters": "Permite consultar productos y terceros.",
  "erp-masters-write": "Incluye consulta; requiere rol Gerencia o Admin.",
  "erp-anulaciones": "Requiere rol Gerencia o Admin.",
};

const GROUPED_MODULE_KEYS = new Set(PERMISSION_GROUPS.flatMap((group) => group.moduleKeys));

function permissionGroupLabels(moduleKeys: readonly string[]): string[] {
  const selected = new Set(moduleKeys);
  const labels = PERMISSION_GROUPS
    .filter((group) => group.moduleKeys.some((key) => selected.has(key)))
    .map((group) => group.label);
  if (moduleKeys.some((key) => !GROUPED_MODULE_KEYS.has(key))) labels.push("Otros módulos");
  return labels;
}

export default function UsuariosAdminPage(): JSX.Element {
  const router = useRouter();
  const role = useAuthStore((s) => s.role);
  const currentUser = useAuthStore((s) => s.user);
  const setDisplayName = useAuthStore((s) => s.setDisplayName);
  const hasHydrated = useAuthStore((s) => s.hasHydrated);
  const availableTenants = useAuthStore((s) => s.availableTenants);
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const { mutate } = useSWRConfig();

  const usersReq = useAdminUsers();
  const { data, isLoading, error } = usersReq;
  const modulesReq = useAssignableModules();
  const modules = useMemo(() => modulesReq.data?.modules ?? [], [modulesReq.data]);
  const permissionGroups = useMemo(() => {
    const groups = PERMISSION_GROUPS.map((group) => ({
      ...group,
      modules: modules.filter((module) => group.moduleKeys.includes(module.key)),
    })).filter((group) => group.modules.length > 0);
    const otherModules = modules.filter((module) => !GROUPED_MODULE_KEYS.has(module.key));
    if (otherModules.length > 0) {
      groups.push({
        key: "other",
        label: "Otros módulos",
        description: "Permisos adicionales disponibles en el catálogo.",
        moduleKeys: otherModules.map((module) => module.key),
        modules: otherModules,
      });
    }
    return groups;
  }, [modules]);

  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [expandedPermissionGroups, setExpandedPermissionGroups] = useState<Record<string, boolean>>({
    pos: true,
    cash: true,
    masters: true,
  });
  const [editing, setEditing] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [tenantError, setTenantError] = useState<string | null>(null);
  const tenantGroupRef = useRef<HTMLFieldSetElement>(null);

  const tenantOptions = useMemo(() => {
    const knownSlugs = new Set([
      ...availableTenants,
      ...(currentTenant ? [currentTenant] : []),
      ...form.tenants_allowed,
    ]);
    // Dependency boundary: until the API exposes a tenant catalog, use the
    // authenticated tenant list; local display metadata is only a last resort.
    if (knownSlugs.size === 0) {
      getAllTenantDisplays().forEach((tenant) => knownSlugs.add(tenant.slug));
    }
    return Array.from(knownSlugs).map((slug) => ({
      id: slug,
      label: getTenantDisplay(slug)?.name ?? slug,
    }));
  }, [availableTenants, currentTenant, form.tenants_allowed]);

  // Guard: sólo admin. Si no lo es (y ya hidrató), fuera.
  useEffect(() => {
    if (hasHydrated && role !== "admin") router.replace("/");
  }, [hasHydrated, role, router]);

  const refresh = () =>
    mutate(
      (key) => Array.isArray(key) && typeof key[1] === "string" && key[1].startsWith("/api/admin/users"),
      undefined,
      { revalidate: true },
    );

  function startCreate(): void {
    setEditing(null);
    setForm(EMPTY_FORM);
    setMsg(null);
    setTenantError(null);
    setOpen(true);
  }

  function startEdit(u: AdminUser): void {
    if (!canManageAdminUser(u)) {
      setMsg({ type: "err", text: "Esta cuenta heredada es de solo lectura y no se puede editar desde acá." });
      return;
    }
    setEditing(u.username);
    setForm({
      username: u.username,
      display_name: u.display_name ?? "",
      password: "",
      email: u.email,
      role: u.role,
      tenants_allowed: [...u.tenants_allowed],
      allowed_modules: [...u.allowed_modules],
      active: u.active,
      hermes_nits: { ...(u.hermes_nits ?? {}) },
    });
    setMsg(null);
    setTenantError(null);
    setOpen(true);
  }

  function closeForm(): void {
    setOpen(false);
    setEditing(null);
    setForm(EMPTY_FORM);
    setTenantError(null);
  }

  function toggle(list: string[], value: string): string[] {
    return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setMsg(null);
    const nextTenantError = managedUserTenantError(form.tenants_allowed);
    setTenantError(nextTenantError);
    if (nextTenantError) {
      tenantGroupRef.current?.focus();
      return;
    }
    const nitError = form.tenants_allowed
      .map((tenant) => hermesNitError(form.hermes_nits[tenant] ?? ""))
      .find((error) => error !== null);
    if (nitError) {
      setMsg({ type: "err", text: nitError });
      return;
    }
    const hermesNits = hermesNitsPayload(form.hermes_nits, form.tenants_allowed);

    setSubmitting(true);
    try {
      if (editing) {
        const updated = await updateUser(editing, {
          display_name: form.display_name.trim(),
          email: form.email,
          role: form.role,
          tenants_allowed: form.tenants_allowed,
          allowed_modules: form.allowed_modules,
          active: form.active,
          hermes_nits: hermesNits,
          ...(form.password.trim() ? { password: form.password.trim() } : {}),
        });
        if (updated.username === currentUser) {
          setDisplayName(updated.display_name || updated.username);
        }
      } else {
        await createUser({
          username: form.username.trim(),
          display_name: form.display_name.trim(),
          password: form.password,
          email: form.email,
          role: form.role,
          tenants_allowed: form.tenants_allowed,
          allowed_modules: form.allowed_modules,
          ...(Object.keys(hermesNits).length ? { hermes_nits: hermesNits } : {}),
        });
      }
      await refresh();
      closeForm();
      setMsg({ type: "ok", text: editing ? "Usuario actualizado." : "Usuario creado." });
    } catch (e) {
      setMsg({ type: "err", text: adminUsersErrorMessage(e, "save") });
    } finally {
      setSubmitting(false);
    }
  }

  async function toggleActive(u: AdminUser): Promise<void> {
    if (!canManageAdminUser(u)) {
      setMsg({ type: "err", text: "Esta cuenta heredada es de solo lectura y no se puede desactivar desde acá." });
      return;
    }
    try {
      if (u.active) {
        if (!confirm(`¿Desactivar a ${u.username}? No podrá iniciar sesión.`)) return;
        await deactivateUser(u.username);
      } else {
        await updateUser(u.username, { active: true });
      }
      await refresh();
      setMsg({ type: "ok", text: `Usuario ${u.active ? "desactivado" : "reactivado"}.` });
    } catch (e) {
      setMsg({ type: "err", text: adminUsersErrorMessage(e, "status") });
    }
  }

  if (hasHydrated && role !== "admin") return <></>;

  const users = data?.items ?? [];

  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h1 className="text-base font-semibold text-text-primary">Usuarios y permisos</h1>
            <p className="mt-1 text-sm text-text-muted">
              Creá usuarios, asigná su tipo (Admin, Gerencia, Empleado) y a qué módulos entran.
              Los módulos definen lo que <strong>ve</strong> cada usuario; el tipo define lo que
              puede <strong>editar</strong> (Empleado es sólo lectura).
              Las cuentas heredadas se muestran identificadas y son de solo lectura.
            </p>
          </div>
          <button
            type="button"
            onClick={() => (open ? closeForm() : startCreate())}
            className="shrink-0 rounded-lg bg-primary px-3 py-2 text-sm font-semibold text-primary-fg hover:bg-primary/90"
          >
            {open ? "Cerrar" : "Nuevo usuario"}
          </button>
        </div>
      </Card>

      {msg && (
        <p
          role="status"
          className={`rounded-lg border px-3 py-2 text-sm ${
            msg.type === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-red-200 bg-red-50 text-red-800"
          }`}
        >
          {msg.text}
        </p>
      )}

      {open && (
        <Card header={<h2 className="text-sm font-semibold text-text-primary">{editing ? `Editar ${editing}` : "Nuevo usuario"}</h2>}>
          <form onSubmit={submit} className="grid gap-4">
            <div className="grid gap-3 md:grid-cols-2">
              <Field label="Usuario" required>
                <input
                  required
                  disabled={!!editing}
                  value={form.username}
                  onChange={(e) => setForm({ ...form, username: e.target.value })}
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text-primary outline-none focus:border-primary disabled:opacity-60"
                  placeholder="ej. gerencia1"
                  maxLength={64}
                />
              </Field>
              <Field label="Nombre que aparece como cajero">
                <input
                  value={form.display_name}
                  onChange={(e) => setForm({ ...form, display_name: e.target.value })}
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text-primary outline-none focus:border-primary"
                  placeholder="ej. Javier Andrés Portilla"
                  maxLength={160}
                />
                <p className="mt-1 text-xs font-normal text-text-muted">
                  Se usa en la tirilla y no cambia el usuario de inicio de sesión.
                </p>
              </Field>
              <Field label={editing ? "Nueva contraseña (opcional)" : "Contraseña"} required={!editing}>
                <input
                  required={!editing}
                  type="password"
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text-primary outline-none focus:border-primary"
                  placeholder={editing ? "dejar vacío para no cambiar" : "mínimo 4 caracteres"}
                  maxLength={128}
                />
              </Field>
              <Field label="Email">
                <input
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text-primary outline-none focus:border-primary"
                  maxLength={255}
                />
              </Field>
              <Field label="Tipo de usuario" required>
                <select
                  value={form.role}
                  onChange={(e) => setForm({ ...form, role: e.target.value as UserRole })}
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text-primary outline-none focus:border-primary"
                >
                  <option value="vendedor">Vendedor (empleado)</option>
                  <option value="gerente">Gerencia (puede editar)</option>
                  <option value="admin">Admin (todo + usuarios)</option>
                </select>
                <p className="mt-1 text-xs text-text-muted">
                  Vendedor puede facturar en el POS cuando tiene activo ese permiso; los demás accesos dependen de los módulos seleccionados.
                </p>
              </Field>
            </div>

            <fieldset
              ref={tenantGroupRef}
              tabIndex={-1}
              aria-invalid={tenantError ? true : undefined}
              aria-describedby={tenantError ? "managed-user-tenants-error" : "managed-user-tenants-help"}
              className={`rounded-xl border p-3 outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                tenantError ? "border-red-500 bg-red-50/30" : "border-transparent"
              }`}
            >
              <legend className="px-1 text-sm font-medium text-text-secondary">
                Empresas a las que accede <span className="text-red-700">*</span>
              </legend>
              <div className="flex flex-wrap gap-3">
                {tenantOptions.map((t) => (
                  <label key={t.id} className="flex items-center gap-2 text-sm text-text-secondary">
                    <input
                      type="checkbox"
                      checked={form.tenants_allowed.includes(t.id)}
                      onChange={() => {
                        const tenants = toggle(form.tenants_allowed, t.id);
                        setForm({ ...form, tenants_allowed: tenants });
                        setTenantError(managedUserTenantError(tenants));
                      }}
                    />
                    {t.label}
                  </label>
                ))}
              </div>
              {tenantError && (
                <p id="managed-user-tenants-error" role="alert" className="mt-2 text-xs font-semibold text-red-700">
                  {tenantError}
                </p>
              )}
              <p id="managed-user-tenants-help" className="mt-2 text-xs text-text-muted">
                Las empresas disponibles vienen de tu sesión. Falta que la API publique un catálogo administrable completo.
              </p>
            </fieldset>

            {form.tenants_allowed.length > 0 && (
              <fieldset className="rounded-xl border border-border p-3">
                <legend className="px-1 text-sm font-medium text-text-secondary">Vendedor en SgHermes</legend>
                <p className="mb-3 text-xs text-text-muted">
                  NIT del tercero de SgHermes con el que factura este usuario, sin dígito de verificación. Las ventas del
                  POS quedan a su nombre en SgHermes y en Movimientos. En MotoShop es obligatorio para poder facturar; sin
                  él, MasVital factura a nombre de la empresa.
                </p>
                <div className="grid gap-3 md:grid-cols-2">
                  {tenantOptions
                    .filter((t) => form.tenants_allowed.includes(t.id))
                    .map((t) => {
                      const value = form.hermes_nits[t.id] ?? "";
                      const error = hermesNitError(value);
                      return (
                        <Field key={t.id} label={`NIT en ${t.label}`}>
                          <input
                            value={value}
                            inputMode="numeric"
                            onChange={(e) =>
                              setForm({ ...form, hermes_nits: { ...form.hermes_nits, [t.id]: e.target.value } })
                            }
                            aria-invalid={error ? true : undefined}
                            className={`w-full rounded-lg border bg-surface px-3 py-2 text-sm text-text-primary outline-none focus:border-primary ${
                              error ? "border-red-500" : "border-border"
                            }`}
                            placeholder="ej. 1116274616"
                            maxLength={15}
                          />
                          {error && <p className="mt-1 text-xs font-semibold text-red-700">{error}</p>}
                        </Field>
                      );
                    })}
                </div>
              </fieldset>
            )}

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-text-secondary">Módulos y operaciones permitidas</legend>
              {form.role === "admin" ? (
                <div className="rounded-xl border border-primary/20 bg-primary/5 p-3">
                  <p className="text-sm font-semibold text-text-primary">Acceso total</p>
                  <p className="mt-1 text-xs text-text-muted">
                    Admin tiene acceso a todos los módulos de las empresas asignadas. No necesita seleccionar permisos por separado.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="rounded-xl border border-border bg-surface-alt p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold text-text-primary">Permisos por área</p>
                        <p className="mt-0.5 text-xs text-text-muted">
                          Activa solo las áreas que necesita este usuario. El tipo de usuario sigue limitando algunas operaciones.
                        </p>
                      </div>
                      <span className="rounded-full bg-surface px-2.5 py-1 text-xs font-semibold text-text-secondary">
                        {form.allowed_modules.length} permisos · {permissionGroups.filter((group) => group.modules.some((module) => form.allowed_modules.includes(module.key))).length} áreas
                      </span>
                    </div>
                    {form.allowed_modules.length > 0 ? (
                      <div className="mt-2 flex flex-wrap gap-1.5" aria-label="Áreas con permisos activos">
                        {permissionGroupLabels(form.allowed_modules).map((label) => (
                          <span key={label} className="rounded-full border border-border bg-surface px-2 py-0.5 text-[11px] text-text-secondary">
                            {label}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <p className="mt-2 text-xs font-medium text-amber-800">
                        Sin módulos seleccionados: el usuario no tendrá acceso a las áreas protegidas por permisos.
                      </p>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-2 xl:grid-cols-2">
                    {permissionGroups.map((group) => {
                      const expanded = expandedPermissionGroups[group.key] ?? false;
                      const selectedCount = group.modules.filter((module) => form.allowed_modules.includes(module.key)).length;
                      const regionId = `permission-group-${group.key}`;
                      return (
                        <section key={group.key} className="overflow-hidden rounded-xl border border-border bg-surface">
                          <button
                            type="button"
                            aria-expanded={expanded}
                            aria-controls={regionId}
                            onClick={() => setExpandedPermissionGroups((current) => ({ ...current, [group.key]: !expanded }))}
                            className="flex w-full items-center justify-between gap-3 px-3 py-3 text-left hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
                          >
                            <span className="min-w-0">
                              <span className="block text-sm font-semibold text-text-primary">{group.label}</span>
                              <span className="mt-0.5 block text-xs text-text-muted">{group.description}</span>
                            </span>
                            <span className="shrink-0 rounded-full bg-surface-alt px-2 py-1 text-[11px] font-semibold text-text-secondary">
                              {selectedCount}/{group.modules.length}
                            </span>
                          </button>
                          <div id={regionId} hidden={!expanded} className="space-y-2 border-t border-border p-3">
                            {group.modules.map((module: PermissionModule) => (
                              <label key={module.key} className="flex cursor-pointer items-start gap-2 rounded-lg border border-border/70 p-2.5 text-sm text-text-secondary hover:bg-surface-alt">
                                <input
                                  type="checkbox"
                                  checked={form.allowed_modules.includes(module.key)}
                                  onChange={() => setForm({ ...form, allowed_modules: toggle(form.allowed_modules, module.key) })}
                                  className="mt-0.5"
                                />
                                <span className="min-w-0">
                                  <span className="block font-medium text-text-primary">{module.label}</span>
                                  {MODULE_HELP[module.key] && (
                                    <span className="mt-0.5 block text-xs text-text-muted">{MODULE_HELP[module.key]}</span>
                                  )}
                                </span>
                              </label>
                            ))}
                          </div>
                        </section>
                      );
                    })}
                  </div>

                  {(form.role === "vendedor" && form.allowed_modules.some((key) => ["erp-masters-write", "erp-anulaciones"].includes(key))) && (
                    <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                      Los permisos de edición de maestros y anulación requieren además el rol Gerencia o Admin.
                    </p>
                  )}

                </div>
              )}
            </fieldset>

            {editing && (
              <Field label="Estado">
                <label className="flex items-center gap-2 text-sm text-text-secondary">
                  <input
                    type="checkbox"
                    checked={form.active}
                    onChange={(e) => setForm({ ...form, active: e.target.checked })}
                  />
                  Activo (puede iniciar sesión)
                </label>
              </Field>
            )}

            <div className="flex items-center gap-3">
              <button disabled={submitting} className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-fg disabled:opacity-60">
                {submitting ? "Guardando…" : editing ? "Guardar cambios" : "Crear usuario"}
              </button>
              <button type="button" onClick={closeForm} className="rounded-lg bg-surface-alt px-3 py-2 text-sm text-text-secondary">
                Cancelar
              </button>
            </div>
          </form>
        </Card>
      )}

      <Card header={<h2 className="text-sm font-semibold text-text-primary">Usuarios {data ? `(${data.total})` : ""}</h2>}>
        {isLoading && !data ? (
          <div className="space-y-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : error ? (
          <div role="alert" className="rounded-xl border border-warning/40 bg-warning/10 px-4 py-8 text-center">
            <p className="text-sm font-semibold text-text-primary">Usuarios no disponibles</p>
            <p className="mx-auto mt-1 max-w-md text-sm text-text-muted">
              {adminUsersErrorMessage(error, "load")}
            </p>
            <button
              type="button"
              onClick={() => {
                void usersReq.mutate();
                void modulesReq.mutate();
              }}
              className="mt-4 rounded-lg border border-border bg-surface px-3 py-2 text-sm font-semibold text-text-primary transition-colors hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              Reintentar
            </button>
          </div>
        ) : users.length === 0 ? (
          <p className="py-8 text-center text-sm text-text-muted">
            Todavía no hay usuarios gestionados. Creá el primero con “Nuevo usuario”.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-[760px] w-full text-left text-sm">
              <thead className="border-b border-border text-xs uppercase tracking-wide text-text-muted">
                <tr>
                  <th className="px-2 py-2 font-medium">Usuario</th>
                  <th className="px-2 py-2 font-medium">Tipo</th>
                  <th className="px-2 py-2 font-medium">Empresas</th>
                  <th className="px-2 py-2 font-medium">Módulos</th>
                  <th className="px-2 py-2 font-medium">Estado</th>
                  <th className="px-2 py-2 font-medium" aria-label="Acciones" />
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.username} className="border-b border-border/70 last:border-0">
                    <td className="px-2 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-text-primary">{u.username}</span>
                        {u.source === "legacy" && (
                          <span className="inline-flex rounded-full border border-border bg-surface-alt px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-text-muted">
                            Heredado · solo lectura
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-text-muted">
                        Cajero: {u.display_name || "usa el usuario de login"}
                      </div>
                      <div className="text-xs text-text-muted">
                        Vendedor SgHermes:{" "}
                        {Object.entries(u.hermes_nits ?? {})
                          .map(([tenant, nit]) => `${getTenantDisplay(tenant)?.name ?? tenant} ${nit}`)
                          .join(" · ") || "sin vincular"}
                      </div>
                      <div className="text-xs text-text-muted">{u.email || "sin email"}</div>
                    </td>
                    <td className="px-2 py-3 text-text-secondary">{ROLE_LABELS[u.role]}</td>
                    <td className="px-2 py-3 text-text-secondary">{u.tenants_allowed.join(", ") || "—"}</td>
                    <td className="px-2 py-3 text-xs text-text-muted">
                      {u.role === "admin" ? (
                        <span className="font-semibold text-text-secondary">Acceso total</span>
                      ) : u.allowed_modules.length ? (
                        <div className="space-y-1">
                          <span className="inline-flex rounded-full bg-surface-alt px-2 py-0.5 font-semibold text-text-secondary">
                            {u.allowed_modules.length} permisos
                          </span>
                          <div className="flex max-w-xs flex-wrap gap-1">
                            {permissionGroupLabels(u.allowed_modules).map((label) => (
                              <span key={label} className="rounded-full border border-border px-1.5 py-0.5 text-[10px]">
                                {label}
                              </span>
                            ))}
                          </div>
                        </div>
                      ) : "Sin permisos asignados"}
                    </td>
                    <td className="px-2 py-3">
                      <span
                        className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${
                          u.active ? "bg-emerald-100 text-emerald-800" : "bg-red-100 text-red-800"
                        }`}
                      >
                        {u.active ? "Activo" : "Inactivo"}
                      </span>
                    </td>
                    <td className="px-2 py-3 text-right">
                      {u.manageable ? (
                        <div className="flex justify-end gap-3">
                          <button type="button" onClick={() => startEdit(u)} className="text-xs font-semibold text-accent hover:underline">
                            Editar
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleActive(u)}
                            className="text-xs font-semibold text-text-secondary hover:underline"
                          >
                            {u.active ? "Desactivar" : "Reactivar"}
                          </button>
                        </div>
                      ) : (
                        <span className="text-xs text-text-muted">Sin acciones</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

function Field({ label, required = false, children }: { label: string; required?: boolean; children: React.ReactNode }): JSX.Element {
  return (
    <label className="block text-sm font-medium text-text-secondary">
      {label}
      {required ? <span className="text-red-700"> *</span> : null}
      <span className="mt-1 block">{children}</span>
    </label>
  );
}
