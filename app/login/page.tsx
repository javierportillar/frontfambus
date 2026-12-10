"use client";

import { useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { useAuthStore } from "@/lib/auth/store";
import { fetchMe } from "@/lib/api/hooks";
import { Button } from "@/lib/ui/Button";
import { Input } from "@/lib/ui/Input";
import { useToast } from "@/lib/ui/Toast";

/**
 * Devuelve la URL sólo si es una ruta interna segura. Bloquea open-redirect:
 * rechaza URLs absolutas (http://…) y protocol-relative (//host). En esos casos
 * cae a "/". Aceptamos únicamente rutas que empiezan con "/" y NO con "//".
 */
function safeInternalPath(url: string | null | undefined): string {
  if (!url) return "/";
  if (url.startsWith("/") && !url.startsWith("//")) return url;
  return "/";
}

function LoginForm(): JSX.Element {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<{ username?: string; password?: string }>({});
  const setUser = useAuthStore((s) => s.setUser);
  const setAvailableTenants = useAuthStore((s) => s.setAvailableTenants);
  const setTenant = useAuthStore((s) => s.setTenant);
  const setAllowedModules = useAuthStore((s) => s.setAllowedModules);
  const setReturnUrl = useAuthStore((s) => s.setReturnUrl);
  const returnUrl = useAuthStore((s) => s.returnUrl);
  const { addToast } = useToast();

  // FIX: leer ?from= del middleware para volver a la página original
  // Si ya hay un returnUrl en el store (ej. refresh fallido en medio de la sesión),
  // mantener ese. Si no, usar el searchParam.
  // SEGURIDAD: sanitizar contra open-redirect — solo rutas internas.
  const searchParams = useSearchParams();
  const fromParam = searchParams.get("from");
  const redirectTo = safeInternalPath(returnUrl || fromParam);

  // NOTA: NO hacer auto-redirect a "/" si isAuthenticated viene en true desde
  // localStorage. Cuando la cookie httponly expira pero el store sigue
  // persistido, el middleware rebota a /login y el useEffect dispararía un
  // loop de hard nav que evita siquiera tipear en el formulario. El redirect
  // post-login vive en handleSubmit, que es el único caso donde lo necesitamos.

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrors({});

    // Fallback de autofill (Face ID en iOS Safari rellena el DOM pero no
    // siempre dispara onChange en React). Leemos del FormData del form real.
    const formData = new FormData(e.currentTarget);
    const usernameVal = (String(formData.get("username") ?? "") || username).trim();
    const passwordVal = String(formData.get("password") ?? "") || password;

    const newErrors: typeof errors = {};
    if (!usernameVal) newErrors.username = "Requerido";
    if (!passwordVal) newErrors.password = "Requerida";
    if (Object.keys(newErrors).length) {
      setErrors(newErrors);
      return;
    }

    setLoading(true);
    try {
      const resp = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ username: usernameVal, password: passwordVal }),
      });

      const data = await resp.json();

      if (!resp.ok) {
        addToast(data.detail ?? "Credenciales inválidas", "error");
        return;
      }

      setUser(data.sub ?? usernameVal, data.role ?? "vendedor");

      // Multi-tenant (M2): obtener contexto completo con tenants y features
      const me = await fetchMe();
      setAvailableTenants(me.tenants_allowed);
      setAllowedModules(me.allowed_modules);
      useAuthStore.getState().setDisplayName(me.display_name || me.username);

      const [onlyTenant] = me.tenants_allowed;
      if (me.tenants_allowed.length === 1 && onlyTenant) {
        // Un solo tenant — setearlo directamente y redirigir a donde estaba
        setTenant(onlyTenant, me.enabled_features);
        setReturnUrl(null); // limpiar para próximos logins
        addToast("Bienvenido", "success");
        window.location.assign(redirectTo);
      } else {
        // Múltiples tenants — ir al picker, preservando la URL original
        setReturnUrl(redirectTo);
        addToast("Seleccioná un negocio", "success");
        window.location.assign("/select-tenant");
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Error de conexión";
      addToast(msg, "error");
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-sm">
        <div className="mb-8 text-center">
          <div
            className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-primary text-xl font-bold tracking-tight text-white shadow-lg"
            aria-label="MotoShop y MasVital"
          >
            M<span className="text-accent">+</span>
          </div>
          <h1 className="text-2xl font-bold text-secondary-dark">Portal empresarial</h1>
          <p className="mt-1 text-sm text-gray-500">
            MotoShop + MasVital · Tu acceso define qué empresa podés ver
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <Input
            label="Usuario"
            name="username"
            placeholder="Tu usuario"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            error={errors.username}
            autoComplete="username"
            autoFocus
            icon={
              <svg className="h-5 w-5" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2" />
                <circle cx="12" cy="12" r="4" />
              </svg>
            }
          />

          <Input
            label="Contraseña"
            name="password"
            type="password"
            placeholder="Tu contraseña"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={errors.password}
            autoComplete="current-password"
          />

          <Button
            type="submit"
            loading={loading}
            className="w-full"
            size="lg"
          >
            Iniciar sesión
          </Button>
        </form>
      </div>
    </main>
  );
}

// useSearchParams() requiere un límite de Suspense en rutas estáticas (Next 14.2),
// sino falla el build. Envolvemos el formulario.
export default function LoginPage(): JSX.Element {
  return (
    <Suspense fallback={<main className="flex min-h-screen items-center justify-center px-4" />}>
      <LoginForm />
    </Suspense>
  );
}
