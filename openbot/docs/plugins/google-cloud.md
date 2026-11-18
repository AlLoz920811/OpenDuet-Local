# Administración de Google Cloud

OpenDuet integra las skills oficiales de `google/skills` con un adaptador de la CLI instalada en el servidor. La entrada `google-cloud` del catálogo usa transporte `google-cloud-cli`; la URL de referencia del catálogo no se invoca como servidor remoto. No depende de habilitar Cloud CLI Execution, que está en preview y restringe ciertos comandos de administración.

## Skills instaladas

`gcloud`, `google-cloud-recipe-auth`, `google-cloud-recipe-onboarding`, `cloud-run-basics`, `iam-helper-for-policy-management`, `google-cloud-waf-cost-optimization`, `google-cloud-storage-basics` y `bigquery-basics`.

Procedencia: [google/skills](https://github.com/google/skills), revisión `4d0971dd4b8e52c10128bfbe249a57f4f13210aa`. Se instalan con sus referencias y scripts en la carpeta personal de skills de Codex, y se importan como `gcp-*` en OpenDuet. Las referencias se leen mediante una herramienta que valida la ruta real y la limita a esas ocho carpetas. No se ejecutan scripts descargados automáticamente.

## Herramientas

| Herramienta | Efecto |
|---|---|
| `get_cloud_context` | Comprueba el proyecto y la identidad configurados. |
| `gcloud_help` | Consulta la sintaxis del comando hoja en el SDK instalado. |
| `gcloud_read` | Inventario, estado, IAM y vinculación de facturación; solo lectura. |
| `gcloud_change` | Creación de VMs, discos, redes y buckets; despliegue/actualización de imágenes en Cloud Run; altas/bajas de vinculaciones IAM del proyecto y creación de cuentas de servicio. |
| `read_skill_reference` | Lee archivos de texto de las skills instaladas. |
| `query_billing_costs` | Consulta gastos netos por servicio y moneda desde una exportación de Cloud Billing. |

Las herramientas pasan por las concesiones, política, aprobación y auditoría normales de OpenDuet. El orquestador puede delegarlas a `operator`; el especialista geoespacial conserva su catálogo independiente.

## Identidad y alcance

La credencial de tipo `mcp` contiene JSON cifrado con `projectId`, `account`, `ownerId` y opcionalmente `billingTable`. Identifica una sesión existente de la CLI; no guarda una nueva clave de cuenta de servicio. Cada llamada comprueba el propietario y fija cuenta/proyecto desde esa configuración. Los argumentos del modelo no pueden sustituirlos ni introducir impersonación, archivos arbitrarios, operadores de shell o comandos fuera de la lista permitida.

En Windows se ejecutan directamente Python y `lib/gcloud.py` del SDK; no se interpola una cadena en cmd.exe. Cada comando valida su ayuda antes de ejecutarse. Cuando la ayuda anuncia `--dry-run` o `--validate-only`, el adaptador ejecuta esa vista previa primero. Los errores no provocan reintentos automáticos ni habilitación de APIs. Las operaciones asíncronas deben comprobarse hasta su estado final con las herramientas de consulta.

Los despliegues de Cloud Run aceptan imágenes ya construidas. Subir código local mediante `--source`, crear claves, borrar recursos, cambiar cuotas, modificar cuentas de facturación y administrar organizaciones quedan fuera de este adaptador. Las skills no amplían estos límites.

## Gastos

La conexión puede indicar `billingTable=PROYECTO.DATASET.gcp_billing_export_v1_CUENTA` (o la exportación detallada equivalente). La consulta usa SQL fijo, fechas vinculadas, rango UTC de hasta 93 días, suma costos y créditos y filtra el proyecto configurado. Hace un dry-run antes de ejecutar, con un máximo de 100 MB facturables.

Si no hay exportación configurada, la herramienta devuelve `billing_export_not_configured`; no devuelve un importe cero. La integración inicial descubre exportaciones existentes sin habilitar APIs ni crear datasets. [Configurar la exportación de Cloud Billing](https://docs.cloud.google.com/billing/docs/how-to/export-data-bigquery).

## Instalación y validación

El instalador del entorno descarga las skills desde la revisión fijada. `output/gcp-integration-20261111/setup.ts` registra la conexión y las concesiones usando los endpoints administrativos existentes. No recrea una conexión que ya exista ni modifica otras skills.

Pruebas: `server/tests/google-cloud-cli.test.ts`. Evidencia de procedencia, importación, conexión real y verificación de lectura: `output/gcp-integration-20261111/`.
