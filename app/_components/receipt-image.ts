/** Las fotos del teléfono pesan más que el tope: se achican acá y salen como JPG. */
export async function shrink(file: Blob, max = 2000): Promise<Blob> {
    if (file.type === "application/pdf") return file;
    const image = await createImageBitmap(file, { imageOrientation: "from-image" });
    return toCanvas(image, Math.min(1, max / Math.max(image.width, image.height)));
}

function toCanvas(image: ImageBitmap, scale: number): Promise<Blob> {
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error()), "image/jpeg", 0.85));
}

/** La primera foto JPG dentro de un PDF escaneado, o null. */
export function jpegInPdf(bytes: Uint8Array): Uint8Array<ArrayBuffer> | null {
    const start = bytes.findIndex((b, i) => b === 0xff && bytes[i + 1] === 0xd8 && bytes[i + 2] === 0xff);
    if (start < 0) return null;
    const end = new TextDecoder("latin1").decode(bytes.subarray(start)).indexOf("endstream");
    return end < 0 ? null : new Uint8Array(bytes.subarray(start, start + end));
}

/** Lee el texto de una foto en el propio navegador: la imagen no sale a ningún servicio externo. */
export async function readImageText(blob: Blob): Promise<string> {
    const image = await createImageBitmap(blob, { imageOrientation: "from-image" });
    // El lector necesita letras de unos 30 píxeles: las capturas chicas se agrandan.
    const input = await toCanvas(image, Math.min(3, Math.max(1, 1600 / image.width)));
    const { createWorker } = await import("tesseract.js");
    const worker = await createWorker("spa", 1, { workerPath: "/ocr/worker.min.js", corePath: "/ocr", langPath: "/ocr", workerBlobURL: false });
    try {
        return (await worker.recognize(input)).data.text;
    } finally {
        await worker.terminate();
    }
}
