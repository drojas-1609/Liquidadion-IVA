# Ganancias de sociedades (GAN-02)

Fuentes consultadas el 24/12/2026: [ley, t.o. 2019](https://servicios.infoleg.gob.ar/infolegInternet/anexos/330000-334999/332890/texact.htm), [decreto 862/2019](https://servicios.infoleg.gob.ar/infolegInternet/anexos/330000-334999/332991/texact.htm), [escalas de ARCA](https://www.arca.gob.ar/gananciasYBienes/ganancias/personas-juridicas/determinacion/escala.asp) y [manual del F.713](https://www.arca.gob.ar/gananciasYBienes/documentos/Manual-GPJ.pdf). Código en `lib/income-tax/company*.ts`.

## Cálculo

- **Punto de partida:** resultado del ejercicio según el libro ajustado. Se suma el impuesto registrado (art. 92 inc. d) y se saca el ajuste por inflación contable, que es la diferencia con el libro histórico.
- **Escala** (art. 73): la del **año de inicio** del ejercicio. Cargadas: 2024 a 2027. Cada año hay que agregar la nueva.
- **Ajuste por inflación impositivo** (arts. 105 a 108): sólo si el índice acumuló más del 100 % en 36 meses. Se usa la serie de FACPCE, que sigue al IPC nacional desde 2017.
  - *Estático:* activo menos pasivo computables al cierre anterior, según la apertura histórica. Bienes de uso e intangibles no se computan. Tampoco, salvo que el estudio lo cambie: acciones y fondos comunes (inc. a, punto 7), pagos a cuenta de Ganancias, incluido el impuesto a los débitos y créditos (punto 16), y el propio impuesto a las ganancias, que no es una provisión admitida (inc. b). Se reconocen por el nombre de la cuenta. Quedan para revisar esas cuentas, las demás inversiones, las previsiones, los honorarios de directores y los saldos con partes relacionadas.
  - *Dinámico:* las compras de bienes de uso y los movimientos del patrimonio neto entran solos; el estudio los corrige.
- **Honorarios de directores y socios administradores** (art. 91 inc. i; decreto, art. 222): hasta el 25 % de la utilidad contable después del impuesto determinado, o $ 12.500 por persona. Como el impuesto depende del tope, se repite el cálculo hasta que coinciden. No se aplica el aumento del 40 % o 60 % del monto fijo. La utilidad se toma del libro ajustado cuando la norma contable vigente exige presentar los estados así (criterio del titular y respuesta de AFIP en el Espacio de Diálogo del 2/5/2019), y **antes de restar los honorarios**: si ya figuran como gasto, se suman. La ley y el decreto no lo aclaran; lo resolvió la CNACAF, Sala I, en [«Papel Prensa»](https://mrconsultores.com.ar/wp-content/uploads/2024/12/11-Ganancias.-Honorarios-del-Directorio.-Tope.pdf) (27/05/2025, confirma al Tribunal Fiscal; antes, «Egon Zehnder» y «Eastel»), y así lo hacen los papeles del estudio. **Riesgo:** el Fisco sostuvo lo contrario en esos casos. No se encontró un fallo de la Corte sobre el punto ni se leyó el texto completo de la sentencia de Cámara.
- **Donaciones** (art. 85 inc. c): hasta el 5 % de la ganancia neta. En sociedades simples no las deduce la sociedad (decreto, art. 202).
- **Pérdidas** (art. 25): cinco años, primero la más vieja. Se actualizan por IPC las de ejercicios iniciados desde 2025; la app lo reconoce por el cierre (12/2025 en adelante), que puede fallar en ejercicios irregulares.
- **Quebrantos específicos** (art. 25; decreto, art. 74): las pérdidas por vender acciones, cuotas, fondos comunes, títulos o monedas digitales, y las de derivados que no son de cobertura, sólo bajan ganancias de la misma clase, en el año o en los cinco siguientes. Se actualizan por IPC como las demás. En sociedades simples no pasan a los socios (art. 54, tercer párrafo): las compensa la sociedad.
  - **Costo:** lo carga el estudio, primero lo comprado antes. Acciones, cuotas y fondos, actualizado por IPC (art. 65); títulos, bonos y monedas digitales, valor impositivo del inventario inicial (art. 67).
  - **Orden, sin norma ni doctrina que lo aclare:** las pérdidas específicas anteriores se usan primero contra la ganancia neta de su clase, aunque el resto del ejercicio dé pérdida. Se apoya en que el art. 25 las compara con «las utilidades netas de la misma fuente».
  - La app propone las cuentas por el nombre. No calcula juegos de azar. En el F.713, los «quebrantos con tratamientos específicos» son otra cosa: los que tienen un plazo especial, como reorganizaciones y RIGI.
- **Amortización** (arts. 87, 88 y 93): se resta sola la diferencia por IPC de los bienes de uso comprados desde 2018. Los autos quedan afuera: van con su tope.
- **Autos** (art. 92 inc. l; decreto, art. 232; [RG 94/98](https://servicios.infoleg.gob.ar/infolegInternet/anexos/45000-49999/49475/norma.htm)): de cada uno se deduce la amortización, el alquiler o el leasing que corresponde a un costo de $ 20.000 dividido por la vida útil, y hasta $ 7.200 de gastos por año. Los topes son por unidad: no se compensan. Los importes son los nominales de la norma, que [ARCA mantiene en su consulta frecuente](https://www.afip.gob.ar/genericos/guiavirtual/consultas_detalle.aspx?id=666976); tampoco se actualiza la cuota de $ 20.000 por IPC. **Punto discutido:** la CNACAF, Sala IV, en [«Roemmers»](https://documento.errepar.com/actualidad/deben-actualizarse-los-topes-para-deducir-gastos-de-mantenimiento-de-automoviles-en-ganancias-20250804175100794) (10/07/2025), declaró inconstitucionales esos montos por no estar actualizados y admitió ajustarlos por IPIM. Se leyó por un comentario, no la sentencia, y no se encontró si quedó firme. No tienen tope las camionetas de carga ni los camiones, ni los autos cuya explotación es el objeto principal (alquiler, taxis, remises, viajantes). La app propone los bienes por el nombre; decide el estudio. La venta está en [venta-bienes-de-uso.md](venta-bienes-de-uso.md); la pérdida por desuso no se calcula.
- **Venta de bienes de uso y venta y reemplazo:** ver [venta-bienes-de-uso.md](venta-bienes-de-uso.md).
- **Gastos de representación** (art. 91 inc. h; decreto, art. 221): hasta el 1,5 % de las remuneraciones pagadas en el ejercicio al personal en relación de dependencia, sin gratificaciones ni retribuciones extraordinarias. Los importes salen de los libros por el nombre de la cuenta y son lo devengado: el estudio los lleva a lo pagado.
- **Impuesto a los débitos y créditos:** no genera saldo a favor; el sobrante pasa a otros períodos. Lo que se toma como pago a cuenta no se deduce ([decreto 380/2001, anexo, art. 13](https://servicios.infoleg.gob.ar/infolegInternet/anexos/65000-69999/66561/texact.htm), y [ley 27.264, art. 6](https://servicios.infoleg.gob.ar/infolegInternet/anexos/260000-264999/263953/texact.htm), para MiPyMEs). Si el crédito cargado supera lo que los libros llevaron al activo en el ejercicio, la app suma sola la diferencia, hasta el gasto registrado. No sabe si una parte viene de otro ejercicio: lo decide el estudio. Reconoce las cuentas por el nombre.

## Lo que entra solo

*Pedido y criterios del titular del 26/12/2026:* lo que está en la app entra directo al cálculo y el estudio sólo corrige. Un importe corregido manda aunque después cambien los libros, y se avisa. Un cero lo descarta. Código en `lib/income-tax/company-auto.ts`.

- **Entran:** amortización actualizada por IPC, excedente de compras a monotributistas, impuesto a los débitos y créditos (crédito desde el activo, y vuelta a la ganancia de lo que también quedó como gasto), gastos de representación con su tope, y compras de bienes y movimientos con los socios en el ajuste dinámico.
- **Retenciones, percepciones y anticipos:** las primeras, del archivo de «Mis Retenciones» (impuesto 217) o, si no se importó, de los libros. Los anticipos, de lo debitado en su cuenta desde el sexto mes del ejercicio hasta el quinto del siguiente (RG 5211, arts. 4 y 5), por fecha de pago; si se cargan uno por uno, mandan esos. La sociedad simple no tiene anticipos. Código en `lib/income-tax/withholdings.ts` y `credits-store.ts`.
- **No se repite lo cargado a mano:** un ajuste de amortización del estudio reemplaza al automático; en monotributistas y débitos y créditos se resta lo ya sumado; un movimiento del mismo mes, importe y signo se toma como el mismo.
- **Asientos que mueven patrimonio y resultados:** pueden ser el cierre del ejercicio. Quedan a la vista, sin computar, hasta que el estudio escriba el importe.
- **Posibles autos:** esperan que el estudio indique, en el bien o en este papel, si llevan tope. Mientras tanto se deduce la amortización del balance, sin actualizar.
- **Venta de bienes de uso:** entra sola si el bien tiene la baja y el precio cargados.
- **Siguen a mano, con aviso:** resultado impositivo de acciones, títulos y derivados, rentas del exterior, honorarios de directores y donaciones.

## Rentas del exterior

Ley, arts. 1, 25 (último párrafo), 106 (inc. a, punto 8), 124 a 133, 147, 155, 159, 160 y 165 a 176; decreto, arts. 285, 286 y 303 a 311. Se leyó el texto actualizado, con las reformas de las leyes 27.743 y 27.802.

- **Qué entra:** ganancias de bienes situados o actividades hechas afuera (art. 124). Exportar desde el país es fuente argentina.
- **Separación:** el importe neto que ya figura en el libro histórico se saca del resultado argentino y la renta se determina aparte. Se carga la ganancia **antes** del impuesto de allá (decreto, art. 308) y los gastos que le corresponden; si un gasto sirve a las dos fuentes, va la proporción (decreto, art. 303).
- **Moneda** (art. 155; decreto, art. 286): la app no convierte. Se carga en pesos, al tipo de cambio del Banco Nación del día de cada operación: comprador para ingresos e impuesto pagado, vendedor para gastos.
- **Pérdidas** (arts. 25 y 131): la del exterior no baja la ganancia argentina; se usa sólo contra ganancias del exterior, cinco años, con la misma actualización por IPC. La argentina sí baja la del exterior: primero la del año y después las anteriores, una vez usadas las pérdidas del exterior.
- **Ventas de acciones, cuotas, fondos, títulos y monedas digitales** (art. 132): su pérdida es específica «cualquiera fuera el sujeto». Sólo baja ganancias del mismo tipo y del exterior, ese ejercicio o en los cinco siguientes, con IPC. Las pérdidas argentinas de inversiones tampoco bajan esas ganancias. *Orden:* las anteriores se usan primero dentro de su clase, igual que las argentinas; la ganancia que queda se suma al resto del exterior.
- **Ventas de inmuebles del exterior con pérdida:** general del exterior (art. 131), porque el art. 132 no los nombra. Confirmado por el titular el 25/12/2026. Se buscó en ARCA, el decreto y el [manual de Ganancias de FACPCE-CEAT, tomo I, ed. 2025](https://www.facpce.org.ar/wp-content/uploads/2025/04/Tomo-I-MANUAL-GANANCIAS-CEAT-2025.pdf): no hay una respuesta expresa; el manual titula el art. 132 «por la venta de instrumentos financieros». En personas humanas el titular eligió tratarla como específica, por prudencia.
- **Impuesto pagado afuera** (arts. 1, 165, 167 y 175): baja el impuesto hasta lo que éste aumenta por sumar la ganancia del exterior, es decir, la diferencia entre la escala con y sin ella. Es un único límite para todos los países. Lo que no entra se usa en los cinco años siguientes, primero lo más viejo; la ley no prevé actualizarlo. Sólo valen impuestos nacionales a la renta, ingresados y con comprobante.
- **Donaciones:** la ganancia del exterior no cuenta para el tope del 5 % (art. 160 inc. a, punto 1).
- **Ajuste por inflación:** las inversiones en el exterior no son activo computable. La app no las reconoce por el nombre: se revisan en el ajuste estático.
- **Anticipos:** el impuesto pagado afuera se resta de la base (RG 5211, art. 3 inc. a, punto v).
- **Sociedades simples** (arts. 147 y 174): el resultado y el impuesto del exterior también son de los socios, según su parte.
- **No calcula:** sucursales en el exterior (se determinan en su moneda), atribución de rentas de sociedades controladas ni de trusts (art. 130, incs. d a f), requisitos de participación para tomar el impuesto pagado por la sociedad del exterior (decreto, art. 306), ni devoluciones del impuesto extranjero (arts. 173 y 176).

## Anticipos

Fuentes consultadas el 24/12/2026: [RG 5211/2022, texto actualizado](https://biblioteca.afip.gob.ar/search/query/norma.aspx?p=t:RAG|n:5211|o:3|a:2022|f:24/06/2022), [RG 5685/2025](https://biblioteca.arca.gob.ar/search/query/norma.aspx?p=t:RAG|n:5685|o:9|a:2025|f:29/04/2025) y [RG 3077/2011, art. 6](https://servicios.infoleg.gob.ar/infolegInternet/anexos/180000-184999/181103/norma.htm). Código en `lib/income-tax/company-advances.ts`.

- **Cantidad y porcentaje** (arts. 2 y 3): 9 anticipos del 11,11 %, iguales para PyMEs y para el resto, en ejercicios que cierran desde 12/2025 (RG 5685, art. 3). El régimen anterior no se calcula: ahí se carga el total.
- **Base** (art. 3 inc. a): impuesto del ejercicio anterior menos retenciones, percepciones e impuesto pagado en el exterior. **No** se restan el impuesto a los débitos y créditos, los anticipos ni el saldo a favor. Sale del papel guardado del ejercicio anterior; se puede reemplazar por la de la declaración presentada o por la estimada, si se pidió la reducción (arts. 8 a 16). Los demás conceptos que admite la norma (promoción, combustibles) se restan a mano.
- **Vencimiento** (arts. 4 y 5): todos los meses desde el siguiente al de la declaración, que vence el quinto mes después del cierre. Día 13 para CUIT terminados en 0 a 3, 14 para 4 a 6 y 15 para 7 a 9, con corrimiento por feriados. Si falta el calendario del año, la fecha dice «estimada».
- **Mínimo** (art. 6): $ 2.500 por anticipo.
- **Cancelación:** pago, saldo a favor anterior o impuesto a los débitos y créditos (decreto 380/2001, anexo, art. 13). La suma pasa a «Anticipos pagados» de la declaración. La app avisa si el saldo a favor usado supera el del ejercicio anterior, o si el impuesto a los débitos usado supera lo registrado en los libros.
- **Ejercicios irregulares** (anexo): no se calculan. Si el irregular es el anterior, la base proporcionada se carga a mano.

## Sociedades simples

Sección IV de la LGS (arts. 53 inc. b y 54): no pagan el impuesto; todo el resultado, ganancia o pérdida, se reparte según la participación cargada. Los retiros y sueldos tomados como gasto se suman a la parte de quien los cobró (art. 92 inc. b). Si optaron por el art. 73 inc. a) punto 8, tributan como sociedad de capital.

Con el resultado bajan a cada socio, en la misma proporción:

- **Retenciones** ([RG 830, art. 9](https://servicios.infoleg.gob.ar/infolegInternet/anexos/60000-64999/62872/texact.htm)).
- **Percepciones.** La [RG 5617](https://biblioteca.afip.gob.ar/search/query/norma.aspx?p=t:RAG|n:5617|o:9|a:2024|f:18/12/2024) y la [RG 2281](https://www.argentina.gob.ar/normativa/nacional/norma-130808/actualizacion) las tratan como impuesto ingresado, pero no dicen cómo pasan a los socios. **Criterio de la app, por analogía** con las retenciones: no se encontró una norma expresa.
- **Impuesto a los débitos y créditos** ([decreto 380/2001, anexo, art. 13](https://servicios.infoleg.gob.ar/infolegInternet/anexos/65000-69999/66561/texact.htm)): cada socio lo usa hasta lo que aumenta su impuesto por sumar la ganancia de esa sociedad. La app compara el impuesto con y sin cada una, e informa lo que sobra. Tampoco se deduce en la sociedad.
- **Donaciones** (decreto, art. 202): las deduce el socio, con su propio tope del 5 %.
- **Rentas del exterior** e impuesto pagado afuera (ley, arts. 147 y 174).
- **Ganancia por vender acciones y títulos del exterior:** pasa aparte, y el socio persona humana la paga al 15 %. El art. 94, tercer párrafo, alcanza la ganancia neta de las personas humanas que «incluya resultados» del título VIII por esas ventas, sin excluir los que llegan por una sociedad. *Punto sin respuesta de ARCA.* En contra: el decreto, art. 157, saca del 15 % a los inmuebles vendidos por explotaciones unipersonales, pero sólo los del país (art. 99 de la ley), y el manual de FACPCE habla de «no habitualista». Las pérdidas quedan en la sociedad (art. 147).

La parte de cada socio pasa a su Ganancias personal, por CUIT, desde el papel guardado y en el año del cierre. No se copia: se calcula al abrir. Quien no tiene acceso a la sociedad ve un aviso, sin nombre ni importe.

## Comparación con declaraciones presentadas

El 24/12/2026 se comparó el cálculo con dos F.713 presentados y una planilla del estudio, de dos sociedades, a partir de los ajustes ya hechos por el estudio. Coinciden al centavo el resultado impositivo, el impuesto con el tramo del 35 %, el orden de los pagos a cuenta y el saldo de las dos declaraciones. Los datos no se guardan en el repositorio.

## Compras a monotributistas

La app calcula el tope del 2 % y del 8 % con las compras del ejercicio y suma sola el excedente. Norma y criterios: [personas humanas](ganancias-personas-humanas.md#compras-a-monotributistas).

## Lo que no hace todavía

Sucursales y sociedades controladas en el exterior, promoción, solicitud de reducción de anticipos, régimen de anticipos anterior a 12/2025 y presentación en ARCA.
