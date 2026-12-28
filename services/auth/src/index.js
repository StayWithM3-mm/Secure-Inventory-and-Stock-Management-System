const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const argon2 = require('argon2');
const { z } = require('zod');
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();
const app = express();

const PORT = Number(process.env.PORT || 3001);
const INTERNAL_API_KEY = process.env.INTERNAL_API_KEY || '';
const GATEWAY_SECRET = process.env.GATEWAY_SECRET || '';
const AUDIT_SERVICE_URL = process.env.AUDIT_SERVICE_URL || 'http://audit-service:3005';
const USERS_SERVICE_URL = process.env.USERS_SERVICE_URL || 'http://users-service:3002';

const IDLE_TIMEOUT_MS = Number(process.env.SESSION_IDLE_TIMEOUT_MINUTES || 15) * 60 * 1000;
const ABSOLUTE_TIMEOUT_MS = Number(process.env.SESSION_ABSOLUTE_TIMEOUT_HOURS || 8) * 60 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = Number(process.env.LOGIN_MAX_ATTEMPTS || 5);
const LOCKOUT_MS = Number(process.env.LOGIN_LOCKOUT_MINUTES || 15) * 60 * 1000;

const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 65536, // 64 MiB
  timeCost: 3,
  parallelism: 1,
};

let DUMMY_PASSWORD_HASH = '';

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet());
app.use(cookieParser());
app.use(express.json({ limit: '64kb' }));

// ---------- Security Helpers ----------

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function hashToken(rawToken) {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function getClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.length > 0) {
    return xff.split(',')[0].trim();
  }
  return req.ip || 'unknown';
}

function setSessionCookie(res, rawToken) {
  res.cookie('sid', rawToken, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/',
    maxAge: ABSOLUTE_TIMEOUT_MS,
  });
}

function clearSessionCookie(res) {
  res.clearCookie('sid', {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/',
  });
}

async function emitAudit(event) {
  try {
    await fetch(`${AUDIT_SERVICE_URL}/internal/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Api-Key': INTERNAL_API_KEY,
      },
      body: JSON.stringify({
        service: 'auth',
        ...event,
      }),
      signal: AbortSignal.timeout(3000),
    });
  } catch (err) {
    // Non-blocking audit call; avoid leaking sensitive fields in console
    console.error('[auth-service] Failed to forward audit event:', event.action);
  }
}

async function syncUserProfile(payload) {
  const res = await fetch(`${USERS_SERVICE_URL}/internal/profiles`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Internal-Api-Key': INTERNAL_API_KEY,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) {
    throw new Error(`User profile sync failed with HTTP ${res.status}`);
  }
}

// ---------- Validation Schemas ----------

const passwordSchema = z
  .string()
  .min(12, 'Password must be at least 12 characters long')
  .max(128, 'Password must not exceed 128 characters')
  .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
  .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
  .regex(/[0-9]/, 'Password must contain at least one number')
  .regex(/[^A-Za-z0-9]/, 'Password must contain at least one special character');

const registerSchema = z.object({
  email: z.string().trim().email('Invalid email address').max(255).transform((v) => v.toLowerCase()),
  password: passwordSchema,
  fullName: z.string().trim().min(2, 'Full name must be at least 2 characters').max(120),
  phone: z.string().trim().max(30).regex(/^[+0-9\-\s()]*$/, 'Invalid phone number').optional().or(z.literal('')),
  department: z.string().trim().max(100).optional().or(z.literal('')),
}).strict();

const loginSchema = z.object({
  email: z.string().trim().email('Invalid email address').max(255).transform((v) => v.toLowerCase()),
  password: z.string().min(1, 'Password is required').max(128),
}).strict();

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required').max(128),
  newPassword: passwordSchema,
}).strict();

const internalAccountUpdateSchema = z.object({
  role: z.enum(['ADMIN', 'MANAGER', 'STAFF']).optional(),
  status: z.enum(['PENDING', 'ACTIVE', 'DEACTIVATED']).optional(),
  unlock: z.boolean().optional(),
}).strict();

// ---------- Middlewares ----------

function requireInternalApiKey(req, res, next) {
  const key = req.headers['x-internal-api-key'];
  if (!INTERNAL_API_KEY || !safeEqual(key, INTERNAL_API_KEY)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  return next();
}

function requireGatewayUser(req, res, next) {
  const gwSecret = req.headers['x-gateway-secret'];
  const userId = req.headers['x-user-id'];
  const userRole = req.headers['x-user-role'];
  const sessionId = req.headers['x-session-id'];

  if (!GATEWAY_SECRET || !safeEqual(gwSecret, GATEWAY_SECRET) || !userId || !userRole) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  req.user = {
    id: String(userId),
    role: String(userRole),
    email: String(req.headers['x-user-email'] || ''),
    sessionId: sessionId ? String(sessionId) : null,
  };
  return next();
}

const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => getClientIp(req),
  handler: async (req, res) => {
    await emitAudit({
      action: 'LOGIN_RATE_LIMITED',
      severity: 'HIGH',
      ipAddress: getClientIp(req),
      details: { path: req.originalUrl },
    });
    res.status(429).json({ error: 'Too many authentication attempts. Please try again later.' });
  },
});

// ---------- Health ----------

app.get('/health', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ok', service: 'auth' });
  } catch (_err) {
    res.status(503).json({ status: 'unhealthy', service: 'auth' });
  }
});

// ---------- Internal Nginx auth_request Verification ----------

app.get('/internal/verify', requireInternalApiKey, async (req, res) => {
  try {
    const rawToken = req.cookies && req.cookies.sid;
    if (!rawToken || typeof rawToken !== 'string') {
      return res.status(401).end();
    }

    const tokenHash = hashToken(rawToken);
    const session = await prisma.session.findUnique({
      where: { tokenHash },
      include: { account: true },
    });

    if (!session || !session.account) {
      return res.status(401).end();
    }

    const now = new Date();

    // Check account status
    if (session.account.status !== 'ACTIVE') {
      await prisma.session.deleteMany({ where: { accountId: session.accountId } });
      await emitAudit({
        action: 'ACCESS_DENIED',
        severity: 'WARN',
        actorId: session.account.id,
        actorEmail: session.account.email,
        actorRole: session.account.role,
        ipAddress: getClientIp(req),
        details: { reason: 'Account inactive during session check' },
      });
      return res.status(401).end();
    }

    // Check absolute (8h) and idle (15m) timeouts
    const idleElapsed = now.getTime() - session.lastActivityAt.getTime();
    if (now > session.expiresAt || idleElapsed > IDLE_TIMEOUT_MS) {
      await prisma.session.delete({ where: { id: session.id } }).catch(() => {});
      await emitAudit({
        action: 'SESSION_EXPIRED',
        severity: 'INFO',
        actorId: session.account.id,
        actorEmail: session.account.email,
        actorRole: session.account.role,
        ipAddress: getClientIp(req),
        details: { reason: now > session.expiresAt ? 'absolute_timeout' : 'idle_timeout' },
      });
      return res.status(401).end();
    }

    // Verify CSRF token for all state-changing HTTP methods
    const originalMethod = String(req.headers['x-original-method'] || 'GET').toUpperCase();
    const safeMethods = ['GET', 'HEAD', 'OPTIONS'];
    if (!safeMethods.includes(originalMethod)) {
      const providedCsrf = req.headers['x-csrf-token'];
      if (typeof providedCsrf !== 'string' || !safeEqual(providedCsrf, session.csrfToken)) {
        await emitAudit({
          action: 'CSRF_VALIDATION_FAILED',
          severity: 'HIGH',
          actorId: session.account.id,
          actorEmail: session.account.email,
          actorRole: session.account.role,
          ipAddress: getClientIp(req),
          details: {
            method: originalMethod,
            uri: String(req.headers['x-original-uri'] || ''),
          },
        });
        return res.status(403).end();
      }
    }

    // Sliding idle timeout update
    await prisma.session.update({
      where: { id: session.id },
      data: { lastActivityAt: now },
    });

    res.setHeader('X-User-Id', session.account.id);
    res.setHeader('X-User-Role', session.account.role);
    res.setHeader('X-User-Email', session.account.email);
    res.setHeader('X-Session-Id', session.id);
    return res.status(200).end();
  } catch (err) {
    console.error('[auth-service] /internal/verify error');
    // Fail securely: deny access if verification fails
    return res.status(401).end();
  }
});

// ---------- Public Auth Routes ----------

app.post('/api/auth/register', loginRateLimiter, async (req, res, next) => {
  try {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation failed',
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }

    const { email, password, fullName, phone, department } = parsed.data;
    const existing = await prisma.account.findUnique({ where: { email } });
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }

    const passwordHash = await argon2.hash(password, ARGON2_OPTIONS);

    // New registrations always start as PENDING Staff until an Admin activates them
    const account = await prisma.account.create({
      data: {
        email,
        passwordHash,
        role: 'STAFF',
        status: 'PENDING',
      },
    });

    try {
      await syncUserProfile({
        id: account.id,
        email: account.email,
        fullName,
        phone: phone || null,
        department: department || null,
        role: account.role,
        status: account.status,
      });
    } catch (syncErr) {
      // Roll back account creation if profile sync fails
      await prisma.account.delete({ where: { id: account.id } }).catch(() => {});
      throw syncErr;
    }

    await emitAudit({
      action: 'USER_REGISTERED',
      severity: 'INFO',
      actorId: account.id,
      actorEmail: account.email,
      actorRole: account.role,
      targetType: 'account',
      targetId: account.id,
      ipAddress: getClientIp(req),
      details: { status: 'PENDING' },
    });

    return res.status(201).json({
      message: 'Registration successful. Your account starts as inactive Staff until an Administrator activates it.',
      user: {
        id: account.id,
        email: account.email,
        role: account.role,
        status: account.status,
      },
    });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/auth/login', loginRateLimiter, async (req, res, next) => {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid login credentials format',
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }

    const { email, password } = parsed.data;
    const ipAddress = getClientIp(req);
    const userAgent = String(req.headers['user-agent'] || '').slice(0, 255);

    const account = await prisma.account.findUnique({ where: { email } });

    if (!account) {
      // Constant-time mitigation against account enumeration
      await argon2.verify(DUMMY_PASSWORD_HASH, password).catch(() => false);
      await emitAudit({
        action: 'LOGIN_FAILED',
        severity: 'WARN',
        actorEmail: email,
        ipAddress,
        details: { reason: 'unknown_email' },
      });
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const now = new Date();
    if (account.lockedUntil && account.lockedUntil > now) {
      const remainingMinutes = Math.ceil((account.lockedUntil.getTime() - now.getTime()) / 60000);
      await emitAudit({
        action: 'LOGIN_BLOCKED_LOCKED',
        severity: 'WARN',
        actorId: account.id,
        actorEmail: account.email,
        actorRole: account.role,
        ipAddress,
        details: { remainingMinutes },
      });
      return res.status(429).json({
        error: `Account is temporarily locked. Try again in ${remainingMinutes} minute(s).`,
      });
    }

    const validPassword = await argon2.verify(account.passwordHash, password);
    if (!validPassword) {
      const attempts = account.failedLoginAttempts + 1;
      const shouldLock = attempts >= MAX_LOGIN_ATTEMPTS;
      const lockedUntil = shouldLock ? new Date(now.getTime() + LOCKOUT_MS) : null;

      await prisma.account.update({
        where: { id: account.id },
        data: {
          failedLoginAttempts: shouldLock ? 0 : attempts,
          lockedUntil,
        },
      });

      await emitAudit({
        action: shouldLock ? 'ACCOUNT_LOCKED' : 'LOGIN_FAILED',
        severity: shouldLock ? 'HIGH' : 'WARN',
        actorId: account.id,
        actorEmail: account.email,
        actorRole: account.role,
        ipAddress,
        details: { attempts, locked: shouldLock },
      });

      if (shouldLock) {
        return res.status(429).json({
          error: `Too many failed login attempts. Account locked for ${Math.round(LOCKOUT_MS / 60000)} minutes.`,
        });
      }
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    if (account.status === 'PENDING') {
      await emitAudit({
        action: 'LOGIN_DENIED_PENDING',
        severity: 'WARN',
        actorId: account.id,
        actorEmail: account.email,
        actorRole: account.role,
        ipAddress,
        details: { status: 'PENDING' },
      });
      return res.status(403).json({
        error: 'Your account is pending activation by an Administrator.',
      });
    }

    if (account.status === 'DEACTIVATED') {
      await emitAudit({
        action: 'LOGIN_DENIED_DEACTIVATED',
        severity: 'WARN',
        actorId: account.id,
        actorEmail: account.email,
        actorRole: account.role,
        ipAddress,
        details: { status: 'DEACTIVATED' },
      });
      return res.status(403).json({
        error: 'Your account has been deactivated. Contact an Administrator.',
      });
    }

    // Reset failed counters & create fresh server-side session
    await prisma.account.update({
      where: { id: account.id },
      data: { failedLoginAttempts: 0, lockedUntil: null },
    });

    // Defensive cleanup: revoke any previous session cookie sent with this login request
    const previousRawToken = req.cookies && req.cookies.sid;
    if (typeof previousRawToken === 'string' && previousRawToken.length > 0) {
      await prisma.session
        .deleteMany({ where: { tokenHash: hashToken(previousRawToken) } })
        .catch(() => {});
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    const csrfToken = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(now.getTime() + ABSOLUTE_TIMEOUT_MS);

    await prisma.session.create({
      data: {
        tokenHash: hashToken(rawToken),
        csrfToken,
        accountId: account.id,
        ipAddress,
        userAgent,
        lastActivityAt: now,
        expiresAt,
      },
    });

    setSessionCookie(res, rawToken);

    await emitAudit({
      action: 'LOGIN_SUCCESS',
      severity: 'INFO',
      actorId: account.id,
      actorEmail: account.email,
      actorRole: account.role,
      ipAddress,
      details: { sessionExpiresAt: expiresAt.toISOString() },
    });

    return res.json({
      user: {
        id: account.id,
        email: account.email,
        role: account.role,
        status: account.status,
      },
      csrfToken,
      sessionConfig: {
        idleTimeoutMinutes: Math.round(IDLE_TIMEOUT_MS / 60000),
        absoluteTimeoutHours: Math.round(ABSOLUTE_TIMEOUT_MS / 3600000),
      },
    });
  } catch (err) {
    return next(err);
  }
});

// ---------- Protected Auth Routes (Verified via Nginx auth_request) ----------

app.get('/api/auth/me', requireGatewayUser, async (req, res, next) => {
  try {
    const session = req.user.sessionId
      ? await prisma.session.findUnique({
          where: { id: req.user.sessionId },
          include: { account: true },
        })
      : null;

    if (!session || !session.account) {
      return res.status(401).json({ error: 'Session not found' });
    }

    return res.json({
      user: {
        id: session.account.id,
        email: session.account.email,
        role: session.account.role,
        status: session.account.status,
      },
      csrfToken: session.csrfToken,
      session: {
        lastActivityAt: session.lastActivityAt,
        expiresAt: session.expiresAt,
        idleTimeoutMinutes: Math.round(IDLE_TIMEOUT_MS / 60000),
      },
    });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/auth/logout', requireGatewayUser, async (req, res, next) => {
  try {
    if (req.user.sessionId) {
      await prisma.session.delete({ where: { id: req.user.sessionId } }).catch(() => {});
    }
    clearSessionCookie(res);

    await emitAudit({
      action: 'LOGOUT',
      severity: 'INFO',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      ipAddress: getClientIp(req),
    });

    return res.json({ message: 'Logged out successfully' });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/auth/password', requireGatewayUser, async (req, res, next) => {
  try {
    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation failed',
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }

    const { currentPassword, newPassword } = parsed.data;
    if (currentPassword === newPassword) {
      return res.status(400).json({ error: 'New password must be different from current password' });
    }

    const account = await prisma.account.findUnique({ where: { id: req.user.id } });
    if (!account) {
      return res.status(404).json({ error: 'Account not found' });
    }

    const valid = await argon2.verify(account.passwordHash, currentPassword);
    if (!valid) {
      await emitAudit({
        action: 'PASSWORD_CHANGE_FAILED',
        severity: 'WARN',
        actorId: account.id,
        actorEmail: account.email,
        actorRole: account.role,
        ipAddress: getClientIp(req),
        details: { reason: 'wrong_current_password' },
      });
      return res.status(400).json({ error: 'Current password is incorrect' });
    }

    const newHash = await argon2.hash(newPassword, ARGON2_OPTIONS);
    const now = new Date();
    const rawToken = crypto.randomBytes(32).toString('hex');
    const csrfToken = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(now.getTime() + ABSOLUTE_TIMEOUT_MS);

    // Update password, invalidate all existing sessions, and issue a freshly rotated session
    await prisma.$transaction([
      prisma.account.update({
        where: { id: account.id },
        data: { passwordHash: newHash },
      }),
      prisma.session.deleteMany({
        where: { accountId: account.id },
      }),
      prisma.session.create({
        data: {
          tokenHash: hashToken(rawToken),
          csrfToken,
          accountId: account.id,
          ipAddress: getClientIp(req),
          userAgent: String(req.headers['user-agent'] || '').slice(0, 255),
          lastActivityAt: now,
          expiresAt,
        },
      }),
    ]);

    setSessionCookie(res, rawToken);

    await emitAudit({
      action: 'PASSWORD_CHANGED',
      severity: 'INFO',
      actorId: account.id,
      actorEmail: account.email,
      actorRole: account.role,
      ipAddress: getClientIp(req),
      details: { sessionsRotated: true },
    });

    return res.json({
      message: 'Password updated successfully. Other active sessions have been signed out.',
      csrfToken,
    });
  } catch (err) {
    return next(err);
  }
});

// ---------- Internal Service-to-Service Endpoints (User Service -> Auth Service) ----------

app.get('/internal/accounts', requireInternalApiKey, async (_req, res, next) => {
  try {
    const accounts = await prisma.account.findMany({
      select: {
        id: true,
        email: true,
        role: true,
        status: true,
        lockedUntil: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'asc' },
    });
    return res.json({ accounts });
  } catch (err) {
    return next(err);
  }
});

app.patch('/internal/accounts/:id', requireInternalApiKey, async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.id);
    if (!idCheck.success) {
      return res.status(400).json({ error: 'Invalid account ID' });
    }

    const parsed = internalAccountUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid update payload' });
    }

    const existing = await prisma.account.findUnique({ where: { id: idCheck.data } });
    if (!existing) {
      return res.status(404).json({ error: 'Account not found' });
    }

    const data = {};
    if (parsed.data.role !== undefined) data.role = parsed.data.role;
    if (parsed.data.status !== undefined) data.status = parsed.data.status;
    if (parsed.data.unlock) {
      data.failedLoginAttempts = 0;
      data.lockedUntil = null;
    }

    const roleChanged = parsed.data.role !== undefined && parsed.data.role !== existing.role;
    const deactivated = parsed.data.status === 'DEACTIVATED' || parsed.data.status === 'PENDING';

    const updated = await prisma.account.update({
      where: { id: existing.id },
      data,
      select: { id: true, email: true, role: true, status: true, lockedUntil: true },
    });

    // Role change or deactivation MUST immediately end the user's sessions
    let revokedSessions = 0;
    if (roleChanged || deactivated) {
      const del = await prisma.session.deleteMany({ where: { accountId: existing.id } });
      revokedSessions = del.count;
    }

    return res.json({ account: updated, revokedSessions });
  } catch (err) {
    return next(err);
  }
});

// ---------- Error Handling (no stack traces, consistent JSON) ----------

app.use((_req, res) => {
  res.status(404).json({ error: 'Endpoint not found' });
});

app.use((err, _req, res, _next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Malformed JSON payload' });
  }
  console.error('[auth-service] Unhandled error:', err && err.message ? err.message : 'unknown');
  return res.status(500).json({ error: 'Internal server error' });
});

// ---------- Bootstrap Seeding & Periodic Session Cleanup ----------

async function seedInitialAccounts() {
  const adminEmail = (process.env.SEED_ADMIN_EMAIL || 'admin@secureinv.local').toLowerCase();
  const adminPassword = process.env.SEED_ADMIN_PASSWORD || 'Admin@SecureInv2026!';

  const existingAdmin = await prisma.account.findUnique({ where: { email: adminEmail } });
  if (!existingAdmin) {
    const hash = await argon2.hash(adminPassword, ARGON2_OPTIONS);
    await prisma.account.create({
      data: {
        email: adminEmail,
        passwordHash: hash,
        role: 'ADMIN',
        status: 'ACTIVE',
      },
    });
    console.log(`[auth-service] Bootstrapped initial ADMIN account: ${adminEmail}`);
  }

  if (process.env.SEED_DEMO_DATA === 'true') {
    const demoUsers = [
      {
        email: 'manager@secureinv.local',
        password: process.env.SEED_MANAGER_PASSWORD || 'Manager@SecureInv2026!',
        role: 'MANAGER',
        status: 'ACTIVE',
      },
      {
        email: 'staff@secureinv.local',
        password: process.env.SEED_STAFF_PASSWORD || 'Staff@SecureInv2026!',
        role: 'STAFF',
        status: 'ACTIVE',
      },
      {
        email: 'pending@secureinv.local',
        password: process.env.SEED_STAFF_PASSWORD || 'Staff@SecureInv2026!',
        role: 'STAFF',
        status: 'PENDING',
      },
    ];

    for (const u of demoUsers) {
      const exists = await prisma.account.findUnique({ where: { email: u.email } });
      if (!exists) {
        const hash = await argon2.hash(u.password, ARGON2_OPTIONS);
        await prisma.account.create({
          data: {
            email: u.email,
            passwordHash: hash,
            role: u.role,
            status: u.status,
          },
        });
        console.log(`[auth-service] Seeded demo ${u.role} (${u.status}) account: ${u.email}`);
      }
    }
  }
}

async function cleanupExpiredSessions() {
  try {
    const now = new Date();
    const idleCutoff = new Date(now.getTime() - IDLE_TIMEOUT_MS);
    await prisma.session.deleteMany({
      where: {
        OR: [{ expiresAt: { lt: now } }, { lastActivityAt: { lt: idleCutoff } }],
      },
    });
  } catch (_err) {
    // Ignore transient cleanup errors
  }
}

async function start() {
  DUMMY_PASSWORD_HASH = await argon2.hash('DummyPassword#NotUsed2026!', ARGON2_OPTIONS);
  await seedInitialAccounts();
  setInterval(cleanupExpiredSessions, 5 * 60 * 1000).unref();

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[auth-service] Listening on port ${PORT}`);
  });
}

start().catch((err) => {
  console.error('[auth-service] Fatal startup error:', err.message);
  process.exit(1);
});
