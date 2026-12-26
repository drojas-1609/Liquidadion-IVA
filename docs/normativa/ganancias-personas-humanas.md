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
| 24, 53, 54, 82 y 95 a 100 | Rentas sin factura en la app. | «Otras rentas». |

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

## Otras rentas, sueldos y pérdidas anteriores

Se cargan a mano, porque no salen de las facturas de la app.

- **Monotributistas.** Quien además es socio, director o administrador de una sociedad declara Ganancias por esas rentas, e informa como exento lo que ganó en el monotributo ([ARCA, consulta 7197610](https://servicioscf.afip.gob.ar/publico/abc/ABCpaso2.aspx?cat=1499); RG 4309/18, art. 74). Los honorarios de director y de socio gerente no integran el monotributo (consultas 26145462 y 26146174). Las deducciones personales no se prorratean (consulta 568489). La app deja lo facturado como exento, salvo la actividad a la que se le asigne categoría, y no deduce sus gastos.
- **Venta de bienes de uso y venta y reemplazo:** ver [venta-bienes-de-uso.md](venta-bienes-de-uso.md).
- **Sociedad simple** (arts. 53 inc. b y 54): el resultado se atribuye a los socios según su parte, aunque no se haya retirado, y es de tercera categoría. Si la sociedad es cliente del estudio, también bajan retenciones, percepciones, impuesto a los débitos, donaciones y rentas del exterior: ver [ganancias-sociedades.md](ganancias-sociedades.md).
- **Director, síndico y socio administrador** (arts. 24 inc. b, 82 inc. f y 91 inc. i): cuarta categoría, en el año en que se aprueba la asignación. El excedente del límite deducible para la sociedad puede ser no computable: se carga como exento.
- **Sueldos y jubilaciones** (art. 30 inc. c, ap. 2; decreto, art. 98): si superan el tope del apartado 1, se computan hasta el del apartado 2 y se suma la doceava parte de las deducciones personales. Si no lo superan, se suman con el trabajo propio hasta el tope del apartado 1. Los descuentos del recibo son deducciones generales. Cuando el sueldo no supera el tope del apartado 1, la app no agrega la doceava parte: es el criterio prudente ante un texto que no lo aclara.
- **Jubilados:** deducción específica de ocho veces los haberes mínimos del año, en lugar de la ganancia no imponible y la especial, si es mayor. No corresponde con otros ingresos por encima de la ganancia no imponible ni a quien paga Bienes Personales por algo más que su única vivienda. Totales de ARCA: [2025](https://www.arca.gob.ar/gananciasYBienes/ganancias/personas-humanas-sucesiones-indivisas/deducciones/documentos/Deducciones-art-30-2025-Jubilados-HMG-2025.pdf) y [2026](https://www.arca.gob.ar/gananciasYBienes/ganancias/personas-humanas-sucesiones-indivisas/deducciones/documentos/Deducciones-art-30-2025-Jubilados-HMG-2026.pdf). En 2025 el haber de septiembre está mal copiado en el PDF, pero su importe y el total son coherentes.
- **Impuesto cedular** (arts. 95 a 100): dividendos, 7 %; inversiones en pesos sin ajuste, 5 %; en moneda extranjera o con ajuste y monedas digitales, 15 %; acciones y cuotas sin exención, 15 %; inmuebles, 15 %, exentos desde 2026 (art. 26 inc. n; decreto, artículo sin número a continuación del 83). Las dos clases de inversiones comparten una deducción igual a la ganancia no imponible, en proporción. No admiten deducciones generales, personales ni pérdidas de la escala. 
- **Pérdidas de inversiones** (ley, art. 25, segundo párrafo; decreto, art. 74): son específicas. No bajan la escala ni otras rentas, y sólo compensan ganancias de su clase, en el año o en los cinco siguientes, con IPC desde 2025. La clase es cada artículo del capítulo: las ventas del art. 98 (acciones, cuotas, títulos, fondos y monedas digitales) forman una sola, aunque paguen 5 % o 15 %. Los dividendos (art. 97) y los inmuebles (art. 99, exentos desde 2026) quedan afuera.
  - *Criterio de la app, confirmado por el titular el 25/12/2026:* si hay ganancias a distintas alícuotas, la pérdida las baja en proporción. No se encontró norma ni doctrina que fije el orden; el art. 100 reparte así su deducción. La deducción especial se resta después de las pérdidas.
  - No se computa la pérdida de una venta exenta, ni la de quien compra un valor sustancialmente similar dentro de las 72 horas anteriores o posteriores: se suma al costo de lo comprado (decreto, art. 246). La app lo avisa; no lo controla.
- **Derivados que no son de cobertura** (ley, arts. 8, 25 y 48 inc. j; decreto, arts. 74 a 76): la ganancia va a la escala, en segunda categoría. La pérdida es específica: sólo baja ganancias de derivados, en el año o en los cinco siguientes, con IPC desde 2025. Las anteriores se restan dentro de la segunda categoría, antes de compensar con lo demás, como las pide ARCA (consulta frecuente 7527832). Los contratos hechos en el exterior por residentes son de fuente argentina. Los de cobertura no van en ese renglón: su pérdida es general. La app no controla si una operación cumple las condiciones de cobertura (decreto, art. 76).
- **Pérdidas de los cinco años anteriores** (art. 25; decreto, art. 75): después de las deducciones generales y antes de las personales, primero la más vieja. Las de ejercicios iniciados desde 2025 se actualizan por IPC entre los meses de cierre. Se usa el índice FACPCE que ya guarda la app, que desde 2017 sigue al IPC nacional.
- **10 % del alquiler** (art. 85 inc. k): se suma al 40 %, sin tope, con contrato registrado en RELI. El decreto 406/2026, art. 3, dice que la deducción no se aplica «cuando el locador o condómino […] revista la condición de persona humana», y puede leerse como referido sólo al dueño. ARCA la sigue informando para el inquilino en [deducciones generales](https://www.arca.gob.ar/gananciasYBienes/ganancias/personas-humanas-sucesiones-indivisas/deducciones/deducciones-generales.asp) (consultado el 24/12/2026). El titular decidió computarla ese mismo día.

## Rentas del exterior

Ley, arts. 1, 94, 128, 131 y 165 a 175. Se cargan como otra renta o llegan de una sociedad simple.

- Se determinan aparte. Una pérdida del exterior no baja la ganancia argentina; queda cinco años contra ganancias del exterior. La pérdida argentina sí baja la del exterior, primero la del año y después las anteriores.
- De las deducciones personales, sólo la ganancia no imponible y las cargas de familia, en lo que superan a la ganancia argentina, bajan la del exterior. La deducción especial, no (art. 128). La app compara con la ganancia argentina que queda después de deducciones generales y pérdidas anteriores.
- Lo que queda se suma a la escala. El impuesto pagado afuera se computa hasta la diferencia entre la escala con y sin esa ganancia; el sobrante, cinco años.
- **Ventas de acciones, cuotas, títulos, fondos, monedas digitales e inmuebles del exterior** (ley, art. 94, tercer párrafo): pagan 15 % aparte de la escala. El precio se convierte al tipo comprador y el costo, en moneda extranjera, al tipo vendedor, los dos del día de la venta (arts. 143 y 155). Los intereses corridos se separan y van a la escala si la venta es hasta 15 días antes de su cobro (decreto, art. 233). La exención de inmuebles de 2026 es sólo para los del país (art. 26 inc. n).
  - Las pérdidas por acciones, títulos, fondos y monedas digitales sólo bajan ganancias por esas mismas ventas en el exterior, en el año o en los cinco siguientes, con IPC desde 2025 (art. 132). Las inversiones argentinas no se cruzan con ellas.
  - El impuesto pagado afuera se computa hasta lo que pagan la escala por el exterior y estas ventas, en conjunto (arts. 1, 165 y 175).
  - Lo que la ganancia argentina no alcanza a absorber baja estas ventas: la pérdida argentina del año, las anteriores, y la ganancia no imponible y las cargas de familia. La deducción especial, no (arts. 128 y 131). Es el bloque «Acciones de fuente extranjera» de la determinación del F.2711, visto el 25/12/2026 en una declaración presentada; su manual (versión 2.09/26, módulo 4) lo nombra como cálculo aparte. Reemplaza al criterio anterior de la app, que no les restaba nada.
  - *Criterios de la app:* si hay otras rentas del exterior, lo que sobra baja primero ésas y después las ventas, en el orden del formulario. Los inmuebles siguen la misma regla que los valores porque están en el mismo párrafo del art. 94, aunque el título del bloque no los nombra.
  - **Pérdida por inmuebles del exterior:** específica. Sólo baja ganancias por ventas de inmuebles del exterior, en el año o en los cinco siguientes, con IPC desde 2025. *Criterio elegido por el titular el 25/12/2026, sin norma expresa:* el art. 132 no nombra los inmuebles, así que por el texto podría ser general (art. 131) y bajar otras ganancias del exterior. Un curso del Consejo Profesional de CABA (5/5/2026) los incluye entre las pérdidas específicas, sin dar el fundamento. No se encontró criterio de ARCA. Se eligió lo más prudente; revisar si ARCA se pronuncia.
- **Deducciones generales del exterior** (ley, arts. 159 y 160; decreto, art. 303; Módulo 3 del F.2711): aportes obligatorios a la jubilación y la seguridad social de otros países, intereses de deudas usadas para esas rentas y otras. No entran las donaciones ni la cuota de la prepaga (art. 160 inc. a) punto 1), y las rentas del exterior no cuentan para el tope del 5 %. Los gastos compartidos con rentas argentinas se reparten según los ingresos brutos. En sociedades se cargan con cada renta del exterior.
  - *Criterios confirmados por el titular el 25/12/2026:* el estudio carga sólo la parte del exterior y la app muestra el porcentaje; bajan primero las rentas de la escala y después las ventas al 15 %, antes que las pérdidas de años anteriores; lo que sobra es pérdida del exterior, cinco años (art. 131).
- **No incluye** la conversión de moneda.

## Ajuste por inflación de la empresa unipersonal

- **A quién** (ley, arts. 53 inc. d, 105 y 106): a la empresa propia, no a la profesión. La sociedad simple hace el suyo y pasa el resultado. Sólo si el índice acumuló más del 100 % en 36 meses. Es la misma cuenta que en sociedades (`lib/income-tax/inflation.ts`).
- **Estático:** activo menos pasivo computable al cierre anterior, por la variación del IPC entre los dos cierres. Más activo que pasivo da pérdida. No entran inmuebles, bienes de uso, intangibles, acciones ni inversiones en el exterior (art. 106 inc. a). El valor al inicio de los bienes de uso vendidos en el año sí entra, y la app lo suma sola.
- **Dinámico:** desde el mes de cada movimiento hasta el cierre. Retiros y compras de bienes no computables suman; aportes restan (art. 106 inc. d). La app propone las compras marcadas como bienes de uso.
- *Criterios confirmados por el titular el 25/12/2026:*
  - Saldo de IVA a favor: afuera, salvo que el estudio lo marque. La ley no lo nombra.
  - Saldo a favor, anticipos y retenciones de Ganancias: afuera (art. 106 inc. a, punto 16, que nombra anticipos, retenciones y pagos a cuenta).
  - Retiros: total del año en doce partes iguales, o cargados mes por mes.
- **Comprobación:** la cuenta dio al centavo los importes de dos papeles de trabajo reales de 2025.

## Patrimonio y monto consumido

- **Cuenta** ([Consejo de CABA, 05/05/2026](https://z0723.cponline.org.ar/ofercap/bajarMaterial?idreunion=5770), «Repaso de la determinación y del monto consumido»; cuadro «Justificación patrimonial» del F.711): patrimonio al inicio + resultado del período + rentas exentas y del monotributo + lo que justifica − lo que no justifica − patrimonio al cierre. Las dos columnas suman igual y el consumo sale por diferencia. El F.2711 no lo pide: en la simplificada es un control interno.
- **Resultado del período:** después de deducciones generales y antes de pérdidas anteriores y deducciones personales, más el cedular y el del exterior. Las pérdidas del año que no bajan otras rentas (inversiones, derivados, exterior) también restan: el dinero salió.
- **Bienes y deudas:** a valor de compra, sin actualizar ni amortizar (RG DGI 2527, citada por el Consejo; no se consiguió su texto).
- **Lo que la app pone sola:** amortizaciones cargadas como ajuste (justifican), ajuste por inflación (se saca, porque no mueve dinero) y, en la venta de bienes de uso, la diferencia entre el costo impositivo y el de compra. En las ventas de «Otras rentas» no conoce el valor de compra: lo avisa y se carga a mano. Tampoco separa las amortizaciones ni el ajuste que trae la parte de una sociedad simple.
- **Quedan dentro del consumo:** impuestos pagados, gastos personales y lo que se pagó y no se dedujo por un tope. Por eso el aviso de consumo bajo compara con lo pagado que no se dedujo, no con todo lo pagado.
- **Aumento sin justificar:** se considera ganancia (decreto, art. 70). La app avisa si el consumo da cero o negativo; no lo suma al impuesto.
- **Paso de un año a otro:** el cierre se copia como inicio y el cierre nuevo queda vacío, que significa «falta el dato» y no cero. Si el inicio no coincide con el cierre anterior, avisa.
- *Criterios confirmados por el titular el 25/12/2026:* resultado antes de deducciones personales; valor de compra; usar el consumo como retiros del ajuste por inflación con un botón y no solo; en la simplificada, sin avisos si no se carga.
- *Confirmado por el titular el 25/12/2026:* los gastos del monotributo cargados en la app se restan de lo facturado.
- **Comprobación:** la cuenta dio al centavo el monto consumido de dos declaraciones presentadas, leídas fuera del repositorio.

## Año con cambio de régimen

Ley 24.977, anexo ([texto](https://biblioteca.arca.gob.ar/dcp/LEY_C_024977_1998_06_03)); [decreto 1/2010](https://biblioteca.arca.gob.ar/dcp/DEC_C_000001_2010_01_04). La ficha del cliente guarda sólo la condición de hoy: el régimen de cada año se elige en Ganancias.

- **Desde cuándo:** la renuncia, desde el primer día del mes siguiente (art. 19); la exclusión, desde la hora cero del día de la causa (art. 21); el alta en el monotributo, después del último día del mes de la opción (decreto, art. 41).
- **Monotributo:** operaciones exentas (art. 6). La app separa por fecha de factura. Propone la fecha por la letra de las ventas (C, A o B); la confirma el estudio.
- **Amortizaciones:** en proporción a los meses del régimen general (decreto, art. 42). Se cargan a mano; la app recuerda cuántos meses.
- **Compras de los 12 meses anteriores** (primer artículo sin número a continuación del 21, desde 2022; [ARCA](https://www.arca.gob.ar/monotributo/ayuda/pasaje-al-regimen-general.asp)): gasto sin IVA, por única vez, en el primer período que termina después del cambio. Si la renuncia es de diciembre, ese período es el año siguiente entero. El estudio confirma el tope de ingresos y que no se usó antes. Quedan afuera bienes de uso, proveedores no computables y facturas B, que no discriminan el IVA.
- **Impuesto integrado** pagado después de la exclusión: pago a cuenta (art. 21). La app lo computa hasta el impuesto determinado, porque la ley no dice que genere saldo a favor.
- **Patrimonio:** lo comprado el año anterior y deducido éste justifica consumos, porque el dinero salió antes.
- *Criterios confirmados por el titular el 25/12/2026:*
  - Facturado en el monotributo y cobrado después, en cuarta categoría: exento, con aviso. El art. 6 exime la operación; el art. 42 del decreto habla de lo percibido en el período. No se encontró aclaración de ARCA.
  - Deducciones personales completas, sin prorratear (consulta 568489).
  - Ajuste por inflación: no se calcula en el año del cambio, porque no se encontró regla. Por eso, el costo de un bien de uso vendido ese año se actualiza hasta la venta.

## Compras a monotributistas

Vale para personas humanas y sociedades. Ley 24.977, anexo, [art. 29](https://biblioteca.arca.gob.ar/dcp/LEY_C_024977_1998_06_03); [decreto 1/2010](https://biblioteca.arca.gob.ar/dcp/DEC_C_000001_2010_01_04), art. 43; consulta 664999 de ARCA.

- **Tope:** 2 % por proveedor y 8 % entre todos, sobre el total de compras, locaciones o prestaciones del ejercicio. El excedente no pasa a otros años. Si entre todos superan el 8 %, la app reparte el recorte en proporción.
- **Recurrentes, sin tope:** más de 23 operaciones de compra, o más de 9 de locaciones o prestaciones, en el ejercicio (RG 4309, art. 72; la consulta de ARCA cita el art. 36 de la RG 2746, con los mismos números, que la RG 4309 derogó en su art. 103). Entre 10 y 23, el estudio indica qué vende; mientras tanto va con tope.
- **Cómo los reconoce:** por el comprobante C. Con ficha «IVA Sujeto Exento» no hay tope.
- **Personas humanas:** el excedente se resta del gasto como ajuste, en la categoría del proveedor. En el patrimonio va como erogación no deducida.
- **Sociedades:** el gasto sale de los libros, así que la app propone el ajuste y lo agrega el estudio.
- *Criterios confirmados por el titular el 25/12/2026:*
  - Cada factura es una operación; las notas no cuentan. En un caso citado por FACPCE, el Tribunal Fiscal no aceptó contar por separado los trabajos de una factura global.
  - El total de compras va sin el IVA que se computa, con bienes de uso y recurrentes, y sin gastos personales.
  - Bienes de uso comprados a monotributistas: aviso, sin recortar la amortización. No se encontró regla.
  - *(reemplazado el 26/12/2026)* El monotributo social no tenía tope automático.
- *Criterios confirmados por el titular el 26/12/2026*, después de leer el [art. 32](https://www.argentina.gob.ar/normativa/nacional/ley-24977-51609/actualizacion):
  - **Trabajador independiente promovido** (Título IV, condición 16): lo que se le compra no se deduce, aunque sea recurrente. El art. 29, último párrafo, remite al 32, que no admite computarlo «en ningún caso», salvo lo que determine ARCA. La RG 4309, leída completa el 26/12/2026, no fija excepciones para deducirlo; sus arts. 76 a 79 sólo regulan una retención para productos agropecuarios. Sus bienes de uso llevan aviso, sin recorte.
  - **Monotributo social** (condición 13): tope del 2 % y 8 %, y sin tope si es recurrente. Es una interpretación: está dentro del régimen común y no se encontró una norma que lo saque del tope.
- *Criterio de la app:* si se deducen las compras de los 12 meses anteriores por dejar el monotributo, entran en el mismo tope y en el mismo total.

## Lo que se toma solo de la contabilidad

*Pedido y criterios del titular del 26/12/2026:* lo que está en la app entra directo al cálculo y el estudio sólo corrige. Un importe corregido manda aunque después cambie la contabilidad, y se avisa. Las compras personales se siguen marcando por proveedor.

- **Gastos:** saldo del año de las cuentas de resultados, del libro histórico. Quedan afuera los asientos de compras, ventas, facturas de contado, apertura, ajuste por inflación, amortización, existencias e inversiones, y el que cierra las cuentas contra resultados acumulados. Van a la categoría general de los gastos.
- **Sueldos brutos:** del asiento de sueldos. Si hay cargas sociales y no hay sueldos, se pide un total anual. Más adelante saldrán del módulo de sueldos.
- **Amortizaciones:** de «Bienes de uso», actualizadas por IPC si se compraron desde 2018 (arts. 87, 88 y 93). Año completo en el alta y nada en la baja; los edificios, por trimestre. Si hay bienes cargados, no se usa la amortización del balance. Con cambio de régimen, sólo la parte del régimen general.
- **Automóviles:** no se suman hasta indicar, en el bien o en la declaración, si llevan el tope de $ 20.000 (art. 92 inc. l). El tope de gastos, $ 7.200, sigue a mano.
- **Impuesto a los débitos y créditos computable:** a pagos a cuenta. **Autónomos:** a deducciones generales (art. 85). Un campo cargado manda; un cero los descarta.
- **Retenciones y percepciones:** del archivo de «Mis Retenciones» (Excel o texto), impuestos 217 y 787, con fecha dentro del año. Las notas de crédito restan. IVA, otras fechas y repetidos quedan afuera. Si no se importó, se usan las cuentas de retenciones o percepciones de Ganancias de la contabilidad. El archivo no dice de quién es: la app rechaza un movimiento que ya esté en otro cliente.
- **Anticipos:** lo debitado en la cuenta «Anticipos de Impuesto a las Ganancias» entre el 1/8 del año y el 31/7 del siguiente. Vencen en agosto, octubre, diciembre, febrero y abril (RG 5211, art. 4 inc. b). *Criterio de la app:* se usa la fecha de pago, así que uno pagado fuera de ese tramo se corrige a mano. El impuesto a los débitos y créditos usado para pagarlos no se cuenta otra vez.
- **Ajuste por inflación de la empresa** (*confirmado por el titular el 26/12/2026*):
  - Saldos al cierre anterior: del libro histórico, sólo si hay un asiento de apertura. Con apertura al 1/1 se usan sus saldos; si es anterior, se suman los movimientos hasta el 31/12. Sin apertura se piden: los saldos parciales darían otro ajuste. Mismas exclusiones que en sociedades. El débito y el crédito de IVA se compensan. La mercadería no se toma si falta el asiento de existencias del cierre.
  - Retiros y aportes: movimientos de la «Cuenta particular del titular» y del capital, en su mes. Un total anual cargado a mano reemplaza a los retiros de los libros. Un asiento entre capital y resultados puede ser el cierre: se muestra sin sumar.
  - Bienes de uso comprados en el año: los dados de alta, de tercera categoría y sin baja al cierre. El resto se sugiere.
  - Compras marcadas como personales: se sugieren como retiros, por lo pagado con IVA (art. 106 inc. d, punto I 1: fondos dispuestos en favor de terceros). La factura no dice quién la pagó.
- **Percepciones nacionales de las compras:** sólo se avisa, porque la factura no dice de qué impuesto son.
- **No se deducen solos:** Ganancias (art. 92), multas y punitorios (decreto 862/2019, art. 227, que sí admite los intereses resarcitorios). *Criterio de la app, por el nombre de la cuenta:* tampoco Bienes Personales ni monotributo. El estudio puede cambiarlo.
- **Sólo se avisa:** ingresos sin factura, movimientos de banco sin confirmar, meses con ventas sin asiento de Ingresos Brutos, bienes de uso sin dar de alta y ajuste de existencias.

## Lo que no hace todavía

Sepelio (tope de $ 996,23, va en «Otras»). Tampoco los saldos de ajustes por inflación de años anteriores que quedaron diferidos.
