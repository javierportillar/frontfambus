"use client";

import { usePathname } from "next/navigation";
import { useAuthStore } from "@/lib/auth/store";
import { canAccessFeature } from "@/lib/auth/access";

export function AssistantLauncher({ onOpen }: { onOpen: () => void }): JSX.Element | null {
  const pathname = usePathname();
  const tenant = useAuthStore((state) => state.currentTenant);
  const enabledFeatures = useAuthStore((state) => state.enabledFeatures);
  const role = useAuthStore((state) => state.role);
  const allowedModules = useAuthStore((state) => state.allowedModules);
  const allowed = canAccessFeature("chat-ia", { role, enabledFeatures, allowedModules, currentTenant: tenant });
  if (!tenant || !allowed || pathname === "/chat") return null;
  // En el celular la caja usa ese espacio para el total y el botón de cobrar;
  // ahí el asistente se abre desde el menú.
  const visible = pathname === "/pos" ? "hidden lg:flex" : "flex";
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-haspopup="dialog"
      className={`fixed bottom-[calc(var(--app-bottom)+1rem)] right-4 z-40 ${visible} h-14 items-center gap-2 rounded-full border border-primary/30 bg-primary px-5 text-sm font-semibold text-primary-fg shadow-lg transition-all duration-200 hover:-translate-y-0.5 hover:bg-primary-light hover:shadow-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 active:scale-95 lg:bottom-5 lg:right-5`}
      aria-label="Abrir asistente flotante"
    >
      <span aria-hidden="true" className="text-base">✦</span>
      <span className="hidden sm:inline">Asistente</span>
    </button>
  );
}
