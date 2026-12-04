#!/bin/bash
# Deploys Wodflow (wodflow.co.za + rumbleinrandburg.co.za) to LXC 114 on Optimus. Idempotent: run again to update.
# Prints no secrets. Run from the Mac:   bash ~/wodflow/deploy/deploy-lxc114.sh
# First run copies the env from .env.selfhost; later runs keep the server's own /opt/wodflow/.env.production.
set -euo pipefail
cd "$(dirname "$0")/.."
# The build runs inside the live container (8 GB, 4 cores, 4 web workers use ~3.6 GB). It runs at the lowest
# CPU priority with a capped heap so the live sites keep priority. Do not shrink the container below 8 GB.
HOST=homeserver; CT=114; APP=/opt/wodflow

ssh "$HOST" "pct status $CT" | grep -q running
if ! ssh "$HOST" "pct exec $CT -- test -f $APP/.env.production"; then
  echo "==> Creating $APP/.env.production from .env.selfhost"
  ssh "$HOST" "pct exec $CT -- bash -c 'id app >/dev/null 2>&1 || useradd -r -m -d $APP -s /usr/sbin/nologin app; mkdir -p $APP; chown app:app $APP'"
  { grep -v -E '^(NODE_ENV|PORT|HOSTNAME)=' .env.selfhost; printf 'NODE_ENV=production\nPORT=3000\nHOSTNAME=0.0.0.0\nNEXT_TELEMETRY_DISABLED=1\n'; } \
    | ssh "$HOST" "pct exec $CT -- bash -c 'umask 077; cat > $APP/.env.production; chown app:app $APP/.env.production'"
fi

echo "==> Sending source"
tar czf - --exclude=node_modules --exclude=.next --exclude=.open-next --exclude=.git --exclude='.env*' -C . . \
  | ssh "$HOST" "pct exec $CT -- tar xzf - -C $APP"
ssh "$HOST" "pct exec $CT -- chown -R app:app $APP"

echo "==> Building (standalone; webpack, because turbopack cannot resolve postcss plugins inside the unprivileged LXC)"
ssh "$HOST" "pct exec $CT -- su -s /bin/bash app -c 'cd $APP && rm -rf .next/standalone && set -a && . ./.env.production && set +a && nice -n 19 npm ci --include=dev --no-audit --no-fund >/dev/null 2>&1 && BUILD_STANDALONE=1 NODE_OPTIONS=--max-old-space-size=2560 nice -n 19 npx next build --webpack 2>&1 | tail -3 && mkdir -p .next/standalone/.next && cp -r .next/static .next/standalone/.next/ && cp -r public .next/standalone/'"

echo "==> Cluster launcher (one Node process only uses 1 of the 4 cores)"
ssh "$HOST" "pct exec $CT -- bash -c 'cat > $APP/.next/standalone/cluster.js <<JS
const cluster = require(\"node:cluster\");
const WORKERS = Number(process.env.WEB_WORKERS || 4);
if (cluster.isPrimary) {
  for (let i = 0; i < WORKERS; i++) cluster.fork();
  cluster.on(\"exit\", () => setTimeout(() => cluster.fork(), 1000));
} else {
  require(\"./server.js\");
}
JS
chown app:app $APP/.next/standalone/cluster.js'"

echo "==> Service"
ssh "$HOST" "pct exec $CT -- bash -c 'cat > /etc/systemd/system/wodflow.service <<UNIT
[Unit]
Description=Wodflow web app
After=network-online.target
[Service]
User=app
WorkingDirectory=$APP/.next/standalone
EnvironmentFile=$APP/.env.production
ExecStart=/usr/bin/node cluster.js
Restart=always
RestartSec=3
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload && systemctl enable wodflow >/dev/null 2>&1 && systemctl restart wodflow && sleep 4 && systemctl is-active wodflow'"
echo "==> Face index timer (Find my photos: indexes newly uploaded photos on the 3060, every 15 min)"
ssh "$HOST" "pct exec $CT -- bash -c 'cat > /etc/systemd/system/wodflow-face-index.service <<UNIT
[Unit]
Description=Wodflow face index (new photos -> GPU face API -> photo_faces)
[Service]
Type=oneshot
User=app
WorkingDirectory=$APP
EnvironmentFile=$APP/.env.production
ExecStart=/usr/bin/node $APP/scripts/build-face-index.mjs
TimeoutStartSec=3h
UNIT
cat > /etc/systemd/system/wodflow-face-index.timer <<UNIT
[Unit]
Description=Run the Wodflow face index every 15 minutes
[Timer]
OnBootSec=5min
OnUnitInactiveSec=15min
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload && systemctl enable --now wodflow-face-index.timer >/dev/null 2>&1 && systemctl is-active wodflow-face-index.timer'"
echo "==> Local check"
ssh "$HOST" "pct exec $CT -- curl -s -o /dev/null -w 'home %{http_code}\n' http://127.0.0.1:3000/"
