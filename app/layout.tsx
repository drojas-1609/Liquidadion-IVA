import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Dero Company Gestión",
  description: "Professional Tax Liquidation App",
  // Search Console: demuestra que la dirección es del titular. Es pública; sacarla anula la verificación de Google.
  verification: { google: "FAANvCrGtLNM8RLNIE2zICACKDFYYtoWGmKU_GVmtxU" },
  // iPhone: a pantalla completa desde el ícono de inicio.
  appleWebApp: { capable: true, title: "Dero Company", statusBarStyle: "black" },
};

export const viewport: Viewport = { themeColor: "#0b1220" };

/**
 * Layout raíz: solo el documento. NO incluye la barra lateral ni lee la
 * sesión; el shell autenticado vive en `app/(app)/layout.tsx`, así las
 * páginas públicas de auth nunca lo heredan (ni tras el logout).
 */
export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es">
      <body>{children}</body>
    </html>
  );
}
