/** Ingreso de ARCA simulado para el pase del portal. El primer formulario es como el público; los demás, supuestos. */
export type LoginEnd = "pass" | "rejected" | "captcha" | "change" | "elsewhere" | "unknown";
export function fakeArcaLogin(cuit: string, password: string, end: () => LoginEnd) {
    const sent: Array<{ url: string; body: string; cookie: string }> = [];
    const html = (body: string, headers: Record<string, string> = {}) => new Response(`<html><body>${body}</body></html>`, { status: 200, headers });
    const handler = async (input: unknown, init: RequestInit = {}) => {
        const url = new URL(String(input)), body = String(init.body ?? ""), form = new URLSearchParams(body);
        sent.push({ url: url.href, body, cookie: (init.headers as Record<string, string>).Cookie });
        if (url.origin !== "https://auth.afip.gob.ar") throw new Error("fuera del ingreso de ARCA");
        if (init.method === "GET") return html(`<form id="F1" method="post" action="/contribuyente_/login.xhtml;jsessionid=abc" onkeypress="if (event.keyCode > 13) { x('a'); }"><input type="hidden" name="F1" value="F1" /><input name="F1:username" type="number" /><input type="submit" name="F1:btnSiguiente" value="Siguiente" /><input type="hidden" name="javax.faces.ViewState" value="uno&amp;dos" /></form>`, { "Set-Cookie": "JSESSIONID=s1; path=/contribuyente_" });
        if (!form.has("F1:password")) {
            if (form.get("F1:username") !== cuit || form.get("javax.faces.ViewState") !== "uno&dos") return html("Número de CUIL/CUIT incorrecto");
            return html(`<form method="post" action="/contribuyente_/loginClave.xhtml"><input type="hidden" name="F1" value="F1"><input name="F1:username" value="${cuit}" disabled="disabled">${end() === "captcha" ? '<input type="text" name="F1:captcha">' : ""}<input type="password" name="F1:password"><input type="submit" name="F1:btnVolver" value="Volver"><input type="submit" name="F1:btnIngresar" value="Ingresar"></form>`);
        }
        if (form.get("F1:password") !== password || form.has("F1:btnVolver") || !form.has("F1:btnIngresar") || end() === "rejected") return html("<span>Clave o usuario incorrecto</span>");
        if (end() === "change") return html("Debés cambiar tu clave para continuar");
        if (end() === "elsewhere") return html('<form method="post" action="https://portalcf.cloud.afip.gob.ar.example.invalid/portal/login"><input type="hidden" name="token" value="t"></form>');
        if (end() === "unknown") return new Response(null, { status: 302, headers: { Location: "https://otro.example.invalid/x?token=secreto" } });
        return html('<form action="https://portalcf.cloud.afip.gob.ar/portal/login" method="post"><input type="hidden" name="token" value="PASE&quot;1+/="/><input type="hidden" name="sign" value="FIRMA"/><input type="submit" value="Continuar"/></form>');
    };
    return { sent, handler };
}
