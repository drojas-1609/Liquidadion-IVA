import { timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { withApiAuthz } from "@/lib/auth/authz";
import { getTrustedOrigin } from "@/lib/auth/origin";
import { finishLink, type LinkResult } from "@/lib/client-mail";

// Pública: vuelta de Google. Sólo vale en el navegador que abrió el enlace (cookie) y con su mismo estado.
export const GET = withApiAuthz(async (request: Request) => {
    const query = new URL(request.url).searchParams, origin = getTrustedOrigin(request), jar = await cookies();
    const [state = "", token = ""] = (jar.get("gmail_link")?.value ?? "").split("."), got = Buffer.from(query.get("state") ?? "");
    jar.delete({ name: "gmail_link", path: "/api/vincular-gmail" });
    const same = state !== "" && got.length === state.length && timingSafeEqual(got, Buffer.from(state)), code = query.get("code");
    const result: LinkResult | "cancelado" = !same ? "enlace" : !code ? "cancelado" : await finishLink(token, code, origin);
    return NextResponse.redirect(`${origin}/vincular-gmail?resultado=${result}`, { status: 302, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
});
