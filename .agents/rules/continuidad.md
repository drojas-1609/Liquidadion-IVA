---
trigger: always_on
---

# Continuidad de Dero Company Gestión

Leé [GUIA_PROYECTO.md](../../GUIA_PROYECTO.md) antes de editar y aplicá su protocolo de continuidad. Vale para cada avance, incluso si queda parcial o bloqueado.

1. Compará rama, historial, cambios sin confirmar y PR abiertos con la bitácora. Localizá el ID y la evidencia del trabajo previo. Retomá desde el primer criterio pendiente, sin repetir lo verificado ni descartar trabajo de otra sesión.
2. Al empezar una tarea registrá su ID, herramienta, rama, alcance y estado. Después de cada avance actualizá de inmediato la sección afectada y agregá una entrada a la bitácora con evidencia, pruebas, pendientes y próximo paso preciso. Hacelo antes de pasar a otra tarea, de cada commit o de ceder la sesión, aunque se interrumpa el trabajo.
3. Incluí la guía en el mismo commit que el avance. Verificá el diff y, si hay autorización para publicar, la rama remota. Si queda local, advertí qué falta subir. No des por fusionado o desplegado lo que solo está en una rama.
4. GUIA_PROYECTO.md es el único registro de estado. Si cambia este protocolo, sincronizá AGENTS.md, CLAUDE.md, GEMINI.md y la regla de Antigravity. No guardes credenciales ni datos de clientes.
5. Con los archivos preparados ejecutá `node scripts/verificar-continuidad.mjs` antes de cada commit. Si usás una API de Git sin índice local, comprobá en el diff equivalente la nueva fila fechada con ID y las reglas sincronizadas. Al retomar tras una interrupción, conciliá primero los cambios que aún no estén en la bitácora.
