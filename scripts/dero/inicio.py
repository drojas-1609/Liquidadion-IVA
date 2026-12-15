"""Ejecutar con python3 inicio.py tras la vinculación. Para quitar, agregar --quitar."""
import hashlib, os, pathlib, plistlib, subprocess, sys

LABEL = 'ar.com.derocompany.ventas'
SHA = '13cfc659bcf35ac5f2d0d3de2d106978c037bfb2d3eda4ceb9f1650723d04429'

def config(script, root):
    return dict(Label=LABEL, ProgramArguments=[sys.executable, '-I', '-u', str(script)],
                RunAtLoad=True, KeepAlive=True, ThrottleInterval=60,
                StandardOutPath=str(root/'ventas.log'), StandardErrorPath=str(root/'errores.log'))

def main():
    if sys.platform!='darwin' or os.getuid()==0:
        sys.exit('Ejecutar en la Mac con tu usuario, sin sudo.')
    os.umask(0o077)
    home=pathlib.Path.home()
    root=home/'.dero'
    script=home/'Developer/DeroGestion/conector.py'
    dest=home/'Library/LaunchAgents'/(LABEL+'.plist')
    domain='gui/'+str(os.getuid())
    service=domain+'/'+LABEL
    launch='/bin/launchctl'
    def loaded():
        return subprocess.run([launch,'print',service],capture_output=True).returncode==0
    if sys.argv[1:]==['--quitar']:
        if loaded(): subprocess.run([launch,'bootout',service],check=True)
        dest.unlink(missing_ok=True)
        print('Inicio automático retirado. Se conservan los datos.')
        return
    if sys.argv[1:]: sys.exit('Opción inválida.')
    if script.is_symlink() or hashlib.sha256(script.read_bytes()).hexdigest()!=SHA or not (script.parent/'data/dero.db').is_file():
        sys.exit('Revisá la versión del conector y su ubicación.')
    if subprocess.run(['/usr/bin/security','find-generic-password','-s','Dero-Ventas','-a','conector'],capture_output=True).returncode:
        sys.exit('Falta vincular la clave en el Llavero. No se activó.')
    root.mkdir(mode=0o700,exist_ok=True)
    if root.is_symlink() or root.stat().st_mode & 0o077: sys.exit('Revisá permisos de ~/.dero.')
    dest.parent.mkdir(parents=True,exist_ok=True)
    data=plistlib.dumps(config(script,root))
    if dest.is_symlink() or (dest.exists() and dest.read_bytes()!=data): sys.exit('Ya hay otra configuración.')
    if not dest.exists():
        with dest.open('xb') as f: f.write(data)
    if not loaded(): subprocess.run([launch,'bootstrap',domain,str(dest)],check=True)
    if not loaded(): sys.exit('No se pudo registrar el inicio.')
    print('Inicio automático registrado. Verificá el resultado de la sincronización en ~/.dero/ventas.log y errores.log.')

if __name__=='__main__': main()
