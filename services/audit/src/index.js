const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const { z } = require('zod');
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();
const app = express();

const PORT = Number(process.env.PORT || 3005);
const INTERNAL_API_KEY = process.env.INTERNAL_API_KEY || '';
const GATEWAY_SECRET = process.env.GATEWAY_SECRET || '';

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

const SENSITIVE_KEY_RE = /(password|passwd|secret|token|cookie|authorization|apiKey|api_key|hash|sid|csrf|credential)/i;

// Never store passwords, tokens, or secrets in audit logs
function sanitizeDetails(value, depth = 0) {
  if (value === null || value === undefined) return null;
  if (depth > 5) return '[TRUNCATED]';
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeDetails(item, depth + 1));
  }
  if (typeof value === 'object') {
    const clean = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        clean[k] = '[REDACTED]';
      } else {
        clean[k] = sanitizeDetails(v, depth + 1);
      }
    }
    return clean;
  }
  if (typeof value === 'string') {
    return value.slice(0, 500);
  }
  return value;
}

// ---------- Middlewares ----------

function requireInternalApiKey(req, res, next) {
  const key = req.headers['x-internal-api-key'];
  if (!INTERNAL_API_KEY || !safeEqual(key, INTERNAL_API_KEY)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  return next();
}

function requireAdmin(req, res, next) {
  const gwSecret = req.headers['x-gateway-secret'];
  const userId = req.headers['x-user-id'];
  const userRole = req.headers['x-user-role'];

  if (!GATEWAY_SECRET || !safeEqual(gwSecret, GATEWAY_SECRET) || !userId || !userRole) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  if (String(userRole) !== 'ADMIN') {
    // Record unauthorized audit log access attempt
    prisma.auditEvent
      .create({
        data: {
          service: 'audit',
          action: 'ACCESS_DENIED',
          severity: 'HIGH',
          actorId: String(userId),
          actorEmail: String(req.headers['x-user-email'] || ''),
          actorRole: String(userRole),
          ipAddress: String(req.headers['x-forwarded-for'] || req.ip || 'unknown').split(',')[0].trim(),
          details: { path: req.originalUrl, reason: 'Non-admin attempted to view audit logs' },
        },
      })
      .catch(() => {});
    return res.status(403).json({ error: 'Administrator access required' });
  }

  req.user = {
    id: String(userId),
    role: String(userRole),
    email: String(req.headers['x-user-email'] || ''),
  };
  return next();
}

// ---------- Validation Schemas ----------

const createEventSchema = z.object({
  service: z.enum(['auth', 'users', 'inventory', 'files', 'audit', 'gateway']),
  action: z.string().trim().min(2).max(100),
  severity: z.enum(['INFO', 'WARN', 'HIGH', 'CRITICAL']).default('INFO'),
  actorId: z.string().max(64).nullable().optional(),
  actorEmail: z.string().max(255).nullable().optional(),
  actorRole: z.string().max(32).nullable().optional(),
  targetType: z.string().max(64).nullable().optional(),
  targetId: z.string().max(64).nullable().optional(),
  ipAddress: z.string().max(64).nullable().optional(),
  details: z.any().optional(),
});

// ---------- Health ----------

app.get('/health', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ok', service: 'audit' });
  } catch (_err) {
    res.status(503).json({ status: 'unhealthy', service: 'audit' });
  }
});

// ---------- Internal Event Ingestion (Append-Only) ----------

app.post('/internal/events', requireInternalApiKey, async (req, res, next) => {
  try {
    const parsed = createEventSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid audit event payload' });
    }

    const d = parsed.data;
    const created = await prisma.auditEvent.create({
      data: {
        service: d.service,
        action: d.action,
        severity: d.severity,
        actorId: d.actorId || null,
        actorEmail: d.actorEmail || null,
        actorRole: d.actorRole || null,
        targetType: d.targetType || null,
        targetId: d.targetId || null,
        ipAddress: d.ipAddress || null,
        details: d.details !== undefined ? sanitizeDetails(d.details) : null,
      },
    });

    return res.status(201).json({ id: created.id });
  } catch (err) {
    return next(err);
  }
});

// ---------- Admin-Only Audit Log Querying ----------

app.get('/api/audit/events', requireAdmin, async (req, res, next) => {
  try {
    const page = Math.max(1, Math.min(1000, Number(req.query.page) || 1));
    const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 25));
    const service =
      typeof req.query.service === 'string' &&
      ['auth', 'users', 'inventory', 'files', 'audit', 'gateway'].includes(req.query.service)
        ? req.query.service
        : undefined;
    const severity =
      typeof req.query.severity === 'string' && ['INFO', 'WARN', 'HIGH', 'CRITICAL'].includes(req.query.severity)
        ? req.query.severity
        : undefined;
    const action = typeof req.query.action === 'string' ? req.query.action.trim().slice(0, 100) : '';
    const actorEmail = typeof req.query.actorEmail === 'string' ? req.query.actorEmail.trim().slice(0, 255) : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';

    const timestampFilter = {};
    if (typeof req.query.from === 'string' && !Number.isNaN(Date.parse(req.query.from))) {
      timestampFilter.gte = new Date(req.query.from);
    }
    if (typeof req.query.to === 'string' && !Number.isNaN(Date.parse(req.query.to))) {
      timestampFilter.lte = new Date(req.query.to);
    }

    const where = {
      ...(service ? { service } : {}),
      ...(severity ? { severity } : {}),
      ...(action ? { action: { contains: action, mode: 'insensitive' } } : {}),
      ...(actorEmail ? { actorEmail: { contains: actorEmail, mode: 'insensitive' } } : {}),
      ...(Object.keys(timestampFilter).length > 0 ? { timestamp: timestampFilter } : {}),
      ...(q
        ? {
            OR: [
              { action: { contains: q, mode: 'insensitive' } },
              { actorEmail: { contains: q, mode: 'insensitive' } },
              { ipAddress: { contains: q, mode: 'insensitive' } },
              { targetType: { contains: q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [total, events] = await Promise.all([
      prisma.auditEvent.count({ where }),
      prisma.auditEvent.findMany({
        where,
        orderBy: { timestamp: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return res.json({
      events,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (err) {
    return next(err);
  }
});

app.get('/api/audit/stats', requireAdmin, async (_req, res, next) => {
  try {
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [totalEvents, last24hEvents, failedLogins24h, highSeverity24h, accessDenials24h] = await Promise.all([
      prisma.auditEvent.count(),
      prisma.auditEvent.count({ where: { timestamp: { gte: since24h } } }),
      prisma.auditEvent.count({
        where: {
          timestamp: { gte: since24h },
          action: { in: ['LOGIN_FAILED', 'ACCOUNT_LOCKED', 'LOGIN_BLOCKED_LOCKED'] },
        },
      }),
      prisma.auditEvent.count({
        where: {
          timestamp: { gte: since24h },
          severity: { in: ['HIGH', 'CRITICAL'] },
        },
      }),
      prisma.auditEvent.count({
        where: {
          timestamp: { gte: since24h },
          action: { in: ['ACCESS_DENIED', 'IDOR_ATTEMPT_BLOCKED', 'CSRF_VALIDATION_FAILED', 'SELF_APPROVAL_BLOCKED'] },
        },
      }),
    ]);

    return res.json({
      stats: {
        totalEvents,
        last24hEvents,
        failedLogins24h,
        highSeverity24h,
        accessDenials24h,
      },
    });
  } catch (err) {
    return next(err);
  }
});

// Explicitly reject mutation attempts on /api/audit/events (append-only enforcement)
app.all('/api/audit/events*', (_req, res) => {
  res.status(405).json({ error: 'Audit logs are append-only and cannot be modified or deleted' });
});

app.use((_req, res) => {
  res.status(404).json({ error: 'Endpoint not found' });
});

app.use((err, _req, res, _next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Malformed JSON payload' });
  }
  console.error('[audit-service] Unhandled error:', err && err.message ? err.message : 'unknown');
  return res.status(500).json({ error: 'Internal server error' });
});

// ---------- Attach Database-Level Append-Only Trigger ----------

async function ensureAppendOnlyTrigger() {
  try {
    await prisma.$executeRawUnsafe(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_trigger WHERE tgname = 'trg_audit_events_immutable'
        ) THEN
          CREATE TRIGGER trg_audit_events_immutable
          BEFORE UPDATE OR DELETE ON audit.events
          FOR EACH ROW
          EXECUTE FUNCTION audit.prevent_audit_mutation();
        END IF;
      END $$;
    `);
    console.log('[audit-service] Verified PostgreSQL append-only immutability trigger on audit.events');
  } catch (err) {
    console.error('[audit-service] Warning attaching append-only trigger:', err.message);
  }
}

async function start() {
  await ensureAppendOnlyTrigger();
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[audit-service] Listening on port ${PORT}`);
  });
}

start().catch((err) => {
  console.error('[audit-service] Fatal startup error:', err.message);
  process.exit(1);
});
