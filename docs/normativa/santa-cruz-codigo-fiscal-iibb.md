# Santa Cruz — Código Fiscal (Ley 3486): IIBB, base de intermediarios

Respaldo normativo de la base IIBB por actividad (`lib/iibb/activity-base.ts`).

- **Fuente:** Ley 3486, Código Fiscal de la Provincia de Santa Cruz.
  - Ficha: https://trivia.consejo.org.ar/ficha/506940-ley_santa_cruz_3486._codigo_fiscal_de_la_provincia_de_santa_cruz
  - Texto completo: copia local del estudio en `~/Respaldos/normativa/santa-cruz/codigo-fiscal-ley-3486.html` (SHA-256 `4bc194ba48bbe1f9…`, 318 artículos, art. 283 «entrará en vigencia a partir de su promulgación»).
- **Vigencia:** texto consultado el 18/12/2026. La copia no indica fecha de texto ordenado ni de última modificación: antes de usarlo para otro período, confirmá que no haya cambios posteriores.
- **Numeración:** en la copia, los títulos de los arts. 180 a 182 dicen «Compañías de seguros…», pero el texto del art. 181 es el de intermediarios. Se cita por número de artículo.

## Artículos que usa la app

| Art. | Tema | Uso en la app |
|---|---|---|
| 165 inc. f | Está gravada la intermediación que se ejerza percibiendo comisiones, bonificaciones, porcentajes u otras retribuciones análogas. | Encuadre de la actividad de intermediación. |
| 181 | Para comisionistas, consignatarios, mandatarios, corredores, representantes y cualquier otra intermediación, la base es la **diferencia entre los ingresos del período fiscal y los importes que se transfieran en el mismo a sus comitentes**. No se aplica a las compraventas por cuenta propia ni a concesionarios o agentes oficiales de venta. | Modos de base «por diferencia» (prestadores) y «solo gravado» (comisión discriminada). |
| 186 inc. 3 | No integran la base los reintegros de gastos efectuados por cuenta de terceros que perciben los comisionistas y similares, siempre que rindan cuenta con comprobantes. | Respaldo de excluir los importes de terceros facturados como no gravados. |
| 190 | Exenciones del impuesto (lista cerrada; art. 7: interpretación estricta). | **No incluye el transporte local de pasajeros ni el remis.** |
| 194 | De los ingresos brutos sólo se admiten las detracciones enunciadas en el Código. | Toda deducción debe tener artículo. |

## Comisión discriminada en la factura (criterio validado con la DDJJ SC 11/2026)

Si la agencia factura su comisión como neto gravado y los importes de los prestadores como no gravado, la base del art. 181 es el neto gravado. Se cumplen dos supuestos: lo no gravado se transfiere a los comitentes en el mismo período y se rinde cuenta con comprobantes (art. 186 inc. 3). Restar además las compras a los prestadores descuenta dos veces la parte de terceros.

## Remis local (sin fines turísticos)

El estudio informa que está exento de IIBB en Santa Cruz. No aparece en las normas revisadas:

- el Código Fiscal no lo incluye entre las exenciones del art. 190;
- la Ley Impositiva 3485, Anexo I, grava la actividad 492120 con alícuota (`data/iibb-rate-rules/santa-cruz-ley-3485-2026.json`, regla `anexo-i-2`).

Falta identificar la norma (ley especial, decreto o resolución de ASIP). Hasta tenerla, la app lo trata como **criterio del estudio con fundamento cargado en la ficha**: no es una regla automática.

## Servicios prestados al exterior (consulta del 24/12/2026)

- **Código Fiscal, art. 167 inc. d:** excluye la exportación de «productos y mercaderías». No nombra a los servicios. La Ley 3934 (2025) y la Resolución ASIP 124/2025 sólo agregaron casos de Zona Franca.
- **[Ley provincial 3781](https://boletinoficial.santacruz.gob.ar/legislacion/leyes/8624) (2022):** aprobó el Consenso Fiscal 2021 ([Ley nacional 27.687](https://www.argentina.gob.ar/normativa/nacional/norma-372538/texto)). En el punto de Ingresos Brutos, las provincias se comprometen a mantener desgravados los servicios cuya utilización o explotación efectiva sea en el exterior.
- El Código no se adaptó y no se encontró un criterio publicado por ASIP.

Hay un fundamento legal a favor de no gravarlos, pero no una exención expresa del Código. **Criterio del estudio (24/12/2026): no se suman a la base.** En la app, las facturas y notas E (códigos 19 a 22) tienen base cero en IIBB, para todas las jurisdicciones. Es una posición del estudio, no una regla publicada por ASIP: conviene respaldarla con una consulta escrita. Los ingresos anuales que definen el tramo de alícuota se cargan a mano y, cuando la norma pide también los no gravados y exentos, hay que incluir las exportaciones.
