import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { withApiAuthz } from "@/lib/auth/authz";
import { getTrustedOrigin } from "@/lib/auth/origin";
import { inviteInfo, startLink } from "@/lib/client-mail";

// Pública: el cliente llega con el enlace de un solo uso. La clave va en un encabezado para que no quede en las direcciones registradas.
const headers = { "Cache-Control": "no-store" };

export const GET = withApiAuthz(async (request: Request) => NextResponse.json(await inviteInfo(request.headers.get("x-vincular")), { headers }));

export const POST = withApiAuthz(async (request: Request) => {
    const token = request.headers.get("x-vincular"), state = randomBytes(24).toString("hex");
    const response = NextResponse.json({ url: await startLink(token, getTrustedOrigin(request), state) }, { headers });
    response.cookies.set("gmail_link", `${state}.${token}`, { httpOnly: true, secure: true, sameSite: "lax", path: "/api/vincular-gmail", maxAge: 600 });
    return response;
});
