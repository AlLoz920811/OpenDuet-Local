# Terraform en el agente de Infraestructura

El Orquestador delega al especialista `azure` los planes Terraform para Azure, Google Cloud y AWS. El servidor ejecuta un binario de Terraform fuera del ordenador compartido del agente. Los módulos incluidos crean un grupo de recursos, un bucket privado con prevención de acceso público y una cola SQS con cifrado administrado, respectivamente. Para ampliar el catálogo se revisa el módulo en `server/src/openduet/multiagent/terraform-modules.ts`.

Configura `OPENDUET_TF_OWNER_ID` con el identificador del propietario autorizado y `OPENDUET_TF_BINARY` con la ruta absoluta de un binario oficial. `OPENDUET_TF_DATA_DIR` permite especificar un directorio privado y persistente fuera de todos los espacios compartidos. En Windows se usa por defecto `%LOCALAPPDATA%/OpenDuet/terraform`. Restringe su acceso al usuario que ejecuta el servicio. Los planes y estados pueden contener datos sensibles.

En ese directorio, el administrador mantiene un archivo `targets.json`. Cada entrada contiene la suscripción, el proyecto o la cuenta autorizados y la región. Puede habilitar una sola nube. Este ejemplo contiene identificadores de muestra.

```json
{
  "azure": { "account": "00000000-0000-4000-8000-000000000001", "region": "eastus" },
  "gcp": { "account": "proyecto-de-ejemplo", "region": "us-central1" },
  "aws": { "account": "123456789012", "region": "us-east-2", "profile": "openduet" }
}
```

El proceso que ejecuta Terraform necesita una identidad con permisos limitados en el destino. Azure puede usar la sesión de Azure CLI o una identidad de servicio, Google Cloud usa sus credenciales predeterminadas de aplicación y AWS su cadena de credenciales. El proveedor AWS restringe la cuenta permitida. No guardes credenciales en el repositorio ni en el chat. Los proveedores tienen versiones fijas. Para instalaciones sin acceso al registro se puede preparar el espejo con `terraform providers mirror` en `providers/<nube>` dentro del directorio privado.

En el chat único, pide un plan e indica si quieres que aparezca la aprobación. El plan en vivo se guarda como binario. La aprobación muestra la nube, el destino, los cambios y el prefijo de la huella. El servidor comprueba el propietario, el chat, la huella completa, el destino y la caducidad de 24 horas. Una autorización sirve para una ejecución del plan guardado. Si se interrumpe después del inicio, concilia el estado antes de preparar otro plan.

Para una prueba sin cuenta, pide expresamente un **ensayo local**. Terraform ejecuta `test` con `command = plan` y un proveedor simulado. Se guarda el resultado y se presenta una aprobación de ensayo. Incluso si se aprueba, sigue siendo un ensayo local. Para desplegar se necesita generar y aprobar otro plan en vivo.

## Habilidades y documentación de AWS

Infraestructura puede leer las habilidades oficiales instaladas por el Agent Toolkit y buscar documentación con el conector autenticado. El servidor usa `OPENDUET_AWS_TOOLKIT_UVX` (ruta absoluta de uvx), `OPENDUET_AWS_TOOLKIT_PROFILE` y `OPENDUET_AWS_SKILLS_DIR`. Las habilidades se registran como privadas con el prefijo `awstk-` y se asignan al bot. La lectura de una referencia comprueba la asignación vigente y limita su ruta a la carpeta de la habilidad. El conector usa el endpoint oficial en `us-east-1`. El plan de despliegue usa la región configurada en `targets.json`. La única operación MCP expuesta a Infraestructura es la búsqueda de documentación. `OPENDUET_AWS_PROXY_PYTHONPATH` permite al administrador configurar el entorno del proxy cuando la conexión local lo requiere.

El servidor observa la carpeta de habilidades que actualiza Codex. Al arrancar y una vez por minuto también comprueba si cambió algún paquete. Actualiza las instrucciones, el resumen y la versión de las habilidades privadas ya asignadas. Si un paquete está incompleto, conserva la última copia válida y vuelve a comprobarlo. El proceso de sincronización solo actualiza el catálogo de habilidades.

Infraestructura puede consultar una versión con `aws_toolkit_list` y el parámetro `skill`. La respuesta incluye el total asignado, la versión instalada que indica `.aws-skill-metadata`, la versión del catálogo y si ambas coinciden. La versión de la cabecera de `SKILL.md` puede ser distinta de la versión publicada del paquete.

