const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const { z } = require('zod');
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();
const app = express();

const PORT = Number(process.env.PORT || 3002);
const INTERNAL_API_KEY = process.env.INTERNAL_API_KEY || '';
const GATEWAY_SECRET = process.env.GATEWAY_SECRET || '';
const AUDIT_SERVICE_URL = process.env.AUDIT_SERVICE_URL || 'http://audit-service:3005';
const AUTH_SERVICE_URL = process.env.AUTH_SERVICE_URL || 'http://auth-service:3001';
const INVENTORY_SERVICE_URL = process.env.INVENTORY_SERVICE_URL || 'http://inventory-service:3003';

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet());
app.use(express.json({ limit: '64kb' }));

// ---------- Helpers ----------

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.length > 0) return xff.split(',')[0].trim();
  return req.ip || 'unknown';
}

async function emitAudit(event) {
  try {
    await fetch(`${AUDIT_SERVICE_URL}/internal/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Api-Key': INTERNAL_API_KEY,
      },
      body: JSON.stringify({ service: 'users', ...event }),
      signal: AbortSignal.timeout(3000),
    });
  } catch (_err) {
    console.error('[users-service] Failed to forward audit event:', event.action);
  }
}

async function fetchAllWarehouses() {
  const res = await fetch(`${INVENTORY_SERVICE_URL}/internal/warehouses`, {
    headers: { 'X-Internal-Api-Key': INTERNAL_API_KEY },
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) throw new Error(`Failed to fetch warehouses (${res.status})`);
  const data = await res.json();
  return data.warehouses || [];
}

// ---------- Middlewares ----------

function requireInternalApiKey(req, res, next) {
  const key = req.headers['x-internal-api-key'];
  if (!INTERNAL_API_KEY || !safeEqual(key, INTERNAL_API_KEY)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  return next();
}

function requireAuth(req, res, next) {
  const gwSecret = req.headers['x-gateway-secret'];
  const userId = req.headers['x-user-id'];
  const userRole = req.headers['x-user-role'];
  if (!GATEWAY_SECRET || !safeEqual(gwSecret, GATEWAY_SECRET) || !userId || !userRole) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  req.user = {
    id: String(userId),
    role: String(userRole),
    email: String(req.headers['x-user-email'] || ''),
  };
  return next();
}

function requireRole(...allowedRoles) {
  return async (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      await emitAudit({
        action: 'ACCESS_DENIED',
        severity: 'WARN',
        actorId: req.user?.id,
        actorEmail: req.user?.email,
        actorRole: req.user?.role,
        ipAddress: getClientIp(req),
        details: { path: req.originalUrl, method: req.method, requiredRoles: allowedRoles },
      });
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    return next();
  };
}

// ---------- Validation Schemas ----------

const updateMyProfileSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name must be at least 2 characters').max(120).optional(),
  phone: z.string().trim().max(30).regex(/^[+0-9\-\s()]*$/, 'Invalid phone format').nullable().optional(),
  department: z.string().trim().max(100).nullable().optional(),
}).strict();

const adminUpdateUserSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  phone: z.string().trim().max(30).regex(/^[+0-9\-\s()]*$/).nullable().optional(),
  department: z.string().trim().max(100).nullable().optional(),
  role: z.enum(['ADMIN', 'MANAGER', 'STAFF']).optional(),
  status: z.enum(['PENDING', 'ACTIVE', 'DEACTIVATED']).optional(),
  unlock: z.boolean().optional(),
  warehouseIds: z.array(z.string().uuid()).max(50).optional(),
}).strict();

const internalCreateProfileSchema = z.object({
  id: z.string().uuid(),
  email: z.string().trim().email().max(255),
  fullName: z.string().trim().min(1).max(120),
  phone: z.string().trim().max(30).nullable().optional(),
  department: z.string().trim().max(100).nullable().optional(),
  role: z.enum(['ADMIN', 'MANAGER', 'STAFF']),
  status: z.enum(['PENDING', 'ACTIVE', 'DEACTIVATED']),
});

// ---------- Health ----------

app.get('/health', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ok', service: 'users' });
  } catch (_err) {
    res.status(503).json({ status: 'unhealthy', service: 'users' });
  }
});

// ---------- User Self-Service Routes ----------

app.get('/api/users/me', requireAuth, async (req, res, next) => {
  try {
    let profile = await prisma.profile.findUnique({
      where: { id: req.user.id },
      include: { warehouseAssignments: { orderBy: { warehouseName: 'asc' } } },
    });

    if (!profile) {
      profile = await prisma.profile.create({
        data: {
          id: req.user.id,
          email: req.user.email,
          fullName: req.user.email.split('@')[0],
          role: req.user.role,
          status: 'ACTIVE',
        },
        include: { warehouseAssignments: true },
      });
    }

    return res.json({ user: profile });
  } catch (err) {
    return next(err);
  }
});

app.patch('/api/users/me', requireAuth, async (req, res, next) => {
  try {
    const parsed = updateMyProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation failed',
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }

    const updated = await prisma.profile.update({
      where: { id: req.user.id },
      data: parsed.data,
      include: { warehouseAssignments: { orderBy: { warehouseName: 'asc' } } },
    });

    await emitAudit({
      action: 'PROFILE_UPDATED',
      severity: 'INFO',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      targetType: 'profile',
      targetId: req.user.id,
      ipAddress: getClientIp(req),
      details: { updatedFields: Object.keys(parsed.data) },
    });

    return res.json({ user: updated });
  } catch (err) {
    return next(err);
  }
});

// ---------- Admin User Administration Routes ----------

app.get('/api/users', requireAuth, requireRole('ADMIN'), async (req, res, next) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    const roleFilter = typeof req.query.role === 'string' && ['ADMIN', 'MANAGER', 'STAFF'].includes(req.query.role)
      ? req.query.role
      : undefined;
    const statusFilter = typeof req.query.status === 'string' && ['PENDING', 'ACTIVE', 'DEACTIVATED'].includes(req.query.status)
      ? req.query.status
      : undefined;

    const where = {
      ...(roleFilter ? { role: roleFilter } : {}),
      ...(statusFilter ? { status: statusFilter } : {}),
      ...(q
        ? {
            OR: [
              { email: { contains: q, mode: 'insensitive' } },
              { fullName: { contains: q, mode: 'insensitive' } },
              { department: { contains: q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const users = await prisma.profile.findMany({
      where,
      include: { warehouseAssignments: { orderBy: { warehouseName: 'asc' } } },
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
    });

    return res.json({ users });
  } catch (err) {
    return next(err);
  }
});

app.get('/api/users/:id', requireAuth, async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.id);
    if (!idCheck.success) {
      return res.status(400).json({ error: 'Invalid user ID' });
    }

    // IDOR prevention: only Admin or the owner themselves may read this profile
    if (req.user.role !== 'ADMIN' && req.user.id !== idCheck.data) {
      await emitAudit({
        action: 'IDOR_ATTEMPT_BLOCKED',
        severity: 'HIGH',
        actorId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        targetType: 'profile',
        targetId: idCheck.data,
        ipAddress: getClientIp(req),
        details: { endpoint: 'GET /api/users/:id' },
      });
      return res.status(403).json({ error: 'Access denied' });
    }

    const user = await prisma.profile.findUnique({
      where: { id: idCheck.data },
      include: { warehouseAssignments: { orderBy: { warehouseName: 'asc' } } },
    });

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    return res.json({ user });
  } catch (err) {
    return next(err);
  }
});

app.patch('/api/users/:id', requireAuth, requireRole('ADMIN'), async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.id);
    if (!idCheck.success) {
      return res.status(400).json({ error: 'Invalid user ID' });
    }

    const parsed = adminUpdateUserSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation failed',
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }

    const targetId = idCheck.data;
    const existing = await prisma.profile.findUnique({
      where: { id: targetId },
      include: { warehouseAssignments: true },
    });
    if (!existing) {
      return res.status(404).json({ error: 'User not found' });
    }

    const { role, status, unlock, warehouseIds, fullName, phone, department } = parsed.data;

    // Guardrail: prevent Admin from accidentally deactivating or demoting themselves
    if (targetId === req.user.id) {
      if ((status && status !== 'ACTIVE') || (role && role !== 'ADMIN')) {
        return res.status(400).json({
          error: 'Administrators cannot deactivate or demote their own account',
        });
      }
    }

    // Validate warehouse IDs against Inventory service if provided
    let resolvedWarehouses = null;
    if (warehouseIds !== undefined) {
      const allWarehouses = await fetchAllWarehouses();
      const whMap = new Map(allWarehouses.map((w) => [w.id, w]));
      const uniqueIds = [...new Set(warehouseIds)];
      resolvedWarehouses = [];
      for (const wid of uniqueIds) {
        const wh = whMap.get(wid);
        if (!wh) {
          return res.status(400).json({ error: `Unknown warehouse ID: ${wid}` });
        }
        resolvedWarehouses.push(wh);
      }
    }

    // Sync role/status/unlock to Auth Service first (also revokes sessions on role change or deactivation)
    let revokedSessions = 0;
    if (role !== undefined || status !== undefined || unlock) {
      const authRes = await fetch(`${AUTH_SERVICE_URL}/internal/accounts/${targetId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Internal-Api-Key': INTERNAL_API_KEY,
        },
        body: JSON.stringify({
          ...(role !== undefined ? { role } : {}),
          ...(status !== undefined ? { status } : {}),
          ...(unlock ? { unlock: true } : {}),
        }),
        signal: AbortSignal.timeout(4000),
      });

      if (!authRes.ok) {
        const errBody = await authRes.json().catch(() => ({}));
        return res.status(authRes.status >= 400 && authRes.status < 500 ? authRes.status : 502).json({
          error: errBody.error || 'Failed to sync account update with Auth service',
        });
      }
      const authData = await authRes.json();
      revokedSessions = authData.revokedSessions || 0;
    }

    // Update profile & warehouse assignments atomically
    const updated = await prisma.$transaction(async (tx) => {
      const profileData = {};
      if (fullName !== undefined) profileData.fullName = fullName;
      if (phone !== undefined) profileData.phone = phone;
      if (department !== undefined) profileData.department = department;
      if (role !== undefined) profileData.role = role;
      if (status !== undefined) profileData.status = status;

      await tx.profile.update({
        where: { id: targetId },
        data: profileData,
      });

      if (resolvedWarehouses !== null) {
        await tx.warehouseAssignment.deleteMany({ where: { userId: targetId } });
        if (resolvedWarehouses.length > 0) {
          await tx.warehouseAssignment.createMany({
            data: resolvedWarehouses.map((w) => ({
              userId: targetId,
              warehouseId: w.id,
              warehouseName: `${w.code} - ${w.name}`,
              assignedBy: req.user.id,
            })),
          });
        }
      }

      return tx.profile.findUnique({
        where: { id: targetId },
        include: { warehouseAssignments: { orderBy: { warehouseName: 'asc' } } },
      });
    });

    await emitAudit({
      action: 'ADMIN_USER_UPDATED',
      severity: role !== existing.role || status !== existing.status ? 'WARN' : 'INFO',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      targetType: 'user',
      targetId,
      ipAddress: getClientIp(req),
      details: {
        targetEmail: existing.email,
        previousRole: existing.role,
        newRole: updated.role,
        previousStatus: existing.status,
        newStatus: updated.status,
        warehousesAssigned: resolvedWarehouses ? resolvedWarehouses.map((w) => w.code) : undefined,
        revokedSessions,
      },
    });

    return res.json({
      user: updated,
      revokedSessions,
      message:
        revokedSessions > 0
          ? `User updated. ${revokedSessions} active session(s) terminated.`
          : 'User updated successfully.',
    });
  } catch (err) {
    return next(err);
  }
});

// ---------- Internal Service-to-Service Routes ----------

app.post('/internal/profiles', requireInternalApiKey, async (req, res, next) => {
  try {
    const parsed = internalCreateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid profile payload' });
    }

    const { id, email, fullName, phone, department, role, status } = parsed.data;
    const profile = await prisma.profile.upsert({
      where: { id },
      update: { email, fullName, phone: phone ?? null, department: department ?? null, role, status },
      create: { id, email, fullName, phone: phone ?? null, department: department ?? null, role, status },
    });

    return res.status(201).json({ profile });
  } catch (err) {
    return next(err);
  }
});

app.get('/internal/users/:id/warehouses', requireInternalApiKey, async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.id);
    if (!idCheck.success) {
      return res.status(400).json({ error: 'Invalid user ID' });
    }

    const assignments = await prisma.warehouseAssignment.findMany({
      where: { userId: idCheck.data },
      select: { warehouseId: true, warehouseName: true },
    });

    return res.json({
      warehouseIds: assignments.map((a) => a.warehouseId),
      assignments,
    });
  } catch (err) {
    return next(err);
  }
});

// ---------- Error Handling ----------

app.use((_req, res) => {
  res.status(404).json({ error: 'Endpoint not found' });
});

app.use((err, _req, res, _next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Malformed JSON payload' });
  }
  console.error('[users-service] Unhandled error:', err && err.message ? err.message : 'unknown');
  return res.status(500).json({ error: 'Internal server error' });
});

// ---------- Startup Sync with Auth & Inventory Services ----------

async function syncSeededProfiles() {
  try {
    const res = await fetch(`${AUTH_SERVICE_URL}/internal/accounts`, {
      headers: { 'X-Internal-Api-Key': INTERNAL_API_KEY },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return;
    const { accounts } = await res.json();

    const defaultNames = {
      'admin@secureinv.local': { fullName: process.env.SEED_ADMIN_NAME || 'System Administrator', department: 'IT Security' },
      'manager@secureinv.local': { fullName: 'Amina Hassan', department: 'Supply Chain Operations' },
      'staff@secureinv.local': { fullName: 'Danial Hakim', department: 'KL Central Warehouse' },
      'pending@secureinv.local': { fullName: 'Nurul Izzah', department: 'Warehouse Operations' },
    };

    let warehouses = [];
    try {
      warehouses = await fetchAllWarehouses();
    } catch (_err) {
      warehouses = [];
    }

    for (const acc of accounts || []) {
      const meta = defaultNames[acc.email] || {
        fullName: acc.email.split('@')[0],
        department: 'Operations',
      };

      await prisma.profile.upsert({
        where: { id: acc.id },
        update: { role: acc.role, status: acc.status },
        create: {
          id: acc.id,
          email: acc.email,
          fullName: meta.fullName,
          department: meta.department,
          role: acc.role,
          status: acc.status,
        },
      });

      // Assign demo Staff user to first warehouse (WH-KL) if not yet assigned
      if (acc.email === 'staff@secureinv.local' && warehouses.length > 0) {
        const count = await prisma.warehouseAssignment.count({ where: { userId: acc.id } });
        if (count === 0) {
          const wh = warehouses[0];
          await prisma.warehouseAssignment.create({
            data: {
              userId: acc.id,
              warehouseId: wh.id,
              warehouseName: `${wh.code} - ${wh.name}`,
            },
          });
          console.log(`[users-service] Assigned demo Staff (${acc.email}) to warehouse ${wh.code}`);
        }
      }
    }
  } catch (err) {
    console.error('[users-service] Seed profile sync warning:', err.message);
  }
}

async function start() {
  await syncSeededProfiles();
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[users-service] Listening on port ${PORT}`);
  });
}

start().catch((err) => {
  console.error('[users-service] Fatal startup error:', err.message);
  process.exit(1);
});
