# Presentación de IVA — clasificaciones, cierre versionado y paquete para ARCA

Rama `feature/iva-exportacion-cierre` (sale de `feature/liquidacion-ajustes-credito-fiscal`, PR #32, que a su vez incluye #33).
Migración `20261107120000_vat_export_close_versions`, aditiva, aplicada en DEV el 06/11/2026 ([DEV-MIGRACION.md](DEV-MIGRACION.md)).

**Orden a main:** #33 (Tique Factura A 081) → #32 (ajustes al crédito fiscal) → esta rama (PR #34).
El PR #34 tiene base `main` para generar su Deploy Preview, así que incluye también los commits de #33 (`1989e6e`) y de #32 (`3ac69dc`, `7653d10`, `2891b98`). No se mergea antes que ellos. Diff sólo de esta etapa: `git diff 2891b98...feature/iva-exportacion-cierre`.

La aplicación **genera** los archivos, la conciliación y el resumen. **No** sube archivos a ARCA ni presenta declaraciones.

## Circuito

| Paso | Dónde | Estado |
|---|---|---|
| 1. Importar ventas y compras | Período → Importar (Libro IVA Digital TXT o descarga de Portal IVA) | Ya existía (#25, #33) |
| 2. Cargar o editar comprobantes faltantes | Ventas / Compras → Nuevo | Ya existía |
| 3. Retenciones y percepciones con su detalle del F.2051 | Retenciones/Percepciones | **Nuevo** detalle; percepción tomada de una compra |
| 4. Revisar controles y clasificar | Período → **Presentación ARCA** | **Nuevo** |
| 5. Saldos anteriores y ajustes | Liquidación → Ajustes y saldos | **Nuevo**: libre disponibilidad anterior |
| 6. Determinación | Liquidación, Excel y paquete: **un único motor** (`lib/liquidation-calc.ts`) | Ampliado |
| 7. Cerrar | Período → Cerrar | **Nuevo**: guarda una versión con el paquete |
| 8. Descargar | Presentación ARCA → borrador (abierto) o versión final (cerrado) | **Nuevo** |
| 9. Reabrir | Período → Reabrir (con motivo) | **Nuevo**: la versión queda reemplazada y auditada |

**Descargas de ARCA:** desde el 06/11/2026 también se importan, con lectores probados con muestras sintéticas que reproducen la forma de las descargas reales (ver «Descargas de ARCA»):
- Mis Comprobantes;
- percepciones de IVA.

## Fuentes oficiales (consultadas el 06/11/2026)

| Documento | URL | sha256 | Uso |
|---|---|---|---|
| Libro IVA Digital – Anexo I – Diseños de registros | https://www.arca.gob.ar/iva/documentos/libro-iva-digital-diseno-registros.pdf | `d8ea46d0…ba1571`, igual que el 03/11 | Posiciones de los TXT |
| Libro IVA Digital – Especificaciones, revisión 30/07/2025 | https://www.arca.gob.ar/iva/documentos/Libro-IVA-Digital-Especificaciones.pdf | `ce75f7d6…3a020` | Reglas de escritura (ver abajo) |
| IVA simple – Especificación de Importaciones Apertura de otros conceptos | https://www.arca.gob.ar/iva/documentos/LID-Ajustes-y-otros-conceptos-para-generar-la-DJ.pdf | `09f5db75…151e0` | Los 4 CSV |
| F.2051 – Especificación de importaciones (12/11/2025) | https://www.arca.gob.ar/iva/documentos/F2051-IVA-especificacion-de-importaciones.pdf | `cef374e0…3a823` | Retenciones, percepciones y percepciones aduaneras |
| Aplicativo IVA – Instructivo 19.0.0 (14/11/2014) | https://www.afip.gob.ar/aplicativos/IVA/documentos/dit.iva.AP_INS_IVA-19.0.0.pdf | `ad71bc6c…122dd` | Significado de «Débito Fiscal O.D.P.» |
| IVA Simple – Confección, Retenciones y percepciones, Presentación | https://www.arca.gob.ar/iva/iva-simple/ | — | Circuito y enlaces a los diseños |

**Muestras autorizadas.** Son las 3 plantillas de ejemplo de IVA Simple (`ejemplo_operaciones_cf/df/rest_df.csv`). Se leyeron, pero no están en el repositorio. Las pruebas usan datos sintéticos.

## Decisiones de interpretación

1. **«Débito Fiscal O.D.P.» es el débito de operaciones de dación en pago del Decreto 1145/09**, sólo para los beneficiarios del régimen. Así lo nombra el instructivo oficial del aplicativo de IVA: «Débito Fiscal - Operaciones dación en pago Decreto N° 1.145/09».
   - **No** se iguala al débito facturado, aunque los ejemplos del PDF y de las plantillas lo repitan.
   - Cada venta tiene la marca `dationInPayment`, que por defecto dice «no». Sólo con la marca su débito va a la columna O.D.P.
   - Sin operaciones marcadas, la columna va vacía.
2. **Encabezado de los CSV de la apertura.** El PDF no fija un encabezado. Las plantillas de IVA Simple sí lo traen, entre comillas.
   - Se escribe como en las plantillas.
   - Cada registro lleva la cantidad completa de campos del diseño; los vacíos del final se escriben, como en los ejemplos del PDF.
   - El separador de línea es CRLF y el archivo no termina en salto de línea.
   - **A verificar en la primera importación real.** Si ARCA rechazara la primera línea, quitar el encabezado: es un cambio de una línea en `lib/vat-export/iva-simple-csv.ts`.
3. **CSV del F.2051.** El diseño no prevé encabezado, así que se escriben sin él. Importes con «,» decimal; fechas en formato ISO.
4. **Tipo de operación 3 de la apertura (no gravadas o exentas, excepto exportaciones).** Lleva el exento y el no gravado del comprobante.
   - El neto al 0 % (código de operación E, N o A) **no** va acá: va como operación gravada, con su tipo de sujeto y alícuota 3. Así lo totaliza ARCA (visto el 23/12/2026).

   Las exportaciones (clase E) no integran la apertura: su total va a los conceptos a cargar en ARCA. Una venta al 0 % con otro código bloquea la exportación.
5. **Tipo de sujeto comprador.**
   - Se deriva sólo de la condición frente al IVA oficial ya registrada, cuando la correspondencia es literal: 1 → RI; 6, 13 y 16 → monotributo; 4, 5 y 15 → consumidor final, exento y no alcanzado.
   - Los demás códigos (7, 8, 9 y 10), o la condición sin dato, quedan para el estudio.
6. **Restituciones.** Las notas de crédito emitidas van a «Restitución de Débito Fiscal» y las recibidas a «Restitución de Crédito Fiscal».
   - Los importes van positivos: el signo sale del código del comprobante y nunca se invierte dos veces.
   - La restitución de crédito informa el crédito **facturado**, como manda el diseño. Si la nota de crédito tiene un crédito computable parcial, queda una advertencia.
7. **Crédito computable con prorrateo global.**
   - Libro IVA Digital, campo 21: va en cero con prorrateo global y con el computable directo en «directo y global», según las Especificaciones.
   - Los valores de la pestaña «CF Computable Global» van a los conceptos a cargar.
   - La apertura de crédito por concepto se genera aplicando el coeficiente del período a cada renglón (desde el 21/12/2026; antes bloqueaba).
     - Fundamento: el art. 13 de la Ley de IVA admite el crédito de uso indistinto en la proporción de las operaciones gravadas, sin distinguir por concepto.
     - El total es el del motor, redondeado una sola vez. Los centavos de diferencia van al renglón de mayor IVA prorrateado.
     - ARCA no publica una regla de reparto por concepto: **a verificar en la primera importación real con prorrateo**. Queda una advertencia por período.
8. **Percepciones: fuente única.** La liquidación computa sólo las retenciones y percepciones **registradas**.
   - La percepción informada en una compra (campo 12) se registra «tomándola del comprobante». El importe debe coincidir y un índice único impide registrarla dos veces.
   - Mientras no se registre, queda una advertencia: no se computa ni se duplica.
9. **Retención o percepción:** sale del tipo, que es un catálogo cerrado. La percepción aduanera sale de la naturaleza.
   - El saldo de libre disponibilidad anterior, las retenciones y las percepciones sólo cancelan el saldo técnico a favor de ARCA.
   - El excedente es saldo a favor de libre disponibilidad, distinto del saldo técnico a favor, que se traslada.

## Archivos del paquete (ZIP)

| Archivo | Formato | Si no hay datos |
|---|---|---|
| `LIBRO_IVA_DIGITAL_VENTAS_CBTE.txt` / `_ALICUOTAS.txt` | 266 / 62 posiciones, ISO 8859-1, CRLF | Se omite; el libro va sin movimientos |
| `LIBRO_IVA_DIGITAL_VENTAS_TURIVA_*` | 281 / 62 | Se omite |
| `LIBRO_IVA_DIGITAL_COMPRAS_CBTE.txt` / `_ALICUOTAS.txt` | 325 / 84 | Se omite. Si todas son B o C, va sólo la cabecera |
| `LIBRO_IVA_DIGITAL_COMPRAS_TURIVA_*` | 340 / 84 | Se omite |
| `IVA_SIMPLE_DEBITO_FISCAL.csv` | 8 campos | Se omite |
| `IVA_SIMPLE_RESTITUCION_DEBITO_FISCAL.csv` | 7 campos | Se omite |
| `IVA_SIMPLE_CREDITO_FISCAL.csv` | 5 campos | Se omite |
| `IVA_SIMPLE_RESTITUCION_CREDITO_FISCAL.csv` | 4 campos | Se omite |
| `F2051_RETENCIONES.csv` / `F2051_PERCEPCIONES.csv` / `F2051_PERCEPCIONES_ADUANERAS.csv` | 9 / 7 / 4 campos | Se omite |
| `RESUMEN.txt` | UTF-8 | Siempre |
| `CONCEPTOS_A_CARGAR_EN_ARCA.txt` | UTF-8 | Siempre |
| `LEEME.txt` | UTF-8 | Siempre |

**`RESUMEN.txt`** incluye:
- identificación: cliente, CUIT, período, versión, fecha de generación, versión del motor y huella del contenido;
- la determinación;
- la conciliación de los archivos contra el motor (débito, crédito, retenciones);
- la huella sha256 de cada archivo incluido, y los omitidos con su motivo;
- los controles.

**`LEEME.txt`** da el orden de importación en el Portal IVA.

**Borrador.** El ZIP se llama `BORRADOR_IVA_<CUIT>_<AAAAMM>.zip` y sus textos llevan el prefijo `BORRADOR_` y el aviso «NO PRESENTAR».

**Final.** El ZIP se llama `IVA_<CUIT>_<AAAAMM>_v<n>.zip`. Se genera **sólo en el cierre** y se descarga con los bytes guardados.

Se omiten los archivos vacíos porque ARCA no documenta la importación de un archivo sin registros. Cada omisión figura en el resumen.

**Reglas de escritura del Libro IVA Digital (Especificaciones):**
- importes positivos de 15 posiciones, con centavos implícitos;
- numéricos con ceros a la izquierda y texto con blancos a la derecha (la denominación se recorta a 30);
- PES con tipo de cambio `0001000000`;
- cantidad de alícuotas 0 para compras B y C;
- código de operación sólo con alícuota 0 (si no, «0»);
- una operación sin IVA lleva una alícuota 0003 con neto 0;
- despacho, emisor/corredor e IVA comisión en ceros o blancos, salvo el 063 (Liquidaciones A) sin intermediario: CUIT y denominación del informante, IVA comisión en cero (Especificaciones, Libro Compras, campo 23);
- el mismo orden de comprobantes en la cabecera y en las alícuotas.

## Conceptos que se cargan a mano en el Portal IVA

`CONCEPTOS_A_CARGAR_EN_ARCA.txt` los lista con sus valores:
- crédito fiscal por contribuciones a la Seguridad Social: Anexo I Ley 27.541 y Art. 91 Ley 27.467 (contribuciones y computable);
- saldo técnico a favor del período anterior y saldo de libre disponibilidad anterior, con su referencia;
- retenciones y percepciones: importar los CSV o validar las precargadas por SIRE/SICORE, **sin duplicar**;
- total de exportaciones;
- con prorrateo, la pestaña «CF Computable Global».

**No previstos por la aplicación:**
- pagos a cuenta;
- crédito fiscal por otros conceptos (POS, Ley 27.618);
- ajuste anual del prorrateo;
- ajustes al débito por perfeccionamiento del hecho imponible;
- débito fiscal por otros conceptos;
- restituciones por bienes usados.

## Controles (pantalla «Presentación ARCA»)

| Nivel | Ejemplos | Efecto |
|---|---|---|
| Impide importar / pendiente de revisión | Fila con error o para revisar en la vista previa | Se resuelve en la importación: no llega al período |
| Impide liquidar | Falta el coeficiente de prorrateo global | No hay liquidación ni paquete |
| Impide exportar | Venta sin actividad, tipo de operación o sujeto; compra sin concepto; código de operación faltante; denominación no ANSI; retención sin datos del F.2051 | El borrador omite el archivo afectado; el cierre guarda la versión **sin** paquete |
| Advertencia | Percepción de compra sin registrar; nota de crédito con crédito parcial; denominación recortada; moneda distinta de pesos | No bloquea |

**Clasificación por lote:**
- ventas: actividad, tomada de la ficha con nomenclador ARCA; tipo de operación; tipo de sujeto; dación en pago;
- compras: concepto del crédito;
- ambas: código de operación, sólo al 0 % o sin IVA.

El concepto de las compras se completa solo cuando hay fundamento: historial del proveedor, cuenta imputada o, si todas coinciden, actividades de ARCA de su ficha. El régimen de una percepción tomada del comprobante se completa si el agente usó uno solo con el cliente.

En la clasificación a mano, «Sin cambios» no toca el dato y «Quitar» lo vuelve a dejar pendiente. Se aplica hasta de a 500 comprobantes por vez, con `lockPeriodForWrite`.

## Cierre, versiones y reapertura

**Cierre** (OWNER, ADMIN, ACCOUNTANT, OPERATOR). En la **misma transacción** y bajo el mismo `FOR UPDATE` del período que toman todas las escrituras:
- carga el período en lotes;
- calcula con el motor único;
- arma el paquete final si no hay bloqueos;
- guarda `PeriodLiquidationVersion` con el número de versión, el actor, la versión del motor, la huella del contenido, el resumen en JSON y el ZIP con su sha256.

Ninguna edición ni importación se intercala. Una que llega durante el cierre recibe `409 PERIOD_CLOSED` o `PERIOD_BUSY`.

La transacción tiene un timeout de 40 s, inventariado como la importación. En local, cerrar 7.500 ventas tarda 1 s.

**Versión final.** Se descargan los bytes guardados en el cierre. Antes de entregarlos se verifica:
- el sha256 del ZIP;
- que la huella del contenido actual coincida con la del cierre (si no, 409).

La ficha del cliente puede editarse con el período cerrado sin alterar el paquete: su identificación al cierre queda en el resumen.

**Reapertura** (OWNER, ADMIN; nunca OPERATOR):
- el motivo es obligatorio, de 5 a 500 caracteres;
- la versión vigente queda **reemplazada**, con fecha, quién y el motivo, y se conserva con su paquete;
- el AuditLog `period.reopen` registra el número de versión y la longitud del motivo;
- un nuevo cierre genera la versión n+1.

A lo sumo hay una versión vigente por período (índice único parcial). Un período con versiones no se elimina.

## Permisos y seguridad

Cada página y API exige organización activa, módulo IVA, cliente en el alcance (si no, 404) y el rol que corresponde:
- leer y descargar: todos los roles;
- clasificar y cargar: OWNER, ADMIN, ACCOUNTANT, OPERATOR;
- cerrar: los mismos;
- reabrir: OWNER, ADMIN.

El Operador conserva su alcance por clientes asignados y no reabre.

**Tabla nueva:** RLS sin políticas y sin privilegios para PUBLIC ni para los roles anon, authenticated y service_role.

**AuditLog sin importes ni CUIT de contrapartes:**
- `invoice.classification_change`: conteo y nombres de campos;
- `vat.package.export`: modo, versión y sha256;
- `period.close` y `period.reopen`, con la versión.

## Pruebas

**Exportadores y controles.** `tests/vat-export.test.ts`, 25 casos, se verifican con lectores **independientes** del escritor:
- el lector del importador (`parseLidFile` + `buildImportPreview`) lee los TXT de ida y vuelta, todo importable y con los mismos importes;
- se controlan posiciones fijas del Anexo I, verificadas a mano;
- un parser CSV y un lector ZIP propios de la prueba (CRC con `node:zlib`) leen los demás archivos;
- se controlan los totales contra el motor, los signos de las notas de crédito, ANSI, longitudes y un ZIP determinista.

**Circuito.** `tests/integration/vat-export-close-pg.test.ts` corre contra PostgreSQL, por las rutas reales y con datos sintéticos:
- importación, clasificación (roles, alcance, otra organización, reglas por categoría y CHECK de la base);
- percepción vinculada sin duplicar (importe exacto, índice único, FK RESTRICT);
- posición con saldos anteriores;
- borrador, cierre con paquete y descarga final reproducible (bytes idénticos), contenido de los archivos leído de forma independiente;
- período cerrado sin escrituras; ficha editada sin efecto sobre lo cerrado; contenido alterado por fuera, rechazado;
- reapertura con motivo y versión 2; cierre concurrente con una clasificación;
- un período con versiones no se borra; RLS y privilegios;
- con `LID_VOLUME=1`, 7.500 ventas: cierre y paquete con 7.500 registros.

**Analizador de bloqueos:**
- las versiones sólo se escriben en las transiciones (`LIQUIDATION_VERSION_WRITE_OUTSIDE_TRANSITION`);
- el timeout del cierre está inventariado;
- la clasificación por lote es un writer inventariado.

## Límites y pendientes

**Retenciones de IVA:** se importan desde la descarga de ARCA o desde el archivo de importación del F.2051 (ver «Retenciones de IVA» más abajo). La escala de los importes sin decimales no está documentada: esas filas quedan para revisar salvo confirmación explícita.

**Formatos no generados:**
- importaciones (despacho), importación de servicios, bienes usados, liquidaciones de granos e intermediarios: no se modelan;
- rangos agrupados de comprobantes.

**Prorrateo global:** la pestaña «CF Computable Global» del Libro Compras se carga en ARCA con los importes del paquete.

**Reglas de ARCA no verificadas por la app:**
- la vigencia del régimen y la ventana de fechas de retenciones y percepciones las valida ARCA al importar;
- el código de régimen lo informa el estudio.

**Encabezado de los CSV de la apertura:** a confirmar con la primera importación real (decisión 2).

**IIBB:** sigue siendo informativo y no se congela con el cierre.

**Automatización de ARCA:** ver [AUTOMATIZACION.md](AUTOMATIZACION.md).

## Descargas de ARCA (muestras observadas el 06/11/2026, período 10/2026)

Las muestras se leyeron en un directorio aislado. No hay datos reales en el repositorio ni en las pruebas.

### Mis Comprobantes

Formato «Mis Comprobantes» en Importar, emitidos = ventas y recibidos = compras. Lector: `lib/libro-iva-import/mis-comprobantes-csv.ts`.

- **Forma observada:** el ZIP con un CSV UTF-8 sin BOM, separado por `;`, con encabezado entre comillas, salto LF, fecha `AAAA-MM-DD` y decimal `,`. Hay 28 columnas en emitidos y 30 en recibidos (documento del emisor y del receptor). Para cada alícuota, el neto y el IVA vienen en columnas separadas; además trae «Otros Tributos», «Total IVA» e «Imp. Total».
- **Impuestos incluidos:** IVA por alícuota, no gravado, exento y «Otros Tributos». **No trae percepciones de IVA separadas, código de operación ni crédito computable.**
- **Signo:** las notas de crédito vienen **positivas** (a diferencia de la descarga de Portal IVA). El signo sale del código, como en el TXT.
- **Reglas que aplica la app:**
  - el encabezado se valida exacto;
  - en recibidos, el receptor debe ser el cliente (si no, error);
  - «Otros Tributos» queda como otros tributos, con una nota: puede incluir percepciones, que no se computan hasta registrarlas;
  - el crédito computable es igual al IVA **sólo** sin prorrateo; con prorrateo, la fila queda para revisar.
- **Resultado con la muestra de octubre:**
  - emitidos: 21 filas, 19 importables y 2 para revisar (denominación vacía);
  - recibidos: 25 filas, 22 importables y 3 para revisar: tipos 18 y 63, fuera del catálogo admitido, y un total que no cierra.

### Percepciones de IVA

Archivo `Percepciones-impositivas-AAAAMM.csv`, en Retenciones y percepciones → Importar. Lector: `lib/tax-import/perceptions-csv.ts`.

- **Forma observada:** sin encabezado, `;`, LF y **8 campos**: régimen · un campo sin documentar (observado `0`) · CUIT del agente · CUIT intermediario (vacío) · fecha ISO · tipo de comprobante · número (16 dígitos, sin guion) · importe con **punto** decimal.
- **Discrepancia con el diseño de IMPORTACIÓN publicado del F.2051** (12/11/2025): ese diseño tiene **7 campos** e importe con **coma**. El lector acepta sólo la forma observada (y la coma); si el segundo campo no es `0`, la fila queda para revisar.
- **El exportador del F.2051 no se cambió:** sigue el diseño publicado mientras no haya evidencia de qué acepta el Portal IVA. También queda por confirmar el número de 16 dígitos frente al formato `99999-99999999` de la tabla para el tipo 1.
- **Reglas de la importación:**
  - con fecha fuera del período, la fila queda para revisar (la imputación según RG 5750 se carga a mano);
  - con tipo fuera de la tabla del F.2051, queda para revisar;
  - una percepción ya registrada se omite;
  - una fila repetida en el archivo es un error;
  - la confirmación vuelve a calcular todo bajo el bloqueo del período, con token y AuditLog `taxrecord.import` (sin importes ni CUIT).
- **Resultado con la muestra de octubre:** 1 percepción importable. Si se usa en septiembre, queda para revisar por la fecha: octubre no se mezcla con la conciliación de septiembre.

### Retenciones de IVA

Archivo `Retenciones-AAAAMM.csv` o el archivo de importación del F.2051, en Retenciones y percepciones → Importar → «Retenciones con certificado». Lector: `lib/tax-import/retentions-csv.ts`. Muestras observadas: dos archivos del período 09/2026.

- **Formas aceptadas** (sin encabezado, `;`, todas las filas con la misma cantidad de campos):
  - **diseño de importación del F.2051, 9 campos:** impuesto · régimen · CUIT del agente · CUIT intermediario · fecha · tipo de comprobante · número · certificado · importe;
  - **descarga de ARCA, 10 campos:** la misma secuencia con un campo sin documentar después del régimen (observado `0`, como en percepciones).
- **Validaciones:**
  - impuesto 767 o 216, y si no, error;
  - CUIT del agente (y del intermediario, si viene) con dígito verificador;
  - fecha ISO válida y dentro del período, y si no, revisar;
  - tipo de comprobante de la tabla del F.2051 y número con el formato de ese tipo, y si no, revisar;
  - certificado obligatorio;
  - importe positivo.
- **Importes sin decimales:** en las muestras no se puede saber si son pesos enteros o centavos. La fila queda **para revisar** salvo que el usuario marque «Confirmo que los importes sin decimales del archivo son pesos enteros»; la confirmación cambia el token de la vista previa.
- **Duplicados:** la clave es agente + certificado.
  - Una retención ya registrada para el cliente, en cualquier período, se omite. Eso vale entre las dos formas: el mismo certificado en el diseño y en la descarga es la misma retención. En la base, además, lo impide el índice único `TaxRecord_retention_certificate_key`.
  - Una fila repetida dentro del archivo es un error.
- **Confirmación:** reutiliza el circuito de percepciones:
  - permisos de alta, `lockPeriodForWrite` (409 si el período está cerrado u ocupado);
  - relectura bajo el bloqueo y comparación del token;
  - `createMany` con el detalle completo del F.2051;
  - AuditLog `taxrecord.import` con la forma, los conteos y la huella del archivo, sin importes, CUIT ni certificados.
- **Filas no importadas:** se muestran aparte («Pendientes (no se importan)») con su estado y motivo, y su total queda fuera del total importado. Siguen visibles después de confirmar.
- **Resultado con las muestras de septiembre** (sólo agregados):
  - el primer archivo tiene 2 filas para revisar por importe sin decimales, que pasan a 2 importables con la confirmación;
  - el segundo da duplicados después del primero, y para revisar si se usa en octubre.

## Documento 99: venta sin identificar y venta global diaria

Fuentes consultadas el 06/11/2026. Regla en `lib/arca/unidentified-buyer.ts`. La aprobación funcional del estudio no reemplaza estas fuentes.

| Fuente | Qué establece |
|---|---|
| [RG 5700/2025](https://www.argentina.gob.ar/normativa/nacional/resoluci%C3%B3n-5700-2025-413219/texto), art. 1°, vigente desde el 29/05/2025, y [RG 5866/2026](https://www.argentina.gob.ar/normativa/nacional/norma-427092/texto), art. 1° inc. f), vigente desde el 01/07/2026 | Sustituyen el inciso d) del Anexo II, A, Título II de la RG 1415. Al consumidor final se lo identifica (DNI, CUIL o CDI; CUIT si lo pide) cuando la operación es **igual o superior a $ 10.000.000**. Ninguna regula la registración global diaria. |
| [Libro IVA Digital — Especificaciones](https://www.afip.gob.ar/iva/documentos/Libro-IVA-Digital-Especificaciones.pdf) (rev. 30/07/2025), Ventas, campos 4 a 8 | El código 99 es «Sin identificar/Venta Global Diaria» y su número de documento puede ser 0. Las leyendas son «CONSUMIDOR FINAL» para la venta sin identificar y «VENTA GLOBAL DIARIA» para la registración agrupada, que lleva el primer y el último número. El monto de $ 20.932 que cita esa especificación quedó desactualizado. |
| [Libro IVA Digital — Situaciones especiales de registración](https://www.afip.gob.ar/iva/documentos/libro-iva-digital-modalidades-especiales-de-registracion.pdf), II b) a d) | La registración global diaria se admite para comprobantes **B o C** a consumidores finales por debajo del umbral, con el primer y el último número del día. Con el IVA discriminado, la registración es individual. |

**Qué admite la app.** En ventas, el documento 99 (regla DV7, ahora ALLOWED) sirve para un receptor «Consumidor Final» con comprobantes clase B o C. El usuario **elige el modo en cada carga**; nada se convierte en venta global automáticamente.
- **Individual sin identificar:**
  - un comprobante por debajo de $ 10.000.000;
  - leyenda «CONSUMIDOR FINAL»;
  - documento 0;
  - sin rango.
- **Venta global diaria:**
  - sólo facturas B o C, sin notas de crédito ni de débito;
  - primer y último número del día;
  - leyenda «VENTA GLOBAL DIARIA»;
  - confirmación expresa de que cada comprobante del rango es menor al umbral (la app no puede verificarlo con el total del día: queda como validación parcial).

**Qué se rechaza:**
- el 99 en compras, en clase A, M, E o T, o con un receptor que no es consumidor final;
- un número de documento distinto de 0;
- una fecha anterior al 29/05/2025, porque el umbral histórico no se verificó;
- una venta individual desde $ 10.000.000;
- un rango sin documento 99;
- un comprobante o un rango que se superpone con otro del mismo tipo y punto de venta, en cualquier período del cliente (409).
  - Para que no entren dos cargas simultáneas, el control se repite dentro de la transacción, bajo el bloqueo de la fila Client (después del Period).
  - La importación de ventas también lo hace: una fila dentro de un rango queda para revisar, y al confirmar se vuelve a leer bajo el mismo bloqueo.
  - La prueba concurrente en PostgreSQL falla sin ese control (201/201).

**En las otras etapas:**
- **Exportación:** los mismos controles bloquean el TXT (UNIDENTIFIED_BUYER y NUMBER_RANGE). El TXT lleva 99, número 0 y el rango en los campos 4 y 5.
- **Importación:** un 99 que no cumple las reglas queda para revisar. Los rangos agrupados siguen para revisar al importar: se cargan como venta global diaria.

## Consulta de CUIT en ARCA en ventas y compras

El alta, la edición manual y la corrección de importados ofrecen «Consultar CUIT en ARCA» **sólo con documento 80 y un CUIT válido**. Con otro documento la consulta no se muestra.

**Servicio.** Reutiliza `POST /api/arca/cuit-lookup`, el mismo de la ficha de clientes, con sus mismos permisos (alta, módulo ARCA_PADRON), cupos por perfil, estudio y certificado, y auditoría mínima. La consulta no crea ni modifica clientes y no guarda la respuesta.

**Qué propone.** Sólo la denominación. Si el formulario ya tiene otra, reemplazarla exige marcar la confirmación: nunca se pisa en silencio. No se toca la ficha del cliente del estudio.

**Condición frente al IVA: no se deduce.** El manual oficial del padrón (ws_sr_constancia_inscripcion v3.4, 02/05/2023) informa impuestos, régimen y categoría de monotributo, pero no define su correspondencia con la tabla «Tipos de responsables». Se muestran como información y el usuario elige la condición.

**Pruebas.** Se hicieron con respuestas sintéticas (`tests/invoice-counterparty-lookup.test.ts`), sin credenciales: la Preview de DEV no tiene la consulta a ARCA configurada y muestra «Consulta ARCA no configurada».

## Comprobantes con importe sólo exento en la lista

**Qué se revisó.** Una factura A y la nota de crédito A que la anula, importadas desde Mis Comprobantes con todo el importe en «Imp. Op. Exentas». La revisión, en solo lectura y autorizada, se hizo el 07/11/2026 sobre un par real. Los datos reales no se copian al repositorio.
- Lo guardado coincide con el origen: el importe está en **exento**, sin neto gravado, IVA ni líneas de alícuota.
- El par se compensa en el exento, porque la nota de crédito resta por su código.
- No genera débito y la base de IIBB es 0.
- No se recalculó el IVA ni se dedujo nada de la condición del emisor. Sin diferencia con el origen, no se propone ninguna corrección de datos.

**Problema de presentación, corregido.** La columna «Neto» de la lista suma sólo el neto gravado y el sin discriminar, así que mostraba neto e IVA en 0 con un total distinto de 0, sin explicación. Ahora la lista muestra, con signo, el exento, el no gravado, las percepciones, los impuestos internos y los otros tributos, y aclara que integran el total. Lo reproducen con datos sintéticos `tests/invoice-list-view.test.ts` y `tests/mis-comprobantes-and-perceptions.test.ts`.

**Pendiente.** Si la descarga no trae código de operación, la exportación lo pedirá (control «falta el código de operación»). No se completa automáticamente.

## Evidencia y validación

- Smoke en la Deploy Preview, separado por interfaz y por API, con metadatos de Netlify: [SMOKE-PREVIEW.md](SMOKE-PREVIEW.md).
- Procedimiento para validar que ARCA acepte los archivos, sin presentar: [VALIDACION-ARCA.md](VALIDACION-ARCA.md).
- **Huella del contenido.** Usa un esquema versionado (`v1`, con campos explícitos). Las versiones cerradas antes de `v1`, sin `summary.hashScheme`, se verifican con el esquema `v0`, que se conserva sin cambios.

## Recorrido del Portal IVA (relevado el 21/12/2026)

Sale de la grabación de una presentación real del 11/2026, sin prorrateo. Sólo se anota la estructura: la grabación no va al repositorio. Los tres CSV de la apertura y los TXT del paquete se importaron sin errores, con encabezado incluido.

| Paso | Pantalla | Acciones |
|---|---|---|
| 1 | `siapweb.cloud.afip.gob.ar/iva` · Nueva declaración | «Registración y declaración» → INGRESAR |
| 2 | `liva…/verVentas.do` | IMPORTAR → Importar Archivos: CBTE y ALICUOTAS, comprobantes previos y moneda. Historial de Importaciones hasta «Procesada» |
| 3 | `liva…/verCompras.do` | Igual que ventas |
| 4 | `liva…/menuAjustes.jsp` y `verAjustesCredito.do` | Crédito por contribuciones de Seguridad Social, con punto decimal → GUARDAR |
| 5 | `verInfoAdicional{CreditoFiscal,RestCreditoFiscal,DebitoFiscal,RestDebitoFiscal}.do` | IMPORTAR CSV → GUARDAR → CONTINUAR. Los totales en rojo no coinciden con los comprobantes |
| 6 | `liva…/verVistaPrevia.do` | **FINALIZAR REGISTRACIÓN Y CONTINUAR presenta el Libro IVA**, sin otra confirmación |
| 7 | `siapweb-f2051…/#/datosIniciales` → `#/declaracion.container` | Cinco tarjetas: débito y crédito, retenciones y percepciones, pagos a cuenta, administración de saldos, determinación |
| 8 | `#/retencion`, `#/impositivas` | IMPORTAR DESDE ARCA / IMPORTAR CSV |
| 9 | `#/saldoLibrePerAnt` | Saldo de **libre disponibilidad**, con coma decimal. El saldo **técnico** anterior no va acá: ARCA lo traslada solo |
| 10 | `#/determinacionImpuesto` | Lectura para el cotejo |
| 11 | `#/vistaPrevia` | PRESENTAR → «Presentar declaración jurada» → ACEPTAR |
| 12 | `#/resultado` | DESCARGAR ACUSE y DESCARGAR FORMULARIO. GENERAR VEP queda fuera del alcance |

- **Límite de la etapa 1:** el F.2051 se habilita recién después de presentar el Libro IVA (paso 6). Sin presentar nada, la carga llega hasta la vista previa del libro.
- **Cotejo:** ARCA suma al débito la restitución de crédito por notas de crédito recibidas. La app la resta del crédito. El saldo es el mismo: hay que comparar con la misma presentación.

## Carga automática en el borrador (PRE-01, etapa 1)

Botón «Cargar y comparar, sin presentar» de la pantalla Presentación ARCA. Sólo OWNER o ADMIN.

- **Orden:** cargar, presentar en Portal IVA y cerrar el período con el PDF presentado. La carga sale del período sin bloqueos, abierto o cerrado. Si el contenido cambia después, la pantalla pide volver a cargar.
- **Qué carga:** libros de ventas y compras (reemplaza los comprobantes ya incluidos, en pesos), contribuciones a la Seguridad Social y los CSV de la apertura.
- **Qué coteja:** cantidad de comprobantes de cada libro, Total del Débito Fiscal y Total del Crédito Fiscal. Si una cantidad no coincide, se detiene antes de la apertura.
- **Qué no hace:** no presenta, no elimina comprobantes del borrador, no descarta borradores de otro período y no toca rectificativas. Un bloqueo anula los clics en «Finalizar registración…» y «Presentar».
- **Prorrateo global (21/12/2026):** pestaña «CF Computable Global» del Libro Compras (`verComprasCreditoFiscalComputableGlobal.do`). Carga asignación directa, prorrateo, no computable global y computable a restituir con punto decimal, GUARDAR, y coteja el «Computable Global» que calcula ARCA. Mismas fórmulas que el LEEME.
- **TurIVA de ventas (21/12/2026):** pestaña «Ventas por TurIVA» del Libro Ventas (`verVentas.do?t=32`: se la reconoce por la dirección, los rótulos son los mismos que en la general); misma importación que el libro general. El IVA de esas ventas se suma al crédito esperado de la vista previa («Operaciones que generan Crédito Fiscal por TurIVA»).
- **No admite todavía:** compras TurIVA (la pestaña no se vio con datos). Sin verificar contra ARCA real: los selectores de las dos pantallas nuevas salen de la grabación; si no coinciden, la carga se detiene sin presentar.
- **Código:** `lib/arca-sync/filing-browser.ts` (robot), `filing-plan.ts` (qué se carga y totales esperados), `filing.ts` (corridas), tabla `ArcaFilingRun`.
- **Sin verificar contra ARCA real:** la opción «Pesos Argentinos» de la importación, que no se vio desplegada en la grabación. Si no aparece, la carga se detiene sin importar.

## Presentar IVA completo (PRE-01, etapa 2)

Botón «Presentar IVA completo», aparte de «Cargar y comparar, sin presentar». Requiere habilitar el cliente (apagado por defecto) y una única confirmación de un OWNER o ADMIN. Definido por el usuario el 22/12/2026.

- **Recorrido, en una sola sesión:** carga el Libro IVA y lo compara. Si todo coincide al centavo, lo presenta. Sigue con el F.2051: retenciones, percepciones, saldo de libre disponibilidad y determinación. Si todo coincide, vuelve a leer la vista previa y presenta la declaración, aunque dé saldo a pagar. **Nunca genera el VEP.**
- **Si algo difiere, se detiene ahí.** Con el Libro ya presentado, la declaración queda en borrador en ARCA: se retoma desde la app o se termina a mano. Un importe de la determinación que la app no calcula (pagos a cuenta, reducciones) cuenta como diferencia.
- **Doble control:** el servidor recalcula lo esperado y verifica cada renglón antes de reservar cada clic (`comparisonMatches`). Si el período o la habilitación cambiaron, no reserva.
- **Un solo clic por parte:** `clickReservedAt` se guarda antes de cada clic, único por período y acción (`BOOK`, `F2051`). Desde ahí la parte es `VERIFY_IN_ARCA` y pasa a `SUBMITTED` sólo cuando ARCA lo confirma en pantalla. Nada se reintenta.
- **Percepciones:** si ARCA ya muestra el total de la app no se tocan. Si no, se importa el CSV del paquete, que reemplaza las que haya; ARCA puede descartar filas sin avisar, por eso se vuelve a leer el total.
- **Primera corrida real (22/12/2026):** presentó el Libro IVA. Se detuvo en la declaración, al adjuntar el CSV de percepciones: «Adjuntar» no abrió el selector como se suponía. Ahora se carga directo en el campo de archivo, con el selector como alternativa.
- **Segunda corrida real (22/12/2026):** adjuntó el CSV y se trabó en «IMPORTAR» del cuadro, que no es un `<button>`. Los botones de la declaración se buscan por su texto exacto. Después de importar, el robot sale a «Retenciones» y vuelve a «Percepciones impositivas»: así ARCA muestra lo importado (indicado por el usuario y visto en su grabación).
- **Primera presentación real completa (22/12/2026):** Libro IVA y declaración, con los 12 renglones iguales al centavo. Aduaneras todavía no se vio con datos.
- **Retomar la declaración** («Continuar con la declaración jurada», PRE-13): aparece con el Libro confirmado por ARCA y la declaración sin presentar. Portal IVA → Nueva declaración jurada → período → tarjeta «Declaración · Estado BORRADOR» → CONTINUAR, y sigue el mismo recorrido, con las mismas condiciones al centavo. No vuelve a cargar el Libro. Al lado está ELIMINAR: el robot lo tiene bloqueado. Si la tarjeta no dice BORRADOR (por ejemplo, porque ya se presentó a mano), se detiene. Corre como `action: "F2051"`, sin migración.
- **Vista previa:** ARCA rotula las percepciones como «Total de retenciones, percepciones y pagos a cuenta neto de restituciones», distinto de la determinación. Se aceptan los dos.
- **Reducción del saldo técnico (Ley 27.618, art. 12):** se coteja con la que calcula la app; ver la sección siguiente.
- **Acuses:** se descargan al final de la misma corrida; ver «Acuses y formulario».

## Reducción del saldo técnico (Ley 27.618, art. 12)

Para quien dejó el Monotributo. Norma: segundo artículo sin número a continuación del art. 21 del Anexo de la Ley 24.977, incorporado por el art. 12 de la Ley 27.618.

- **Cálculo** (`lib/liquidation-calc.ts`): 50 % el primer año, 30 % el segundo y 10 % el tercero, sobre débito − crédito del mes si es positivo, antes de restar el saldo técnico anterior. Coincide con lo que mostró IVA Simple en la grabación del 22/12/2026. Empieza en enero del año siguiente a la exclusión o renuncia.
- **Cómo saber si corresponde:** ARCA la otorga a pedido. La prueba es el renglón «Reducción del saldo técnico» de IVA Simple con importe. La **caracterización 519** del Sistema Registral también la confirma (código tomado de una fuente profesional), pero el 22/12/2026 el padrón (`getPersona_v2`) no la trajo para un contribuyente al que IVA Simple sí le aplicó el 50 %: su ausencia no descarta el beneficio.
- **Ficha del cliente** (`Client.vatReductionFirstYear`): «Consultar en ARCA» muestra las caracterizaciones recibidas y sugiere el año siguiente al alta en IVA; sólo lo preselecciona si figura la 519. Si el alta en Autónomos es de otro año, no sugiere. Siempre lo confirma el usuario; vacío es «No aplica».
- **Períodos cerrados:** conservan el porcentaje con que se cerraron. Cambiar la ficha sólo afecta a los abiertos.
- **Asiento de IVA:** la reducción va al Haber en la cuenta con el uso «Reducción de IVA (Ley 27.618, art. 12)». Los planes nuevos lo traen en Otros ingresos; en los existentes hay que asignarlo.

## Presentación y descargas (relevado el 21/12/2026, PRE-01 etapas 2 y 3)

Grabaciones del cierre de un 11/2026 real. Sólo se anota la estructura.

| Paso | Pantalla | Acciones |
|---|---|---|
| 1 | `liva…/verVistaPrevia.do` | FINALIZAR REGISTRACIÓN Y CONTINUAR presenta el Libro IVA. Queda en la misma URL con DETALLES, XML, ACUSE y PRESENTACIÓN; ACUSE baja `acuse_presentacion_libro_iva_<cuit>_<n>_<transacción>.pdf` |
| 2 | `siapweb-f2051…/#/declaracion.container` | «Original - Borrador». Cuatro tarjetas y CONTINUAR |
| 3 | `#/vistaPrevia` | PRESENTAR abre el diálogo «Presentar declaración jurada» (CANCELAR / ACEPTAR) |
| 4 | `seti.afip.gob.ar/setiweb/#/presentacion/ticket?nroTransaccion=…` | Acuse de recibo: formulario 2051, período, número verificador, cantidad de registros, fecha y hora, transacción, código de control y MD5. Se guarda con «Guardar como» |
| 5 | `siapweb-f2051…/#/report.comprobante` | «Original - Presentada». Botón de impresora: el formulario como PDF |
| 6 | `siapweb.cloud.afip.gob.ar/iva/#/anteriores` | «Declaraciones juradas presentadas»: Libro IVA → CONSULTAR (vuelve a la vista previa del paso 1 con sus descargas) y Declaración Jurada de IVA → CONSULTAR |

**Qué falta implementar (para continuar):**

1. **Etapa 2, presentar:** hecha, ver «Presentar IVA completo».
2. **Etapa 3, guardar:** hecha para lo que presenta la app, ver «Acuses y formulario».
3. **Guardas:** revisar antes si la DDJJ ya figura en `#/anteriores` (no presentar dos veces); sin reintento automático después del clic en FINALIZAR o ACEPTAR; CAPTCHA o MFA → frenar; auditoría `vat.filing.submit`; sin importes ni CUIT en los registros.

## Acuses y formulario (PRE-01, etapa 3)

Con la declaración confirmada por ARCA, el robot sigue en la misma sesión y guarda tres PDF en `ArcaFilingReceipt`, uno de cada tipo por período:

| Tipo | De dónde sale |
|---|---|
| `F2051` | DESCARGAR ACUSE: pestaña nueva (paso 4), guardada con `page.pdf()` |
| `FORM` | DESCARGAR FORMULARIO: paso 5, guardado con `page.pdf()` |
| `BOOK` | Paso 6 → Libro IVA → fila «DJ Original» del período → vista previa → ACUSE (archivo de ARCA) |

- **Controles:** cada pantalla debe mostrar el CUIT y el período presentados; si no, ese PDF no se guarda. El servidor exige la corrida vigente, esa parte en `SUBMITTED`, firma `%PDF-` y hasta 4 MB.
- **Una falla no cambia lo presentado:** cada descarga es independiente, no se reintenta y tiene 3 minutos en total. Lo que falte se baja a mano de Portal IVA. RECTIFICAR, ELIMINAR y «Generar VEP» siguen bloqueados.
- **Cierre del período:** con el formulario guardado, el cotejo del cierre carga solo su huella y los saldos que ARCA mostró en la determinación. Elegir un PDF a mano lo reemplaza.
- **Descargar después** («Descargar comprobantes de ARCA», PRE-22): aparece si la app presentó la declaración y falta algún PDF. Vuelve a abrir la corrida `F2051` ya `SUBMITTED`: el servidor no le puede reservar un clic que presente y al terminar conserva su cotejo y su captura. Sin migración. Auditoría `vat.filing.receipts`. No sirve para lo presentado fuera de la app. Baja sólo los que faltan (PRE-25). Portal IVA recién abierto muestra «Iniciando autenticación» y al terminar vuelve al inicio, aunque ya se haya pedido la lista: el robot espera el encabezado con el CUIT y, si las tarjetas no aparecen, vuelve a pedirla hasta tres veces.
- **Listas de lo presentado (relevadas el 22/12/2026):** `#/livas.anteriores` tiene hoja y ojo por fila; `#/declaraciones.anteriores` tiene hoja (acuse, pestaña nueva), ojo (ver), PDF (formulario, misma pestaña), `$` (VEP) y RECTIFICAR. El robot exige esa cantidad exacta de íconos; si no, omite el PDF. «$» también queda bloqueado. La fila se busca por la celda del período: la fecha de presentación contiene el mes siguiente.
- **Primera descarga real (22/12/2026):** bajaron el acuse y el formulario de la declaración. El acuse del Libro IVA no (`receipt-list-cards`): el formulario sale de Portal IVA y, al volver por la dirección, la lista no aparece. Desde PRE-23 el robot abre otra vez el servicio antes de buscarlo; falta verlo contra ARCA real.

## Aviso al cliente (PRE-24)

«Enviar al cliente» (titular o administrador) muestra el mensaje y, al confirmarlo, lo deja en `ClientDispatch` con los comprobantes en un solo PDF. ARCA protege los PDF del Libro IVA contra modificaciones: esos van aparte, sin tocarlos (PRE-26); con más de un archivo se guarda un ZIP, que Dero Gestión abre para mandar un mail con todos los PDF y un mensaje de WhatsApp por archivo (cada uno cuenta para el tope diario). Está en «Presentación ARCA» (IVA) y en la liquidación de Ingresos Brutos.

- **IVA:** sólo con lo que presentó la app. Exige acuse y formulario de la declaración; agrega el acuse y el F.2083 del Libro si están. La vista previa del Libro se guarda, pero no se envía. Con saldo a pagar informa el importe y el vencimiento calculado; no espera al VEP.
- **IIBB:** el usuario elige el PDF presentado. Se controla CUIT y período con el mismo lector del cierre (`lib/filing-pdf.ts`). Si los saldos no se leen, usa «DDJJ presentada» de la posición de IIBB (una sola jurisdicción).
- **Quién envía:** Dero Gestión, en la Mac del estudio (`avisos.py`), con su Gmail y su WhatsApp. Usa `POST /api/internal/dero/envios` con la misma firma que las facturas: `next` → lo guarda → `take` → envía → `result`. Busca la ficha por CUIT. La app no guarda claves ni datos de contacto; muestra el destino que informa Dero Gestión.
- **No duplicar:** un solo envío abierto por período e impuesto (índice único); Dero Gestión anota cada canal antes de enviarlo y, si se corta, no lo repite: lo informa. Repetir un envío pide confirmación.
- **Límite:** repetir manda por los dos canales, aunque uno haya salido bien.

## Ingreso directo a ARCA (PRE-27)

El botón «ARCA» del buscador y de la lista de clientes, y «Entrar a ARCA» en la ficha, abren el portal de ARCA en otra pestaña con la clave guardada del cliente. Aparece sólo si hay clave guardada.

- **Quién:** titular, administrador y operador (el operador, sólo en sus clientes asignados). Contador y sólo lectura, no (`ROLES_ARCA_LOGIN`).
- **Cómo:** el servidor inicia la sesión (`lib/arca-sync/portal-pass.ts`) y el navegador recibe sólo los campos firmados que ARCA emite para entrar al portal. La clave no sale del servidor ni se muestra. Sólo se aceptan los hosts exactos de ARCA.
- **Un intento:** si ARCA rechaza la clave, no se vuelve a probar hasta que se cambie en la ficha. Si pide cambiarla o una verificación adicional, se informa y se ofrece el ingreso manual; nunca se resuelve un captcha.
- **Auditoría:** `client.arca_login` guarda quién, qué cliente, cuándo y el resultado, más una huella del sobre cifrado. Nunca la clave ni el pase.
- **Empresas:** se entra con el CUIT de la persona administradora y la empresa se elige adentro. ARCA comparte la sesión entre pestañas: un cliente por vez.
- **Sin confirmar:** sólo se relevó la primera pantalla pública del ingreso. La de la clave y el pase final son un supuesto hasta el primer ingreso real; si no coinciden, el registro `[arca-login]` deja la estructura de la pantalla, sin valores.
