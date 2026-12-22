"""Recuperación acotada al historial previo a la activación, sin tocar el conector en vivo."""
import os, sys, pathlib, subprocess, plistlib, sqlite3, hashlib, hmac, time, json, urllib.request, urllib.error, datetime, runpy, fcntl
from contextlib import closing
from collections import Counter
from decimal import Decimal, InvalidOperation

HOME=pathlib.Path.home()
ROOT=HOME/'.dero'
APP=HOME/'Developer/DeroGestion'
LABEL='ar.com.derocompany.historial20261112'
PLIST=HOME/'Library/LaunchAgents'/(LABEL+'.plist')
WORKER=ROOT/'historial20261112.py'
HASH='c247dc1335180bd58ca6824cbcd9cedf2d664ad8c63e1e7aef6b4b890afaa5a6'
CUIT='20322704934'
DOMAIN='gui/'+str(os.getuid())
SERVICE=DOMAIN+'/'+LABEL
def read(path):
    return closing(sqlite3.connect(path.resolve().as_uri()+'?mode=ro',uri=True))
def candidatos(app,root):
    with read(root/'sincronizacion.db') as state:
        inicio,=state.execute('select inicio from ajustes').fetchall()
    with read(app/'data/dero.db') as db:
        db.row_factory=sqlite3.Row
        return db.execute("""SELECT f.id,f.ambiente,f.resultado,f.tipo,f.pto_vta,f.numero,f.fecha,f.cae,
        f.doc_tipo,f.doc_nro,f.condicion_iva,f.neto,f.iva,f.total,f.pedido,
        coalesce(nullif(c.razon_social,''),c.nombre) nombre FROM facturas f LEFT JOIN clientes c ON c.id=f.cliente_id
        WHERE f.ambiente='produccion' AND f.resultado='A' AND f.id<=?
        AND f.fecha >= '2026-11-01' AND f.fecha < '2027-01-01' ORDER BY f.fecha,f.id""",inicio).fetchall()
def validar(f,mod):
    try:
        d=mod['datos'](f)
        if d['emisor']!=CUIT or d['tipo'] not in (1,3,6,8):return
        if datetime.date.fromisoformat(d['fecha']).isoformat()!=d['fecha']:return
        if not all(Decimal(d[k]).is_finite() for k in ('neto','iva','total')):return
        return d
    except (ValueError,TypeError,KeyError,InvalidOperation):return
def enviar(d,key,mod):
    body=json.dumps(d,separators=(',',':')).encode()
    ts=str(int(time.time()))
    sig=hmac.new(key,ts.encode()+b'.'+body,hashlib.sha256).hexdigest()
    req=urllib.request.Request(mod['ENDPOINT'],body,{'Content-Type':'application/json','X-Dero-Time':ts,'X-Dero-Signature':sig})
    try:
        with urllib.request.build_opener(mod['Directo']()).open(req,timeout=25) as r:
            result=json.load(r).get('result')
            return {'created':'incorporado','same':'existente'}.get(result,'revisar')
    except urllib.error.HTTPError as e:return 'HTTP '+str(e.code)
    except (OSError,ValueError,AttributeError):return 'sin confirmar'
def huella(d):
    return hashlib.sha256(json.dumps(d,sort_keys=True).encode()).hexdigest()
def procesar(db,items,send):
    for i,d in items.items():
        reg=db.execute('select firma,estado from cola where id=?',(i,)).fetchone()
        if not reg or reg[1] in ('incorporado','existente'):continue
        estado=send(d) if d and reg[0]==huella(d) else 'revisar'
        with db:db.execute('update cola set estado=? where id=?',(estado,i))
        if estado in ('HTTP 401','HTTP 403','HTTP 429','sin confirmar'):break
def launch(*args):
    return subprocess.run(['/bin/launchctl',*args],capture_output=True).returncode==0
def instalar():
    data=pathlib.Path(__file__).read_bytes()
    config=plistlib.dumps(dict(Label=LABEL,ProgramArguments=[sys.executable,'-I',str(WORKER),'--cola'],StartInterval=300,StandardOutPath=str(ROOT/'historial.log'),StandardErrorPath=str(ROOT/'historial-error.log')))
    for path,content in [(WORKER,data),(PLIST,config)]:
        if path.is_symlink() or (path.exists() and path.read_bytes()!=content):sys.exit('Existe otra versión. No se sobrescribió.')
        if not path.exists():
            with path.open('xb') as fp:fp.write(content)
    if not launch('print',SERVICE) and not launch('bootstrap',DOMAIN,str(PLIST)):sys.exit('No se pudo programar la cola.')
def main():
    os.umask(0o077)
    if sys.platform!='darwin' or os.getuid()==0 or ROOT.is_symlink() or ROOT.stat().st_mode&0o077:sys.exit('Verificá usuario y carpeta privada .dero.')
    args=sys.argv[1:]
    if args==['--quitar']:
        if launch('print',SERVICE) and not launch('bootout',SERVICE):sys.exit('No se pudo detener la cola.')
        PLIST.unlink(missing_ok=True)
        print('Reintentos históricos desactivados. El conector normal sigue funcionando.');return
    if args not in ([],['--cola'],['--estado']):sys.exit('Opción inválida.')
    with open(ROOT/'historial.lock','a') as lock,closing(sqlite3.connect(ROOT/'historial20261112.db')) as db:
        try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:sys.exit('Hay un proceso en curso.')
        db.execute('create table if not exists cola(id integer primary key,mes text,firma text,estado text)')
        def resumen():
            for mes,estado,n in db.execute('select mes,estado,count(*) from cola group by mes,estado order by mes,estado'):print(mes,estado,n)
        if args==['--estado']:resumen();return
        if args and not db.execute("select 1 from cola where estado not in ('incorporado','existente')").fetchone():return
        script=APP/'conector.py'
        if script.is_symlink() or hashlib.sha256(script.read_bytes()).hexdigest()!=HASH:sys.exit('Versión del conector diferente.')
        mod=runpy.run_path(str(script))
        rows=candidatos(APP,ROOT)
        items={f['id']:validar(f,mod) for f in rows}
        if not args:
            for mes in ['2026-11','2026-12']:
                grupo=[f for f in rows if f['fecha'][:7]==mes]
                aptos=[items[f['id']] for f in grupo if items[f['id']]]
                total=sum((Decimal(d['total'])*(-1 if d['tipo'] in (3,8) else 1) for d in aptos),Decimal(0))
                print(mes,'anteriores al inicio:',len(grupo),'compatibles:',len(aptos),'a revisar:',len(grupo)-len(aptos),'total compatible con IVA:',total)
            if not any(items.values()):return
            print('Se enviarán los compatibles de ambos meses a Dero Company. Se instalará una tarea local de reintento cada 5 minutos para los pendientes. --estado consulta y --quitar desactiva.')
            if input('Escribí IMPORTAR para confirmar o Enter para salir: ')!='IMPORTAR':return
            with db:
                for i,d in items.items():
                    if d:db.execute("insert or ignore into cola values(?,?,?,'pendiente')",(i,d['fecha'][:7],huella(d)))
            instalar()
        key=bytes.fromhex(subprocess.check_output(['/usr/bin/security','find-generic-password','-s','Dero-Ventas','-a','conector','-w'],text=True).strip())
        if len(key)!=32:sys.exit('Revisá el Llavero.')
        def con_detalle(d):
            f=next(row for row in rows if items[row['id']] is d)
            return enviar(mod['agregar_detalle'](APP/'data/dero.db',f,d),key,mod)
        procesar(db,items,con_detalle)
        resumen()
if __name__=='__main__':main()
