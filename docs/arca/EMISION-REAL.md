# Emisión real de comprobantes (EMI-3, parte 1)

Facturas y notas A, B y C del país, facturas de crédito MiPyME y facturas E de servicios, emitidas por el estudio en nombre de un cliente o por el propio cliente desde su acceso. Nace apagada.

## Activación

1. Pasos en ARCA y «Comprobar en ARCA» (pantalla Emisión electrónica del cliente).
2. Elegir el punto de venta.
3. El titular completa los datos impresos y toca «Activar la emisión». Pueden estar activos varios clientes a la vez.

Si una comprobación posterior no encuentra la delegación o el punto de venta, la emisión se apaga sola.

## Clasificación por renglón

- Cada producto o servicio del cliente lleva su IVA, su actividad de ARCA (IVA) y su actividad de Ingresos Brutos: son nomencladores distintos.
- La venta guarda sus renglones (`InvoiceItem`), en pesos, y suman exactamente el comprobante. IVA Simple e Ingresos Brutos (local y Convenio Multilateral) leen los renglones cuando existen; si no, la actividad del comprobante, como antes.
- La actividad de un renglón se puede corregir después, con el mes abierto. El comprobante no cambia.
- Las versiones de IVA cerradas conservan su huella: los renglones entran a la huella sólo si existen.

## Orden de la emisión

1. Controles sin ARCA: emisión activa, mes abierto, datos y clasificación. La pantalla muestra el comprobante completo.
2. ARCA informa el próximo número y el pedido se guarda (`RESERVED`).
3. Se pide el CAE. Si no llega respuesta, queda en espera y no se puede emitir otro del mismo tipo: «Consultar en ARCA» reintenta con el mismo número.
4. Se guarda el CAE y recién después se registra la venta. Si el registro falla, «Registrar en ventas» lo completa sin volver a pedir CAE.

Repetir el mismo pedido no emite dos veces. Si el importador trajo la venta antes, se completa esa misma. Lo emitido no se edita ni se elimina: se corrige con una nota, que va al mismo cliente y, si es de crédito, no supera lo que queda del original.

## Fechas (validación 10016 de WSFEv1)

- Sólo productos: hasta 5 días antes o después, sin pasar al mes siguiente.
- Con servicios: hasta 10 días antes o después.
- Nunca anterior a la del último comprobante del mismo tipo y punto de venta.
- Cuando emite el estudio, el mes de la fecha tiene que estar abierto. Cuando emite el cliente, no (ver abajo).

## Acceso del cliente

- El estudio lo invita por correo desde Emitir comprobantes («Acceso del cliente»); la invitación vence y se puede reenviar, anular o quitar. Un acceso por cliente. Un usuario del estudio no puede usar ese mismo correo.
- El cliente entra por el mismo ingreso y ve sólo `/facturacion`: emite, baja el PDF, hace notas y consulta en ARCA lo que quedó sin respuesta. El cliente sale de su acceso, nunca del pedido; las rutas del estudio no le responden.
- Elige entre los productos y servicios que cargó el estudio y no ve actividades. Las notas son sólo sobre comprobantes emitidos desde la app.
- **Mes cerrado o sin crear:** el cliente emite igual, dentro del plazo de ARCA. El comprobante sale con CAE y queda sin registrar en Ventas. Inicio, el resumen del cliente y Emitir comprobantes lo avisan; el estudio reabre el mes y toca «Registrar en ventas». Si ese mes ya se presentó, corresponde rectificar.

## Factura E (servicios al exterior)

- Se delega, se comprueba y se activa aparte (servicio `wsfex`), con su propio punto de venta. El logo es el mismo.
- El país y el tipo de cliente («CUIT país») salen de las tablas de ARCA en el momento (FEXGetPARAM_DST_pais y FEXGetPARAM_DST_CUIT). No hay lista propia.
- Entra en Ventas en pesos, al 0 % y con código de operación X: fuera de la apertura del débito fiscal, dentro del total de exportaciones.
- **Ingresos Brutos:** suma a la base de su actividad, como las demás ventas. En Santa Cruz, el art. 167 inc. d) del Código Fiscal excluye las exportaciones de «productos y mercaderías»; no nombra los servicios. Otro criterio lo define el estudio.
- Notas sólo sobre facturas E emitidas desde la app.

## Factura de crédito MiPyME

- Se marca en la factura común a un cliente con CUIT. Pide CBU (registrado en ARCA), forma de transmisión y vencimiento; remitos, opcional. El último CBU usado queda propuesto.
- La app no decide si corresponde: lo controla ARCA, que rechaza la factura común cuando debía ser MiPyME (10192) y la MiPyME cuando el cliente no es empresa grande ni adherida (10180).
- La nota sobre una MiPyME también es MiPyME y pregunta si el cliente rechazó el comprobante (anulación) o si es un ajuste.
- Sin probar contra ARCA: homologación pide un CBU y una empresa grande registrados.

## Sin incluir

Exportación de productos, TurIVA, envío por WhatsApp y envío por mail desde el acceso del cliente.
