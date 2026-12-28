const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const multer = require('multer');
const { z } = require('zod');
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();
const app = express();

const PORT = Number(process.env.PORT || 3004);
const INTERNAL_API_KEY = process.env.INTERNAL_API_KEY || '';
const GATEWAY_SECRET = process.env.GATEWAY_SECRET || '';
const AUDIT_SERVICE_URL = process.env.AUDIT_SERVICE_URL || 'http://audit-service:3005';
const USERS_SERVICE_URL = process.env.USERS_SERVICE_URL || 'http://users-service:3002';
const INVENTORY_SERVICE_URL = process.env.INVENTORY_SERVICE_URL || 'http://inventory-service:3003';
const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || '/var/app-uploads');
const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5 MB

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet());
app.use(express.json({ limit: '64kb' }));

// ---------- Multer Memory Storage (Validated Before Writing to Disk) ----------

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE,
    files: 1,
    fields: 10,
  },
});

// ---------- Security Helpers ----------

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
      body: JSON.stringify({ service: 'files', ...event }),
      signal: AbortSignal.timeout(3000),
    });
  } catch (_err) {
    console.error('[files-service] Failed to forward audit event:', event.action);
  }
}

async function getUserAssignedWarehouseIds(userId) {
  const res = await fetch(`${USERS_SERVICE_URL}/internal/users/${userId}/warehouses`, {
    headers: { 'X-Internal-Api-Key': INTERNAL_API_KEY },
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) {
    throw new Error('Failed to verify warehouse assignments');
  }
  const data = await res.json();
  return data.warehouseIds || [];
}

async function getWarehouseById(warehouseId) {
  const res = await fetch(`${INVENTORY_SERVICE_URL}/internal/warehouses`, {
    headers: { 'X-Internal-Api-Key': INTERNAL_API_KEY },
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) {
    throw new Error('Failed to verify warehouse metadata');
  }
  const data = await res.json();
  return (data.warehouses || []).find((w) => w.id === warehouseId) || null;
}

// ---------: 4-Layer File Validation (Ext + MIME + Magic Bytes + Size) ----------

const ALLOWED_TYPES = {
  pdf: {
    extensions: ['.pdf'],
    mimeTypes: ['application/pdf'],
    canonicalExt: '.pdf',
    canonicalMime: 'application/pdf',
    matchesSignature: (buf) =>
      buf.length >= 5 &&
      buf[0] === 0x25 && // %
      buf[1] === 0x50 && // P
      buf[2] === 0x44 && // D
      buf[3] === 0x46 && // F
      buf[4] === 0x2d,   // -
  },
  jpeg: {
    extensions: ['.jpg', '.jpeg'],
    mimeTypes: ['image/jpeg'],
    canonicalExt: '.jpg',
    canonicalMime: 'image/jpeg',
    matchesSignature: (buf) =>
      buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff,
  },
  png: {
    extensions: ['.png'],
    mimeTypes: ['image/png'],
    canonicalExt: '.png',
    canonicalMime: 'image/png',
    matchesSignature: (buf) =>
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a,
  },
};

const DANGEROUS_EXT_RE = /\.(php|phtml|js|mjs|cjs|sh|bash|exe|dll|bat|cmd|ps1|html|htm|svg|xml|jsp|asp|aspx)\./i;

function sanitizeDisplayFilename(rawName) {
  const base = path.basename(String(rawName || 'document'));
  return base.replace(/[^a-zA-Z0-9._\- ]/g, '_').slice(0, 180);
}

function validateUploadedFile(file) {
  if (!file || !Buffer.isBuffer(file.buffer)) {
    return { ok: false, reason: 'No file provided' };
  }

  if (file.size <= 0 || file.buffer.length <= 0) {
    return { ok: false, reason: 'Uploaded file is empty' };
  }

  if (file.size > MAX_FILE_SIZE || file.buffer.length > MAX_FILE_SIZE) {
    return { ok: false, reason: 'File exceeds maximum allowed size of 5 MB' };
  }

  const originalName = String(file.originalname || '');
  if (originalName.includes('\0') || originalName.includes('..') || DANGEROUS_EXT_RE.test(originalName)) {
    return { ok: false, reason: 'Filename contains disallowed characters or double extensions' };
  }

  const ext = path.extname(originalName).toLowerCase();
  const mime = String(file.mimetype || '').toLowerCase();

  // Identify matching allow-list entry by extension
  const matchedEntry = Object.values(ALLOWED_TYPES).find((entry) => entry.extensions.includes(ext));
  if (!matchedEntry) {
    return { ok: false, reason: 'Unsupported file extension. Only PDF, JPG, and PNG are allowed.' };
  }

  if (!matchedEntry.mimeTypes.includes(mime)) {
    return { ok: false, reason: 'File MIME type does not match allowed type for this extension.' };
  }

  // Verify actual binary magic bytes match the declared extension & MIME type
  if (!matchedEntry.matchesSignature(file.buffer)) {
    return {
      ok: false,
      reason: 'File binary signature (magic bytes) does not match its declared type.',
    };
  }

  return {
    ok: true,
    canonicalExt: matchedEntry.canonicalExt,
    canonicalMime: matchedEntry.canonicalMime,
    safeDisplayName: sanitizeDisplayFilename(originalName),
  };
}

// ---------- Auth Middleware ----------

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

const uploadMetaSchema = z.object({
  warehouseId: z.string().uuid('Valid warehouse selection is required'),
  documentType: z.enum(['DELIVERY_ORDER', 'INVOICE', 'OTHER']).default('DELIVERY_ORDER'),
  referenceCode: z.string().trim().max(80).regex(/^[a-zA-Z0-9\-_/# ]*$/, 'Invalid reference code').optional().or(z.literal('')),
});

// ---------- Health ----------

app.get('/health', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ok', service: 'files' });
  } catch (_err) {
    res.status(503).json({ status: 'unhealthy', service: 'files' });
  }
});

// ---------- Routes ----------

app.get('/api/files', requireAuth, async (req, res, next) => {
  try {
    const warehouseFilter =
      typeof req.query.warehouseId === 'string' && z.string().uuid().safeParse(req.query.warehouseId).success
        ? req.query.warehouseId
        : undefined;
    const docType =
      typeof req.query.documentType === 'string' &&
      ['DELIVERY_ORDER', 'INVOICE', 'OTHER'].includes(req.query.documentType)
        ? req.query.documentType
        : undefined;
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';

    let allowedWarehouseIds = null;
    if (req.user.role === 'STAFF') {
      allowedWarehouseIds = await getUserAssignedWarehouseIds(req.user.id);
      if (warehouseFilter && !allowedWarehouseIds.includes(warehouseFilter)) {
        await emitAudit({
          action: 'ACCESS_DENIED',
          severity: 'WARN',
          actorId: req.user.id,
          actorEmail: req.user.email,
          actorRole: req.user.role,
          ipAddress: getClientIp(req),
          details: { endpoint: 'GET /api/files', requestedWarehouseId: warehouseFilter },
        });
        return res.status(403).json({ error: 'You are not assigned to this warehouse' });
      }
    }

    const where = {
      ...(allowedWarehouseIds !== null
        ? { warehouseId: warehouseFilter ? warehouseFilter : { in: allowedWarehouseIds } }
        : warehouseFilter
        ? { warehouseId: warehouseFilter }
        : {}),
      ...(docType ? { documentType: docType } : {}),
      ...(q
        ? {
            OR: [
              { originalName: { contains: q, mode: 'insensitive' } },
              { referenceCode: { contains: q, mode: 'insensitive' } },
              { warehouseLabel: { contains: q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const documents = await prisma.document.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 200,
    });

    return res.json({ documents });
  } catch (err) {
    return next(err);
  }
});

app.post(
  '/api/files',
  requireAuth,
  (req, res, next) => {
    upload.single('file')(req, res, async (err) => {
      if (err) {
        if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
          await emitAudit({
            action: 'FILE_UPLOAD_REJECTED',
            severity: 'WARN',
            actorId: req.user.id,
            actorEmail: req.user.email,
            actorRole: req.user.role,
            ipAddress: getClientIp(req),
            details: { reason: 'File exceeded 5 MB limit' },
          });
          return res.status(400).json({ error: 'File exceeds maximum allowed size of 5 MB' });
        }
        return res.status(400).json({ error: 'Invalid file upload request' });
      }
      return next();
    });
  },
  async (req, res, next) => {
    try {
      const metaParsed = uploadMetaSchema.safeParse(req.body);
      if (!metaParsed.success) {
        return res.status(400).json({
          error: 'Validation failed',
          details: metaParsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
        });
      }

      const { warehouseId, documentType, referenceCode } = metaParsed.data;

      // Staff ownership check: must be assigned to the target warehouse
      if (req.user.role === 'STAFF') {
        const assigned = await getUserAssignedWarehouseIds(req.user.id);
        if (!assigned.includes(warehouseId)) {
          await emitAudit({
            action: 'ACCESS_DENIED',
            severity: 'HIGH',
            actorId: req.user.id,
            actorEmail: req.user.email,
            actorRole: req.user.role,
            ipAddress: getClientIp(req),
            details: { endpoint: 'POST /api/files', warehouseId },
          });
          return res.status(403).json({ error: 'You can only upload documents for your assigned warehouse' });
        }
      }

      const warehouse = await getWarehouseById(warehouseId);
      if (!warehouse) {
        return res.status(400).json({ error: 'Selected warehouse does not exist' });
      }

      const validation = validateUploadedFile(req.file);
      if (!validation.ok) {
        await emitAudit({
          action: 'FILE_UPLOAD_REJECTED',
          severity: 'WARN',
          actorId: req.user.id,
          actorEmail: req.user.email,
          actorRole: req.user.role,
          ipAddress: getClientIp(req),
          details: {
            originalName: sanitizeDisplayFilename(req.file?.originalname || 'unknown'),
            declaredMime: req.file?.mimetype || 'unknown',
            reason: validation.reason,
          },
        });
        return res.status(400).json({ error: validation.reason });
      }

      // Generate random UUID filename and enforce strict path containment outside web root
      const storedFilename = `${crypto.randomUUID()}${validation.canonicalExt}`;
      const destinationPath = path.resolve(UPLOAD_DIR, storedFilename);
      if (!destinationPath.startsWith(UPLOAD_DIR + path.sep)) {
        return res.status(500).json({ error: 'Storage path verification failed' });
      }

      const sha256Hash = crypto.createHash('sha256').update(req.file.buffer).digest('hex');

      await fs.mkdir(UPLOAD_DIR, { recursive: true });
      await fs.writeFile(destinationPath, req.file.buffer, { mode: 0o600 });

      let doc;
      try {
        doc = await prisma.document.create({
          data: {
            originalName: validation.safeDisplayName,
            storedFilename,
            mimeType: validation.canonicalMime,
            sizeBytes: req.file.buffer.length,
            documentType,
            warehouseId,
            warehouseLabel: `${warehouse.code} - ${warehouse.name}`,
            referenceCode: referenceCode || null,
            sha256Hash,
            uploadedBy: req.user.id,
            uploadedByEmail: req.user.email,
          },
        });
      } catch (dbErr) {
        // Defensive cleanup: remove the written file if DB metadata insert fails
        await fs.unlink(destinationPath).catch(() => {});
        throw dbErr;
      }

      await emitAudit({
        action: 'FILE_UPLOADED',
        severity: 'INFO',
        actorId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        targetType: 'document',
        targetId: doc.id,
        ipAddress: getClientIp(req),
        details: {
          documentType,
          warehouseCode: warehouse.code,
          mimeType: doc.mimeType,
          sizeBytes: doc.sizeBytes,
        },
      });

      return res.status(201).json({ document: doc });
    } catch (err) {
      return next(err);
    }
  }
);

app.get('/api/files/:id', requireAuth, async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.id);
    if (!idCheck.success) {
      return res.status(400).json({ error: 'Invalid document ID' });
    }

    const doc = await prisma.document.findUnique({ where: { id: idCheck.data } });
    if (!doc) {
      return res.status(404).json({ error: 'Document not found' });
    }

    // IDOR Prevention: check warehouse permission on download
    if (req.user.role === 'STAFF') {
      const assigned = await getUserAssignedWarehouseIds(req.user.id);
      if (!assigned.includes(doc.warehouseId)) {
        await emitAudit({
          action: 'IDOR_ATTEMPT_BLOCKED',
          severity: 'HIGH',
          actorId: req.user.id,
          actorEmail: req.user.email,
          actorRole: req.user.role,
          targetType: 'document',
          targetId: doc.id,
          ipAddress: getClientIp(req),
          details: { endpoint: 'GET /api/files/:id', documentWarehouseId: doc.warehouseId },
        });
        return res.status(403).json({ error: 'You do not have permission to download this document' });
      }
    }

    const safeFilePath = path.resolve(UPLOAD_DIR, path.basename(doc.storedFilename));
    if (!safeFilePath.startsWith(UPLOAD_DIR + path.sep)) {
      return res.status(500).json({ error: 'Invalid stored file path' });
    }

    try {
      await fs.access(safeFilePath);
    } catch (_err) {
      return res.status(404).json({ error: 'Stored file missing on server' });
    }

    await emitAudit({
      action: 'FILE_DOWNLOADED',
      severity: 'INFO',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      targetType: 'document',
      targetId: doc.id,
      ipAddress: getClientIp(req),
      details: { warehouseLabel: doc.warehouseLabel },
    });

    const downloadName = sanitizeDisplayFilename(doc.originalName).replace(/"/g, '');
    res.setHeader('Content-Type', doc.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    return res.sendFile(safeFilePath);
  } catch (err) {
    return next(err);
  }
});

app.delete('/api/files/:id', requireAuth, async (req, res, next) => {
  try {
    if (req.user.role !== 'ADMIN') {
      await emitAudit({
        action: 'ACCESS_DENIED',
        severity: 'WARN',
        actorId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        ipAddress: getClientIp(req),
        details: { endpoint: 'DELETE /api/files/:id' },
      });
      return res.status(403).json({ error: 'Administrator access required to delete documents' });
    }

    const idCheck = z.string().uuid().safeParse(req.params.id);
    if (!idCheck.success) {
      return res.status(400).json({ error: 'Invalid document ID' });
    }

    const doc = await prisma.document.findUnique({ where: { id: idCheck.data } });
    if (!doc) {
      return res.status(404).json({ error: 'Document not found' });
    }

    const safeFilePath = path.resolve(UPLOAD_DIR, path.basename(doc.storedFilename));
    if (safeFilePath.startsWith(UPLOAD_DIR + path.sep)) {
      await fs.unlink(safeFilePath).catch(() => {});
    }

    await prisma.document.delete({ where: { id: doc.id } });

    await emitAudit({
      action: 'FILE_DELETED',
      severity: 'WARN',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      targetType: 'document',
      targetId: doc.id,
      ipAddress: getClientIp(req),
      details: { originalName: doc.originalName, warehouseLabel: doc.warehouseLabel },
    });

    return res.json({ message: 'Document deleted successfully' });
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
  console.error('[files-service] Unhandled error:', err && err.message ? err.message : 'unknown');
  return res.status(500).json({ error: 'Internal server error' });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[files-service] Listening on port ${PORT} (uploads dir: ${UPLOAD_DIR})`);
});
