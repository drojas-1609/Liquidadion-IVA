"""Uso local: python3 exportar_ventas.py BASE.sqlite CUIT AAAA-MM
Crea un CSV privado para Ventas > Mis Comprobantes, sin conectar a ARCA.
Verificar CUIT y período de destino antes de importar. El CSV contiene datos fiscales.
"""
import csv
import os
import re
import sqlite3
import sys
from decimal import Decimal
from pathlib import Path

HEADER = 'Fecha de Emisión;Tipo de Comprobante;Punto de Venta;Número Desde;Número Hasta;Cód. Autorización;Tipo Doc. Receptor;Nro. Doc. Receptor;Denominación Receptor;Tipo Cambio;Moneda;Imp. Neto Gravado IVA 0%;IVA 2,5%;Imp. Neto Gravado IVA 2,5%;IVA 5%;Imp. Neto Gravado IVA 5%;IVA 10,5%;Imp. Neto Gravado IVA 10,5%;IVA 21%;Imp. Neto Gravado IVA 21%;IVA 27%;Imp. Neto Gravado IVA 27%;Imp. Neto Gravado Total;Imp. Neto No Gravado;Imp. Op. Exentas;Otros Tributos;Total IVA;Imp. Total'.split(';')


def row(f, issuer):
    xml = f['pedido'] or ''
    if not re.search(r'<ar:Auth>.*?<ar:Cuit>'+issuer+r'</ar:Cuit></ar:Auth>', xml, re.S):
        raise ValueError('Emisor sin verificar')
    if f['tipo'] not in (1, 3, 6, 8) or not re.fullmatch('[0-9]{14}', str(f['cae'])):
        raise ValueError('Tipo o CAE inválido')
    values = [Decimal(0)] * 11
    pattern = r'<ar:AlicIva><ar:Id>(\d+)</ar:Id><ar:BaseImp>([\d.]+)</ar:BaseImp><ar:Importe>([\d.]+)</ar:Importe></ar:AlicIva>'
    items = re.findall(pattern, xml)
    if not items or len(items) != xml.count('<ar:AlicIva>') or '<ar:MonId>PES</ar:MonId>' not in xml:
        raise ValueError('Revisar desglose y moneda')
    for code, base, vat in items:
        i = {'3': 0, '9': 2, '8': 4, '4': 6, '5': 8, '6': 10}[code]
        values[i] += Decimal(base)
        if i:
            values[i-1] += Decimal(vat)
        elif Decimal(vat):
            raise ValueError('IVA al cero inconsistente')
    net, tax = sum(values[::2]), sum(values[1::2])
    if [net, tax, net+tax] != [Decimal(str(f[k])) for k in ('neto','iva','total')]:
        raise ValueError('Importes inconsistentes')
    name = f['nombre'].strip()
    if not name or name[0] in '=+-@' or not str(f['doc_nro']).isdigit():
        raise ValueError('Revisar receptor')
    return [f['fecha'], f['tipo'], f['pto_vta'], f['numero'], f['numero'], f['cae'],
            f['doc_tipo'], f['doc_nro'], name, '1', '$'] + [
                format(x,'.2f').replace('.',',') for x in values+[net,0,0,0,tax,net+tax]]


def export(db, issuer, month):
    if not re.fullmatch('[0-9]{11}',issuer) or not re.fullmatch('20[0-9]{2}-(0[1-9]|1[0-2])',month):
        raise ValueError('Revisar CUIT y mes')
    query = """SELECT f.fecha,f.tipo,f.pto_vta,f.numero,f.cae,f.doc_tipo,f.doc_nro,
                f.pedido,f.neto,f.iva,f.total,coalesce(nullif(c.razon_social,''),c.nombre) AS nombre
                FROM facturas f LEFT JOIN clientes c ON c.id=f.cliente_id
                WHERE f.ambiente='produccion' AND f.resultado='A' AND f.fecha LIKE ?
                ORDER BY f.fecha,f.id"""
    with sqlite3.connect(Path(db).resolve().as_uri()+'?mode=ro',uri=True) as con:
        con.row_factory = sqlite3.Row
        rows = [row(f,issuer) for f in con.execute(query,(month+'-%',))]
    if not rows or len({tuple(r[1:4]) for r in rows}) != len(rows):
        raise ValueError('Sin ventas autorizadas o hay duplicados')
    target = f'ventas_{issuer}_{month}.csv'
    with os.fdopen(os.open(target, os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600),'w',encoding='utf8',newline='') as out:
        csv.writer(out,delimiter=';',quoting=csv.QUOTE_ALL,lineterminator='\n').writerows([HEADER,*rows])


if __name__ == '__main__':
    export(*sys.argv[1:])
