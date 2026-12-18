// Sólo orienta la selección. El servidor valida contenido, mes y duplicados.
export function isIvaPerceptionsDownload(name: string) {
    return /^percepciones-impositivas-20\d{2}(0[1-9]|1[012])(?:\s*\(\d+\))?\.csv$/i.test(name);
}
