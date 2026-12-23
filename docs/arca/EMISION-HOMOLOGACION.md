# Emisión de comprobantes: ensayo en homologación

Etapa 2 del plan de emisión. Todo corre en el ambiente de **prueba** de ARCA: la dirección es fija en `lib/arca-billing/emit.ts`, los comprobantes no tienen validez fiscal y cada PDF lo dice. No hay pantalla, no se guarda nada en las bases y la app publicada no usa este código.

## Qué cubre

- Facturas, notas de débito y de crédito A, B, C y E por **servicios**, en pesos, dólares y euros.
- PDF con CAE, código QR y leyendas.
- Cortes: primero se reserva el número y después se pide el CAE. Si la respuesta se pierde, se consulta ese número en ARCA. Si no se puede confirmar, el reintento usa la misma reserva: nunca un número nuevo.

## Autorizar los servicios (una vez)

En WSASS, «Crear Autorización a Servicio», con el alias del certificado de prueba y el CUIT propio, para dos servicios: `wsfe` y `wsfex`.

## Correr el ensayo

```sh
npx vite-node --config vitest.config.ts scripts/arca/emission-runner.ts /ruta/a/la/carpeta-del-certificado
```

Pide la contraseña local de la clave (no se muestra), la condición del emisor, el punto de venta y el CUIT de un cliente de prueba. Muestra una tabla sin CUIT, que se puede compartir, y deja los PDF en la misma carpeta privada. Los permisos de ARCA (12 horas) quedan ahí también, legibles sólo por el usuario de la Mac.

## Reglas y fuentes

| Regla | Fuente |
| --- | --- |
| Numeración, fechas (±10 días), documento, asociados, condición de IVA | Manual WSFEv1 v4.8: 10013, 10015, 10016, 10040, 10197, 10246 |
| Factura E de servicios (±5 días, fecha de pago, nota con la cotización de la factura) | Manual WSFEXv1 v3.1.1: 1500, 1672, 2041 a 2055 |
| Cotización: la oficial del día hábil anterior | RG 5616/2024; 10038 y 2053 |
| Consumidor final identificado desde $ 10.000.000 | RG 5866/2026 |
| Leyenda en factura A a monotributistas | RG 5003/2021 |
| IVA contenido en factura B a consumidor final | RG 5614/2024 |
| Código QR | Especificación de ARCA, versión 1 |

## Pendiente de confirmar en el ensayo

- Qué contesta la consulta de cotización para un día sin datos (el código retrocede hasta 10 días).
- Qué cotización acepta ARCA en notas A, B y C en moneda extranjera: la RG 5616 no lo aclara y se usa la oficial del día.
- Los códigos de país y de unidad de medida (212 y 7).

## Fuera de esta etapa

Venta de productos, factura de crédito MiPyME (si corresponde, ARCA rechaza con 10192; monto vigente desde el 14/04/2026: $ 5.549.862, Resolución 1/2026), clase A con «Pago en CBU informada», clase M, otros tributos y factura en inglés.
