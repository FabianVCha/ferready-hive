# Despliegue en el VPS mew

La tienda completa corre en el VPS `mew` con Docker Compose y se publica a través de un túnel de
Cloudflare dedicado. No se abre ningún puerto en el firewall: todo escucha en loopback y el túnel
entra por salida.

## Arquitectura

```text
Internet
   │
   ▼
Cloudflare  (túnel "ferready", dedicado, regla solo para ferready.odelza.com)
   │
   ▼
127.0.0.1:18400  storefront (Next.js, contenedor ferready-storefront-1)
                     └── /opt/ferready/media → /app/.../public/project/products (ro)
127.0.0.1:18410  backend    (Medusa API + admin, contenedor ferready-backend-1)
                     │
                     ▼
                 ferready-db (Postgres 16, volumen ferready_db, sin puerto al host)
```

El túnel `ferready` es independiente del túnel `odelza` que sirve el CRM y los agentes: desplegar la
tienda nunca reinicia ese proceso. El storefront habla con el backend por la red interna de Docker
(`http://backend:9000`). El backend solo se publica en loopback para entrar al admin por un túnel
SSH, nunca por Internet.

## Disposición en el servidor

```text
/opt/ferready/repo    clon del repositorio (rama main)
/opt/ferready/media   fotografía de producto, fuera del clon
/etc/cloudflared/ferready.yml                  configuración del túnel dedicado
/etc/systemd/system/cloudflared-ferready.service
/root/ferready-admin.txt                       credenciales del admin (chmod 600)
```

La fotografía **no** puede vivir dentro del clon: el repositorio la ignora
(`apps/storefront/public/project/products/`) y el compose la monta desde el host. Por eso el clon va
en `/opt/ferready/repo` y la media en `/opt/ferready/media`.

## Archivos del repositorio

| Archivo | Para qué |
|---|---|
| `infra/production/docker-compose.yml` | Servicios, puertos, healthchecks, límites y volumen |
| `infra/production/.env.example` | Variables requeridas; se copia a `.env` en el VPS |
| `apps/backend/Dockerfile` | Imagen de Medusa |
| `apps/storefront/Dockerfile` | Imagen de Next.js |
| `.dockerignore` | Deja fuera `node_modules`, `.next`, `.medusa`, `data/research` |

## Primer despliegue

Desde el PC, los dos primeros pasos:

```bash
# 1. Clonar en el VPS
ssh root@31.220.96.107 'mkdir -p /opt/ferready/media && \
  git clone --depth 1 https://github.com/FabianVCha/ferready-hive.git /opt/ferready/repo'

# 2. Copiar la fotografía una sola vez: después vive en el host
rsync -a ~/ferready-media-backup/products/ root@31.220.96.107:/opt/ferready/media/
ssh root@31.220.96.107 'find /opt/ferready/media -type f | wc -l'   # 224
```

En el VPS:

```bash
cd /opt/ferready/repo/infra/production
cp .env.example .env
python3 - <<'PY'
import secrets, pathlib
p = pathlib.Path(".env"); t = p.read_text()
t = t.replace("replace_with_openssl_rand_hex_24", secrets.token_hex(24))
while "replace_with_openssl_rand_hex_32" in t:
    t = t.replace("replace_with_openssl_rand_hex_32", secrets.token_hex(32), 1)
p.write_text(t); p.chmod(0o600)
PY

cd /opt/ferready/repo
docker compose --env-file infra/production/.env -f infra/production/docker-compose.yml up -d --build
```

El servicio `migrate` corre las migraciones antes de que arranque el backend, así que una base nueva
nunca recibe tráfico sin tablas.

Preparar canal, clave publicable y catálogo:

```bash
DC="docker compose --env-file infra/production/.env -f infra/production/docker-compose.yml"
$DC exec -T backend npm --prefix apps/backend run bootstrap:production   # imprime MEDUSA_PUBLISHABLE_KEY
$DC exec -T backend npm --prefix apps/backend run catalog:import         # 45 productos en borrador
```

Guardar la clave en el `.env` del host y reiniciar el storefront:

```bash
sed -i "s|^MEDUSA_PUBLISHABLE_KEY=.*|MEDUSA_PUBLISHABLE_KEY=<valor>|" infra/production/.env
$DC up -d storefront
```

Crear el usuario admin y guardar la credencial fuera del repositorio. El binario vive en
`apps/backend/node_modules/.bin/medusa`, no en la raíz de la imagen:

```bash
PW=$(openssl rand -base64 24 | tr -d "/+=" | head -c 24)
$DC exec -T -e PW="$PW" backend sh -lc 'cd /app/apps/backend && ./node_modules/.bin/medusa user -e admin@ferready.local -p "$PW"'
printf "email=admin@ferready.local\npassword=%s\n" "$PW" > /root/ferready-admin.txt
chmod 600 /root/ferready-admin.txt
```

Por último, publicar el origen y abrir el hostname: ver `docs/cloudflare-ferready.md`.

## Límites de recursos

Cada servicio declara `deploy.resources.limits` (memoria y CPU) más `memswap_limit` igual a su
memoria, para que no pueda empujar swap del host:

| Servicio | Memoria | CPU |
|---|---|---|
| backend | 768 MB | 1.0 |
| storefront | 512 MB | 0.75 |
| db | 384 MB | 1.0 |
| migrate | 1 GB | 1.0 |

Medido en el servidor con la tienda arriba: backend ~230 MB, storefront ~80 MB, base ~65 MB. Si un
contenedor llega a su techo, Docker lo mata y `restart: unless-stopped` lo levanta, sin tocar a los
demás.

## Actualizar la tienda

Cada push a `main`, incluida la integración de un pull request, ejecuta el workflow
[Deploy to VPS](../.github/workflows/deploy-vps.yml). También se puede iniciar manualmente desde
la pestaña **Actions**. En ambos casos se despliega la versión más reciente de `main`.

El workflow reconstruye los servicios y exige HTTP `200` en ambos endpoints locales del VPS.
Después comprueba `https://ferready.odelza.com` desde el runner: si la comprobación pública falla
tras los reintentos, se registra una advertencia sin invalidar el despliegue.

Usa el procedimiento manual solo para volver a una versión anterior o cuando Actions no esté
disponible. Antes de ejecutarlo, comprueba que no haya un despliegue automático en curso. En el
VPS, deja `ref=main` para actualizar o sustituye `main` por la etiqueta o el SHA de una revisión
anterior accesible desde `origin` para volver a esa versión:

```bash
(
  set -e
  cd /opt/ferready/repo
  ref=main
  git fetch --depth=1 origin "$ref"
  if ! git cat-file -e FETCH_HEAD:infra/production/docker-compose.yml ||
     git cat-file -e FETCH_HEAD:infra/production/.env 2>/dev/null; then
    printf '%s\n' 'La revisión debe incluir el archivo de Compose y no debe versionar infra/production/.env.' >&2
    exit 1
  fi
  git reset --hard FETCH_HEAD
  if [ ! -f infra/production/.env ]; then
    printf '%s\n' 'Falta infra/production/.env en el VPS.' >&2
    exit 1
  fi
  docker compose --env-file infra/production/.env -f infra/production/docker-compose.yml up -d --build
)
```

Conserva `infra/production/.env`: es un archivo local del VPS, no versionado. No ejecutes
`git clean`. Después del procedimiento manual, ejecuta las comprobaciones de [Verificación](#verificación).

## Secretos del repositorio

| Secreto | Para qué sirve | Cuándo y cómo actualizarlo |
|---|---|---|
| `VPS_HOST` | Dirección del servidor al que se conecta el runner. | Si cambia el servidor o su dirección, actualiza el secreto y verifica `VPS_KNOWN_HOSTS` para el destino nuevo. |
| `VPS_USER` | Cuenta que usa el runner para iniciar sesión por SSH. | Si cambia la cuenta, autoriza primero la clave pública en la cuenta nueva y luego actualiza el secreto. |
| `VPS_SSH_KEY` | Clave privada SSH del despliegue. | Genera un par nuevo y sigue el procedimiento de rotación de abajo. |
| `VPS_KNOWN_HOSTS` | Entrada `known_hosts` que permite al runner verificar la identidad del servidor. | Si cambia la clave del servidor, verifica la nueva huella por un canal de confianza y sustituye la entrada del secreto. |

Para rotar `VPS_SSH_KEY`:

1. Genera un par exclusivo para el despliegue, sin frase de paso para que el runner pueda usarlo
   sin interacción: `ssh-keygen -t ed25519 -N '' -f "$HOME/.ssh/ferready-deploy-nueva"`.
2. Agrega el contenido de `ferready-deploy-nueva.pub` a `/root/.ssh/authorized_keys` en el VPS.
   Conserva temporalmente la clave pública anterior.
3. Desde una copia local del repositorio, actualiza el secreto:
   `gh secret set VPS_SSH_KEY < "$HOME/.ssh/ferready-deploy-nueva"`.
4. Tras verificar que Actions se conecta con la clave nueva, retira la pública anterior de
   `/root/.ssh/authorized_keys` y elimina la clave privada anterior de donde la guardabas.

## Qué NO despliega el CI

El CI no despliega las fotos de producto. No se versionan y Docker Compose monta la media desde
`/opt/ferready/media`, fuera del repositorio. Para copiar o actualizar las fotos, ejecuta desde tu
equipo:

```bash
rsync -a ~/ferready-media-backup/products/ root@31.220.96.107:/opt/ferready/media/
```

## Piloto del carrito comercial

El piloto permanece apagado por defecto. Solo prepara un carrito; no reserva
inventario, cobra ni crea pedidos. Habilítalo únicamente tras aprobar la
publicación de la referencia piloto y verificar su precio, canal e inventario.

El workflow **Deploy to VPS** toma estas variables del archivo base privado
`infra/production/.env` del servidor. No las guardes en el repositorio ni en el
archivo privado `.env.pasarela`, reservado para la configuración de pagos del
backend. El piloto no habilita el checkout.

| Variable | Valor para el piloto |
| --- | --- |
| `FERREADY_COMMERCE_QUOTE_ENABLED` | `1` para habilitar la cotización comercial; por defecto, `0`. |
| `FERREADY_COMMERCE_PILOT_SLUG` | `104412-a12-rot-1` para habilitar la entrada desde esa ficha. |
| `FERREADY_COMMERCE_REGION_ID` | ID de la región comercial de Colombia en COP, no la de pruebas. |
| `FERREADY_COMMERCE_SALES_CHANNEL_ID` | ID del canal comercial al que están asociados el producto y la bodega. |
| `MEDUSA_PUBLISHABLE_KEY` | Clave publicable de Medusa vinculada únicamente al canal anterior. |

Con los cambios del piloto integrados, ejecuta **Deploy to VPS** desde `main`.
Verifica que la ficha muestre el precio validado por Medusa y que el carrito
comercial no ofrezca pagar. Para deshabilitar la ficha, elimina
`FERREADY_COMMERCE_PILOT_SLUG`; para deshabilitar también la cotización
comercial, cambia `FERREADY_COMMERCE_QUOTE_ENABLED` a `0`. Vuelve a ejecutar el
workflow para aplicar el cambio. Ninguna de estas operaciones modifica los
datos del catálogo.

## Operación

- Estado: `$DC ps`
- Logs: `$DC logs -f storefront` (o `backend`, `db`)
- Admin, sin exponerlo a Internet:

```bash
ssh -N -L 18410:127.0.0.1:18410 root@31.220.96.107
# luego abrir http://localhost:18410/app
# usuario admin@ferready.local · contraseña en /root/ferready-admin.txt
```

- Respaldo de la base:

```bash
$DC exec -T db pg_dump -U ferready ferready | gzip > ferready-$(date +%F).sql.gz
```

### Cargar las 14 referencias Truper en Medusa

Usa **Actions → Ferready Medusa catalog → Run workflow** en `main`, después de
que **Deploy to VPS** confirme el despliegue de esa revisión.

1. Ejecuta `preview` con `reviewed_plan` vacío. El log muestra qué referencias
   crearía, actualizaría o dejaría igual, con el precio actual y el previsto de
   **$350.000 COP**. Esta ejecución es de solo lectura y no crea un respaldo.
   Solo se considera válida si Actions muestra las 14 referencias, el resumen
   y `Reviewed plan SHA-256`. Si falta alguno, el workflow falla: no uses ese
   resultado para aprobar una aplicación.
2. Revisa el plan y obtén la confirmación del responsable. Evita editar esos
   productos en el admin durante la operación. Ejecuta `apply` y pega el hash
   `Reviewed plan SHA-256` del plan aprobado en `reviewed_plan`.
3. Comprueba que el log incluya `Verified 14 draft prices in Medusa.`.
   `apply` valida el plan antes y después de crear un respaldo privado en
   `/opt/ferready/catalog-backups/`, y vuelve a consultar Medusa tras escribir.

El workflow usa la selección exacta de `data/project/first15-truper.json`.
Crea las referencias faltantes en borrador y cambia solo el precio base COP
de las existentes. Conserva sus vínculos y otros precios; se detiene si
encuentra colisiones, un producto fuera de borrador o precios COP con listas,
reglas o escalas. Si cambia la revisión, la imagen del backend o el estado
relevante de Medusa, genera un nuevo `preview`. Si falla la escritura o la
comprobación final, revisa Medusa y el nuevo plan antes de reintentar: el
respaldo no se restaura automáticamente.

Tras verificar los 14 borradores, `apply` habilita la selección para cotización.
Medusa comprueba el lote completo al cargar el carrito o agregar una referencia.
Si el lote deja de cumplir o Medusa no está disponible, las fichas siguen siendo
informativas. Las líneas guardadas se conservan y pueden eliminarse cuando el
carrito está disponible.

El storefront usa `STOREFRONT_ORIGIN` para validar las escrituras del carrito.
Compose lo toma de `CATALOG_ASSET_ORIGIN`: debe ser el origen HTTPS público,
sin ruta ni barra final. El storefront no usa las cabeceras del túnel para
decidir qué origen autorizar.

Esta operación no publica productos, habilita la compra ni expone el precio
provisional en la tienda. Tampoco copia las imágenes al VPS. La manguera sin SKU
y las demás referencias del catálogo histórico quedan fuera.

Para probar la integración, ejecuta `apps/storefront/tests/browser-first15-selection.probe.cjs`
con Playwright (`PLAYWRIGHT_MODULE` si se instaló fuera del repositorio).
Usa `CATALOG_TEST_ORIGIN` para apuntar a la tienda local conectada a un Medusa y
PostgreSQL aislados. Los modos `before`, `after` y `degraded` se ejecutan,
respectivamente, antes de aplicar el plan local, después de verificarlo y con
Medusa detenido.

## Verificación

```bash
# Desde el PC: público y con el título correcto
curl -s -o /dev/null -w '%{http_code}\n' https://ferready.odelza.com
curl -s https://ferready.odelza.com | grep -o '<title>[^<]*</title>' | head -1

# Una foto servida de verdad
curl -s -o /dev/null -w '%{http_code} %{size_download}\n' https://ferready.odelza.com/project/products/truper/100105.jpg

# Desde el VPS: origen y backend
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:18400/
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:18410/health
```

Un `302` significa que Access sigue protegiendo el hostname; un `502` significa que el túnel llega
pero el storefront está caído.

## Limitaciones conocidas

- El pago sigue siendo el proveedor `demo`: no hay cobro ni pedido real.
- Los precios del catálogo aprobado son de referencia; `price_cop` puede ser `null` y entonces la
  ficha pide cotización.
- Los productos importados quedan en borrador: publicarlos es una acción humana en el admin.
- El admin de Medusa no se publica en Internet: se entra por túnel SSH.
- La auditoría de hashes de las fotos no corre en CI, porque la media no se versiona; corre en
  cualquier copia local que tenga `apps/storefront/public/project/products/`.
