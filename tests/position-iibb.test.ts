import { createElement } from "react";
import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Position } from "@/app/(app)/client/[id]/period/[periodId]/position";

const local = { code: "920", payable: BigInt(123456), favor: BigInt(0) };
it("muestra el saldo local y distingue saldos pendientes de saldo cero", () => {
    const view = (cm: boolean, pending: boolean, row = local) =>
        renderToStaticMarkup(createElement(Position, {cm, pending, local:row, href:"/iibb-liquidation"}));
    expect(view(false,false)).toContain("1.234,56");
    expect(view(false,false,{...local,payable:BigInt(0),favor:BigInt(15)})).toContain("Saldo a favor");
    expect(view(false,true)).toContain("Pendiente de cálculo");
    expect(view(true,false)).not.toContain("1.234,56");
    expect(view(true,false)).toContain("Convenio Multilateral");
});
