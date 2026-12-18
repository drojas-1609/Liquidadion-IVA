import unittest, tempfile, sqlite3, pathlib, conector
from unittest.mock import patch
class Conector(unittest.TestCase):
 def test_solo_aprobados(self):
    with tempfile.TemporaryDirectory() as root, sqlite3.connect(':memory:') as state:
        path=pathlib.Path(root)/'dero.db'
        state.executescript('create table ajustes(inicio integer);insert into ajustes values (1);create table estado(id integer primary key,ok integer,proximo real,motivo text);')
        with sqlite3.connect(path) as db:
            db.executescript("""create table clientes(id integer, razon_social text,nombre text);
            insert into clientes values(1,'Receptor','Nombre');
            create table facturas(id integer,ambiente text,resultado text,tipo integer,pto_vta integer,numero integer,fecha text,cae text,doc_tipo integer,doc_nro text,condicion_iva integer,neto real,iva real,total real,pedido text,cliente_id integer);""")
            for i,amb,res in [(1,'produccion','A'),(2,'homologacion','A'),(3,'produccion','R'),(4,'produccion','A')]:
                db.execute("insert into facturas values (?,?,?,1,5,7,'2026-01-01','12345678901234',80,'30999999995',1,100,21,121,?,1)",(i,amb,res,'<ar:Cuit>20999999999</ar:Cuit><ar:MonId>PES</ar:MonId><ar:AlicIva><ar:Id>5</ar:Id><ar:Token>privado</ar:Token>'))
        with patch('conector.enviar',return_value=True) as send:
            for _ in range(2):conector.ciclo(path,state,b'key')
            self.assertEqual(send.call_count,1)
            payload=send.call_args.args[0]
            self.assertEqual(payload['total'],'121.00')
            self.assertNotIn('privado',str(payload))
            self.assertNotIn('pedido',payload)
