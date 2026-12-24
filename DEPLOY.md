# Deployment & Server Hardening Guide (Ubuntu Server)

Step-by-step guide to deploy **SecureInv** on **Ubuntu Server 22.04 / 24.04 LTS** using Docker Compose over HTTPS, including optional host hardening, Fail2ban, automated backups, and security verification.

---

## 1. Install Docker Engine & Compose Plugin

```bash
sudo apt-get update && sudo apt-get upgrade -y
sudo apt-get install -y ca-certificates curl gnupg openssl git rsync jq

# Install Docker Engine, Compose v2, and Buildx
sudo apt-get install -y docker.io docker-compose-v2 docker-buildx
sudo systemctl enable --now docker

# Allow your user to run Docker without sudo
sudo usermod -aG docker "$USER"
newgrp docker

docker --version && docker compose version
```

---

## 2. Configure Secrets & TLS Certificates

```bash
git clone <your-repo-url> secureinv
cd secureinv

chmod +x db/init/01-init-schemas.sh scripts/*.sh tests/security-tests.sh
mkdir -p logs/nginx

# Generate .env with cryptographically strong random passwords and API keys
./scripts/generate-secrets.sh

# Generate a self-signed TLS certificate for your server IP or hostname
# (Replace localhost with your server IP, e.g., ./scripts/generate-certs.sh 192.168.1.50)
./scripts/generate-certs.sh localhost
```

Review `.env` if you want to customize the bootstrap admin credentials or set `SEED_DEMO_DATA=false` for production.

---

## 3. Build & Launch

```bash
docker compose up -d --build
docker compose ps
```

Wait ~25 seconds for PostgreSQL and all 5 microservices to pass health checks, then open:
- `https://<YOUR_SERVER_IP>` (or `https://localhost`)
- HTTP on port `80` automatically redirects (`301`) to HTTPS on port `443`.

### Common Operations

```bash
# View live logs
docker compose logs -f --tail=50

# Stop containers (preserves database and uploaded files)
docker compose down

# Rebuild after code changes
docker compose up -d --build

# Full clean reset (deletes database & uploaded files)
docker compose down -v && docker compose up -d --build
```

---

## 4. Ubuntu Server Hardening (Recommended)

### Non-Root Admin User & SSH Key-Only Access

```bash
sudo adduser secadmin
sudo usermod -aG sudo,docker secadmin
```

From your workstation, install your SSH key and verify key login before disabling password auth:

```bash
ssh-keygen -t ed25519
ssh-copy-id secadmin@<SERVER_IP>
ssh secadmin@<SERVER_IP>
```

On the server, harden SSH:

```bash
sudo tee /etc/ssh/sshd_config.d/99-hardening.conf > /dev/null <<'EOF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
MaxAuthTries 3
X11Forwarding no
AllowAgentForwarding no
ClientAliveInterval 300
ClientAliveCountMax 2
EOF

sudo sshd -t && sudo systemctl restart ssh
```

### UFW Firewall (Default Deny)

```bash
sudo apt-get install -y ufw
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 22/tcp comment 'SSH'
sudo ufw allow 80/tcp comment 'HTTP redirect'
sudo ufw allow 443/tcp comment 'HTTPS Gateway'
sudo ufw enable
sudo ufw status verbose
```

### Disable Unused Services & Enable Security Upgrades

```bash
sudo systemctl disable --now avahi-daemon cups rpcbind telnet 2>/dev/null || true
sudo apt-get install -y unattended-upgrades
sudo dpkg-reconfigure -plow unattended-upgrades
```

---

## 5. Fail2ban Protection for Docker (`DOCKER-USER` Chain)

```bash
sudo apt-get install -y fail2ban

sudo tee /etc/fail2ban/filter.d/nginx-inventory-auth.conf > /dev/null <<'EOF'
[Definition]
failregex = ^<HOST> - \S+ \[.*\] "POST /api/auth/login HTTP/[0-9.]+" (401|403|429) .*$
ignoreregex =
EOF

# Replace /path/to/secureinv with your absolute project path
sudo tee /etc/fail2ban/jail.d/nginx-inventory-auth.local > /dev/null <<'EOF'
[nginx-inventory-auth]
enabled  = true
filter   = nginx-inventory-auth
port     = http,https
logpath  = /path/to/secureinv/logs/nginx/access.log
maxretry = 5
findtime = 10m
bantime  = 15m
chain    = DOCKER-USER
action   = iptables-multiport[name=nginx-inventory-auth, port="http,https", protocol=tcp, chain="DOCKER-USER"]
EOF

sudo systemctl enable --now fail2ban
sudo systemctl restart fail2ban
sudo fail2ban-client status nginx-inventory-auth
```

---

## 6. Automated Backups & Restore

Run a manual backup (dumps PostgreSQL + archives uploaded files + generates SHA-256 checksums):

```bash
./scripts/backup.sh
```

Optionally sync to a remote backup host:

```bash
BACKUP_REMOTE_HOST="backupuser@<BACKUP_HOST_IP>" \
BACKUP_REMOTE_DIR="/home/backupuser/secureinv-backups" \
./scripts/backup.sh
```

Schedule daily backups at 2:00 AM via `crontab -e`:

```cron
0 2 * * * /path/to/secureinv/scripts/backup.sh >> /path/to/secureinv/logs/backup.log 2>&1
```

Restore from a backup directory (verifies SHA-256 checksums before restoring):

```bash
./scripts/restore.sh ./backups/<YYYYMMDD_HHMMSS>
```

---

## 7. Running Security Verification Tests

```bash
# Run the 10 automated security checks (SQLi, headers, IDOR, auth bypass, RBAC, cookies, CSRF, file magic bytes, error handling, rate limiting)
./tests/security-tests.sh https://localhost

# Check dependency advisories
for dir in frontend services/auth services/users services/inventory services/files services/audit; do
  (cd "$dir" && docker run --rm -v "$PWD:/app" -w /app node:20-slim npm install --package-lock-only && docker run --rm -v "$PWD:/app" -w /app node:20-slim npm audit)
done
```
