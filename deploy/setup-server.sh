#!/usr/bin/env bash
# Deploys StopSlop Studio on diskreta18.com (run as root on HW; the GitHub Action runs it on every push to main).
#  - installs Node 22, FFmpeg, fonts, Chromium libraries, nginx and certbot when missing
#  - builds the app as the unprivileged user "studio"
#  - systemd: stopslop-studio-web (Next.js on 127.0.0.1) and stopslop-studio-worker (pipeline + renders)
#  - nginx: diskreta18.com (+ www when it resolves) with HTTP basic auth and Let's Encrypt
# Secrets live in /etc/stopslop-studio/studio.env (created once, never overwritten, never printed).
# NOTE: the repository is public and so are the Action logs: never echo secrets here.
set -euo pipefail

DIR="${DEPLOY_DIR:-/srv/johnwicker}"
DOMAIN=diskreta18.com
SVC_USER=studio
DATA=/var/lib/stopslop-studio
ETC=/etc/stopslop-studio
ENV_FILE=$ETC/studio.env
HTPASSWD=/etc/nginx/stopslop-studio.htpasswd   # nginx (www-data) must be able to read it
SITE=/etc/nginx/sites-available/$DOMAIN.conf
export DEBIAN_FRONTEND=noninteractive

# ------------------------------------------------------------------ packages
need=""
for p in nginx:nginx certbot:certbot git:git curl:curl ffmpeg:ffmpeg openssl:openssl; do command -v "${p%%:*}" >/dev/null || need="$need ${p#*:}"; done
# fonts and shared libraries for the headless Chromium that Remotion uses
for p in fonts-inter fonts-dejavu-core fonts-liberation fonts-noto-core libnss3 libdbus-1-3 libatk1.0-0 libatk-bridge2.0-0 libgbm1 libxrandr2 libxkbcommon0 libxfixes3 libxcomposite1 libxdamage1 libpango-1.0-0 libcairo2 libcups2; do
  dpkg -s "$p" >/dev/null 2>&1 || need="$need $p"
done
dpkg -s libasound2 >/dev/null 2>&1 || dpkg -s libasound2t64 >/dev/null 2>&1 || need="$need $(apt-cache show libasound2t64 >/dev/null 2>&1 && echo libasound2t64 || echo libasound2)"
if [ -n "$need" ]; then
  echo "installing:$need"
  apt-get update -q >/dev/null
  apt-get install -y -q $need >/dev/null || { for p in $need; do apt-get install -y -q "$p" >/dev/null 2>&1 || echo "   (could not install $p)"; done; }
fi
node_ok() { command -v node >/dev/null && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)'; }
if ! node_ok; then
  echo "installing Node.js 22"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -q nodejs >/dev/null
fi
echo "node $(node -v), $(ffmpeg -version | head -1 | cut -d' ' -f1-3)"

# ------------------------------------------------------------------ user, directories, secrets
id -u $SVC_USER >/dev/null 2>&1 || useradd --system --home-dir $DATA --shell /usr/sbin/nologin $SVC_USER
install -d -o $SVC_USER -g $SVC_USER -m 750 $DATA
install -d -o root -g $SVC_USER -m 750 $ETC
gen() { head -c 64 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | cut -c1-"${1:-24}"; }
pick_port() { for p in $(seq 3180 3299); do ss -ltn "( sport = :$p )" | grep -q ":$p" || { echo $p; return; }; done; }
if [ ! -f $ENV_FILE ]; then
  # Reuse the DeepInfra key the stopslop.so trend discoverer already has on this box, if any.
  KEY=$(grep -E '^LLM_KEY=' /etc/stopslop/trends.env 2>/dev/null | head -1 | cut -d= -f2- || true)
  PORT=$(pick_port)
  cat > $ENV_FILE <<ENV
# StopSlop Studio (diskreta18.com) — secrets, not in git. After editing:
#   systemctl restart stopslop-studio-web stopslop-studio-worker
NODE_ENV=production
PORT=$PORT
STOPSLOP_DATA_DIR=$DATA
DEEPINFRA_API_KEY=$KEY
# Login for the site (HTTP basic auth, applied by nginx on the next deploy)
STUDIO_USER=admin
STUDIO_PASSWORD=$(gen 20)
MAX_ACTIVE_PROJECTS=2
RENDER_CONCURRENCY=1
IMAGE_CONCURRENCY=4
ENV
  echo "created $ENV_FILE (login: STUDIO_USER / STUDIO_PASSWORD in that file$([ -n "$KEY" ] && echo '; DeepInfra key reused from stopslop.so' || echo '; no DeepInfra key yet: mock providers until DEEPINFRA_API_KEY is set'))"
fi
chown root:$SVC_USER $ENV_FILE && chmod 640 $ENV_FILE
set -a; . $ENV_FILE; set +a
rm -f $ETC/htpasswd   # old location
printf '%s:%s\n' "$STUDIO_USER" "$(openssl passwd -apr1 "$STUDIO_PASSWORD")" > $HTPASSWD
chown root:www-data $HTPASSWD && chmod 640 $HTPASSWD

# ------------------------------------------------------------------ build (as the service user)
chown -R $SVC_USER:$SVC_USER "$DIR"
as_studio() { runuser -u $SVC_USER -- env HOME=$DATA PATH="$PATH" bash -c "cd '$DIR' && $1"; }
echo "npm install"
as_studio "npm install --no-audit --no-fund --loglevel=error"
echo "next build"
systemctl stop stopslop-studio-web 2>/dev/null || true
as_studio "npm run build 2>&1 | tail -25"
as_studio "test -f .next/BUILD_ID" || { echo "build failed"; exit 1; }
echo "remotion browser"
as_studio "npm run browser:ensure 2>&1 | tail -3"
as_studio "set -a; . $ENV_FILE; set +a; npm run db:migrate"

# ------------------------------------------------------------------ systemd
cat > /etc/systemd/system/stopslop-studio-web.service <<UNIT
[Unit]
Description=StopSlop Studio web (diskreta18.com)
After=network.target

[Service]
User=$SVC_USER
WorkingDirectory=$DIR
EnvironmentFile=$ENV_FILE
ExecStart=$DIR/node_modules/.bin/next start -H 127.0.0.1 -p \${PORT}
Restart=always
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
UNIT
cat > /etc/systemd/system/stopslop-studio-worker.service <<UNIT
[Unit]
Description=StopSlop Studio worker (pipeline + rendering)
After=network.target

[Service]
User=$SVC_USER
WorkingDirectory=$DIR
EnvironmentFile=$ENV_FILE
Environment=HOME=$DATA
ExecStart=$DIR/node_modules/.bin/tsx src/worker/index.ts
# On SIGTERM the worker hands running jobs back to the queue; they resume from checkpoints.
TimeoutStopSec=40
Restart=always
Nice=5
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --quiet stopslop-studio-web stopslop-studio-worker
systemctl restart stopslop-studio-web stopslop-studio-worker

# ------------------------------------------------------------------ nginx
names="$DOMAIN"; getent hosts "www.$DOMAIN" >/dev/null && names="$names www.$DOMAIN"
LOCATIONS="
    client_max_body_size 30m;
    auth_basic \"StopSlop Studio\";
    auth_basic_user_file $HTPASSWD;
    location = /api/health { auth_basic off; proxy_pass http://127.0.0.1:$PORT; }
    location ~ ^/api/projects/[^/]+/events\$ {
        proxy_pass http://127.0.0.1:$PORT; proxy_http_version 1.1; proxy_set_header Host \$host;
        proxy_buffering off; proxy_cache off; proxy_read_timeout 1h;
    }
    location / {
        proxy_pass http://127.0.0.1:$PORT; proxy_http_version 1.1; proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr; proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme; proxy_read_timeout 300s;
    }
    gzip on; gzip_types text/css application/javascript application/json;"
CERT=/etc/letsencrypt/live/$DOMAIN
write_site() {
  if [ -f $CERT/fullchain.pem ]; then
    cat > $SITE <<NGX
# generated by johnwicker/deploy/setup-server.sh
server {
    listen 80; listen [::]:80;
    server_name $names;
    location /.well-known/acme-challenge/ { auth_basic off; root /var/www/html; }
    location / { return 301 https://$DOMAIN\$request_uri; }
}
server {
    listen 443 ssl; listen [::]:443 ssl;
    server_name $names;
    ssl_certificate $CERT/fullchain.pem;
    ssl_certificate_key $CERT/privkey.pem;
    add_header Strict-Transport-Security "max-age=31536000" always;
    add_header X-Robots-Tag "noindex, nofollow" always;
$LOCATIONS
}
NGX
  else
    cat > $SITE <<NGX
# generated by johnwicker/deploy/setup-server.sh (no certificate yet)
server {
    listen 80; listen [::]:80;
    server_name $names;
    location /.well-known/acme-challenge/ { auth_basic off; root /var/www/html; }
$LOCATIONS
}
NGX
  fi
}
mkdir -p /var/www/html
write_site
ln -sf $SITE /etc/nginx/sites-enabled/$DOMAIN.conf
nginx -t && systemctl reload nginx
if [ ! -f $CERT/fullchain.pem ]; then
  d=""; for n in $names; do d="$d -d $n"; done
  echo "DNS seen from this server:"; for n in $DOMAIN www.$DOMAIN; do echo "   $n → $(getent ahosts $n | awk '{print $1}' | sort -u | tr '\n' ' ')"; done
  echo "   this server: $(hostname -I 2>/dev/null)"
  # ACME challenge reachable through nginx for this host name?
  echo ok > /var/www/html/.well-known-probe 2>/dev/null || true
  mkdir -p /var/www/html/.well-known/acme-challenge && echo probe > /var/www/html/.well-known/acme-challenge/probe
  echo "   local challenge probe: $(curl -s -H "Host: $DOMAIN" http://127.0.0.1/.well-known/acme-challenge/probe)"
  if certbot certonly --webroot -w /var/www/html --cert-name $DOMAIN $d --non-interactive --agree-tos --register-unsafely-without-email --keep-until-expiring --deploy-hook "systemctl reload nginx" > /tmp/certbot.log 2>&1; then
    write_site; nginx -t && systemctl reload nginx; echo "✓ $DOMAIN has HTTPS"
  else
    echo "⚠️  certbot failed for $DOMAIN (serving http for now):"; grep -vE "^\s*$|Saving debug log" /tmp/certbot.log | tail -12 | sed 's/^/   /'
  fi
  rm -f /var/www/html/.well-known/acme-challenge/probe /var/www/html/.well-known-probe
fi

# ------------------------------------------------------------------ check
for i in $(seq 1 30); do curl -sf "http://127.0.0.1:$PORT/api/health" >/dev/null && break; sleep 2; done
echo "app  → $(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/health")"
sleep 2   # nginx reload is asynchronous
if [ -f $CERT/fullchain.pem ]; then url="https://$DOMAIN/"; else url="http://$DOMAIN/"; fi
code=$(curl -s -o /dev/null -w '%{http_code}' -k --resolve "$DOMAIN:443:127.0.0.1" --resolve "$DOMAIN:80:127.0.0.1" "$url")
echo "site $url without login → $code"
# The app has no login of its own: if nginx serves it without credentials, fail loudly.
if [ "$code" != 401 ]; then echo "❌ $url is reachable without a login (HTTP $code)"; exit 1; fi
# Signed-in smoke test of the pages and main API routes (credentials stay on the server).
fail=0
for path in / /projects/new /styles /api/projects /api/styles /api/providers /api/effects; do
  c=$(curl -s -o /tmp/studio-check.out -w '%{http_code}' -k -u "$STUDIO_USER:$STUDIO_PASSWORD" --resolve "$DOMAIN:443:127.0.0.1" --resolve "$DOMAIN:80:127.0.0.1" "${url%/}$path")
  echo "   $path → $c"
  if [ "$c" -ge 500 ]; then fail=1; head -c 400 /tmp/studio-check.out | sed 's/^/      /'; echo; fi
done
rm -f /tmp/studio-check.out
if [ $fail = 1 ]; then
  echo "app log (last 40 lines):"
  journalctl -u stopslop-studio-web -n 40 --no-pager -o cat | grep -viE "password|secret|key=" | sed 's/^/   /'
  exit 1
fi
systemctl is-active stopslop-studio-web stopslop-studio-worker
