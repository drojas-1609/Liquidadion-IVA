import { describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";

vi.mock("@/app/login/actions", () => ({ loginAction: async () => ({ error: null }), startPasskeyLogin: vi.fn(), finishPasskeyLogin: vi.fn() }));
import LoginPage from "@/app/login/page";

describe("página de ingreso", () => {
  it("el HTML inicial trae los campos que buscan los gestores de claves, y conserva el destino", async () => {
    const html = renderToString(await LoginPage({ searchParams: Promise.resolve({ next: "/clients?a=1" }) }));
    const input = (name: string) => html.match(new RegExp(`<input[^>]*name="${name}"[^>]*>`))?.[0] ?? "";
    expect(input("email")).toMatch(/id="email".*autoComplete="username"/i);
    expect(input("password")).toMatch(/id="password".*autoComplete="current-password"/i);
    expect(input("next")).toContain('value="/clients?a=1"');
    expect(renderToString(await LoginPage({ searchParams: Promise.resolve({ next: ["/a", "/b"] }) }))).toContain('name="next" value="/"');
  });
});
