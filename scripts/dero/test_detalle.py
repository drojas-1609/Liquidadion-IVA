import sqlite3,tempfile,pathlib,unittest
from conector import agregar_detalle
class Detalle(unittest.TestCase):
 def test_lineas(self):
    with tempfile.TemporaryDirectory() as root:
        path=pathlib.Path(root)/'demo.db'
        with sqlite3.connect(path) as db:
            db.executescript("""create table facturas(id,liquidacion_id);
            create table facturas_pagos(factura_id,tarea);
            create table lineas(id,liquidacion_id,tarea,neto,iva,facturar);
            insert into facturas values(1,55);
            insert into lineas values(1,55,'Honorarios contables',100,21,1),(2,55,'interno',100,21,0);""")
            def run(n):return agregar_detalle(path,{'id':1},{'neto':n,'iva':'21.00'})
            self.assertEqual(run('100')['detalle'],['Honorarios contables'])
            self.assertNotIn('detalle',run('99'))
            db.execute("insert into facturas_pagos values(1,'Liquidación de IVA')")
            db.commit()
            self.assertEqual(run('100')['detalle'],['Liquidación de IVA'])
