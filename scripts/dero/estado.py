"""Diagnóstico local de solo lectura. Sin claves, red ni datos de clientes."""
import hashlib
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
from collections import Counter
from contextlib import closing

VERSION = "c247dc1335180bd58ca6824cbcd9cedf2d664ad8c63e1e7aef6b4b890afaa5a6"


def read(path):
    return closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True))


def counts(app, root):
    with read(root / "sincronizacion.db") as state:
        (start,) = state.execute("SELECT inicio FROM ajustes").fetchone()
        results = {i: (ok, reason) for i, ok, reason in state.execute("SELECT id,ok,motivo FROM estado")}
    summary = Counter()
    with read(app / "data/dero.db") as db:
        for (i,) in db.execute("""SELECT id FROM facturas WHERE id>? AND ambiente='produccion'
                                 AND resultado='A' AND cae IS NOT NULL""", (start,)):
            if i not in results:
                summary["Sin procesar"] += 1
                continue
            ok, reason = results[i]
            if ok == 1:
                summary["Confirmadas o existentes"] += 1
            elif reason in ("HTTP 401", "HTTP 403"):
                summary["Pendientes por autorización"] += 1
            elif reason == "CONEXION":
                summary["Pendientes por conexión"] += 1
            else:
                summary["Otras pendientes"] += 1
    return summary


def main():
    if sys.platform != "darwin" or os.getuid() == 0:
        sys.exit("Ejecutá con tu usuario de Mac, sin sudo.")
    app = Path.home() / "Developer/DeroGestion"
    root = Path.home() / ".dero"
    service = "gui/" + str(os.getuid()) + "/ar.com.derocompany.ventas"
    job = subprocess.run(["/bin/launchctl", "print", service], capture_output=True, text=True)
    active = job.returncode == 0 and any(line.strip() == "state = running" for line in job.stdout.splitlines())
    print("Servicio en ejecución:", "sí" if active else "no")
    try:
        digest = hashlib.sha256((app / "conector.py").read_bytes()).hexdigest()
        print("Versión con detalle:", "instalada" if digest == VERSION else "distinta o anterior")
        summary = counts(app, root)
    except (OSError, sqlite3.Error, TypeError, ValueError):
        sys.exit("No se pudo leer la instalación o la cola local. Revisá la ubicación y los permisos.")
    print("Ventas autorizadas posteriores al inicio:", sum(summary.values()))
    for key in ("Confirmadas o existentes", "Sin procesar", "Pendientes por autorización",
                "Pendientes por conexión", "Otras pendientes"):
        print(key, summary[key])
    print("El historial anterior se controla por separado. Este informe no prueba la conexión actual.")


if __name__ == "__main__":
    main()
