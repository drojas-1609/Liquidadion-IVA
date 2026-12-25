# Ganancias de sociedades (GAN-02)

Fuentes consultadas el 24/12/2026: [ley, t.o. 2019](https://servicios.infoleg.gob.ar/infolegInternet/anexos/330000-334999/332890/texact.htm), [decreto 862/2019](https://servicios.infoleg.gob.ar/infolegInternet/anexos/330000-334999/332991/texact.htm), [escalas de ARCA](https://www.arca.gob.ar/gananciasYBienes/ganancias/personas-juridicas/determinacion/escala.asp) y [manual del F.713](https://www.arca.gob.ar/gananciasYBienes/documentos/Manual-GPJ.pdf). Código en `lib/income-tax/company*.ts`.

## Cálculo

- **Punto de partida:** resultado del ejercicio según el libro ajustado. Se suma el impuesto registrado (art. 92 inc. d) y se saca el ajuste por inflación contable, que es la diferencia con el libro histórico.
- **Escala** (art. 73): la del **año de inicio** del ejercicio. Cargadas: 2024 a 2027. Cada año hay que agregar la nueva.
- **Ajuste por inflación impositivo** (arts. 105 a 108): sólo si el índice acumuló más del 100 % en 36 meses. Se usa la serie de FACPCE, que sigue al IPC nacional desde 2017.
  - *Estático:* activo menos pasivo computables al cierre anterior, según la apertura histórica. Bienes de uso e intangibles no se computan. Tampoco, salvo que el estudio lo cambie: acciones y fondos comunes (inc. a, punto 7), pagos a cuenta de Ganancias, incluido el impuesto a los débitos y créditos (punto 16), y el propio impuesto a las ganancias, que no es una provisión admitida (inc. b). Se reconocen por el nombre de la cuenta. Quedan para revisar esas cuentas, las demás inversiones, las previsiones, los honorarios de directores y los saldos con partes relacionadas.
  - *Dinámico:* la app propone compras de bienes de uso y movimientos del patrimonio neto; el estudio los confirma.
- **Honorarios de directores y socios administradores** (art. 91 inc. i; decreto, art. 222): hasta el 25 % de la utilidad contable después del impuesto determinado, o $ 12.500 por persona. Como el impuesto depende del tope, se repite el cálculo hasta que coinciden. No se aplica el aumento del 40 % o 60 % del monto fijo. La utilidad se toma del libro ajustado cuando la norma contable vigente exige presentar los estados así (criterio del titular y respuesta de AFIP en el Espacio de Diálogo del 2/5/2019), y **antes de restar los honorarios**: si ya figuran como gasto, se suman. La ley y el decreto no lo aclaran; lo resolvió la CNACAF, Sala I, en [«Papel Prensa»](https://mrconsultores.com.ar/wp-content/uploads/2024/12/11-Ganancias.-Honorarios-del-Directorio.-Tope.pdf) (27/05/2025, confirma al Tribunal Fiscal; antes, «Egon Zehnder» y «Eastel»), y así lo hacen los papeles del estudio. **Riesgo:** el Fisco sostuvo lo contrario en esos casos. No se encontró un fallo de la Corte sobre el punto ni se leyó el texto completo de la sentencia de Cámara.
- **Donaciones** (art. 85 inc. c): hasta el 5 % de la ganancia neta.
- **Pérdidas** (art. 25): cinco años, primero la más vieja. Se actualizan por IPC las de ejercicios iniciados desde 2025; la app lo reconoce por el cierre (12/2025 en adelante), que puede fallar en ejercicios irregulares.
- **Amortización** (arts. 87, 88 y 93): se propone la diferencia por IPC de los bienes de uso comprados desde 2018. No aplica el tope de autos (art. 92 inc. l).
- **Impuesto a los débitos y créditos:** no genera saldo a favor; el sobrante pasa a otros períodos. Lo que se toma como pago a cuenta no se deduce ([decreto 380/2001, anexo, art. 13](https://servicios.infoleg.gob.ar/infolegInternet/anexos/65000-69999/66561/texact.htm), y [ley 27.264, art. 6](https://servicios.infoleg.gob.ar/infolegInternet/anexos/260000-264999/263953/texact.htm), para MiPyMEs). Si el crédito cargado supera lo que los libros llevaron al activo en el ejercicio, la app avisa y propone sumar la diferencia, hasta el gasto registrado. No sabe si una parte viene de otro ejercicio: lo decide el estudio. Reconoce las cuentas por el nombre.

## Anticipos

Fuentes consultadas el 24/12/2026: [RG 5211/2022, texto actualizado](https://biblioteca.afip.gob.ar/search/query/norma.aspx?p=t:RAG|n:5211|o:3|a:2022|f:24/06/2022), [RG 5685/2025](https://biblioteca.arca.gob.ar/search/query/norma.aspx?p=t:RAG|n:5685|o:9|a:2025|f:29/04/2025) y [RG 3077/2011, art. 6](https://servicios.infoleg.gob.ar/infolegInternet/anexos/180000-184999/181103/norma.htm). Código en `lib/income-tax/company-advances.ts`.

- **Cantidad y porcentaje** (arts. 2 y 3): 9 anticipos del 11,11 %, iguales para PyMEs y para el resto, en ejercicios que cierran desde 12/2025 (RG 5685, art. 3). El régimen anterior no se calcula: ahí se carga el total.
- **Base** (art. 3 inc. a): impuesto del ejercicio anterior menos retenciones y percepciones. **No** se restan el impuesto a los débitos y créditos, los anticipos ni el saldo a favor. Sale del papel guardado del ejercicio anterior; se puede reemplazar por la de la declaración presentada o por la estimada, si se pidió la reducción (arts. 8 a 16). Los demás conceptos que admite la norma (promoción, combustibles, impuestos pagados en el exterior) se restan a mano.
- **Vencimiento** (arts. 4 y 5): todos los meses desde el siguiente al de la declaración, que vence el quinto mes después del cierre. Día 13 para CUIT terminados en 0 a 3, 14 para 4 a 6 y 15 para 7 a 9, con corrimiento por feriados. Si falta el calendario del año, la fecha dice «estimada».
- **Mínimo** (art. 6): $ 2.500 por anticipo.
- **Cancelación:** pago, saldo a favor anterior o impuesto a los débitos y créditos (decreto 380/2001, anexo, art. 13). La suma pasa a «Anticipos pagados» de la declaración. La app avisa si el saldo a favor usado supera el del ejercicio anterior, o si el impuesto a los débitos usado supera lo registrado en los libros.
- **Ejercicios irregulares** (anexo): no se calculan. Si el irregular es el anterior, la base proporcionada se carga a mano.

## Sociedades simples

Sección IV de la LGS (arts. 53 inc. b y 54): no pagan el impuesto; todo el resultado, ganancia o pérdida, se reparte según la participación cargada. Los retiros y sueldos tomados como gasto se suman a la parte de quien los cobró (art. 92 inc. b). Si optaron por el art. 73 inc. a) punto 8, tributan como sociedad de capital.

La parte de cada socio pasa a su Ganancias personal, por CUIT, desde el papel guardado y en el año del cierre. No se copia: se calcula al abrir. Quien no tiene acceso a la sociedad ve un aviso, sin nombre ni importe.

## Comparación con declaraciones presentadas

El 24/12/2026 se comparó el cálculo con dos F.713 presentados y una planilla del estudio, de dos sociedades, a partir de los ajustes ya hechos por el estudio. Coinciden al centavo el resultado impositivo, el impuesto con el tramo del 35 %, el orden de los pagos a cuenta y el saldo de las dos declaraciones. Los datos no se guardan en el repositorio.

## Lo que no hace todavía

Fuente extranjera, promoción, quebrantos específicos, tope de autos y de gastos de representación, retenciones de la sociedad simple a los socios, solicitud de reducción de anticipos, régimen de anticipos anterior a 12/2025 y presentación en ARCA.
