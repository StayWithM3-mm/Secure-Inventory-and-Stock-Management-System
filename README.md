# SecureInv — Secure Inventory & Stock Management System

A multi-warehouse inventory and stock management web application built with a **Microservices Architecture**, **React**, **Node.js/Express**, **Prisma**, **PostgreSQL**, **Nginx HTTPS Gateway**, and **Docker Compose**, engineered with defense-in-depth security controls aligned with **OWASP Top 10:2025** and **ASVS 5.0.0**.

---

## Key Features

- **Role-Based Access Control (Admin, Manager, Staff):**
  - **Admin:** Manage users, account activation/deactivation, roles, warehouses, and view append-only security audit logs.
  - **Manager:** Manage products and suppliers, view all warehouse stock, and approve/reject stock adjustments.
  - **Staff:** View products, record Stock IN/OUT, request stock adjustments, and upload/download delivery documents scoped strictly to assigned warehouse(s).
  - Self-registered accounts start as inactive (`PENDING`) Staff until activated by an Administrator.
- **Inventory & Stock Integrity:**
  - Real-time stock search and low-stock threshold alerts.
  - Atomic Stock IN/OUT transactions with database-level `CHECK (quantity >= 0)` so stock can never drop below zero.
  - Stock adjustment approval workflow enforcing **Separation of Duties** (reviewers cannot approve their own requests).
- **Secure Document Management:**
  - Upload and download delivery orders and invoices (`PDF`, `JPG`, `PNG`, max 5 MB) with 4-layer validation (extension allow-list, MIME allow-list, binary magic-byte verification, size limit), random UUID filenames stored outside the web root, and warehouse-level download authorization.
- **Security Controls:**
  - HTTPS-only Nginx API Gateway (`TLS 1.2/1.3`, HSTS, strict CSP, `X-Frame-Options: DENY`, `nosniff`, rate limiting).
  - Argon2id password hashing, 12+ character password complexity policy, 5-attempt / 15-minute lockout.
  - Server-side SHA-256 hashed sessions (`HttpOnly`, `Secure`, `SameSite=Strict`), 15-minute idle & 8-hour absolute timeouts, timing-safe CSRF token verification via Nginx `auth_request`, and instant session revocation on role change or deactivation.
  - Isolated PostgreSQL schemas and dedicated least-privilege database users per microservice.
  - Append-only audit logging enforced by a PostgreSQL `BEFORE UPDATE OR DELETE` trigger with automated secret redaction.

---

## Architecture

All browser traffic terminates at the **Nginx HTTPS Gateway**. The five backend microservices and PostgreSQL run inside an isolated internal Docker network (`internal: true`):

```text
Browser (HTTPS :443)
  └── Nginx API Gateway (React SPA · TLS · Rate Limit · auth_request)
        ├── auth-service      (:3001) ──▶ PostgreSQL [schema: auth]
        ├── users-service     (:3002) ──▶ PostgreSQL [schema: users]
        ├── inventory-service (:3003) ──▶ PostgreSQL [schema: inventory]
        ├── files-service     (:3004) ──▶ PostgreSQL [schema: files] + /var/app-uploads
        └── audit-service     (:3005) ──▶ PostgreSQL [schema: audit · append-only]
```

---

## Repository Structure

```text
.
├── frontend/             # React 18 + Vite + Tailwind CSS + Zod SPA
├── gateway/              # Hardened Nginx HTTPS reverse proxy & auth_request config
├── services/
│   ├── auth/             # Accounts, Argon2id, sessions, lockout, CSRF verification
│   ├── users/            # Profiles, warehouse assignments, Admin user management
│   ├── inventory/        # Warehouses, products, suppliers, stock, adjustments
│   ├── files/            # 4-layer file validation, UUID storage, RBAC download
│   └── audit/            # Append-only security event ingestion & Admin log viewer
├── db/init/              # PostgreSQL per-service schema & least-privilege bootstrap
├── scripts/              # Secret generation, TLS certs, automated backup & restore
├── tests/                # Automated security verification test suite
├── docker-compose.yml    # Container orchestration
├── .env.example          # Configuration template (copy to .env via script)
├── DEPLOY.md             # Full Ubuntu Server deployment, hardening & operations guide
└── README.md
```

---

## Quick Start

For full Ubuntu Server setup, firewall/SSH hardening, Fail2ban, and automated backups, see **[DEPLOY.md](DEPLOY.md)**.

```bash
chmod +x db/init/01-init-schemas.sh scripts/*.sh tests/security-tests.sh
mkdir -p logs/nginx

# 1. Generate .env with random database passwords and internal API keys
./scripts/generate-secrets.sh

# 2. Generate a self-signed TLS certificate (replace localhost with your server IP/domain)
./scripts/generate-certs.sh localhost

# 3. Build and start all services
docker compose up -d --build

# 4. Verify all containers are healthy
docker compose ps
```

Open **`https://localhost`** in your browser.

### Default Seeded Accounts (when `SEED_DEMO_DATA=true` in `.env`)

| Role | Email | Default Password | Scope |
|---|---|---|---|
| **Admin** | `admin@secureinv.local` | `Admin@SecureInv2026!` | Full access |
| **Manager** | `manager@secureinv.local` | `Manager@SecureInv2026!` | All warehouses, products, suppliers, approvals |
| **Staff** | `staff@secureinv.local` | `Staff@SecureInv2026!` | Assigned warehouse (`WH-KL`) only |

### Security Verification

```bash
./tests/security-tests.sh https://localhost
```

---

## Tech Stack

- **Frontend:** React 18, React Router 6, Vite 5, Tailwind CSS 3, Zod, Lucide React
- **Backend:** Node.js 20, Express 4, Prisma 5, Zod 3, Argon2, Helmet 8, Multer, Cookie-Parser
- **Infrastructure:** PostgreSQL 16, Nginx 1.27, Docker & Docker Compose
