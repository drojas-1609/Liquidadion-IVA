# Emisión real de comprobantes (EMI-3, parte 1)

Facturas y notas A, B y C del país, emitidas por el estudio en nombre de un cliente. Nace apagada.

## Activación

1. Pasos en ARCA y «Comprobar en ARCA» (pantalla Emisión electrónica del cliente).
2. Elegir el punto de venta.
3. El titular completa los datos impresos y toca «Activar la emisión». La base admite un solo cliente activo por estudio.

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
- El mes de la fecha tiene que estar abierto: conviene no cerrarlo antes de que venza ese plazo.

## Sin incluir

Exportación, factura MiPyME, TurIVA, envío al cliente (parte 2) y emisión por el propio cliente (etapa 4).
