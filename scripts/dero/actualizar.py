"""Actualización manual de la instalación conocida. Conserva la cola y el Llavero."""
import hashlib,os,pathlib,subprocess,sys,tempfile,fcntl
from contextlib import ExitStack
P=pathlib.Path
def digest(data):return hashlib.sha256(data).hexdigest()
def write(path,data):
    with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as tmp:
        tmp.write(data)
    os.replace(tmp.name,path)
def main():
    if sys.platform!='darwin' or os.getuid()==0:sys.exit('Ejecutá sin sudo en tu Mac.')
    os.umask(0o077)
    home=P.home()
    root=home/'.dero'
    folder=P(__file__).resolve().parent
    connector=home/'Developer/DeroGestion/conector.py'
    history=root/'historial20261112.py'
    if not (root/'sincronizacion.db').is_file() or not (connector.parent/'data/dero.db').is_file():
        sys.exit('No se encontró la instalación activa.')
    label='gui/'+str(os.getuid())+'/ar.com.derocompany.ventas'
    ctl='/bin/launchctl'
    if subprocess.run([ctl,'print',label],capture_output=True).returncode:sys.exit('El conector no está registrado.')
    targets=[(connector,'conector.py','13cfc659bcf35ac5f2d0d3de2d106978c037bfb2d3eda4ceb9f1650723d04429','c247dc1335180bd58ca6824cbcd9cedf2d664ad8c63e1e7aef6b4b890afaa5a6')]
    if history.exists():
        targets.append((history,'recuperar_ventas.py','eb674442d1b157c84730110ab682a6dcc300becfb94784ec1148a43587d33262','673ec57f18b47a320fbc1ce7e0ac308cc74d5fbcad2379e288213efbe631a259'))
    with ExitStack() as ctx:
        lock=ctx.enter_context((root/'historial.lock').open('a'))
        try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:sys.exit('Hay una recuperación en curso. Reintentá al finalizar.')
        changes=[]
        for path,name,old,new in targets:
            before=path.read_bytes()
            after=(folder/name).read_bytes()
            if path.is_symlink() or digest(before) not in (old,new) or digest(after)!=new:
                sys.exit('Versión desconocida. No se modificó la instalación.')
            if before!=after:changes.append((path,before,after))
        if not changes:print('Actualización ya instalada.');return
        print('Las próximas ventas incluirán las descripciones de los conceptos facturados en Dero Company. Se reiniciará el conector.')
        if input('Escribí ACTUALIZAR para continuar: ')!='ACTUALIZAR':return
        backup=P(tempfile.mkdtemp(prefix='anterior-',dir=root))
        for path,before,_ in changes:write(backup/path.name,before)
        try:
            for path,_,after in changes:write(path,after)
            subprocess.run([ctl,'kickstart','-k',label],check=True)
        except BaseException:
            for path,before,_ in changes:write(path,before)
            subprocess.run([ctl,'kickstart','-k',label])
            raise
        print('Actualización instalada. Copia de scripts anteriores:',backup)
if __name__=='__main__':main()
