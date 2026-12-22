from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
import unittest
from estado import counts


class Estado(unittest.TestCase):
    def test_scope_and_privacy(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "data").mkdir()
            with closing(sqlite3.connect(root / "sincronizacion.db")) as db:
                db.executescript("""create table ajustes(inicio); insert into ajustes values(1);
                    create table estado(id,ok,motivo);
                    insert into estado values (2,1,'OK'),(3,0,'HTTP 403'),(4,0,'CONEXION'),(5,0,'privado');""")
            with closing(sqlite3.connect(root / "data/dero.db")) as db:
                db.executescript("""create table facturas(id,ambiente,resultado,cae);
                    insert into facturas values (7,'test','A','x'),(8,'produccion','R','x'),(9,'produccion','A',null);""")
                db.executemany("insert into facturas values (?,'produccion','A','x')", [(i,) for i in range(1,7)])
                db.commit()
            self.assertEqual(counts(root, root), {"Confirmadas o existentes":1, "Sin procesar":1,
                "Pendientes por autorización":1, "Pendientes por conexión":1, "Otras pendientes":1})

    def test_missing_queue(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with self.assertRaises(sqlite3.OperationalError):
                counts(root, root)
            self.assertFalse((root / "sincronizacion.db").exists())
