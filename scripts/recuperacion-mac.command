#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
export PATH="/opt/homebrew/opt/libpq/bin:/opt/homebrew/opt/postgresql@17/bin:/opt/homebrew/bin:/usr/local/opt/libpq/bin:/usr/local/bin:$PATH"
for dep in node pg_dump pg_restore psql python3; do
  command -v "$dep" >/dev/null || { echo "Falta instalar $dep. Se necesita Node 22 o superior y clientes PostgreSQL compatibles."; exit 1; }
done
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)" || { echo "Se necesita Node 22 o superior."; exit 1; }
python3 /dev/fd/3 3<<'PY'
import getpass, os, pathlib, subprocess, datetime, tempfile, re, sys
root=pathlib.Path.home()/'.dero'
if root.is_symlink():sys.exit('Revisá la carpeta local.')
root.mkdir(mode=0o700,exist_ok=True)
if root.stat().st_mode&0o077:sys.exit('La carpeta ~/.dero requiere acceso exclusivo del titular.')
host=input('Servidor de PostgreSQL de Supabase (sin contraseña ni URL): ').strip()
if not re.fullmatch(r'[a-z0-9.-]+\.supabase\.(co|com)',host):sys.exit('Servidor inválido.')
user=input('Usuario PostgreSQL (conexión directa o pool de sesión): ').strip()
if not re.fullmatch(r'postgres(?:\.[a-z0-9]+)?',user):sys.exit('Usuario inválido.')
cert=pathlib.Path(input('Ruta del certificado raíz de Supabase: ').strip()).expanduser()
if not cert.is_file():sys.exit('Falta el certificado raíz.')
pwd=getpass.getpass('Contraseña PostgreSQL: ')
if not pwd or any(c in pwd for c in '\r\n'):sys.exit('Contraseña inválida')
env=dict(os.environ,PGHOST=host,PGUSER=user,PGDATABASE='postgres',PGPORT='5432',PGSSLMODE='verify-full',PGSSLROOTCERT=str(cert))
for name in ('DRIVE_TOKEN_KEY','ARCA_CLIENT_CREDENTIAL_KEY'):
    v=getpass.getpass(name+' vigente (oculta): ')
    if not re.fullmatch('[a-fA-F0-9]{64}',v):sys.exit('Formato de clave inválido.')
    env[name]=v
phrase=getpass.getpass('Frase de recuperación independiente (mínimo 20 caracteres): ')
if len(phrase)<20 or phrase!=getpass.getpass('Repetir frase: '):sys.exit('La frase no cumple o no coincide.')
env['DERO_RECOVERY_PASSWORD']=phrase
dest=root/('Dero-'+datetime.datetime.now().strftime('%Y%m%d-%H%M%S')+'.drk1')
with tempfile.NamedTemporaryFile(mode='w',dir=root) as f:
    f.write(host+':5432:postgres:'+user+':'+pwd.replace('\\','\\\\').replace(':','\\:')+'\n')
    f.flush()
    env['PGPASSFILE']=f.name
    subprocess.run(['node','recuperacion.mjs','crear',str(dest)],env=env,check=True)
subprocess.run(['node','recuperacion.mjs','verificar',str(dest)],env=dict(os.environ,DERO_RECOVERY_PASSWORD=phrase),check=True)
print('Archivo cifrado verificado:',dest)
print('Conservá la frase por separado. Todavía falta ensayar la restauración.')
PY
