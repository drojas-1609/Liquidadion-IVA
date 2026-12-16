# Dero Company Gestión · Guía de diseño y continuidad

Actualización del 16/12/2026 · Repositorio drojas-1609/Liquidadion-IVA · Base revisada en GitHub `main` en `f723182` (#137). Esta revisión es documental. El estado de producción se verifica por separado.

## Retomar en cinco minutos

1. Leer esta guía, el README y la sección pertinente de APRENDIZAJES.md. Las notas históricas pueden describir decisiones reemplazadas. Rige la regla actual del estudio sobre Portal IVA.
2. Revisar `git status --short --branch`, `git log -5 --oneline`, diferencias locales y PR abiertos. Conservar trabajo ajeno. Comparar con el último registro de esta guía antes de tocar código.
3. **Próxima tarea**. Completar el inventario con el recorrido del 16/12 a las 00.56.08, todavía sin acceso. Por pantalla registrar minuto, entrada, campos, acciones, excepciones, salida, equivalente Dero y brecha. Luego resolver P0 en cambios independientes y recién después ampliar el motor.
4. Al cambiar de herramienta, subir el avance a una rama compartida, registrar el último commit funcional y pasar el nombre de la rama. Los cambios locales sin subir no viajan entre equipos. Si el editor no abre esta guía automáticamente, pedirle «Leé GUIA_PROYECTO.md, revisá el estado de Git y retomá la primera tarea pendiente sin pisar cambios».
5. Al terminar, actualizar la bitácora del final en el mismo PR. Separar diseñado, implementado, probado, fusionado y verificado en producción. Una captura, un test local o un PR abierto no acreditan despliegue.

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
| Estudio y clientes | Dashboard, clientes, ficha, usuarios y auditores | Calendario por responsable, vencimientos, tareas y fallos por cliente. Evaluar alertas fiscales, planes y domicilio electrónico según fuentes disponibles |
| Ventas y compras | Comprobantes, importación, contrapartes, reglas de cuentas | Buscar por documento y comprobante, sugerir cuenta y actividad, explicar conflictos, volver a procesar una sola fila |
| IVA | Libros, liquidación, presentación, datos iniciales | Ver origen del crédito, saldos anteriores, diferencias y acuse. Evitar doble cómputo entre fuentes |
| IIBB local y CM | Liquidación, actividades, ventas CM, deducciones | Resumen por jurisdicción, detalle expandible, validación país y asistencia SIFERE. Mantener liquidación guardada al navegar |
| Tesorería | Extractos, conciliación, cobranzas y pagos | Rastrear original y Excel, moneda, cotización, comisiones e impuestos. Probar parciales, varias facturas, anticipos, NC y efectivo sin duplicar asientos |
| Contabilidad | Plan, diario, saldos, ejercicios, bienes, inversiones, ajuste por inflación y estados | Navegar desde saldo a asiento y respaldo, validar balance y cierre |
| Sueldos | F.931 y boletas | Distinguir declaración, obligación, pago y respaldo. Exponer cálculo y revisión fiscal |
| Facturación | Portal y conector Dero Gestión | Permisos por cliente, PDV, detalle de conceptos, seguimiento de CAE y conciliación con ARCA. Verificar delegación y ambiente antes de emitir |
| Administración | Configuración, accesos, Drive y recuperación | Probar restauración aislada, registrar resultado y separar material de cifrado de los respaldos |
| Por relevar | En el menú de referencia se leen Mercado Pago, Finanzas, Inventario y Producción | Verificar en el video faltante antes de definir alcance. No deducir procesos por el título |

## P0 · Dos incidentes reproducibles del estudio

### Portal IVA abre otro mes

Caso comunicado. Al pedir noviembre de 2026 con diciembre abierto en ARCA falló «Importar ahora». Tras descartar diciembre manualmente, noviembre funcionó. Esto orienta el diagnóstico, pero falta confirmar la pantalla exacta del fallo automático.

Revisar `lib/arca-sync/browser.ts` en `openLedger` y `discardOtherDraft`. La detección actual depende del texto «borrador sin presentar» próximo a «otro período» y de un mes MM/AAAA. Exige datos iniciales, origen, CUIT y confirmación. Investigar variantes de pantalla y tiempos antes de cambiar selectores. Registrar etapa, duración, mes solicitado, mes detectado y código de salida sin HTML sensible.

| Estado comprobado | Resultado esperado |
|---|---|
| Borrador del mes pedido | Continuar sin descartar ni sobrescribir |
| Otro mes confirmado del mismo representado | Aplicar la regla de descarte autorizada una sola vez, validar diálogo y resultado, volver al mes pedido y verificarlo antes de descargar |
| Identidad ambigua, origen inesperado, período incierto, falta de datos iniciales o diálogo contradictorio | Detener sin borrar, explicar la causa y ofrecer reanudar |
| Espera agotada después de una operación | Releer estado antes de repetir. Evitar dos operaciones simultáneas de ventas y compras sobre el mismo borrador |

Probar diciembre → noviembre, mismo mes, cruce de año, cambio de representado, aviso sin fecha, respuesta lenta y doble clic en `tests/arca-sync-browser.test.ts`. Usar pantallas simuladas. No descartar borradores reales para probar.

### Factura B con CUIL y denominación vacía

Caso de ventas de Portal IVA del 02/11/2026, tipo 006, PDV 00009, número 00000005, $50.000. El estudio confirma consumidor final. Omitir el CUIL real de los ejemplos. En `lib/libro-iva-import/build.ts`, la falta de nombre deriva a revisión salvo la excepción para documento 99. El libro puede no informar la condición fiscal. Verificar el tipo documental de origen antes de aplicar una regla.

- Para la venta B con CUIL válido (tipo 86) y sin nombre, conservar tipo, número, importes y dato original. Priorizar denominación verificada del mismo cliente y documento. En su ausencia usar una etiqueta de visualización como «CUIL informado» o «Consumidor final» si consta esa condición. No inventar razón social, convertir a 99 ni inferir condición fiscal solo por ser B.
- Admitir la fila sin edición si cumple los restantes controles. Reprocesar el pendiente existente y marcarlo resuelto solo tras confirmar la incorporación. Si ya existe, enlazarlo sin duplicarlo. Habilitar corrección para las filas que sí requieren intervención.
- En `tests/libro-iva-import-portal.test.ts` probar CUIL sintético válido, inválido, nombre informado, documento 99, compra, importes inconsistentes, repetición y período cerrado. Verificar vista previa, persistencia y libro exportado sin propagar etiquetas internas como datos fiscales.

## P1 · Motor de importación

- Separar período contable local de borrador ARCA. Para ventas y compras usar un período abierto existente. Bloquear el cerrado. Crear el faltante solo si es posterior al último abierto o cerrado. Enviar un faltante histórico a revisión sin cambiar la fecha de origen. Revalidar bajo bloqueo antes de grabar. Ver `lib/dero-period.ts`.
- Programación por cliente en hora argentina. El día de ejecución en diciembre apunta a noviembre, enero a diciembre del año previo. La ejecución manual conserva la selección explícita. Ver `lib/arca-sync/calendar.ts`.
- Portal IVA para el régimen general. Mis Comprobantes solo para monotributistas. Nunca cambiar por demora. Revisar `lib/arca-sync/browser.ts`, `service.ts` en esa carpeta y `netlify/functions/arca-download-background.mts`. Ya hay ejecución en segundo plano y una espera de 240 segundos en una ruta. Medir cada etapa antes de modificar límites.
- Mostrar cola, apertura, espera de ARCA, descarga, validación, vista previa y confirmación. Al volver a la pantalla recuperar el avance. Reintentar lecturas transitorias con pausas propuestas de 10, 30 y 60 segundos dentro del presupuesto del proceso. Reanudar solo fuentes fallidas. Separar error, vacío confirmado, no aplicable y permiso pendiente.
- Comparar Dero Gestión, portal propio, archivos y ARCA por organización, cliente, libro, emisor, tipo, PDV y número. Si hay diferencias de importes, revisar. Conservar detalle del emisor para sugerir actividad según ficha IIBB y PDV, con excepción manual auditada. Ver `lib/dero-detail.ts`.
- Historial por origen con descargados, nuevos, existentes, pendientes y rechazados. Comprobar que cada fila tenga un destino, que los totales cierren y que repetir una corrida no duplique comprobantes ni asientos.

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
| 16/12/2026 | Referencia remota #137, revisión documental sobre copia local con cambios previos | 46 pruebas locales existentes aprobadas en las tres suites indicadas. Sin prueba real de los incidentes, migración ni despliegue | Incorporar recorrido 00.56.08, luego P0 y P1 |

En cada entrega agregar fecha, rama, commit o PR, alcance, decisiones, pruebas con resultado, cambios de datos, estado del despliegue, bloqueos y tarea exacta para retomar. Actualizar también las secciones que hayan quedado obsoletas.
