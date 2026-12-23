import type { MetadataRoute } from "next";

/** Instalación en el teléfono (Android: «Instalar app»; iPhone: «Agregar a inicio»). Sin uso sin conexión: no se guardan datos fiscales en el equipo. */
export default function manifest(): MetadataRoute.Manifest {
    return {
        id: "/",
        name: "Dero Company Gestión",
        short_name: "Dero Company",
        description: "Impuestos, contabilidad y sueldos de los clientes del estudio.",
        lang: "es-AR",
        start_url: "/",
        scope: "/",
        display: "standalone",
        background_color: "#0b1220",
        theme_color: "#0b1220",
        icons: [
            { src: "/branding/app-192.png", sizes: "192x192", type: "image/png" },
            { src: "/branding/app-512.png", sizes: "512x512", type: "image/png" },
            { src: "/branding/app-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
    };
}
