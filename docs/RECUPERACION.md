# Respaldo del estudio

El archivo DRV1 de Drive contiene 59 tablas seleccionadas. Para recuperar la estructura y todos los datos de public hay que generar también un DRK1. El DRK1 incluye el volcado custom de PostgreSQL y las claves vigentes de Drive y ARCA. Generarlo semanalmente y antes de cambiar cualquier clave o estructura. Conservar las versiones históricas para leer archivos anteriores.

## Generar el archivo en un equipo de confianza

Usar Node 22 o posterior y los clientes pg_dump, pg_restore y psql de la versión de producción o compatible. Usar una conexión directa o el pool de sesión. Configurar PGHOST, PGPORT, PGUSER, PGDATABASE, PGSSLMODE=verify-full, PGSSLROOTCERT y un PGPASSFILE local de modo 0600. Evitar la conexión transaccional. Proporcionar al proceso DRIVE_TOKEN_KEY y ARCA_CLIENT_CREDENTIAL_KEY desde el gestor de secretos del titular y DERO_RECOVERY_PASSWORD desde una bóveda independiente. Usar una frase aleatoria única de al menos 20 caracteres. Guardar otra copia de esa frase en custodia separada. No pegar valores en el chat, en comandos, en Git ni en Drive. Ejecutar desde el repositorio.

```sh
node scripts/recuperacion.mjs crear /ruta/privada/fecha.drk1
node scripts/recuperacion.mjs verificar /ruta/privada/fecha.drk1
```

Elegir una ruta nueva en cada ejecución. Guardar una segunda copia cifrada en un soporte externo. El programa verifica el cifrado y el catálogo, sin certificar que se pueda restaurar hasta completar el ensayo. Después de crear la copia, verificar y ensayar sólo requieren la frase independiente y las herramientas de PostgreSQL.

## Ensayo aislado

Preparar PostgreSQL local compatible con Supabase, roles y extensiones requeridos, sin datos de negocio, y configurar PGHOST=127.0.0.1 y PGDATABASE=dero_ensayo_fecha. Usar un equipo aislado, con Drive y los procesos automáticos desactivados. El volcado incluye autorizaciones, RLS, funciones, índices, disparadores y migraciones. El dueño será el usuario que restaura.

```sh
node scripts/recuperacion.mjs ensayar /ruta/privada/fecha.drk1
```

Controlar recuentos por cliente y período, factura e impuestos, saldos, totales del diario, RLS y migraciones. No conectar el sitio productivo al ensayo. Para recuperar sólo los datos semanales más recientes, extraerlos en un volumen privado y validar las diferencias antes de conciliarlas. Este paso no escribe en PostgreSQL.

```sh
node scripts/recuperacion.mjs semanal /ruta/privada/fecha.drk1 /ruta/privada/semana.drv1 /ruta/privada/semana.json
```

Si se perdieron las claves, crear el directorio local privado ~/.dero con permisos 0700 fuera de sincronización. El comando siguiente crea un archivo en claro de modo 0600. Importar sus dos valores en la bóveda y retirar el archivo del equipo.

```sh
node scripts/recuperacion.mjs claves-locales /ruta/privada/fecha.drk1 "$HOME/.dero/recuperadas.env"
```

El volcado contiene sólo el esquema public. Requiere reponer aparte las identidades Supabase Auth con los UUID correspondientes, roles globales, objetos de Storage si los hay, configuración OAuth, secretos de infraestructura y despliegue desde GitHub. No sustituye un respaldo integral del proyecto Supabase.
