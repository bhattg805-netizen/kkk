#!/bin/bash
# SMM Panel 1-Click Automated Setup for Ubuntu / Debian Linux VPS
set -e

echo "========================================================="
echo "🚀 SMM PANEL DEPLOYMENT SCRIPT"
echo "========================================================="

# 1. Update system
echo "📦 Updating OS packages..."
sudo apt update -y && sudo apt upgrade -y
sudo apt install -y curl git ufw postgresql postgresql-contrib nginx build-essential

# 2. Install Node.js 20 LTS
if ! command -v node &> /dev/null; then
    echo "📦 Installing Node.js 20..."
    curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
    sudo apt install -y nodejs
fi

echo "Node Version: $(node -v)"
echo "NPM Version: $(npm -v)"

# 3. Generate .env file with random secrets if not exists
if [ ! -f .env ]; then
    echo "⚙️ Creating .env configuration file..."
    GENERATED_DB_PASS=$(openssl rand -hex 20)
    GENERATED_JWT_SECRET=$(openssl rand -hex 32)
    cat << EOF > .env
NODE_ENV=production
HOST=0.0.0.0
PORT=3000
SQL_HOST=localhost
SQL_PORT=5432
SQL_USER=smmuser
SQL_PASSWORD=${GENERATED_DB_PASS}
SQL_DB_NAME=smmdb
JWT_SECRET=${GENERATED_JWT_SECRET}
WHATSAPP_NUMBER=8795005604
EOF
fi

# Load configured .env values safely
set -a
source .env
set +a
APP_PORT="${PORT:-3000}"

# 4. Setup PostgreSQL using configured credentials
echo "🗄️ Setting up PostgreSQL database..."
sudo -u postgres psql -c "DO \$\$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${SQL_USER:-smmuser}') THEN CREATE USER ${SQL_USER:-smmuser} WITH PASSWORD '${SQL_PASSWORD}'; END IF; END \$\$;" || true
sudo -u postgres psql -c "CREATE DATABASE ${SQL_DB_NAME:-smmdb} OWNER ${SQL_USER:-smmuser};" || true
sudo -u postgres psql -c "GRANT ALL PRIVILEGES ON DATABASE ${SQL_DB_NAME:-smmdb} TO ${SQL_USER:-smmuser};" || true

# 5. Install NPM Dependencies & Build
echo "📦 Installing project dependencies..."
npm install

echo "⚡ Building Fullstack Application..."
npm run build

# 6. PM2 Setup (production mode with memory guard & restart persistence)
echo "🚀 Configuring PM2 Daemon..."
sudo npm install -g pm2
pm2 stop smm-panel || true
pm2 delete smm-panel || true
NODE_ENV=production HOST=0.0.0.0 PORT="$APP_PORT" pm2 start dist/server.cjs --name "smm-panel" --max-memory-restart 512M --time --update-env
pm2 save
sudo env PATH=$PATH:/usr/bin /usr/lib/node_modules/pm2/bin/pm2 startup systemd -u $USER --hp $HOME || true

# Verify server health check responds 200
sleep 3
curl -fsS "http://127.0.0.1:${APP_PORT}/api/health" && echo "" || echo "⚠️ Health check failed; check pm2 logs smm-panel"

# 7. Configure Nginx Reverse Proxy
echo "🌐 Configuring Nginx Web Server..."
sudo tee /etc/nginx/sites-available/smm-panel > /dev/null << NGINX_CONF
server {
    listen 80;
    server_name _;

    client_max_body_size 50M;

    location / {
        proxy_pass http://127.0.0.1:${APP_PORT};
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host \$host;
        proxy_cache_bypass \$http_upgrade;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_connect_timeout 60s;
        proxy_send_timeout 60s;
        proxy_read_timeout 60s;
    }
}
NGINX_CONF

sudo ln -sf /etc/nginx/sites-available/smm-panel /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl restart nginx

# 8. Firewall setup
sudo ufw allow 80/tcp || true
sudo ufw allow 443/tcp || true
sudo ufw allow 22/tcp || true

echo "========================================================="
echo "✅ DEPLOYMENT COMPLETE!"
echo "Your Website is Live at: http://$(curl -s ifconfig.me || echo 'localhost')"
echo "To view live logs: pm2 logs smm-panel"
echo "To restart server: pm2 restart smm-panel"
echo "========================================================="
