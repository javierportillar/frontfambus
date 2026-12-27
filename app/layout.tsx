import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { ToastProvider } from "@/lib/ui/Toast";
import { hrefManifest } from "@/lib/pwa/manifest";
import "./globals.css";

export const metadata: Metadata = {
  title: "MotoShop",
  description: "Consulta remota de catálogo, stock y ventas",
  icons: {
    // Sin `apple` fijo: en iPhone manda sobre los íconos del manifest y dejaría
    // el de MotoShop en MasVital. TenantTheme pone el del negocio activo.
    icon: "/tenants/motoshop/favicon.png",
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  // La página llega hasta los bordes; las barras respetan las zonas seguras
  // (muesca y línea de inicio del iPhone) con env(safe-area-inset-*).
  viewportFit: "cover",
  themeColor: "#F8F7F5",
};

export default function RootLayout({
  children,
}: {
  children: ReactNode;
}): JSX.Element {
  return (
    <html lang="es">
      <head>
        {/* use-credentials: el manifest sale con el negocio de la cookie. */}
        <link rel="manifest" href={hrefManifest(null)} crossOrigin="use-credentials" />
      </head>
      <body className="min-h-dvh bg-background text-text-primary antialiased">
        <ToastProvider>{children}</ToastProvider>
      </body>
    </html>
  );
}
