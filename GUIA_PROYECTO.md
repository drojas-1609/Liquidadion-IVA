# Dero Company Gestión · Guía de diseño y continuidad

Actualización del 20/12/2026 · Repositorio drojas-1609/Liquidadion-IVA · Base revisada en GitHub `main` en `acce3bb` (#178). El estado de producción se verifica por separado.

## Retomar en cinco minutos

1. Leer esta guía, el README y la sección pertinente de APRENDIZAJES.md. Las notas históricas pueden describir decisiones reemplazadas. Rige la regla actual del estudio sobre Portal IVA.
2. Revisar `git status --short --branch`, `git log -5 --oneline`, diferencias locales y PR abiertos. Conservar trabajo ajeno. Comparar con el último registro de esta guía antes de tocar código.
3. **Próxima tarea**. PRE-01, presentación automática de IVA en ARCA (plan aprobado el 20/12/2026). Etapa 1 fusionada (#181, 55adad5), DEV y PROD con la migración 80 (carga del Libro IVA hasta la vista previa, sin presentar). Falta la primera corrida real, que lanza el titular. Prorrateo global y TurIVA esperan una grabación. Ver la sección «P1 · Presentación automática de IVA en ARCA».
4. Al cambiar de herramienta, subir el avance a una rama compartida, registrar el último commit funcional y pasar el nombre de la rama. Los cambios locales sin subir no viajan entre equipos. Si el editor no abre esta guía automáticamente, pedirle «Leé GUIA_PROYECTO.md, revisá el estado de Git y retomá la primera tarea pendiente sin pisar cambios».
5. Al iniciar y después de cada avance, actualizar la bitácora del final y la sección afectada. Incluir la guía en el mismo commit. Separar diseñado, implementado, probado, fusionado y verificado en producción. Una captura, un test local o un PR abierto no acreditan despliegue.

## Qué se observó

| Grabación y minuto aproximado | Recorrido | Decisión para Dero |
|---|---|---|
| 15/12 19.26 · 00.18–01.10 | Selección de fuente y libro, exclusión de emitidos propios, agrupación opcional, aviso de duplicados y sugerencia de cuenta | Permitir ventas, compras o ambas y explicar qué se omitió. Conservar comprobantes individuales y su procedencia |
| 15/12 19.29 · 01.00–02.23 | Historial de descargas, posición de IVA y asistente de presentación | Poder volver al resultado por período, separar saldos, retenciones, percepciones y pagos |
| 15/12 19.29 · 03.40–04.34 | Pendientes de varios clientes, sugerencias contables y automatizaciones | Bandeja del estudio con filtros, permisos y acceso a la fila original |
| 16/12 00.47.53 · 00.00–00.22 | Calendario del estudio, tablero del cliente, Impuestos → Sifere Web DDJJ → Sifere Web, selector de CUIT de COMARB y menú | Conservar cliente y mes visibles. Verificar representado en destino. La grabación no identifica el mecanismo de autenticación |
| 00.44–01.51 | Actividades a nivel país, consulta de facturación en Aconpy, deducciones automáticas en SIFERE, detalle por jurisdicción | Mostrar datos de carga y su fuente juntos. Conciliar antes de sumar deducciones |
| 02.08–03.15 | Cierre bloqueado por total país distinto de la suma de bases, edición de actividad y advertencia sobre ingresos jurisdiccionales | Validar ambos niveles antes de exportar y enlazar cada diferencia al campo editable |
| 03.37–06.39 | Consulta del cuadro desplegado en Aconpy y regreso a SIFERE | Dar acceso a copiar importes por concepto, con la jurisdicción siempre visible |
| 07.00–07.47 | Santa Cruz, ingresos y liquidación final con botón de cierre disponible | Mostrar control final y mantener la decisión de cerrar en manos del operador. No se observó constancia de presentación |

El acceso denegado a reintegros de retenciones agropecuarias corresponde, según el estudio, a un servicio que no aplica al cliente observado. No atribuirlo a una falla de Aconpy. Configurar aplicabilidad por cliente. Si se desconoce, mostrar «Verificar permiso» y conservar la respuesta depurada. No convertir todo acceso denegado en «Sin datos».

## Diseño funcional

Mantener el estilo oscuro de Dero y la navegación lateral. En cada pantalla mostrar cliente, período, estado de cierre y última actualización. Al volver de una revisión conservar filtros y posición. Los errores deben indicar qué quedó guardado, qué falta y una acción concreta. Usar texto además del color, importes alineados, formato argentino y fechas locales. Separar la experiencia del estudio del portal de facturación del cliente.

| Área | Punto de partida en Dero | Mejora o control para verificar |
|---|---|---|
| Estudio y clientes | Dashboard, clientes, ficha con varios teléfonos y correos (CLI-159), usuarios y auditores | Calendario por responsable, vencimientos, tareas y fallos por cliente. Evaluar alertas fiscales, planes y domicilio electrónico según fuentes disponibles |
| Ventas y compras | Comprobantes, importación, contrapartes, reglas de cuentas | Buscar por documento y comprobante, sugerir cuenta y actividad, explicar conflictos, volver a procesar una sola fila |
| IVA | Libros, liquidación, presentación, datos iniciales. Arrastre de saldos a favor (#174). Clasificación automática de ventas (#175) y del concepto del crédito de compras (#178) | Ver origen del crédito, saldos anteriores, diferencias y acuse. Evitar doble cómputo entre fuentes. Presentar en ARCA desde la app (PRE-01) |
| IIBB local y CM | Liquidación, actividades, ventas CM, deducciones | Resumen por jurisdicción, detalle expandible, validación país y asistencia SIFERE. Mantener liquidación guardada al navegar |
| Tesorería | Extractos, conciliación, cobranzas y pagos. BAN-158 local incorpora tarjeta de crédito Mercado Pago separada de la billetera. BAN-FISCAL en producción computa retenciones y percepciones identificadas en pesos con respaldo de extracto y cruce posterior con el organismo | Rastrear original y Excel, moneda, cotización, comisiones e impuestos. Probar parciales, varias facturas, anticipos, NC y efectivo sin duplicar asientos |
| Contabilidad | Plan, diario, saldos, ejercicios, bienes, inversiones, ajuste por inflación y estados | Navegar desde saldo a asiento y respaldo, validar balance y cierre |
| Sueldos | F.931 y boletas | Distinguir declaración, obligación, pago y respaldo. Exponer cálculo y revisión fiscal |
| Facturación | Portal y conector Dero Gestión | Permisos por cliente, PDV, detalle de conceptos, seguimiento de CAE y conciliación con ARCA. Verificar delegación y ambiente antes de emitir |
| Administración | Configuración, accesos, Drive y recuperación | Probar restauración aislada, registrar resultado y separar material de cifrado de los respaldos |

## Recorrido general del 16/12 · 00.56.08

Grabación de 30 min 27 s sin audio. Revisión visual por muestras a lo largo de todo el video y lectura de títulos cada cinco segundos aproximadamente. Los tiempos orientan la búsqueda. Una pantalla o un menú acredita lo visible, no el funcionamiento interno, la aceptación de un archivo por el organismo ni una presentación real. Las mejoras de la última columna son propuestas, salvo que la bitácora confirme su entrega.

### Empresa · operación y tesorería

| Tiempo | Lo que muestra la referencia | Aplicación en Dero y criterio de aceptación |
|---|---|---|
| 00:00–00:24 | Entrada al cliente y tablero | Identificar estudio, cliente, área y mes en todo momento. Al cambiar cliente invalidar selección, comprobantes y permisos anteriores |
| 00:25–01:30 | Cobro masivo, alta individual y edición. Retención con tipo, régimen, certificado, monto y fecha | Desde Cobranzas seleccionar facturas, medio, fecha e importe por fila. Separar dinero recibido de retenciones y anticipos. Emitir recibo y enlazar deducción sin duplicar lo importado |
| 01:35–02:44 | Cuenta corriente de clientes, presupuestos, abonos, clientes y análisis de ventas | Partir de contrapartes y saldos. Abrir detalle de deuda desde cada saldo. Diseñar conversión de presupuesto y periodicidad de abonos sin emitir dos veces para el mismo ciclo |
| 02:45–03:15 | Comprobantes, edición restringida por CAE y centro de costo por renglón | Conservar original emitido e historial de cambios internos. Sugerir cuenta, centro y actividad por concepto. Impedir cambios fiscales sobre comprobante autorizado |
| 03:20–04:00 | Vínculo de Mercado Pago, dos automatizaciones independientes y listado de operaciones con exportación | Reutilizar banco y billetera. Guardar identificador externo por cuenta y cliente. Conciliar bruto, cargos, impuestos y neto entre conexión, planilla y PDF. Separar importar cobros de facturar. Excluir transferencias propias y facturas preexistentes de una nueva emisión |
| 04:05–05:05 | Compras, pagos masivos, pago individual, medios y retenciones | En Pagos mostrar comprobante, saldo, moneda, cotización, fecha, importe y medio. Validar por fila. Volver a intentar únicamente las rechazadas y enlazar con el asiento |
| 05:10–07:00 | Disponibilidades, entradas y salidas, asignación a cuentas y centros, saldos, cheques y movimientos financieros | Una transferencia interna debe relacionar ambos movimientos. Distinguir fondos propios, terceros y cheques. No tratar un traspaso como venta o compra. Mostrar remanente antes de confirmar |
| 07:05–07:55 | Conciliación con dos listas, filtros, importación y conciliación automática | Comparar contabilizados y extracto en paralelo con diferencia, coincidencias parciales y reversión auditada. Revisar `lib/bank-statements/collections.ts`, `match.ts` y `reconciliation-report.ts` antes de ampliar. Probar dos importes idénticos el mismo día |
| 08:00–08:29 | Productos y servicios, listas de precios y menú de stock, depósitos y transporte. Producción figura en el menú | Usar catálogo común con código, unidad, precio, moneda, actividad y cuenta. Separar servicios de ítems con stock. El proceso de producción requiere relevamiento propio |

### Empresa · impuestos, contabilidad y configuración

| Tiempo | Lo que muestra la referencia | Aplicación en Dero y criterio de aceptación |
|---|---|---|
| 08:30–10:35 | Libros, IVA Simple junto a posición IVA, importación de saldos y retenciones, F.2002 | Comparar libro contra liquidación con acceso a filas de origen y ajustes. Mostrar el circuito vigente según período y condición. Tratar F.2002 como referencia observada, verificar vigencia antes de implementarlo |
| 10:40–12:59 | SIFERE, percepciones y retenciones sufridas, practicadas, SICORE, e-SICOL, SIFERE Web y ARBA | Separar rol de contribuyente y agente. Filtrar por período, jurisdicción, tipo y estado. Previsualizar registros, rechazos y totales antes de exportar. Validar cada diseño por organismo y versión antes de ofrecerlo para presentación |
| 13:00–15:30 | Asientos manuales y mensuales, sumas y saldos, mayor, estados, diario, plan y centros de costo | Revisar `lib/accounting/journal-books.ts`, `journal-service.ts` y `chart-service.ts`. Mantener el filtro del ejercicio al recorrer estado → cuenta → asiento → comprobante. La suma de imputaciones por centro debe coincidir con el renglón |
| 15:35–16:40 | Ejercicio con apertura manual cuando falta cierre anterior, ajuste y cierres | Validar `lib/accounting/opening.ts` y `fiscal-years.ts`. Mostrar origen de apertura, comprobar Debe y Haber y evitar segunda apertura. Probar ejercicio inicial y ejercicio con cierre previo |
| 16:45–17:39 | Empresa, datos fiscales, integraciones y sucursales | En ficha separar domicilio fiscal, sucursal y PDV con vigencias. Mantener las excepciones de atribución de ventas documentadas |
| 17:40–18:45 | Jurisdicciones, actividades, coeficientes, matriz anual de tratamiento, alícuota y sobretasa. Observaciones de liquidación | Alertar por coeficientes de otro año cuando correspondan y tasas sin vigencia. Separar operaciones con contrapartes en jurisdicciones sin alta de errores efectivos de atribución. El domicilio de la contraparte por sí solo no debe reasignar servicios ni reemplazar PDV y régimen. Mostrar comprobantes explicativos |

### Estudio · gestión de cartera

| Tiempo | Lo que muestra la referencia | Aplicación en Dero y criterio de aceptación |
|---|---|---|
| 18:50–19:29 | Calendario, tareas, widget y conector Claude con estado, última utilización y desvinculación | Panel de integraciones por estudio, separado de las conexiones de empresa. Para un futuro MCP comenzar por consultas de solo lectura, permisos por cliente, registro de uso y revocación. La pantalla no demuestra MCP, autenticación con ARCA ni delegaciones |
| 19:30–20:59 | Claves fiscales, clientes, grupos de trabajo, colaboradores y permisos diferenciados de Administración y Sueldos | Matriz colaborador × cliente × área con validación de servidor. Verificar acceso directo por URL, listados, exportaciones y revocación. No mostrar secretos en el tablero |
| 21:00–22:24 | Ajuste por inflación, deudas y faltas, e-Ventanilla, planes, panel y recategorización de monotributo | Priorizar cola por responsable, obligación, vencimiento y última consulta exitosa. Distinguir sin respuesta, sin datos y no aplicable. Evaluar fuente autorizada de cada servicio antes de automatizar |
| 22:25–23:20 | Alertas sobre proveedores y acceso a comprobantes involucrados | Conservar fecha y fuente del control. Abrir evidencia para revisión humana sin excluir comprobantes automáticamente |
| 23:25–24:39 | Impuestos por empresa, configuración de correos, selección para envío de vencimientos y acciones pendientes con origen y fecha | Combinar `lib/calendar/arca-due-dates.ts` con obligaciones activas. Generar vista previa por destinatario, evitar envíos repetidos y pedir confirmación. Abrir el problema exacto desde la bandeja y cerrarlo al resolverlo |

### Sueldos · módulo separado

| Tiempo | Lo que muestra la referencia | Aplicación en Dero y criterio de aceptación |
|---|---|---|
| 24:40–26:19 | Cambio a Sueldos, liquidación de SAC por legajo y concepto, convenios y novedades | Separar mensuales, SAC y ajustes. Versionar conceptos y convenios por vigencia. Exponer fórmula, unidades, remunerativo, no remunerativo, descuentos, contribuciones y neto |
| 26:20–27:54 | Empleador, recibo, reportes personalizados, legajos y familiares | Separar permisos laborales de contabilidad. Restringir acceso a datos personales y documentos. Conservar versión de datos al cierre |
| 28:00–28:59 | SIRADIG, deducciones y ajustes, importación XML, reporte por período con remuneraciones | Validar legajo y período, detectar duplicados y permitir rastrear diferencias por trabajador. Conciliar bases con el F.931 sin duplicar el asiento de nómina |
| 29:00–30:27 | Libro de Sueldos Digital, bloqueo por liquidación abierta, acceso a ARCA y recibos en PDF o ZIP | Listar liquidaciones que impiden exportar, separar exportación de presentación y asociar constancia. Verificar destinatario y permisos de cada recibo. La base de Dero en `lib/payroll` cubre F.931 y Anexo I, no acredita un liquidador integral |

### Orden de ejecución y dependencias

| ID | Estado inicial | Entrega verificable |
|---|---|---|
| DOC-01 | Relevado | Guía y reglas compartidas. Revisar al cambiar de rama |
| IMP-01 | Publicado #139 | Abrir mes correcto con borrador ajeno al mes. Pruebas simuladas y diagnóstico por etapa |
| IMP-02 | Publicado #139 | Venta B con CUIL sin nombre, recuperación de fila y control de duplicados |
| IMP-03 | Aprendizaje por cliente fusionado. Etapas 1 y 2 publicadas | Cola, reanudación y trazabilidad de importaciones por fuente, después de IMP-01 y 02 |
| CM-01 | Cuadro A B C y control art. 10 publicados. Compras de oficinas fusionadas en #151. Respetar meses sin compras en el archivo. FIX-152 publicado y verificado en IIBB local, control de DDJJ al pie de IIBB local y CM. Cierre publicado. Lector de saldos de DDJJ publicado. DDJJ-153 en rama separa el cotejo por módulo y admite el CSV exclusivamente en Percepciones IVA. Excel SIRTAC local, Excel ASIP, ZIP DIU y ZIP SIFERE. Control de destino fiscal y conciliación con compras y respaldos bancarios | Observaciones, validación país y jurisdicciones, aprobación de diferencias y formatos por organismo |
| TES-01 | Cruce único, aplicaciones parciales, notas de crédito y reporte por cuenta en main | Revisar aplicación actual, completar lotes, retenciones y conciliación. Separar integración directa con Mercado Pago de emisión |
| TES-02 | Implementado en rama local feat/tes-02-revision-cruces, sin publicar | Vista previa de sólo lectura del cruce masivo en Cobranzas y Pagos con un único cálculo compartido. Confirmar sólo pares elegidos, recalculados en el servidor. Conserva las conciliaciones automáticas acotadas |
| EST-01 | Propuesto | Roles y bandeja transversal por responsable antes de automatizar comunicaciones o integrar asistentes |
| CON-01 | Asiento sugerido fusionado | Trazabilidad contable, centros, apertura y cierre. Integrar catálogo y abonos según demanda |
| SUE-01 | Propuesto | Legajos y liquidación por etapas antes de LSD, recibos y conciliación con F.931 |
| PRE-01 | Etapa 1 fusionada (#181), sin probar contra ARCA real. No admite prorrateo global ni TurIVA | Etapa 1: carga del período sin bloqueos en el borrador del Portal IVA y cotejo de la determinación, sin presentar. Etapa 2: presentación del Libro IVA y del F.2051 con confirmación explícita y acuse. Etapa 3: período marcado presentado con acuse |

Los IDs sirven para rastrear entregas. Si el código ya satisface parte de un criterio, registrar la evidencia y limitar el cambio a la brecha. El orden posterior al importador queda sujeto a las prioridades del estudio.

## P0 · Dos incidentes reproducibles del estudio

### Portal IVA abre otro mes

Caso comunicado. Al pedir noviembre de 2026 con diciembre abierto en ARCA falló «Importar ahora». Tras descartar diciembre manualmente, noviembre funcionó. Esto orienta el diagnóstico, pero falta confirmar la pantalla exacta del fallo automático.

En `lib/arca-sync/browser.ts`, `openLedger` distingue avisos de borrador abierto, pendiente de presentación o sin presentar con un mes explícito. Para el mismo mes retoma la opción del borrador o el libro disponible. Para otro mes, `discardOtherDraft` vuelve a validar origen, representado y período en la confirmación. El descarte requiere datos iniciales y se limita a un intento por apertura. No hay evidencia de la variante textual exacta del incidente ni de una prueba real.

| Estado comprobado | Resultado esperado |
|---|---|
| Borrador del mes pedido | Continuar sin descartar ni sobrescribir |
| Otro mes confirmado del mismo representado | Aplicar la regla de descarte autorizada una sola vez, validar diálogo y resultado, volver al mes pedido y verificarlo antes de descargar |
| Identidad ambigua, origen inesperado, período incierto, falta de datos iniciales o diálogo contradictorio | Detener sin borrar, explicar la causa y ofrecer reanudar |
| Espera agotada después de una operación | Releer estado antes de repetir. Evitar dos operaciones simultáneas de ventas y compras sobre el mismo borrador |

Probar diciembre → noviembre, mismo mes, cruce de año, cambio de representado, aviso sin fecha, respuesta lenta y doble clic en `tests/arca-sync-browser.test.ts`. Usar pantallas simuladas. No descartar borradores reales para probar.

### Factura B con CUIL y denominación vacía

Caso de ventas de Portal IVA del 02/11/2026, tipo 006, PDV 00009, número 00000005, $50.000. El estudio confirma consumidor final. Omitir el CUIL real de los ejemplos. En `lib/libro-iva-import/build.ts`, se agregó una excepción específica para venta 006 de PORTAL_CSV con CUIL 86 válido. El nombre sigue vacío en el modelo y se agrega una nota en la vista previa. En Pendientes, «Revalidar con CUIL» reutiliza el motor y «Cargar comprobante» confirma. El control de documento 99 continúa separado. El libro puede no informar la condición fiscal. Verificar el tipo documental de origen antes de aplicar una regla.

- Para la venta B con CUIL válido (tipo 86) y sin nombre, conservar tipo, número, importes y dato original. Priorizar denominación verificada del mismo cliente y documento. En su ausencia usar una etiqueta de visualización como «CUIL informado» o «Consumidor final» si consta esa condición. No inventar razón social, convertir a 99 ni inferir condición fiscal solo por ser B.
- Admitir la fila sin edición si cumple los restantes controles. Reprocesar el pendiente existente y marcarlo resuelto solo tras confirmar la incorporación. Si ya existe, enlazarlo sin duplicarlo. Habilitar corrección para las filas que sí requieren intervención.
- En `tests/libro-iva-import-portal.test.ts` probar CUIL sintético válido, inválido, nombre informado, documento 99, compra, importes inconsistentes, repetición y período cerrado. Verificar vista previa, persistencia y libro exportado sin propagar etiquetas internas como datos fiscales.

## P1 · Motor de importación

IMP-03, segunda etapa. Esperas de lectura en Portal IVA con hasta tres reintentos, sin reiterar envíos. El panel muestra la última etapa informada por fuente. Publicado en #141. Validar con una consulta real.

IMP-03, primera etapa. La cola persistente recupera el estado al volver. El botón general reintenta las fuentes fallidas y el individual solicita una sola por identificador y versión. El servidor comprueba permisos, período abierto, corrida actual y estado fallido o sesión vencida. Si cambió la versión, actualiza el estado sin crear otra corrida. La confirmación de las vistas previas sigue siendo manual.

El historial expone hasta 12 tareas anteriores del mismo cliente y período, con fecha argentina, estado y cantidades. Cada reintento actualiza la tarea existente. No hay historial individual de cada intento. Pendiente instrumentar etapas dentro del navegador, retroceso automático limitado a lecturas seguras y registro por intento. Probar cierre concurrente y navegación con dos usuarios en entorno aislado antes de ampliar automatización.


- Separar período contable local de borrador ARCA. Para ventas y compras usar un período abierto existente. Bloquear el cerrado. Crear el faltante solo si es posterior al último abierto o cerrado. Enviar un faltante histórico a revisión sin cambiar la fecha de origen. Revalidar bajo bloqueo antes de grabar. Ver `lib/dero-period.ts`.
- Programación por cliente en hora argentina. El día de ejecución en diciembre apunta a noviembre, enero a diciembre del año previo. La ejecución manual conserva la selección explícita. Ver `lib/arca-sync/calendar.ts`.
- Portal IVA para el régimen general. Mis Comprobantes solo para monotributistas. Nunca cambiar por demora. Revisar `lib/arca-sync/browser.ts`, `service.ts` en esa carpeta y `netlify/functions/arca-download-background.mts`. Ya hay ejecución en segundo plano y una espera de 240 segundos en una ruta. Medir cada etapa antes de modificar límites.
- Mostrar cola, apertura, espera de ARCA, descarga, validación, vista previa y confirmación. Al volver a la pantalla recuperar el avance. Reintentar lecturas transitorias con pausas propuestas de 10, 30 y 60 segundos dentro del presupuesto del proceso. Reanudar solo fuentes fallidas. Separar error, vacío confirmado, no aplicable y permiso pendiente.
- Comparar Dero Gestión, portal propio, archivos y ARCA por organización, cliente, libro, emisor, tipo, PDV y número. Si hay diferencias de importes, revisar. Conservar detalle del emisor para sugerir actividad según ficha IIBB y PDV, con excepción manual auditada. Ver `lib/dero-detail.ts`.
- Historial por origen con descargados, nuevos, existentes, pendientes y rechazados. Comprobar que cada fila tenga un destino, que los totales cierren y que repetir una corrida no duplique comprobantes ni asientos.

## P1 · Presentación automática de IVA en ARCA

**Decisión del 20/12/2026.** El titular reemplaza la regla anterior: la app sólo generaba el paquete y no presentaba (ver `docs/presentacion-iva/AUTOMATIZACION.md`). Ahora la app debe presentar las declaraciones de IVA en ARCA, con un flujo guiado y confirmación previa, en la línea del bot de presentación de IVA de Aconpy. De Aconpy se toman sólo ideas del flujo, nunca código.

**Base existente.**
- `lib/arca-sync/browser.ts` ya entra a ARCA con la clave fiscal del cliente, guardada cifrada con `lib/arca-sync/credential-crypto.ts`.
- Abre Portal IVA, también para representados, y descarga libros, retenciones y datos iniciales.
- Ante CAPTCHA o verificación se detiene (`VERIFICATION_REQUIRED`).
- Corre en `netlify/functions/arca-download-background.mts`.

**Lo que no existe.** ARCA no publica un web service para cargar el Libro IVA ni para presentar el F.2051 del Portal IVA (relevamiento de `AUTOMATIZACION.md`). La vía es el navegador.

**Etapas aprobadas**, cada una en su PR:
1. **Carga sin presentar.**
   - Sale del período sin bloqueos de exportación, identificado por la huella de su contenido. El plan pedía el período cerrado, pero el cierre exige el PDF de la DDJJ presentada: el orden es cargar, presentar y cerrar.
   - Carga en el borrador del Portal IVA: libros de ventas y compras (y TurIVA si existe), la apertura de otros conceptos, los saldos y ajustes de `CONCEPTOS_A_CARGAR_EN_ARCA.txt`, y las retenciones y percepciones sólo si no están precargadas.
   - Lee la determinación de ARCA y la coteja renglón por renglón con la de la app. Guarda el resultado y capturas.
2. **Presentación.**
   - Una pantalla muestra ARCA y la app lado a lado. Si no coinciden al centavo, bloquea.
   - Una persona OWNER o ADMIN confirma cada presentación.
   - Se presenta primero el Libro IVA y después el F.2051. Se guardan el acuse y la DDJJ en PDF junto a la versión cerrada.
   - Nunca se genera VEP ni se paga.
3. **Registro.** El período queda presentado, con el acuse. El arrastre de saldos usa lo presentado.

**Resguardos.**
- Antes de presentar, verificar en ARCA si el período ya figura presentado; si figura, sólo bajar el acuse.
- Sin reintentos automáticos de una presentación interrumpida: verificar el estado en el portal antes de cualquier acción.
- CAPTCHA o verificación: detenerse y avisar, nunca eludirlos.
- Habilitación por cliente.
- Auditoría de cada paso.
- Nunca registrar claves, cookies ni importes en los logs.

**Pantallas.** Faltan las de carga y presentación del Portal IVA. El titular graba su presentación manual del 11/2026 y la deja en `~/Downloads`. Las herramientas de desarrollo no entran a ARCA con la clave de ningún cliente. La primera corrida real la lanza el titular, sobre un período no presentado.

## P1 · Asistente de Convenio Multilateral

1. Mostrar por jurisdicción actividad, régimen, ventas, coeficiente si aplica, base, alícuota, impuesto, saldo anterior, retenciones, percepciones, SIRCREB, aduana, créditos, débitos y saldos separados. Usar actividad NAES o local de la ficha. Diferenciar exención documentada de alícuota faltante. Nunca completar con un 3 % genérico.
2. Comparar total país distribuible con bases jurisdiccionales según régimen. Comparar cada base con la apertura de ingresos que corresponda al formulario. No sumar ventas repetidas por actividad en varias jurisdicciones. Explicar cada diferencia y revisar redondeos en centavos.
3. Conciliar cantidades e importes por jurisdicción y tipo. `lib/sifere-control.ts` compara el Excel excelDeduccPais con registros locales e informados. Complementar con revisión documental por movimiento. Si solo figura en factura, ticket o extracto, permitir aprobar o rechazar con evidencia, usuario y fecha. Si luego llega del organismo, vincular sin computar dos veces. Verificar SIRTAC y aduaneras por separado contra diseños vigentes.
4. Ofrecer copiar campos, exportar papel de trabajo y abrir SIFERE. Comprobar sesión y representado mediante el acceso habilitado. Pedir intervención si corresponde. Validar permisos y documentación oficial antes de diseñar integraciones. Un MCP podría coordinar herramientas autorizadas, pero no acredita un permiso ni demuestra cómo opera Aconpy. No transferir claves ni cookies entre sistemas.
5. Comparar la liquidación final contra Dero y registrar constancia solo si existe. Separar preparación, cierre, presentación y pago.

**Prueba de control del video**. En noviembre, el total país de $5.412.782,83 y bases inicialmente en cero deberían bloquear la preparación final. Al terminar, $2.502.105,15 de CABA más $2.910.677,68 de Santa Cruz coinciden con el total. En Santa Cruz, $87.320,33 menos $50.993,68 da $36.326,65 a pagar. Son valores de contraste del recorrido, nunca parámetros generales.

## Entorno y validación

Next.js, TypeScript, Prisma, PostgreSQL en Supabase, funciones Netlify y Playwright. Revisar `.env.example`, `prisma/schema.prisma`, `netlify.toml` y `docs/RECUPERACION.md`. Usar datos sintéticos y entorno aislado. Nunca subir credenciales, certificados, cookies, videos de clientes, bases o archivos fiscales al repo. Mantener separación por organización y permisos de usuario.

En un clon limpio instalar con `npm ci` y generar cliente con `npx prisma generate`. Ejecutar las pruebas específicas y luego, para cambios funcionales, lint, suite completa y build. Verificar migraciones y reversión por separado. Registrar cualquier bloqueo. La autorización de un PR anterior no se traslada a uno nuevo.

```bash
npm test -- tests/arca-sync-browser.test.ts tests/libro-iva-import-portal.test.ts tests/arca-sync-calendar.test.ts
npm run lint
npm test
npm run build
```

## Bitácora de continuidad

| Fecha | Base y alcance | Evidencia | Siguiente paso |
|---|---|---|---|
| 16/12/2026 | Referencia remota #137, revisión documental sobre copia local con cambios previos | 46 pruebas locales existentes aprobadas en las tres suites indicadas. Sin prueba real de los incidentes, migración ni despliegue | Recorrido incorporado en DOC-01. Continuar con IMP-01 |

### Protocolo de continuidad para todas las herramientas

La guía es el registro común. Las reglas de cada editor apuntan a este archivo y solo cambian si cambia el protocolo. Para saber qué falta, buscar el último registro por ID, incluso si hay otra tarea más reciente. Mantener también actualizado el estado de la tabla de ejecución.

- **Inicio**. Identificar tarea, rama remota, responsable y archivos afectados. Si hay trabajo en curso en otra rama, comparar primero los cambios. No duplicar ni sobrescribir avances. Si el registro y Git discrepan, reconstruir el estado con el historial, el diff y las pruebas antes de continuar.
- **Durante el trabajo**. Registrar cada hito al producirse, incluso análisis, implementación parcial, prueba fallida, bloqueo o cambio de decisión. Una fila por avance. Agregar filas en orden cronológico, sin borrar el historial. En caso de ediciones concurrentes conservar ambas entradas y resolver el próximo paso.
- **Antes del commit**. Preparar solo los archivos de la tarea y la guía. Ejecutar `node scripts/verificar-continuidad.mjs`. El control lee el índice de Git y revisa que haya una fila añadida con fecha e ID y que las reglas coincidan. No redacta la bitácora, no interpreta su contenido y no se instala como gancho automático. Para commits por API validar el mismo criterio en el diff.
- **Traspaso**. Anotar última prueba, pendiente exacto y evidencia disponible. Usar rama y PR como referencia al propio cambio y SHA para commits anteriores. Indicar qué está solo en local. Si se trabaja desde otro equipo, verificar que la rama esté publicada y que el otro editor tenga el mismo commit. No publicar secretos ni enviar cambios a producción por esta regla.
- **Cierre**. Actualizar el estado cuando se confirme una fusión, migración o verificación real. Una interrupción previa al guardado puede dejar avances sin registrar. Reconciliar los cambios locales y remotos al reiniciar.

Usar una fila por hito con fecha DD/MM/AAAA e ID como IMP-01. Indicar si las pruebas no se ejecutaron. Distinguir sugerencia, en curso, bloqueado, implementado, probado, fusionado y verificado en producción.

| Fecha | ID | Herramienta y rama o PR | Estado y evidencia | Pruebas o bloqueo | Próximo paso |
|---|---|---|---|---|---|
| 16/12/2026 | DOC-01 | Codex · PR #138 · 43d87ca | Primera guía y punteros de editores | 46 pruebas existentes de la revisión inicial. Faltaba recorrido general | Revisar grabación larga |
| 16/12/2026 | DOC-01 | Codex · PR #138 · docs/guia-dero-continuidad-20261216 | Relevado recorrido general. Se incorporaron prioridades, reglas de traspaso y verificador del índice | Revisión visual por intervalos, sin validar integraciones externas ni producción | IMP-01. Comprobar rama de trabajo y reproducir noviembre con borrador de diciembre en tests/arca-sync-browser.test.ts |
| 16/12/2026 | DOC-01 | Codex · PR #138 | Verificador probado en repositorio temporal | 5/5 casos esperados. Alta, sin cambios, falta de bitácora, avance válido y reglas divergentes. Sin cambios al motor | Retomar IMP-01 en pruebas simuladas. La publicación de esta rama no equivale a desplegar |
| 16/12/2026 | DOC-01 | Codex · PR #138 · main 2b3008e | Fusionado y publicado en producción | Netlify Published deploy 6b22187d96a5a6875e735f00, SHA coincidente. Sin migraciones | IMP-01, reproducir conflicto de borrador en simulación |
| 16/12/2026 | IMP-01 | Codex · fix/portal-borradores-cuil | En curso. Base main 2b3008e verificada | El detector dependía del literal «otro período» | Simular aviso alternativo, mes coincidente y confirmación contradictoria |
| 16/12/2026 | IMP-01 | Codex · fix/portal-borradores-cuil | Implementado reconocimiento de avisos y reanudación | Dos simulaciones fallaron antes del cambio. Suite en curso | Verificar descarte y reanudación |
| 16/12/2026 | IMP-02 | Codex · fix/portal-borradores-cuil | En curso. Pendientes usa el mismo motor | Conservar campo vacío y validar documento | Probar revalidación sin editar |
| 16/12/2026 | IMP-01 | Codex · fix/portal-borradores-cuil | Probado en simulación. Los dos casos que daban timeout ahora pasan | 28/28 en arca-sync-browser. No se operó ARCA real | Comprobar aviso real tras publicación, sin provocar descartes de prueba |
| 16/12/2026 | IMP-02 | Codex · fix/portal-borradores-cuil | Probados venta B, CUIL, importes, pendiente sin editar y duplicado | 24/24 en portal y pending-rows. Build y tipos OK, lint con tres advertencias. Suite combinada 4225 aprobadas, 270 omitidas y 16 fallidas de páginas y migraciones, reproducidas con los seis archivos previos | Tras publicación, revalidar y confirmar una vez. Sin migraciones. IMP-03 sigue pendiente |
| 16/12/2026 | IMP-01 | Codex · #139 · b0889f4 | Fusionado y publicado junto con IMP-02 | Netlify Published deploy 6b221b756ff4509df659e680. Sin operar ARCA real | Validar en uso normal |
| 16/12/2026 | IMP-03 | Codex · feat/arca-reintento-fuente | En curso sobre la cola existente | Base igual a main en los archivos afectados | Reintento por fuente e historial |
| 16/12/2026 | IMP-02 | Codex · main b0889f4 | Publicado en Netlify con IMP-01 | Sin modificar comprobantes reales | Usar Revalidar con CUIL en la fila pendiente |
| 16/12/2026 | IMP-03 | Codex · feat/arca-reintento-fuente | Implementados progreso, historial y reintento selectivo con control de versión | Build local y cinco suites ARCA aprobadas. Se agregó además prueba de historial y se repitió la suite del servicio, 16/16 | Revisar vista previa y probar una fuente fallida junto a otra pendiente de confirmación. Sin migración |
| 16/12/2026 | IMP-03 | Codex · feat/arca-etapas-espera | #140 fusionado y publicado en Netlify 88e40b3 | Despliegue 6b2281eea5270388989d161f | Instrumentar etapas y esperas de lectura |
| 16/12/2026 | IMP-03 | Codex · feat/arca-etapas-espera | Instrumentadas etapas por fuente y esperas progresivas | Sin cambios de esquema | Probar con ARCA simulado |
| 16/12/2026 | IMP-03 | Codex · feat/arca-etapas-espera | Ajustadas etapas de consulta y límite de espera del historial | 64/64 en seis suites, build y tipos OK, lint sin errores y tres avisos previos | Revisar preview y validar tras publicar con una consulta real autorizada |
| 16/12/2026 | IMP-03 | Codex · main | Fusionado #141 en 9aac5fe | Preview aprobado | Verificar publicación y uso real |
| 16/12/2026 | IMP-03 | Codex · feat/dero-estado | Producción 9aac5fe confirmada en Netlify 6b228ea50cfe288a41181c92 | ARCA real pendiente. Prioridad solicitada Dero Gestión | Agregar diagnóstico local de solo lectura |
| 16/12/2026 | IMP-03 | Codex · feat/dero-estado | Dero-Verificar.zip incluye actualizador existente y estado.py de solo lectura. El historial se trata por separado | 4 pruebas Python y 20 de integración y lógica Dero aprobadas con datos de prueba | Falta actualizar Mac, consultar estado y cotejar venta sin emitir una de prueba |
| 16/12/2026 | IMP-03 | Codex · feat/dero-estado | Mac actualizada, servicio activo, un pendiente HTTP 403 | Netlify muestra Edge y Server Handler. Supabase confirma pertenencia y titular activo para los identificadores previstos | Distinguir causas sin datos fiscales |
| 16/12/2026 | IMP-03 | Codex · feat/dero-estado | #142 incluye diagnóstico privado de 403 con códigos fijos y respuesta pública uniforme | 27 pruebas Dero y 4 Python aprobadas, lint de cambios y build OK | Publicar con autorización y verificar el reintento automático |
| 16/12/2026 | IMP-03 | Codex · main cbbd282 | #142 fusionado y publicado en Netlify 6b22954d042ffb5c664968e4 | El último 403 previo llegó siete segundos antes de publicar | Verificar siguiente ciclo |
| 16/12/2026 | IMP-03 | Codex · main cbbd282 | Reintento de las 13:48:32 UTC volvió a dar HTTP 403 | Registro visible sin motivo en Netlify | Verificar diagnóstico antes de recuperar históricos |
| 16/12/2026 | CM-01 | Codex · fix/compras-jurisdiccion | Inicio. Claves repetidas en edición y validación IVA sin filtrar tipo | Revisado contra main cbbd282 | Corregir selección, regla y jurisdicción |
| 16/12/2026 | CM-01 | Codex · fix/compras-jurisdiccion | Selector de actividad, claves únicas, denominación y jurisdicción en compra importada | La asignación local pasa a control documental, se conserva el cruce oficial de la jurisdicción elegida | Validar compilación y conciliación |
| 16/12/2026 | CM-01 | Codex · fix/compras-jurisdiccion | Compilación, tipos, lint de cambios y 59 pruebas focalizadas OK | Sin migración. La regla guarda la cuenta por empresa y proveedor | Revisar preview, guardar primero cuenta y después corrección, aprobar respaldo y recalcular |
| 16/12/2026 | CM-01 | Codex · main 326fc50 | #143 publicado en Netlify 6b229d61a84c2d2373b86fba | Sin editar compras reales | Control documental tras corregir |
| 16/12/2026 | IMP-03 | Codex · fix/dero-lectura | Emisor local correcto. Netlify registró SIGNED_BODY en el servidor | La primera verificación pasó, la segunda falló | Evitar consumir el cuerpo en el proxy y verificar la firma en el servidor |
| 16/12/2026 | IMP-03 | Codex · fix/dero-lectura | Proxy verifica formato y vigencia sin clonar el flujo. Servidor autentica bytes antes de usar datos. Códigos privados de diagnóstico | Sin migración ni cambios de Mac | Pruebas y vista previa |
| 16/12/2026 | IMP-03 | Codex · fix/dero-lectura | Compilación, lint de cambios y 45 pruebas de Dero y proxy aprobadas | Fallo exacto del transporte aún sin confirmar | Tras despliegue verificar POST 200/201 y cotejar Ventas antes de recuperar históricos |
| 16/12/2026 | CM-01 | Codex · feat/cierre-saldos | #144 publicado 9fc7190. Inicio de arrastre confirmado, cotejo de DDJJ y F.931 | Sin cambios en datos | Validar cierres |
| 16/12/2026 | CM-01 | Codex · feat/cierre-saldos | Sugerencias desde el cierre mensual con confirmación en IVA, local y CM | Se conservan saldos manuales | Completar cotejo y F.931 |
| 16/12/2026 | CM-01 | Codex · feat/cierre-saldos | F.931 sugiere en IVA, asiento de crédito separado al confirmar | Protege asientos existentes | Probar con plan de cuentas |
| 16/12/2026 | CM-01 | Codex · feat/lectura-ddjj | #145 publicado. Iniciada lectura de saldos CM03, F.5680 y F.2051 | Cotejo de modelos reales | Probar formatos y rechazos |
| 16/12/2026 | CM-01 | Codex · feat/lectura-ddjj | Lectura de saldos desde PDF, control CUIT, período y jurisdicción. PDF hasta 4 MB, carga manual alternativa | Pruebas con archivos externos al repo | Probar regresiones |
| 16/12/2026 | CM-01 | Codex · feat/lectura-ddjj | Compilación y 295 pruebas focalizadas OK. Lectura completa 24 CM03, dos F2051 y un F5680. Rechazo de dos CM05 | Sin OCR ni conservación del PDF. Revisar valores antes del cierre | Probar en preview y autorizar publicación |
| 16/12/2026 | CM-01 | Codex · feat/cierre-saldos | Cierre coteja saldos de DDJJ transcritos y conserva SHA-256, diferencias y fundamento | Sin OCR ni archivo del PDF | Validar |
| 16/12/2026 | CM-01 | Codex · feat/cierre-saldos | Compilación, tipos y 370 pruebas específicas OK. Incluye vista previa CM sin escritura | Se reproducen 16 fallos de migraciones y pantallas de clientes en copia previa. Sin migración | Verificar preview, cierre con CM03 recalculado y revisión manual de PDF. Pendiente extracción automática y detectar CM03 desactualizado al cerrar |
| 16/12/2026 | IMP-03 | Codex · fix/dero-ddjj | #145 publicado 58caf77. Revisar restricción de variante y automatizar lectura | Base de archivos cotejada con main | Reproducir y probar |
| 16/12/2026 | IMP-03 | Codex · fix/dero-variante | Tipos 1 y 3 reproducen NONE incompatible con IMPORT. Se guarda null para importados | 31 pruebas verdes, incluidas 1, 3, 6 y 8 | Tras publicar verificar 200/201 y venta única. Sin migración |
| 16/12/2026 | IMP-03 | Codex · docs/control-produccion | #146 publicado 821f1aa y #147 publicado b56fba5 con ambos cambios | Verificación de Netlify y código en main | Cotejar respuesta del conector |
| 16/12/2026 | IMP-03 | Codex · docs/control-produccion | Netlify registró 500 a las 20:12 UTC y 201 a las 20:17 UTC en POST /api/internal/dero. Alta confirmada en servidor | Sin reenvío manual ni cambios de Mac. Estado local no observado | Control visual de imputación en Ventas |
| 16/12/2026 | CM-01 | Codex · docs/control-produccion | Lector de DDJJ #147 publicado en Netlify con #146 | Sin cierre ni presentación en producción | Revisar sugerencias antes de confirmar |
| 16/12/2026 | IMP-03 | Codex · docs/control-produccion | Control visual en producción. Tres ventas con claves distintas. Actividad por PDV, nota de revisión de detalle, origen en CM y cuentas automáticas comprobados | Sin modificar comprobantes ni generar asientos. CM sin recalcular | Validar clasificaciones ambiguas antes de contabilizar |
| 16/12/2026 | CM-01 | Codex · feat/cm-conceptos | Inicio sobre #148, IVA por jurisdicción, reglas y propuesta de ventas | En desarrollo | Validar distribución y confirmaciones |
| 16/12/2026 | CM-01 | Codex · feat/cm-conceptos | Cuadro A/B/C y hoja Ingresos SIFERE con IVA firmado por grupo | Sin cambiar firma ni saldo | Probar distribución |
| 16/12/2026 | IMP-03 | Codex · feat/cm-conceptos | Ventas por actividad aprende de asignaciones manuales Dero marcadas para revisión por cliente | Sin migración, conflictos a revisar | Probar mezclas y propuesta contable |
| 16/12/2026 | CON-01 | Codex · feat/cm-conceptos | Propuesta mensual en Libro diario sin alta de cuentas ni asiento. Confirmación con huella y aviso de reemplazo | Pendiente pruebas | Verificar tipos y regresiones |
| 16/12/2026 | CM-01 | Codex · feat/cm-conceptos | IVA de ventas y NC por grupo según distribución CM. B informativo, otros no gravados aparte. Contraste por PDV y provincia de contraparte | 440 pruebas seleccionadas, tipos, lint y build local. Sin cambios de datos | Validar resumen y Excel en preview |
| 16/12/2026 | IMP-03 | Codex · feat/cm-conceptos | Confirmaciones en Ventas por actividad. Misma combinación o conceptos coincidentes, sin extrapolar mezclas | Pruebas de conflicto, vigencia y mes | Validar con nuevas ventas sin editar notas originales |
| 16/12/2026 | CON-01 | Codex · feat/cm-conceptos | Vista previa en Libro diario y control de versión | Prueba API simulada rechaza propuestas ausentes o vencidas | Revisar en preview sin contabilizar. Pendiente autorización de fusión |
| 16/12/2026 | CM-01 | Codex · fix/cm-art10 | #149 con #148 fusionado ebf517e. Inicio revisión de prestación y oficinas RG CA 1 y 13/2021 | Sin editar liquidaciones | Probar prioridades y avisos |
| 16/12/2026 | CM-01 | Codex · fix/cm-art10 | Art. 10 sin domicilio ni sede como respaldo. Excepciones individuales, aviso y confirmación de oficina única en varias jurisdicciones | Sin inferir oficinas de PDV | Validar pruebas y build |
| 16/12/2026 | CM-01 | Codex · fix/cm-art10 | Art. 10 CM y RG CA 1 y 13/2021. Prestación efectiva, PDV sugerido, gastos directos de oficinas del año anterior | 441 pruebas, lint y build local OK | Verificar producción #149 y preview del ajuste. Sin reabrir ni rectificar |
| 16/12/2026 | CM-01 | Codex · feat/cm-compras | Inicio desde #150 cc87493. Gastos de oficinas desde compras y Excel histórico | No crear períodos ni asumir destino | Validar notas de crédito y cobertura |
| 16/12/2026 | CM-01 | Codex · feat/cm-compras | #150 publicado. Consulta por organización, cliente y período previo. Excel local validado por CUIT y año | Lectura real contrastada en centavos | Revisar asignaciones antes de aplicar |
| 16/12/2026 | CM-01 | Codex · feat/cm-compras | Compras por período previo o Excel histórico alternativo. Asignación directa por grupo y factura, exclusiones y cobertura. Se trasladan solo importes revisados a Otros directos | 443 pruebas, lint y build OK, lector probado con archivo real sin incorporarlo al repo | Validar UI y autorizar publicación. Verificar cobertura y gastos fuera del libro antes del recálculo |
| 16/12/2026 | FIX-152 | Codex · fix/carga | Inicio #151. Error 1577287937 confirmado en Netlify | Base por actividad distinta de ventas | Corregir y acercar DDJJ al pie |
| 16/12/2026 | FIX-152 | Codex · fix/carga | Conciliar ventas antes de costos y mostrar base ajustada. Control PDF al pie de IIBB, guardado al cierre | 2 regresiones reproducidas y corregidas, 115 pruebas específicas OK, build y lint del cambio OK. Suite 4229 OK, 298 omitidas, mismas 23 fallas que en 7326371 | Verificar preview y producción sin cerrar períodos |
| 16/12/2026 | FIX-152 | Codex · fix/carga | #152 fusionado y publicado en producción dc487c2. Preview sin DeroReview ni TaxRecord.review | Verificados Período, IVA, IIBB local, Presentación ARCA y Retenciones. Control con ambos selectores PDF cancelado sin cierre | Pendientes base de preview y prueba visual CM |
| 16/12/2026 | DDJJ-153 | Codex · fix/ddjj-modulos | Inicio desde #152. Separar PDF y revisar CSV de noviembre | Sin grabar datos reales | Validar modelos |
| 16/12/2026 | DDJJ-153 | Codex · fix/ddjj-modulos | PDF por impuesto, borrador temporal por usuario, pestaña, período y versión. Cierre conjunto desde Período. F.2051 en columnas y CSV de 8 campos a IVA, sin convertirlo en SIRTAC | Validación local con dos PDF y CSV, 58 pruebas específicas, lint y build OK. Suite 4232 OK, mismas 23 fallas y 298 omitidas. Sin datos reales en Git | Validar navegación y autorizar despliegue. Para SIRTAC se necesita su detalle específico |
| 16/12/2026 | DDJJ-153 | Codex · fix/ddjj-modulos | Solo local. Revisión automática rechazó crear el árbol en GitHub por autorización de destino | Sin PR ni despliegue | Obtener autorización específica para subir cambios al repositorio del proyecto |
| 16/12/2026 | DDJJ-153 | Codex · fix/ddjj-modulos | Ajuste posterior a 573403b. CSV exclusivo de percepciones IVA y Excel de retenciones SIRTAC | Respetar mes del encabezado y destino local | Probar contra total y DDJJ sin importar |
| 16/12/2026 | DDJJ-153 | Codex · fix/ddjj-modulos | CSV exclusivo de percepciones IVA. Excel SIRTAC local validado por CUIT, mes, total e identidad. Guarda N° de liquidación, no infiere constancia. No distribuir CM sin detalle | 84 pruebas dirigidas con controles locales de ambos archivos, build y lint OK. Suite 4235 OK, 298 omitidas y 23 fallas previas sin cambios | Solo local, pendiente autorización para subir rama, abrir PR, fusionar y publicar. Sin datos de clientes en Git |
| 16/12/2026 | DDJJ-153 | Codex · fix/ddjj-modulos | Ampliación desde f218f24, autorizada publicación. Excel ASIP, ZIP DIU y SIFERE, conciliación y destino | Comparar sin registrar datos | Validar reimportaciones y exportaciones |
| 16/12/2026 | DDJJ-153 | Codex · fix/ddjj-modulos | Importación por contenido, percepciones por defecto y retenciones opcionales en mixtos. Conciliación con PDV, sugerencia bancaria y TC con confirmación. Destino por ficha local o CM | 275 pruebas dirigidas, equivalencia entre fuentes y salida SIFERE, build y lint OK. Suite 4240 OK, mismas 23 fallas y 298 omitidas | Autorizado subir, fusionar y desplegar. Verificar producción sin realizar importaciones |
| 17/12/2026 | DDJJ-153 | Codex · fix/ddjj-modulos | PR #153 fusionado y publicado en Netlify f43e33c | Producción verificada, selector ZIP y Excel, controles PDF separados, destino DIU F.5680 local y SIFERE CM | Sin importar en producción ni presentar. Contrastar respaldos con el operador al confirmar |
| 17/12/2026 | PERC-154 | Codex · fix/control-percepciones | Inicio desde #153. Revisar signo SIT, control documental y desglose de compras | Cotejo con DDJJ | Sin cambios fiscales en producción |
| 17/12/2026 | PERC-154 | Codex · fix/control-percepciones | TXT SIT compacto y DIU con lector común. Origen ARCA IVA y conservación de informadas al vincular. Pendientes visibles, detalle por alícuota y aviso SC art. 181 | TXT verificado contra ZIP y Excel. Build y lint OK, 4243 pruebas OK, 298 omitidas y mismas 23 fallas previas | Revisar pendientes históricos con respaldo. Sin migración, sin cambios de datos ni despliegue |
| 17/12/2026 | PERC-154 | Codex · fix/control-percepciones | PR #154 fusionado en main 6b22051 y publicado por Netlify | Verificados en producción el detalle de compras y los pendientes de IVA e IIBB | Sin cambios de datos. Conciliar pendientes con respaldos |
| 17/12/2026 | FISCO-155 | Codex · fix/origen-fiscal | Inicio desde #154. Priorizar registros oficiales con observaciones y preservar comprobantes distintos confirmados | Revisar importadores y conciliación | Pruebas y publicación pendientes |
| 17/12/2026 | FISCO-155 | Codex · fix/origen-fiscal | Mantener importes oficiales con observaciones, conservar compras confirmadas por número distinto y origen al desvincular. Por defecto incluir retenciones mixtas e importes enteros en pesos. Edición y baja según rol | Build y lint OK, 4245 pruebas OK, mismas 23 fallas y 298 omitidas | Autorizada publicación. Verificar en producción |
| 17/12/2026 | FISCO-156 | Codex · fix/periodos-agentes | #155 publicado 585ffb2. Vista previa detectó números de agente recurrentes entre meses. Continuar corrección autorizada | IIBB verificado | Diferenciar mes de la operación y conservar identidad dentro del mes |
| 17/12/2026 | FISCO-156 | Codex · fix/periodos-agentes | Referencias de IVA recurrentes con aviso y prioridad al mes actual. Conservar controles de certificados y de reimportación | Build y lint OK, 4246 pruebas OK, mismas 23 fallas y 298 omitidas | Completar la importación autorizada y verificar relectura |
| 17/12/2026 | FISCO-156 | Codex · fix/periodos-agentes | PR #156 abierto. Vista previa exitosa. Revisión automática bloqueó fusión por alcance de autorización | Verificado reintento local sin duplicados | A la espera de autorización específica para publicar y completar IVA |
| 18/12/2026 | FISCO-156 | Codex · fix/periodos-agentes | PR #156 fusionado y publicado en Netlify 3e79c0f | Importación parcial y conservación de registros anteriores verificadas | Cotejo bancario pendiente |
| 18/12/2026 | BAN-FISCAL | Codex · feat/extractos-fiscales | Inicio de cómputo con respaldo bancario para IVA e IIBB | Base #156 | Cruce en ambos órdenes |
| 18/12/2026 | BAN-FISCAL | Codex · feat/extractos-fiscales | Implementado local. IVA e IIBB en períodos abiertos, cruce por movimiento y aviso de diferencias. Sin despliegue | 22 pruebas nuevas OK, tipos OK, lint sin errores. Suite 4268 OK, 23 fallas previas y 298 omitidas | Validar en PostgreSQL de prueba y con extracto real, revisar casos ambiguos y publicar con autorización |
| 18/12/2026 | BAN-FISCAL | Codex · feat/extractos-fiscales | PR #157 fusionado y publicado en Netlify e158d0a | Vista previa exitosa, 48 pruebas OK, pantallas de extractos y control documental verificadas en producción | Pendiente cotejo con extracto real |
| 18/12/2026 | BAN-158 | Codex · feat/tarjeta-mercado-pago | Inicio del lector de resumen de tarjeta Mercado Pago | Base PR #157 | Validar ciclo, titular, operaciones y saldos |
| 18/12/2026 | BAN-158 | Codex · feat/tarjeta-mercado-pago | Lector CARD_MP, control de titular y período, cuotas, reintegros, validación de saldos y migración preparada | 119 pruebas del proyecto y 2 locales con PDF real y persistencia simulada OK. Tipos y lint OK | Autorizado migrar, publicar y registrar en producción |
| 18/12/2026 | BAN-158 | Codex · feat/tarjeta-mercado-pago | PR #158 publicado 4592bf7. Migración 20261218103000_card_mp aplicada desde SQL de Supabase con registro de checksum en Prisma | Importación verificada en producción. Recarga en vista previa sin nuevos movimientos | Revisar imputaciones sugeridas y control de etiquetas bancarias de IVA |
| 18/12/2026 | CLI-159 | Codex · fix/contactos-multiples | Alta y edición con varios teléfonos y correos | Base #158 | Probar validador compartido y API |
| 18/12/2026 | CLI-159 | Codex · fix/contactos-multiples | Alta y edición admiten coma, punto y coma y salto de línea. Validación por posición sin migración | 387 controles específicos OK, tipos y lint OK, suite 4275 OK y mismas 23 fallas previas | Publicar con autorización y verificar formulario nuevo sin tocar el alta en curso |
| 20/12/2026 | TES-02 | Claude Code · feat/tes-02-revision-cruces | Inicio desde main 6427182 en worktree limpio. Alcance: revisión previa del cruce masivo en Cobranzas y Pagos, sin cambio de esquema | Circuito relevado: ledger, uniquePairs, applyPayment y conciliación acotada | Caracterizar y extraer un cálculo compartido |
| 20/12/2026 | TES-02 | Claude Code · feat/tes-02-revision-cruces | Implementado local. Cálculo único en lib/bank-statements/match-review.ts para la conciliación acotada, la vista previa y la confirmación. Estados: única, ambigua, parcial y sin coincidencia, con razón. El filtro sólo limita lo visible y avisa candidatos fuera. Confirmación de pares elegidos recalculada en transacción serializable, rechazo completo si algo cambió, reintento idempotente y auditoría con alcance y total. El cruce masivo sin selección queda cerrado para la solicitud pública. Sin asientos ni efecto fiscal. Sin push ni despliegue | 11 pruebas unitarias y 8 en PostgreSQL local (aceptación, parcial, concurrencia, lote vencido, período cerrado, acceso y conciliación interna). Tipos, lint y build OK. Suite 4446 OK, 0 fallas, 322 omitidas | Revisión de Diego, recorrido visual en ambos libros con datos ficticios y autorización para publicar |
| 20/12/2026 | IVA-174 | Claude · #174, #175 y #178 · main acce3bb | Fusionados: arrastre de saldos a favor; clasificación automática de ventas; concepto del crédito de compras por proveedor o cuenta imputada (tabla aprobada por el titular) | Suite local y pruebas de integración en PostgreSQL local. Previews de Netlify OK. Sin migraciones | Usar en el próximo cierre real |
| 20/12/2026 | PRE-01 | Claude · docs/pre-01-presentacion-automatica | Plan de presentación automática aprobado por el titular. Reemplaza la regla «la app no presenta». Relevado lo existente: robot de descarga y credencial cifrada, sin código de presentación | Sin código ni pruebas. Bloqueado hasta la grabación del 11/2026 | Relevar la grabación y abrir la etapa 1 (carga sin presentar) |
| 21/12/2026 | IVA-180 | Claude · fichas-error-y-clasificacion | Fichas con error de ARCA identificadas con enlace. Presentación: apertura con prorrateo global, concepto por actividad del proveedor, régimen de percepciones por antecedente y selección por contraparte. Sin migración | Unitarias 4541 OK y 1 falla local por copias « 2.ts». Integración propia 9 OK. vat-export-close-pg: 8 fallas iguales en main. Tipos, lint y build OK | Aprobar los criterios de prorrateo y de actividad. Verificar la primera importación real con prorrateo |
| 21/12/2026 | PRE-01 | Claude · fichas-error-y-clasificacion | Grabación del 11/2026 relevada: recorrido de pantallas en docs/presentacion-iva/README.md. El F.2051 exige presentar antes el Libro IVA | Sin código del robot | Etapa 1: carga hasta la vista previa del Libro IVA |
| 21/12/2026 | PRE-01 | Claude · pre-01-etapa-1 | Etapa 1: botón «Cargar en ARCA sin presentar» en Presentación ARCA. El robot carga libros, contribuciones y apertura, llega a la vista previa y coteja cantidades y totales. Un bloqueo anula los clics que presentan. Las descargas no descartan un borrador cargado por la app. Migración 80, aditiva | Robot contra ARCA simulado, integración en PostgreSQL local. Sin corrida contra ARCA real | Respaldo y migración de DEV y PROD con autorización. Primera corrida real a cargo del titular. Grabar «CF Computable Global» y TurIVA |
| 21/12/2026 | FICHAS-182 | Claude · fix/fichas-cuenta-compras | Ficha del proveedor: «Cuenta de compras» se elige del plan. Las listas de proveedores y clientes muestran la cuenta que usa el libro y de dónde sale. Las actividades respetan el `orden` de ARCA: antes se guardaban por código y la «primera» no era la principal. Las fichas con varias actividades sin orden se vuelven a consultar por tandas. Aseguradoras (651) van a «Seguros» aunque sea actividad secundaria. Sin migración | Unitarias 4544 OK y 1 falla local por copias « 2.ts». Integración propia en PostgreSQL local 10 OK, robot 38 OK, build, tipos y lint OK. Pantallas sin revisar en navegador | Fusionar con autorización, completar actividades por tandas y revisar las cuentas de Olavarría |
| 21/12/2026 | COMP-183 | Claude · fix/cuenta-comprobante-y-cupos-arca | #182 fusionada (d05f534). La cuenta de cada compra se elige del plan o queda «Automática» (ficha, actividad o cuenta general); la API rechaza texto libre. Cupos propios de consulta al padrón: 120/min por usuario, 600/h por estudio, 1000/h por certificado (antes 10, 60 y 300; ARCA no publica límite). «Completar actividades» sigue sola hasta terminar. La prueba estructural ignora las copias « 2.ts» de iCloud. Ingresos por cliente: el titular decidió dejar las cuentas generales. Sin migración | Suite completa, build, tipos y lint OK. Pantallas sin revisar en navegador | Fusionar con autorización y completar las actividades de Olavarría |
| 21/12/2026 | FICHAS-184 | Claude · feat/fichas-datos-arca | #183 fusionada (794601d). Las fichas de proveedores y clientes completan desde ARCA la condición IVA, el domicilio, la localidad y la provincia, sólo si están vacíos. Criterio del estudio para la condición, porque el manual del padrón (v4.1) no trae la equivalencia: impuesto 30 activo = RI, 32 activo o 30 exento = Exento, 20 activo con categoría = Monotributo (social o promovido según la categoría). Si falta o se contradice, queda para elegir. Las fichas ya consultadas sin datos se vuelven a consultar. ARCA no informa teléfono ni e-mail. Sin migración | 4550 pruebas OK, 11 de integración en PostgreSQL local, build, tipos y lint OK. Pantallas sin revisar en navegador | Fusionar con autorización y «Completar datos desde ARCA» en cada cliente |
| 21/12/2026 | FICHAS-185 | Claude · feat/fichas-datos-arca | Criterio de condición IVA de FICHAS-184 aprobado por el estudio. En «Clientes», el botón «Completar todos desde ARCA» recorre con un clic los proveedores y clientes de todas las empresas al alcance de la persona. Un error en una empresa no frena al resto; al llegar al tope por minuto espera y sigue; sin cupo, sin servicio o con ARCA caído corta e informa cuáles faltaron. Usa la ruta existente. Sin migración | 4552 pruebas OK, fichas en PostgreSQL local OK, permisos 17 de 18 (la restante compara un mensaje en inglés y el Postgres local responde en español), build, tipos y lint OK. Sin revisar en navegador | Fusionar con autorización y usar el botón una vez |
| 21/12/2026 | CTAS-186 | Claude · fix/cuentas-por-actividad-servicios | #184 fusionada (784ab05). Los proveedores de servicios ya no caen en «Materiales e insumos»: la tabla por actividad cubre todas las divisiones de servicios (50 y 51 transporte por agua y aéreo, 79 turismo, 62 informática, 81 limpieza, etc.) y la marca «Es prestador» sugiere e imputa a «Subcontratación de servicios» (después del comprobante, la ficha y la regla del cliente). En el plan de servicios, el transporte terrestre pasa de «Gastos varios» a «Subcontratación». Quedan sin regla construcción (41 a 43), industria y venta de vehículos. Sin migración | 4555 pruebas OK, 12 de integración en PostgreSQL local, build, tipos y lint OK. PROD sin asientos del Libro de compras guardados. Sin revisar en navegador | Aprobación del criterio y fusión |
| 21/12/2026 | PERC-187 | Claude · fix/percepciones-automaticas | #185 fusionada (4ebad56). La percepción que trae el comprobante de compra se computa sin aprobación (criterio del estudio, 21/12/2026). Si ARCA informó varias del mismo agente en un solo importe, vale la de ARCA y no se duplica. Queda pendiente sólo si puede estar repetida con otra informada sin cruzar o si es de IIBB con varias jurisdicciones. «Completar automáticamente» de la presentación también concilia percepciones, y completar el régimen ya no las saca del cálculo. Proveedores y clientes suman el listado «Cuentas por revisar». Sin migración | 4561 pruebas OK, prueba propia en PostgreSQL local OK, build, tipos y lint OK. En PostgreSQL local, 7 fallas en importación y edición, iguales en main. Sin revisar en navegador | Aprobación y fusión. Después, «Completar automáticamente» en los períodos abiertos con percepciones pendientes |
| 21/12/2026 | PERC-188 | Claude · feat/percepciones-a-revisar | #186 fusionada (3b1e036). La percepción de IVA de una nota de crédito recibida se registra sola, en negativo, y resta de las percepciones. Fuentes: Ley de IVA art. 11, segundo párrafo (el IVA de la nota suma al débito, ya aplicado como restitución) y RG 2408 art. 7 (la percepción es impuesto ingresado; no regula notas de crédito). El signo sigue lo que informa ARCA. Retenciones y Percepciones suma «Percepciones para revisar»: posible repetida con su par informado, e IIBB con varias jurisdicciones para elegir la del comprobante. Sin migración | 4562 pruebas OK, pruebas propias en PostgreSQL local OK, build, tipos y lint OK. vat-export-close-pg: 8 fallas iguales en main. Sin revisar en navegador | Aprobación y fusión. Confirmar en ARCA si el F.2051 acepta importar una percepción negativa: el diseño publicado pide importe mayor a cero |
| 21/12/2026 | IVA-189 | Claude · fix/concepto-y-cuentas-olavarria | #187 fusionada (792683b). Concepto del crédito fiscal: si el plan del cliente no tiene los atributos de EECC, la cuenta se clasifica por su nombre y su rubro (misma lógica del editor del plan). Si las actividades de ARCA no coinciden, manda la principal (antes no se completaba nada). Las percepciones de IVA bajadas de ARCA que quedaron pendientes y coinciden con el importe de la compra se computan solas. Sugerir cuentas: un proveedor cuya actividad principal produce bienes (agro, minería, industria, salvo maquinaria y vehículos) va a «Materiales e insumos», aunque una actividad secundaria sea de expendio de comidas | 4564 pruebas OK, prueba en PostgreSQL local OK, build, tipos y lint OK. Sin migración. Sin revisar en navegador | Aprobación y fusión; en Olavarría tocar «Completar automáticamente» y «Sugerir cuentas» de nuevo |
| 21/12/2026 | CTP-190 | Claude · feat/filtros-contrapartes | #188 fusionada (28e5b15). Proveedores y clientes: filtros en los títulos de la tabla por condición IVA (incluye «Sin informar») y por cuenta del libro (incluye «Sin cuenta»). Las opciones salen de toda la lista; se combinan con la búsqueda, «Cuentas por revisar» y la paginación | Suite completa OK (una falla pasajera al correr junto al build; sola pasa), build, tipos y lint OK. Sin migración. Sin revisar en navegador | Aprobación y fusión |
| 21/12/2026 | CTP-191 | Claude · feat/filtros-excel-contrapartes | #189 fusionada (06e9716). Proveedores y clientes: cada título (salvo Acciones) tiene un menú como el filtro de Excel. Permite ordenar de A a Z o de Z a A, filtrar por texto (nombre, documento) o por opciones (condición IVA, con o sin comprobantes, mes del último, cuenta; con buscador si hay más de 8) y quitar el filtro. El ícono queda resaltado si hay filtro u orden. Los filtros se conservan al buscar y al cambiar de página | 4565 pruebas OK, build, tipos y lint OK. Sin migración. Sin revisar en navegador | Aprobación y fusión |
| 21/12/2026 | CTP-192 | Claude · feat/fichas-clientes-condicion | #190 fusionada (07e0915). Fichas de clientes: con DNI (96) o sin identificar (99) y sin condición informada, la condición es Consumidor Final (mismo criterio que la clasificación automática de ventas, #175) en la lista, el filtro y la ficha. La pasaporte (94) queda sin informar porque puede ser del exterior. La ficha sin cuenta propia muestra elegida la contrapartida del libro (Deudores por ventas / Proveedores). Si el cliente no tiene CUIT, la ficha explica que ARCA se consulta por CUIT | Suite completa OK, build, tipos y lint OK. Sin migración. Sin revisar en navegador | Aprobación y fusión; guardar las fichas para dejarlo registrado |
| 21/12/2026 | IVA-193 | Claude · feat/prorrateo-visible | #191 fusionada (c79ab53). Liquidación de IVA con prorrateo global: nueva sección con los cinco importes de la pantalla «Crédito Fiscal Computable Global» de ARCA (asignación directa, prorrateo, global, no computable y a restituir) y el coeficiente aplicado. Mismas fórmulas que el LEEME del paquete, con punto decimal para copiar | 4567 pruebas OK, build, tipos y lint OK. Sin migración. Sin revisar en navegador | Aprobación y fusión. Cálculo automático del coeficiente (mensual acumulado y ajuste anual): auditar la norma (Ley de IVA art. 13 y su decreto reglamentario) antes de programarlo |
