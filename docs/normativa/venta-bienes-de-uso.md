# Venta de bienes de uso y venta y reemplazo

Fuentes consultadas el 25/12/2026: [ley, t.o. 2019](https://servicios.infoleg.gob.ar/infolegInternet/anexos/330000-334999/332890/texact.htm), [decreto 862/2019](https://servicios.infoleg.gob.ar/infolegInternet/anexos/330000-334999/332991/texact.htm), [consultas frecuentes de ARCA](https://servicioscf.afip.gob.ar/publico/abc/ABCpaso2.aspx?cat=727), [RG 2140](https://biblioteca.afip.gob.ar/search/query/norma.aspx?p=t:RAG%7Cn:2140%7Co:3%7Ca:2006%7Cf06/10/2006) y [manual de Ganancias de FACPCE, tomo III](https://www.facpce.org.ar/wp-content/uploads/2026/05/Tomo-III-MANUAL-GANANCIAS-CEAT-2026.pdf). Código en `lib/income-tax/asset-sales*.ts`, común a sociedades y personas humanas.

## Venta (art. 62)

- La ganancia es el precio sin IVA menos el costo computable: costo de compra actualizado menos las amortizaciones ordinarias de los años transcurridos. Como en Bienes de uso, año completo el de la compra y nada el de la venta.
- **Actualización** (art. 93): por IPC, sólo lo comprado en ejercicios iniciados desde 2018. Hasta el mes de venta. Si corresponde el ajuste por inflación impositivo (art. 106: más del 100 % en 36 meses), hasta el cierre anterior, y lo comprado en el mismo ejercicio no se actualiza. Ese ajuste alcanza a sociedades y empresas unipersonales (arts. 53 y 105), no a la cuarta categoría.
- **Sociedades:** se saca el resultado que ya está en el balance histórico. Con ajuste por inflación, el valor al inicio de lo vendido se computa en el estático (art. 106 inc. a, anteúltimo párrafo): la app avisa el importe y el estudio lo carga.
- **Personas:** es ganancia aunque no sea habitual (art. 2, punto 3). Suma en la categoría de la actividad a la que estaba afectado el bien.

## Autos con tope

El art. 92 inc. l) limita la deducción de «amortizaciones y pérdidas por desuso» a las de un auto de $ 20.000. No nombra la venta. El art. 62 resta las amortizaciones ordinarias «de conformidad con lo dispuesto en el punto 1 del artículo 88», sin remitir al 92. **Criterio de la app:** el costo al vender se calcula sobre el costo total, con la amortización completa y sin tope.

- **Punto sin definir por el fisco:** no se encontró dictamen, consulta de ARCA ni fallo. Coincide con la [colaboración técnica publicada por el Consejo de Salta](https://www.consejosalta.org.ar/wp-content/uploads/Info.-Gral.-Valor-residual.doc) (R. Amaro Gómez, 14/05/2012), que aclara que no había pronunciamientos.
- Restar sólo la amortización admitida deduciría en la venta todo lo que el tope no dejó deducir. Limitar también el costo a $ 20.000 daría más impuesto, sin una norma que lo diga.

## Venta y reemplazo (art. 71; decreto, arts. 159 y 184)

- Es optativa. La ganancia no tributa en la venta: baja el costo del bien nuevo, que se amortiza por menos. Es un diferimiento, no una exención.
- Vale para sociedades, empresas y cuarta categoría. Un bien mueble amortizable sólo se reemplaza con otro mueble amortizable, y dentro del país (consultas 448010 y 792378). Un inmueble, sólo con otro inmueble.
- **Plazo:** un año entre las dos operaciones, también si se compró antes de vender.
- **Reemplazo comprado en un ejercicio anterior:** lo amortizado de más se devuelve en el ejercicio de la venta, actualizado.
- **No se compró en el año:** la ganancia tributa en el ejercicio en que vence el plazo, actualizada por IPC desde el cierre de la venta. Pueden corresponder intereses.
- **La ganancia supera el costo del nuevo:** se afecta hasta ese costo; el resto tributa en el ejercicio en que vence el plazo.
- **Reemplazo que es un auto con tope:** su amortización ya está limitada, así que baja sólo si el costo reducido queda por debajo de $ 20.000. La ganancia diferida aparece cuando se vende ese auto, con el costo reducido.
- **Trámite:** la opción se comunica en «Transferencia de Inmuebles» antes del vencimiento de la declaración del ejercicio de la venta, también en bienes muebles, y después se informa la compra. ARCA entendió que comunicarla tarde hace perder la opción (dictamen DI ATEC 36/2009); el Tribunal Fiscal resolvió lo contrario («Gena» y «Perfecto López», 2006).

## Inmuebles

**Quiénes.** Sociedades y empresas unipersonales (decreto, art. 157: van por la tercera categoría). Los demás inmuebles de personas humanas pagan el 15 % del art. 99 y están exentos desde 2026 (ley, art. 26 inc. n, y decreto 406/2026); no tienen opción de reemplazo (decreto, art. 184) y se cargan en «Otras rentas». La app rechaza un inmueble afectado a la cuarta categoría.

**Costo al vender** (art. 63). Compra con gastos, más obras y mejoras, cada una actualizada desde su fecha. Se resta la amortización del edificio: 2 % anual por trimestre, desde el de la afectación hasta el anterior al de la venta (art. 87). El terreno no se amortiza. Se admite una vida útil menor si se comunicó a ARCA.

**Reemplazo** (art. 71, segundo párrafo; decreto, art. 159).
- El vendido tiene que haber estado afectado, o alquilado, dos años como mínimo. Valen terrenos y campos.
- Sirve comprar otro inmueble, comprar un terreno y construir, o construir en un terreno propio.
- **Plazos:** un año entre la venta y la compra o el inicio de la obra; la obra termina dentro de los cuatro años de iniciada.
- **Reinversión:** se difiere la proporción del precio que se reinvirtió. Precio e inversión se comparan a moneda del mismo mes: el de la compra, el de la venta si se compró antes, o el de fin de obra.
- El resto tributa actualizado en el ejercicio en que vence el plazo: un año en la compra, cuatro desde el inicio en la obra.
- **Efecto:** baja la amortización del edificio nuevo. Lo que corresponde al terreno queda diferido hasta su venta.

**Criterios de la app, sin norma expresa.**
- La ganancia afectada baja terreno y edificio en proporción a su costo.
- La amortización del edificio nuevo empieza en el trimestre de la compra o del fin de obra. Si empezó a usarse después, hay que corregirla.
- En una obra terminada antes, lo no reinvertido espera el vencimiento de los cuatro años, como dice el texto del decreto.

**Terrenos:** el Tribunal Fiscal admitió el reemplazo por un campo, en fallo dividido («Santiestrella», 05/12/2006). Desde la ley 27.430, el art. 71 los incluye.

## Lo que entra solo desde «Bienes de uso»

*Confirmado por el titular el 26/12/2026.* Código en `lib/income-tax/asset-sales-auto.ts` y `lib/eecc/asset-invoices.ts`.

- **Alta:** el costo se arma con las facturas de compra, sin el IVA computable, más el flete, el patentamiento o la instalación. Una factura se puede repartir entre varios bienes, sin superar lo que vale. Lo que se suma al costo deja de ser gasto del año en la declaración de personas. En sociedades el gasto sale de los libros: el control contra el mayor muestra la diferencia hasta que se corrija la cuenta.
- **Venta:** con la baja y el precio cargados en el bien, la venta entra sola. En personas se resta lo que la factura asociada ya sumó en las ventas; en sociedades, el resultado que ya está en el balance.
- **Queda con aviso, sin sumar:** inmuebles y terrenos (falta la parte del terreno), un bien que puede haber reemplazado a otro, la factura de otro año, falta de categoría y años con cambio de régimen. La venta cargada a mano manda.
- **Autos:** el tope se indica una vez en el bien. Los gastos con tope de $ 7.200 siguen a mano.
- **Vida útil propuesta por el estudio:** inmuebles 50 años; muebles, instalaciones y máquinas 10; rodados 5; computación 3. Se puede cambiar.

## Lo que no hace todavía

Un reemplazo compuesto por varios inmuebles comprados, permutas, desuso (art. 70), siniestros (decreto, art. 205) y venta de intangibles.
