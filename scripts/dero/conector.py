"""Lectura local de Dero Gestión. Nunca envía el XML ni archivos de la Mac."""
import datetime, hashlib, hmac, json, os, pathlib, re, sqlite3, subprocess, time, urllib.request, urllib.error
from decimal import Decimal
from contextlib import closing
ENDPOINT='https://derocompanygestion.netlify.app/api/internal/dero'
class Directo(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args):return None

def datos(f):
    if f['ambiente']!='produccion' or f['resultado']!='A' or not re.fullmatch(r'[0-9]{14}',f['cae'] or ''):raise ValueError()
    xml=f['pedido'] or ''
    emisores=re.findall(r'<ar:Cuit>([0-9]+)</ar:Cuit>',xml)
    if not emisores or len(set(emisores))!=1 or '<ar:MonId>PES</ar:MonId>' not in xml:raise ValueError()
    rates=re.findall(r'<ar:AlicIva>\s*<ar:Id>([0-9]+)</ar:Id>',xml)
    if len(rates)!=1:raise ValueError()
    d={k:f[k] for k in ('tipo','pto_vta','numero','fecha','cae','doc_tipo','doc_nro','condicion_iva','nombre')}
    for k in ('neto','iva','total'):d[k]=format(Decimal(str(f[k])),'.2f')
    return dict(d,emisor=emisores[0],rate={'3':'0','4':'10.5','5':'21','6':'27'}[rates[0]])

def agregar_detalle(path,f,d):
    # No enviar presupuestos, referencias de pago, XML ni datos de contacto.
    try:
        with closing(sqlite3.connect(path.resolve().as_uri()+'?mode=ro',uri=True)) as db:
            pago=db.execute("select tarea from facturas_pagos where factura_id=?",(f['id'],)).fetchone()
            if pago:
                labels=[pago[0]]
            else:
                lines=db.execute("""select l.tarea,l.neto,l.iva from lineas l join facturas f
                   on f.liquidacion_id=l.liquidacion_id where f.id=? and l.facturar=1 order by l.id limit 21""",(f['id'],)).fetchall()
                if not lines or len(lines)>20:return d
                for index,field in [(1,'neto'),(2,'iva')]:
                    if sum(Decimal(str(row[index])) for row in lines).quantize(Decimal('0.01'))!=Decimal(d[field]):return d
                labels=[row[0] for row in lines]
            labels=[' '.join((v or '').split()) for v in labels]
            if not all(0<len(x)<=180 for x in labels) or len(' · '.join(labels))>390:return d
            enriched=dict(d,detalle=labels)
            return enriched if len(json.dumps(enriched).encode())<=8192 else d
    except (sqlite3.Error,ArithmeticError,TypeError,ValueError,AttributeError):
        return d

def enviar(d,key):
    body=json.dumps(d,separators=(',',':')).encode()
    ts=str(int(time.time()))
    sig=hmac.new(key,ts.encode()+b'.'+body,hashlib.sha256).hexdigest()
    req=urllib.request.Request(ENDPOINT,body,{'Content-Type':'application/json','X-Dero-Time':ts,'X-Dero-Signature':sig})
    with urllib.request.build_opener(Directo()).open(req,timeout=25) as r:
        return r.status in (200,201) and json.load(r).get('result') in ('created','same')

def ciclo(path,state,key):
    with closing(sqlite3.connect(path.resolve().as_uri()+'?mode=ro',uri=True)) as db:
        db.row_factory=sqlite3.Row
        rows=db.execute("""SELECT f.id,f.ambiente,f.resultado,f.tipo,f.pto_vta,f.numero,f.fecha,f.cae,
        f.doc_tipo,f.doc_nro,f.condicion_iva,f.neto,f.iva,f.total,f.pedido,
        coalesce(nullif(c.razon_social,''),c.nombre) nombre FROM facturas f LEFT JOIN clientes c ON c.id=f.cliente_id
        WHERE f.ambiente='produccion' AND f.resultado='A' AND f.cae IS NOT NULL AND f.id>? ORDER BY f.id""",
        (state.execute('select inicio from ajustes').fetchone()[0],)).fetchall()
    for f in rows:
        if state.execute('select 1 from estado where id=? and (ok=1 or proximo>?)',(f['id'],time.time())).fetchone():continue
        ok=False
        try:
            ok=enviar(agregar_detalle(path,f,datos(f)),key)
            code='OK' if ok else 'REVISAR'
        except (KeyError,ValueError,TypeError):code='REVISAR'
        except urllib.error.HTTPError as e:code='HTTP '+str(e.code)
        except OSError:code='CONEXION'
        with state:state.execute('insert or replace into estado values (?,?,?,?)',(f['id'],int(ok),time.time()+300,code))
        if not ok:print('Pendiente local',f['id'],code,flush=True)

if __name__=='__main__':
    os.umask(0o077)
    root=pathlib.Path.home()/'.dero'
    root.mkdir(mode=0o700,exist_ok=True)
    path=pathlib.Path(__file__).resolve().parent/'data'/'dero.db'
    key=bytes.fromhex(subprocess.check_output(['security','find-generic-password','-s','Dero-Ventas','-a','conector','-w'],text=True).strip())
    if len(key)!=32:raise SystemExit('Clave inválida')
    with closing(sqlite3.connect(root/'sincronizacion.db')) as state:
        state.executescript('create table if not exists ajustes(inicio integer);create table if not exists estado(id integer primary key,ok integer,proximo real,motivo text);')
        if not state.execute('select 1 from ajustes').fetchone():
            with closing(sqlite3.connect(path.as_uri()+'?mode=ro',uri=True)) as db:
                start=db.execute('select coalesce(max(id),0) from facturas').fetchone()[0]
            with state:state.execute('insert into ajustes values (?)',(start,))
            print('Sincronización iniciada para nuevas emisiones.',flush=True)
        while True:
            ciclo(path,state,key)
            time.sleep(30)
