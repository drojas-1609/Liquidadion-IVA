# Emisión de comprobantes: ensayo en homologación

Etapa 2 del plan de emisión. Todo corre en el ambiente de **prueba** de ARCA: la dirección es fija en `lib/arca-billing/emit.ts`, los comprobantes no tienen validez fiscal y cada PDF lo dice. No hay pantalla, no se guarda nada en las bases y la app publicada no usa este código.

## Qué cubre

- Facturas, notas de débito y de crédito A, B y C por **productos, servicios o ambos**, y E por servicios, en pesos, dólares y euros.
- Factura de crédito electrónica **MiPyME** (A, B y C) con sus notas.
- PDF con CAE, código QR y leyendas.
- Cortes: primero se reserva el número y después se pide el CAE. Si la respuesta se pierde, se consulta ese número en ARCA. Si no se puede confirmar, el reintento usa la misma reserva: nunca un número nuevo.

## Autorizar los servicios (una vez)

En WSASS, «Crear Autorización a Servicio», con el alias del certificado de prueba y el CUIT propio, para dos servicios: `wsfe` y `wsfex`.

## Correr el ensayo

```sh
npx vite-node --config vitest.config.ts scripts/arca/emission-runner.ts /ruta/a/la/carpeta-del-certificado
```

Pide la contraseña local de la clave (no se muestra), la condición del emisor, el punto de venta y el CUIT de un cliente de prueba. La factura MiPyME es opcional: pide un CBU registrado en ARCA y el CUIT de una empresa grande. Muestra una tabla sin CUIT, que se puede compartir, y deja los PDF en la misma carpeta privada. Los permisos de ARCA (12 horas) quedan ahí también, legibles sólo por el usuario de la Mac.

## Reglas y fuentes

| Regla | Fuente |
| --- | --- |
| Numeración, fechas (±10 días), documento, asociados, condición de IVA | Manual WSFEv1 v4.8: 10013, 10015, 10016, 10040, 10197, 10246 |
| Factura E de servicios (±5 días, fecha de pago, nota con la cotización de la factura) | Manual WSFEXv1 v3.1.1: 1500, 1672, 2041 a 2055 |
| Cotización de la factura: la oficial del día hábil anterior | RG 5616/2024; 10038 y 2053 |
| Cotización de las notas: la de la factura que corrigen. No se informa cómo se cancela, porque ARCA exigiría la del día | E: 2053. A, B y C: criterio del estudio (23/12/2026) |
| Productos: ±5 días, sin período | Manual WSFEv1: 10016, 10049, 10152 |
| Factura MiPyME: códigos 201 a 213, vencimiento, CBU, transmisión y anulación | RG 4367/2018; Manual WSFEv1: 10153 a 10187, 10214 a 10216 |
| Datos y leyendas impresas de la factura MiPyME; plazo de 21 días hasta el 31/10/2027 | Ley 27.440, art. 5; Resolución 424/2026 |
| Consumidor final identificado desde $ 10.000.000 | RG 5866/2026 |
| Leyenda en factura A a monotributistas | RG 5003/2021 |
| IVA contenido en factura B a consumidor final. La C no lo lleva: las que emite ARCA tampoco | RG 5614/2024; factura C de ARCA vista el 23/12/2026 |
| Código QR | Especificación de ARCA, versión 1 |

## Resultado contra ARCA (23/12/2026)

Todos los casos salieron autorizados, cada uno con sus notas de débito y de crédito cuando corresponde:

- Emisor responsable inscripto: 15 casos de clase A y B.
- Emisor monotributista: 15 casos de clase C.
- Exportación de servicios: 4 casos de clase E, en dólares y euros.

Sin probar contra ARCA: la factura MiPyME (necesita un CBU y una empresa grande registrados en homologación), la recuperación ante un corte real y las notas con una cotización distinta de la del día.

## Pendiente de confirmar en el ensayo

- Qué contesta la consulta de cotización para un día sin datos (el código retrocede hasta 10 días).
- Notas A, B y C en moneda extranjera: ARCA rechaza una cotización que supere en más de $ 1 a la oficial del día (10240). Si el dólar bajó desde la factura, la nota con la cotización original puede ser rechazada.
- Nota MiPyME de ajuste por servicios: el manual pide y prohíbe a la vez el vencimiento del pago (10049 y 10175); se manda sin él.
- Los códigos de país y de unidad de medida (212 y 7).

## Fuera de esta etapa

Exportación de productos, notas MiPyME en pesos por diferencia de cambio, remitos informados a ARCA (en la factura MiPyME sólo se imprimen), clase A con «Pago en CBU informada», clase M, otros tributos y factura en inglés.
