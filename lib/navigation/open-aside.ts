/**
 * La app instalada en el iPhone no tiene botón «atrás»: un archivo abierto en la misma ventana deja sin salida.
 * Los archivos propios se abren aparte, en una ventana que se cierra. Conectar Drive sigue en la misma: vuelve sola.
 */
export function opensAside(address: string | null, target: string | null): boolean {
    return !target && address !== null && address.startsWith("/api/") && !address.startsWith("/api/drive/");
}
