# Envío de comprobantes desde el Gmail de cada cliente (EMI-3, parte 2)

El estudio crea un enlace en **Emisión electrónica → Gmail del cliente** y se lo pasa. El cliente ingresa en Google y acepta. Desde ahí, «Enviar por mail» manda el PDF desde su dirección a quien elija el que emite.

- El enlace sirve una vez, durante 7 días. Uno nuevo anula el anterior.
- El permiso (`gmail.send`) sólo permite enviar. El token se guarda cifrado con `DRIVE_TOKEN_KEY` y atado al cliente.
- Un envío sin respuesta queda «sin confirmar» y no se repite solo.
- Si el cliente quita el permiso en Google, la app lo detecta en el próximo envío y pide un enlace nuevo.

## Configuración en Google (la hace el titular)

1. En Google Cloud, crear un proyecto **aparte del de Drive**: el permiso de Drive es restringido y obligaría a una auditoría de seguridad.
2. Habilitar **Gmail API**.
3. En la pantalla de consentimiento, elegir usuarios **externos**, con página de inicio y política de privacidad en `derocompany.com.ar`. Permisos: `openid`, `email` y `gmail.send`.
4. Crear un cliente OAuth «Aplicación web» con el URI `<origen de la app>/api/vincular-gmail/callback`.
5. Cargar `GOOGLE_MAIL_CLIENT_ID` y `GOOGLE_MAIL_CLIENT_SECRET` en Netlify, y volver a publicar.

## Límites de Google

- **En modo de prueba:** hasta 100 usuarios cargados a mano y la vinculación vence a los 7 días.
- **Publicada sin verificar:** el cliente ve una advertencia y hay un tope de 100 usuarios en total.
- **Verificada:** sin ese tope. Google pide el dominio verificado, la política de privacidad y un video del uso. Para `gmail.send` no pide auditoría de seguridad.
- **A confirmar al configurarlo:** si Google acepta la dirección `netlify.app` de la app o hace falta un subdominio de `derocompany.com.ar`.

Fuentes: developers.google.com (Gmail API: permisos, envío y errores; OAuth 2.0) y support.google.com/cloud (13463073, 13464321, 15549945), leídas el 23/12/2026.
