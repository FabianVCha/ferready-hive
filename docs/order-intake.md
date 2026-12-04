# Recepción de pedidos externos y seguimiento de envíos

Medusa recibe `order.created`, guarda el pedido y sus líneas en PostgreSQL y
expone un API de consulta y operación. No habilita el checkout de Ferready, no
crea pedidos comerciales nativos de Medusa, no genera guías, no cobra y no
notifica. El repositorio no contiene un contrato de Odelza Hive: el emisor debe
adaptarse al webhook genérico de abajo. No se crean proyectos en Hive.

## Verificar localmente

Con Node compatible con el backend y Docker local:

```bash
(cd apps/backend && npm ci && npm run typecheck && npm run lint && npm run test:unit && npm run build)
bash scripts/run-order-intake-tests.sh
```

El segundo comando crea un PostgreSQL desechable, aplica las migraciones,
arranca Medusa en loopback y crea identidades y catálogo ficticios. Prueba
webhook → consulta → reenvío → un solo pedido, concurrencia, rollback,
autorización, snapshots y transiciones. Después reinicia Medusa con el webhook
deshabilitado y verifica que el pedido sigue disponible. No usa el
`DATABASE_URL` del entorno ni escribe en bases operativas.

## Configurar una instalación

Estas son las entradas para añadir a la configuración local de Medusa
(`apps/backend/.env`) o inyectar mediante el gestor de secretos del entorno:

```dotenv
ORDER_INTAKE_PROJECT_ID=
ORDER_INTAKE_INTEGRATIONS=
ORDER_INTAKE_ACCESS=
```

| Variable | Contenido |
| --- | --- |
| `ORDER_INTAKE_PROJECT_ID` | Identificador estable del proyecto dueño de la instalación. Para este repositorio, usar el `project.id` del manifiesto (`ferready-hive`). Es local, no un ID asignado por Hive. |
| `ORDER_INTAKE_INTEGRATIONS` | JSON con un objeto por origen estable: `{"<origen>":{"sales_channel_id":"<id de canal existente>","secret":"<secreto de 32 bytes en hexadecimal minúsculo>"}}`. Usar un secreto distinto por origen. |
| `ORDER_INTAKE_ACCESS` | JSON que relaciona usuarios existentes de Medusa con permisos por canal: `{"<id de usuario>":{"<id de canal>":"operate"}}`. Valores: `read` o `operate`. |

Provisionar los valores únicamente del lado del servidor. Obtener los IDs de
canal y usuario del Medusa de esta instalación; los canales deben existir y
estar habilitados. Ejecutar `npm run db:migrate` en la base autorizada antes
de arrancar el backend con la configuración. Reiniciar para aplicar cambios
en secretos o permisos. Si la configuración del webhook no es válida o falta,
el receptor devuelve `503`. Si faltan permisos, la API de operación deniega
el acceso. No cambiar de proyecto o canal un origen creado: se utilizaría
otra clave de idempotencia.

La instalación es de un solo proyecto, separada de otras por su base de datos;
los canales de venta aíslan la operación dentro de ella. No se usa un canal
como supuesto ID de proyecto remoto, ni se acepta el ámbito desde el payload.

## Enviar un evento

`POST /webhooks/orders/v1` requiere `Authorization: Bearer <secreto>`,
`X-Order-Source: <origen>` y `Content-Type: application/json`. No usa claves
públicas de la tienda. Utilizar HTTPS al publicar el API. Ejemplo local con el
[fixture ficticio](../tests/integration/fixtures/order-created-v1.json) y
variables ya suministradas al cliente desde su gestor de secretos:

```bash
curl --fail-with-body "$BACKEND_URL/webhooks/orders/v1" \
  -H "Authorization: Bearer ${ORDER_WEBHOOK_SECRET:?}" \
  -H "X-Order-Source: ${ORDER_SOURCE:?}" \
  -H "Content-Type: application/json" \
  --data-binary @tests/integration/fixtures/order-created-v1.json
```

No ejecutar el ejemplo con un emisor ni contra una base productiva. El
receptor acepta solo `order.created` y rechaza campos desconocidos. El
[esquema ejecutable](../apps/backend/src/modules/order-intake/contract.ts)
es la referencia completa de tipos, límites y campos opcionales. `event_id`
es opcional; queda registrado el del primer evento aceptado. El producto
puede traer `product_id`, validado contra el catálogo del canal mediante
Medusa. Si no hay referencia local, SKU y nombre capturado siguen siendo
obligatorios. Los datos opcionales de `buyer` son distintos de `recipient`;
no se crea ni se busca un perfil de cliente. Teléfonos y código postal son
texto. El código postal es opcional en v1.

**Dinero:** v1 acepta `COP`. Los montos son enteros en unidades menores
(100 unidades menores = 1 COP). Los precios **no incluyen impuestos**:
`line.total = quantity × unit_price − line.discount`,
`subtotal = Σ(quantity × unit_price)` y
`total = subtotal − discount + shipping + tax`. `discount` incluye los
descuentos de líneas más cualquier descuento global; nunca se vuelve a
restar la suma de descuentos de línea. El servidor comprueba la aritmética
con enteros exactos. El emisor informa impuesto y transporte; no se calculan
tarifas, obligaciones fiscales ni conversiones. No enviar datos financieros.

| HTTP | Resultado |
| --- | --- |
| `201` / `200` | Creación / reenvío equivalente. Ambos devuelven `order: {id, number}`, `replayed` y `request_id`. |
| `409` | Identidad de pedido con contenido distinto, o número ocupado en su canal. No se sobrescribe nada. |
| `400`, `413`, `415`, `422` | JSON inválido, tamaño excesivo, medio no admitido o validación de negocio/esquema. |
| `401`, `408`, `429`, `503` | Credencial inválida, tiempo excedido, cuota superada o integración deshabilitada. |

La clave de idempotencia es `(project_id, sales_channel_id, source,
external_id)`. El hash compara el pedido normalizado, no el orden de las
claves JSON ni `event_id`. El orden de las líneas sí importa. La unicidad
del número es por proyecto y canal, incluso entre orígenes. Un `500` o una
respuesta perdida permiten reintentar el mismo evento. Los errores devuelven
`{error: {code, message}, request_id}`; no devuelven el payload ni el error
SQL. El límite es 64 KiB de JSON UTF-8 sin compresión, 10 segundos para leer
el cuerpo y 60 peticiones autenticadas por minuto, por origen y proceso.
Antes de exponer la ruta, aplicar límites de conexión y cuota global en el
proxy, especialmente ante tráfico anónimo o múltiples réplicas. No registrar
cabeceras de autenticación, cuerpos ni contactos en el proxy.

## Consultar y operar

Usar la autenticación de usuario existente de Medusa, por ejemplo un
`Authorization: Bearer <JWT de usuario de Medusa>` obtenido mediante su
flujo de login. Un JWT válido sin permiso específico, un cliente de la
tienda o una clave técnica no conceden acceso.

| Ruta | Comportamiento |
| --- | --- |
| `GET /admin/received-orders` | `orders`, `count`, `limit`, `offset`. Filtros exactos: `number`, `source`, `project_id`, `sales_channel_id`, `status`, `payment_status`, `logistics_status`. Rango de creación: `created_from` inclusivo, `created_before` exclusivo; ISO 8601 con zona y precisión de segundos. Orden: más reciente primero. `limit`: 1–100 (25 por defecto); `offset`: 0–10 000. |
| `GET /admin/received-orders/:id` | Detalle y líneas. `read` no recibe contactos, dirección, guía, notas ni novedades; `operate` sí. El listado nunca incluye esos datos. |
| `PATCH /admin/received-orders/:id` | Solo `operate`; admite únicamente campos operativos. Un pedido de otro canal devuelve `404` como uno inexistente. |

```bash
curl --fail-with-body \
  -H "Authorization: Bearer ${MEDUSA_USER_JWT:?}" \
  "$BACKEND_URL/admin/received-orders?number=TEST-ORDER-001"
```

### Estados independientes

| Dimensión | Transiciones |
| --- | --- |
| Pedido (`status`) | Empieza `received`; `received → confirmed` o `canceled`; `confirmed → completed` o `canceled`. Cancelar exige que esté sin despachar y no esté pagado. Completar exige entrega, no pago. Un pedido cancelado solo admite cambios a `internal_notes`. |
| Pago (`payment_status`) | Llega del emisor; `pending → paid` o `failed`; `failed → pending`. `paid` fija `amount_due=0` salvo que se especifique explícitamente cero. Un importe pendiente debe estar entre cero y el total. Es un registro operativo: actualizarlo no cobra ni reembolsa. |
| Envío (`logistics_status`) | Empieza `pending`; `pending → dispatched → delivered`. El despacho exige confirmación, `carrier`, `tracking_number` y `dispatched_at`. Entrega exige `delivered_at`. Las fechas de entrega real y estimada no pueden preceder al despacho. |

Cada PATCH puede avanzar varias dimensiones si el resultado conjunto es
válido. Las fechas reales solo se fijan en su transición. Una vez entregado,
guía, transportadora y fechas quedan fijas; `delivery_issue` e
`internal_notes` siguen siendo editables. Campos opcionales editables de
texto y `estimated_delivery_at` se pueden limpiar con `null`, sujetos a
las reglas de despacho. No se editan productos, cantidades, moneda, precios,
destinatario, comprador ni dirección, tampoco antes del despacho. Si se
necesita corregir antes de despachar, cancelar cuando sea elegible y emitir
un nuevo pedido con número e identidad nuevos. Después del despacho no hay
endpoint de corrección de snapshots en v1.

## Persistencia y evolución

La migración `Migration20261130235000` crea `intake_order` e
`intake_order_line` sin alterar tablas existentes. Son pedidos recibidos de
un sistema externo, no copias de pedidos comerciales de Medusa. Los
workflows y API nativos de Medusa no operan sobre estas tablas: no se
disparan cobros, reservas, fulfillment ni notificaciones por recepción.
La cabecera y las líneas se insertan en una transacción con restricciones
únicas de PostgreSQL; PATCH bloquea la fila antes de validar y aplicar
transiciones. No se añade tabla de eventos, clientes ni envíos.

El modelo conserva snapshots aunque cambie o se elimine el catálogo. Si
aparece la necesidad de múltiples paquetes, introducir una entidad envío
con relación al pedido y cantidades por línea, migrar el envío único
existente y definir un contrato nuevo para entregas parciales. La migración
actual no admite un rollback que borre pedidos: si hay que retirar la
funcionalidad, deshabilitar la entrada y conservar los datos.
