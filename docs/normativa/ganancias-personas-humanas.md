# Impuesto a las Ganancias · personas humanas

Consultado el 24/12/2026 en el [texto vigente de la ley (t.o. 2019)](https://servicios.infoleg.gob.ar/infolegInternet/anexos/330000-334999/332890/texact.htm) y en el [manual de la declaración simplificada de ARCA](https://www.afip.gob.ar/gananciasYBienes/documentos/Manual-DJS.pdf) (V2.09/26).

| Art. | Tema | Uso en la app |
|---|---|---|
| 23 | Los gastos se deducen de la renta que originan; los de rentas exentas no. | Gasto por categoría y «No computable». |
| 24 | Primera y tercera categoría, por lo devengado; segunda y cuarta, por lo percibido. | Aviso y ajustes por lo cobrado o pagado en otro año. |
| 53 | Tercera categoría. Si la profesión se complementa con una explotación comercial, todo es de tercera. | Aviso al asignar la categoría. |
| 82 | Cuarta categoría: profesiones liberales, oficios y otros. | La elige el estudio para cada actividad. |
| 86 a 88 | Los bienes de uso se amortizan. | No suman como gasto; la amortización entra como ajuste. |
| 25 | Los quebrantos se compensan con segunda, primera, tercera y cuarta, en ese orden. | Mismo orden para las deducciones generales (decreto 862/2019, arts. 74 y 189). |
| 26 inc. n) | Desde 2026 está exento el alquiler de viviendas (decreto, art. 83, según decreto 406/2026). | Aviso cuando hay primera categoría. |
| 30, 31 y 94 | Deducciones personales por mes y escala, con actualización en enero y julio. | `lib/income-tax/tables.ts`. Los montos del texto de la ley no son los vigentes. |
| 85 | Deducciones generales y sus topes. | `lib/income-tax/tax.ts`. |

- El Módulo 1 de ARCA agrupa lo facturado y lo recibido por **fecha de emisión**; después se ajusta la imputación y se reparte entre categorías. La pantalla sigue ese orden.
- El gasto de una compra es el mismo del asiento: importes, tributos no recuperables e IVA no computable. Las percepciones no son gasto. El IVA sujeto a prorrateo se informa aparte, porque la parte no computada depende del coeficiente.
- La app no supone si una factura se cobró: si no hay cobro registrado, no lo da por impago.

## Deducciones, impuesto y saldo

- **Qué montos valen.** En la declaración anual van los que rigen desde el 1° de julio del año ([decreto 862/2019](https://servicios.infoleg.gob.ar/infolegInternet/anexos/330000-334999/332991/texact.htm), artículo sin número a continuación del 102). ARCA los publica como «liquidación anual»: [art. 30, 2026](https://www.arca.gob.ar/gananciasYBienes/ganancias/personas-humanas-sucesiones-indivisas/deducciones/documentos/Deducciones-personales-art-30-liq-anual-2026.pdf), [art. 94, 2026](https://www.arca.gob.ar/gananciasYBienes/ganancias/personas-humanas-sucesiones-indivisas/declaracion-jurada/documentos/Tabla-Art-94-LIG-liquidacion-anual-y-final-2026.pdf) y los mismos de 2025. Se controló que el valor anual 2026 es el mensual de julio por doce, y que la escala 2025 da el resultado del ejemplo del manual del F.2711 ($ 3.500.000 → $ 245.009,85).
- **Años cargados:** 2025 y 2026. Para otro año la app muestra el resultado, sin impuesto. En julio de cada año hay que agregar la tabla nueva.
- **Deducción especial** (art. 30 inc. c, ap. 1; decreto, art. 98): exige los aportes de autónomos pagos o en plan vigente. No supera lo que queda de cuarta categoría y de tercera si trabaja personalmente, después de compensar quebrantos y deducciones generales.
- **Topes** ([ARCA, deducciones generales](https://www.arca.gob.ar/gananciasYBienes/ganancias/personas-humanas-sucesiones-indivisas/deducciones/deducciones-generales.asp)): seguros de vida y de retiro, el monto del año cada uno; intereses hipotecarios, $ 20.000; alquiler, 40 % de lo pagado hasta la ganancia no imponible; educación, 40 % de la ganancia no imponible; casas particulares, la ganancia no imponible; prepaga, honorarios médicos (40 % de lo facturado) y donaciones, 5 % cada una de la ganancia neta antes de restar esas tres.
- **Impuesto a los débitos y créditos:** lo que supera el impuesto determinado pasa a otros años y no genera saldo a favor ([decreto 380/2001, art. 13](https://servicios.infoleg.gob.ar/infolegInternet/anexos/65000-69999/66561/texact.htm)).

## Declaración simplificada (F.2711)

Leyes 27.799 y 27.826, [RG 5820](https://biblioteca.arca.gob.ar/search/query/norma.aspx?p=t%3ARAG%7Cn%3A5820%7Co%3A9%7Ca%3A2026%7Cf%3A08%2F02%2F2026) según RG 5916 y [requisitos de ARCA](https://www.arca.gob.ar/gananciasYBienes/ganancias/personas-humanas-sucesiones-indivisas/declaracion-jurada/simplificada/requisitos.asp). El impuesto se calcula igual; cambian la carga y los efectos. Requiere adhesión y ratificación anual, residencia y presentación y pago en término. Los requisitos vigentes no mencionan topes de ingresos ni de patrimonio. La pantalla ordena los importes en los cuatro módulos del formulario.

## Lo que no hace todavía

Sueldos y jubilaciones (deducción del apartado 2), rentas del exterior, dividendos y rentas financieras con alícuota propia, quebrantos de años anteriores, patrimonio del régimen general y sepelio (tope de $ 996,23, va en «Otras»). El 10 % de alquileres (art. 85 inc. k) tampoco se calcula: el decreto 406/2026 lo limita según quién alquila y falta definir el alcance para el inquilino.
