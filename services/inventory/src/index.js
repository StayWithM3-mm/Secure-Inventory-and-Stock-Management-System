const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const { z } = require('zod');
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();
const app = express();

const PORT = Number(process.env.PORT || 3003);
const INTERNAL_API_KEY = process.env.INTERNAL_API_KEY || '';
const GATEWAY_SECRET = process.env.GATEWAY_SECRET || '';
const AUDIT_SERVICE_URL = process.env.AUDIT_SERVICE_URL || 'http://audit-service:3005';
const USERS_SERVICE_URL = process.env.USERS_SERVICE_URL || 'http://users-service:3002';

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet());
app.use(express.json({ limit: '64kb' }));

// ---------- Security & Audit Helpers ----------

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
      body: JSON.stringify({ service: 'inventory', ...event }),
      signal: AbortSignal.timeout(3000),
    });
  } catch (_err) {
    console.error('[inventory-service] Failed to forward audit event:', event.action);
  }
}

async function getStaffAssignedWarehouses(userId) {
  const res = await fetch(`${USERS_SERVICE_URL}/internal/users/${userId}/warehouses`, {
    headers: { 'X-Internal-Api-Key': INTERNAL_API_KEY },
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) {
    // Fail securely if ownership lookup fails
    throw new Error('Failed to verify staff warehouse assignment');
  }
  const data = await res.json();
  return data.warehouseIds || [];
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
      return res.status(403).json({ error: 'Insufficient permissions for this action' });
    }
    return next();
  };
}

// ---------- Zod Validation Schemas ----------

const warehouseCreateSchema = z.object({
  code: z.string().trim().min(2).max(20).regex(/^[A-Z0-9\-_]+$/, 'Code must use uppercase letters, numbers, - or _'),
  name: z.string().trim().min(2).max(120),
  location: z.string().trim().min(2).max(200),
}).strict();

const warehouseUpdateSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  location: z.string().trim().min(2).max(200).optional(),
  isActive: z.boolean().optional(),
}).strict();

const supplierCreateSchema = z.object({
  name: z.string().trim().min(2).max(140),
  contactName: z.string().trim().max(120).optional().or(z.literal('')),
  email: z.string().trim().email('Invalid supplier email').max(255).optional().or(z.literal('')),
  phone: z.string().trim().max(30).regex(/^[+0-9\-\s()]*$/, 'Invalid phone').optional().or(z.literal('')),
  address: z.string().trim().max(300).optional().or(z.literal('')),
}).strict();

const supplierUpdateSchema = supplierCreateSchema.partial().extend({
  isArchived: z.boolean().optional(),
}).strict();

const productCreateSchema = z.object({
  sku: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9\-_]+$/, 'SKU may only contain letters, numbers, - and _'),
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().max(500).optional().or(z.literal('')),
  category: z.string().trim().min(2).max(80),
  unit: z.string().trim().min(1).max(24).default('pcs'),
  unitPrice: z.coerce.number().min(0).max(99999999),
  minStockLevel: z.coerce.number().int().min(0).max(1000000).default(10),
  supplierId: z.string().uuid().nullable().optional(),
}).strict();

const productUpdateSchema = productCreateSchema.partial().extend({
  isArchived: z.boolean().optional(),
}).strict();

const movementCreateSchema = z.object({
  productId: z.string().uuid('Valid product is required'),
  warehouseId: z.string().uuid('Valid warehouse is required'),
  type: z.enum(['IN', 'OUT']),
  quantity: z.coerce.number().int().min(1, 'Quantity must be at least 1').max(1000000),
  reference: z.string().trim().max(80).regex(/^[a-zA-Z0-9\-_/# ]*$/, 'Invalid reference').optional().or(z.literal('')),
  notes: z.string().trim().max(400).optional().or(z.literal('')),
}).strict();

const adjustmentCreateSchema = z.object({
  productId: z.string().uuid('Valid product is required'),
  warehouseId: z.string().uuid('Valid warehouse is required'),
  quantityDelta: z.coerce
    .number()
    .int()
    .min(-100000)
    .max(100000)
    .refine((v) => v !== 0, 'Adjustment quantity cannot be zero'),
  reason: z.string().trim().min(5, 'Reason must be at least 5 characters').max(400),
}).strict();

const adjustmentReviewSchema = z.object({
  reviewNotes: z.string().trim().max(400).optional().or(z.literal('')),
}).strict();

// ---------- Health & Internal Routes ----------

app.get('/health', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ok', service: 'inventory' });
  } catch (_err) {
    res.status(503).json({ status: 'unhealthy', service: 'inventory' });
  }
});

app.get('/internal/warehouses', requireInternalApiKey, async (_req, res, next) => {
  try {
    const warehouses = await prisma.warehouse.findMany({
      orderBy: { code: 'asc' },
      select: { id: true, code: true, name: true, location: true, isActive: true },
    });
    return res.json({ warehouses });
  } catch (err) {
    return next(err);
  }
});

// ---------- Warehouses (Admin manages; Staff sees own assigned) ----------

app.get('/api/inventory/warehouses', requireAuth, async (req, res, next) => {
  try {
    let where = {};
    if (req.user.role === 'STAFF') {
      const assignedIds = await getStaffAssignedWarehouses(req.user.id);
      where = { id: { in: assignedIds }, isActive: true };
    }
    const warehouses = await prisma.warehouse.findMany({
      where,
      orderBy: { code: 'asc' },
    });
    return res.json({ warehouses });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/inventory/warehouses', requireAuth, requireRole('ADMIN'), async (req, res, next) => {
  try {
    const parsed = warehouseCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation failed',
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }

    const exists = await prisma.warehouse.findUnique({ where: { code: parsed.data.code } });
    if (exists) {
      return res.status(409).json({ error: 'Warehouse code already exists' });
    }

    const warehouse = await prisma.warehouse.create({ data: parsed.data });

    await emitAudit({
      action: 'WAREHOUSE_CREATED',
      severity: 'INFO',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      targetType: 'warehouse',
      targetId: warehouse.id,
      ipAddress: getClientIp(req),
      details: { code: warehouse.code, name: warehouse.name },
    });

    return res.status(201).json({ warehouse });
  } catch (err) {
    return next(err);
  }
});

app.patch('/api/inventory/warehouses/:id', requireAuth, requireRole('ADMIN'), async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.id);
    if (!idCheck.success) return res.status(400).json({ error: 'Invalid warehouse ID' });

    const parsed = warehouseUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation failed',
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }

    const existing = await prisma.warehouse.findUnique({ where: { id: idCheck.data } });
    if (!existing) return res.status(404).json({ error: 'Warehouse not found' });

    const warehouse = await prisma.warehouse.update({
      where: { id: existing.id },
      data: parsed.data,
    });

    await emitAudit({
      action: 'WAREHOUSE_UPDATED',
      severity: 'INFO',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      targetType: 'warehouse',
      targetId: warehouse.id,
      ipAddress: getClientIp(req),
      details: { code: warehouse.code, updatedFields: Object.keys(parsed.data) },
    });

    return res.json({ warehouse });
  } catch (err) {
    return next(err);
  }
});

// ---------- Suppliers (Manager & Admin manage) ----------

app.get('/api/inventory/suppliers', requireAuth, async (req, res, next) => {
  try {
    const includeArchived = req.query.includeArchived === 'true';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    const suppliers = await prisma.supplier.findMany({
      where: {
        ...(includeArchived ? {} : { isArchived: false }),
        ...(q
          ? {
              OR: [
                { name: { contains: q, mode: 'insensitive' } },
                { contactName: { contains: q, mode: 'insensitive' } },
                { email: { contains: q, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      orderBy: [{ isArchived: 'asc' }, { name: 'asc' }],
    });
    return res.json({ suppliers });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/inventory/suppliers', requireAuth, requireRole('MANAGER', 'ADMIN'), async (req, res, next) => {
  try {
    const parsed = supplierCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation failed',
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }

    const supplier = await prisma.supplier.create({
      data: {
        name: parsed.data.name,
        contactName: parsed.data.contactName || null,
        email: parsed.data.email || null,
        phone: parsed.data.phone || null,
        address: parsed.data.address || null,
      },
    });

    await emitAudit({
      action: 'SUPPLIER_CREATED',
      severity: 'INFO',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      targetType: 'supplier',
      targetId: supplier.id,
      ipAddress: getClientIp(req),
      details: { name: supplier.name },
    });

    return res.status(201).json({ supplier });
  } catch (err) {
    return next(err);
  }
});

app.patch('/api/inventory/suppliers/:id', requireAuth, requireRole('MANAGER', 'ADMIN'), async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.id);
    if (!idCheck.success) return res.status(400).json({ error: 'Invalid supplier ID' });

    const parsed = supplierUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation failed',
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }

    const existing = await prisma.supplier.findUnique({ where: { id: idCheck.data } });
    if (!existing) return res.status(404).json({ error: 'Supplier not found' });

    const supplier = await prisma.supplier.update({
      where: { id: existing.id },
      data: {
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.contactName !== undefined ? { contactName: parsed.data.contactName || null } : {}),
        ...(parsed.data.email !== undefined ? { email: parsed.data.email || null } : {}),
        ...(parsed.data.phone !== undefined ? { phone: parsed.data.phone || null } : {}),
        ...(parsed.data.address !== undefined ? { address: parsed.data.address || null } : {}),
        ...(parsed.data.isArchived !== undefined ? { isArchived: parsed.data.isArchived } : {}),
      },
    });

    await emitAudit({
      action: parsed.data.isArchived !== undefined ? 'SUPPLIER_ARCHIVED_TOGGLED' : 'SUPPLIER_UPDATED',
      severity: 'INFO',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      targetType: 'supplier',
      targetId: supplier.id,
      ipAddress: getClientIp(req),
      details: { name: supplier.name, isArchived: supplier.isArchived },
    });

    return res.json({ supplier });
  } catch (err) {
    return next(err);
  }
});

// ---------- Products (Logged in view; Manager & Admin manage) ----------

app.get('/api/inventory/products', requireAuth, async (req, res, next) => {
  try {
    const includeArchived = req.query.includeArchived === 'true';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    const category = typeof req.query.category === 'string' ? req.query.category.trim().slice(0, 80) : '';

    const products = await prisma.product.findMany({
      where: {
        ...(includeArchived ? {} : { isArchived: false }),
        ...(category ? { category } : {}),
        ...(q
          ? {
              OR: [
                { sku: { contains: q, mode: 'insensitive' } },
                { name: { contains: q, mode: 'insensitive' } },
                { category: { contains: q, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      include: {
        supplier: { select: { id: true, name: true } },
      },
      orderBy: [{ isArchived: 'asc' }, { name: 'asc' }],
    });

    return res.json({ products });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/inventory/products', requireAuth, requireRole('MANAGER', 'ADMIN'), async (req, res, next) => {
  try {
    const parsed = productCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation failed',
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }

    const exists = await prisma.product.findUnique({ where: { sku: parsed.data.sku } });
    if (exists) return res.status(409).json({ error: 'A product with this SKU already exists' });

    if (parsed.data.supplierId) {
      const sup = await prisma.supplier.findUnique({ where: { id: parsed.data.supplierId } });
      if (!sup) return res.status(400).json({ error: 'Selected supplier does not exist' });
    }

    const product = await prisma.product.create({
      data: {
        sku: parsed.data.sku,
        name: parsed.data.name,
        description: parsed.data.description || null,
        category: parsed.data.category,
        unit: parsed.data.unit,
        unitPrice: parsed.data.unitPrice,
        minStockLevel: parsed.data.minStockLevel,
        supplierId: parsed.data.supplierId || null,
      },
      include: { supplier: { select: { id: true, name: true } } },
    });

    await emitAudit({
      action: 'PRODUCT_CREATED',
      severity: 'INFO',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      targetType: 'product',
      targetId: product.id,
      ipAddress: getClientIp(req),
      details: { sku: product.sku, name: product.name },
    });

    return res.status(201).json({ product });
  } catch (err) {
    return next(err);
  }
});

app.patch('/api/inventory/products/:id', requireAuth, requireRole('MANAGER', 'ADMIN'), async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.id);
    if (!idCheck.success) return res.status(400).json({ error: 'Invalid product ID' });

    const parsed = productUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation failed',
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }

    const existing = await prisma.product.findUnique({ where: { id: idCheck.data } });
    if (!existing) return res.status(404).json({ error: 'Product not found' });

    if (parsed.data.sku && parsed.data.sku !== existing.sku) {
      const dup = await prisma.product.findUnique({ where: { sku: parsed.data.sku } });
      if (dup) return res.status(409).json({ error: 'SKU already in use by another product' });
    }

    const product = await prisma.product.update({
      where: { id: existing.id },
      data: {
        ...(parsed.data.sku !== undefined ? { sku: parsed.data.sku } : {}),
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.description !== undefined ? { description: parsed.data.description || null } : {}),
        ...(parsed.data.category !== undefined ? { category: parsed.data.category } : {}),
        ...(parsed.data.unit !== undefined ? { unit: parsed.data.unit } : {}),
        ...(parsed.data.unitPrice !== undefined ? { unitPrice: parsed.data.unitPrice } : {}),
        ...(parsed.data.minStockLevel !== undefined ? { minStockLevel: parsed.data.minStockLevel } : {}),
        ...(parsed.data.supplierId !== undefined ? { supplierId: parsed.data.supplierId } : {}),
        ...(parsed.data.isArchived !== undefined ? { isArchived: parsed.data.isArchived } : {}),
      },
      include: { supplier: { select: { id: true, name: true } } },
    });

    await emitAudit({
      action: parsed.data.isArchived !== undefined ? 'PRODUCT_ARCHIVED_TOGGLED' : 'PRODUCT_UPDATED',
      severity: 'INFO',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      targetType: 'product',
      targetId: product.id,
      ipAddress: getClientIp(req),
      details: { sku: product.sku, isArchived: product.isArchived },
    });

    return res.json({ product });
  } catch (err) {
    return next(err);
  }
});

// ---------- Stock Search & Low-Stock Items ----------

app.get('/api/inventory/stock', requireAuth, async (req, res, next) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    const lowStockOnly = req.query.lowStock === 'true';
    const warehouseFilter =
      typeof req.query.warehouseId === 'string' && z.string().uuid().safeParse(req.query.warehouseId).success
        ? req.query.warehouseId
        : undefined;

    let allowedWarehouseIds = null;
    if (req.user.role === 'STAFF') {
      allowedWarehouseIds = await getStaffAssignedWarehouses(req.user.id);
      if (warehouseFilter && !allowedWarehouseIds.includes(warehouseFilter)) {
        await emitAudit({
          action: 'ACCESS_DENIED',
          severity: 'WARN',
          actorId: req.user.id,
          actorEmail: req.user.email,
          actorRole: req.user.role,
          ipAddress: getClientIp(req),
          details: { endpoint: 'GET /api/inventory/stock', requestedWarehouseId: warehouseFilter },
        });
        return res.status(403).json({ error: 'You are not assigned to this warehouse' });
      }
    }

    const levels = await prisma.stockLevel.findMany({
      where: {
        ...(allowedWarehouseIds !== null
          ? { warehouseId: warehouseFilter ? warehouseFilter : { in: allowedWarehouseIds } }
          : warehouseFilter
          ? { warehouseId: warehouseFilter }
          : {}),
        product: {
          isArchived: false,
          ...(q
            ? {
                OR: [
                  { sku: { contains: q, mode: 'insensitive' } },
                  { name: { contains: q, mode: 'insensitive' } },
                  { category: { contains: q, mode: 'insensitive' } },
                ],
              }
            : {}),
        },
      },
      include: {
        product: {
          include: { supplier: { select: { id: true, name: true } } },
        },
        warehouse: { select: { id: true, code: true, name: true, location: true } },
      },
      orderBy: [{ warehouse: { code: 'asc' } }, { product: { name: 'asc' } }],
    });

    const mapped = levels
      .map((s) => ({
        ...s,
        isLowStock: s.quantity <= s.product.minStockLevel,
      }))
      .filter((s) => (!lowStockOnly ? true : s.isLowStock));

    return res.json({ stock: mapped });
  } catch (err) {
    return next(err);
  }
});

// ---------- Stock Movements (Stock IN / OUT, never below zero) ----------

app.get('/api/inventory/movements', requireAuth, async (req, res, next) => {
  try {
    const warehouseFilter =
      typeof req.query.warehouseId === 'string' && z.string().uuid().safeParse(req.query.warehouseId).success
        ? req.query.warehouseId
        : undefined;

    let allowedWarehouseIds = null;
    if (req.user.role === 'STAFF') {
      allowedWarehouseIds = await getStaffAssignedWarehouses(req.user.id);
      if (warehouseFilter && !allowedWarehouseIds.includes(warehouseFilter)) {
        return res.status(403).json({ error: 'You are not assigned to this warehouse' });
      }
    }

    const movements = await prisma.stockMovement.findMany({
      where:
        allowedWarehouseIds !== null
          ? { warehouseId: warehouseFilter ? warehouseFilter : { in: allowedWarehouseIds } }
          : warehouseFilter
          ? { warehouseId: warehouseFilter }
          : {},
      include: {
        product: { select: { id: true, sku: true, name: true, unit: true } },
        warehouse: { select: { id: true, code: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    return res.json({ movements });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/inventory/movements', requireAuth, async (req, res, next) => {
  try {
    const parsed = movementCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation failed',
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }

    const { productId, warehouseId, type, quantity, reference, notes } = parsed.data;

    // Staff can record stock movements ONLY for their assigned warehouse
    if (req.user.role === 'STAFF') {
      const assignedIds = await getStaffAssignedWarehouses(req.user.id);
      if (!assignedIds.includes(warehouseId)) {
        await emitAudit({
          action: 'ACCESS_DENIED',
          severity: 'HIGH',
          actorId: req.user.id,
          actorEmail: req.user.email,
          actorRole: req.user.role,
          ipAddress: getClientIp(req),
          details: { endpoint: 'POST /api/inventory/movements', warehouseId },
        });
        return res.status(403).json({ error: 'Staff can only record stock movements for their assigned warehouse' });
      }
    }

    const [product, warehouse] = await Promise.all([
      prisma.product.findUnique({ where: { id: productId } }),
      prisma.warehouse.findUnique({ where: { id: warehouseId } }),
    ]);

    if (!product || product.isArchived) {
      return res.status(404).json({ error: 'Active product not found' });
    }
    if (!warehouse || !warehouse.isActive) {
      return res.status(404).json({ error: 'Active warehouse not found' });
    }

    // Atomic transaction ensuring stock can NEVER go below zero
    const result = await prisma.$transaction(async (tx) => {
      const existingLevel = await tx.stockLevel.findUnique({
        where: { productId_warehouseId: { productId, warehouseId } },
      });

      const previousQty = existingLevel ? existingLevel.quantity : 0;
      const newQty = type === 'IN' ? previousQty + quantity : previousQty - quantity;

      if (newQty < 0) {
        const err = new Error(`Insufficient stock in ${warehouse.code}. Available: ${previousQty}, requested out: ${quantity}. Stock cannot go below zero.`);
        err.statusCode = 400;
        throw err;
      }

      const stockLevel = await tx.stockLevel.upsert({
        where: { productId_warehouseId: { productId, warehouseId } },
        update: { quantity: newQty },
        create: { productId, warehouseId, quantity: newQty },
      });

      const movement = await tx.stockMovement.create({
        data: {
          productId,
          warehouseId,
          type,
          quantity,
          previousQty,
          newQty,
          reference: reference || null,
          notes: notes || null,
          performedBy: req.user.id,
          performedByEmail: req.user.email,
        },
        include: {
          product: { select: { id: true, sku: true, name: true, unit: true } },
          warehouse: { select: { id: true, code: true, name: true } },
        },
      });

      return { stockLevel, movement };
    });

    await emitAudit({
      action: type === 'IN' ? 'STOCK_IN_RECORDED' : 'STOCK_OUT_RECORDED',
      severity: 'INFO',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      targetType: 'stock_movement',
      targetId: result.movement.id,
      ipAddress: getClientIp(req),
      details: {
        sku: product.sku,
        warehouseCode: warehouse.code,
        quantity,
        previousQty: result.movement.previousQty,
        newQty: result.movement.newQty,
      },
    });

    return res.status(201).json(result);
  } catch (err) {
    if (err && err.statusCode === 400) {
      return res.status(400).json({ error: err.message });
    }
    return next(err);
  }
});

// ---------- Stock Adjustments & Separation of Duties ----------

app.get('/api/inventory/adjustments', requireAuth, async (req, res, next) => {
  try {
    const statusFilter =
      typeof req.query.status === 'string' && ['PENDING', 'APPROVED', 'REJECTED'].includes(req.query.status)
        ? req.query.status
        : undefined;

    let allowedWarehouseIds = null;
    if (req.user.role === 'STAFF') {
      allowedWarehouseIds = await getStaffAssignedWarehouses(req.user.id);
    }

    const adjustments = await prisma.adjustment.findMany({
      where: {
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(allowedWarehouseIds !== null ? { warehouseId: { in: allowedWarehouseIds } } : {}),
      },
      include: {
        product: { select: { id: true, sku: true, name: true, unit: true } },
        warehouse: { select: { id: true, code: true, name: true } },
      },
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
      take: 100,
    });

    return res.json({ adjustments });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/inventory/adjustments', requireAuth, async (req, res, next) => {
  try {
    const parsed = adjustmentCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation failed',
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }

    const { productId, warehouseId, quantityDelta, reason } = parsed.data;

    if (req.user.role === 'STAFF') {
      const assignedIds = await getStaffAssignedWarehouses(req.user.id);
      if (!assignedIds.includes(warehouseId)) {
        await emitAudit({
          action: 'ACCESS_DENIED',
          severity: 'HIGH',
          actorId: req.user.id,
          actorEmail: req.user.email,
          actorRole: req.user.role,
          ipAddress: getClientIp(req),
          details: { endpoint: 'POST /api/inventory/adjustments', warehouseId },
        });
        return res.status(403).json({ error: 'Staff can only request adjustments for their assigned warehouse' });
      }
    }

    const [product, warehouse] = await Promise.all([
      prisma.product.findUnique({ where: { id: productId } }),
      prisma.warehouse.findUnique({ where: { id: warehouseId } }),
    ]);
    if (!product || product.isArchived) return res.status(404).json({ error: 'Active product not found' });
    if (!warehouse || !warehouse.isActive) return res.status(404).json({ error: 'Active warehouse not found' });

    const adjustment = await prisma.adjustment.create({
      data: {
        productId,
        warehouseId,
        quantityDelta,
        reason,
        requestedBy: req.user.id,
        requestedByEmail: req.user.email,
      },
      include: {
        product: { select: { id: true, sku: true, name: true, unit: true } },
        warehouse: { select: { id: true, code: true, name: true } },
      },
    });

    await emitAudit({
      action: 'ADJUSTMENT_REQUESTED',
      severity: 'INFO',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      targetType: 'adjustment',
      targetId: adjustment.id,
      ipAddress: getClientIp(req),
      details: { sku: product.sku, warehouseCode: warehouse.code, quantityDelta },
    });

    return res.status(201).json({ adjustment });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/inventory/adjustments/:id/approve', requireAuth, requireRole('MANAGER', 'ADMIN'), async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.id);
    if (!idCheck.success) return res.status(400).json({ error: 'Invalid adjustment ID' });

    const parsed = adjustmentReviewSchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: 'Invalid review notes' });

    const adjustment = await prisma.adjustment.findUnique({
      where: { id: idCheck.data },
      include: { product: true, warehouse: true },
    });

    if (!adjustment) return res.status(404).json({ error: 'Adjustment request not found' });
    if (adjustment.status !== 'PENDING') {
      return res.status(400).json({ error: `Adjustment has already been ${adjustment.status.toLowerCase()}` });
    }

    // Separation of Duties: Reviewer CANNOT approve their own request!
    if (adjustment.requestedBy === req.user.id) {
      await emitAudit({
        action: 'SELF_APPROVAL_BLOCKED',
        severity: 'HIGH',
        actorId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        targetType: 'adjustment',
        targetId: adjustment.id,
        ipAddress: getClientIp(req),
        details: { reason: 'User attempted to approve their own stock adjustment request' },
      });
      return res.status(403).json({
        error: 'Separation of duties violation: you cannot approve your own stock adjustment request.',
      });
    }

    const updated = await prisma.$transaction(async (tx) => {
      const level = await tx.stockLevel.findUnique({
        where: { productId_warehouseId: { productId: adjustment.productId, warehouseId: adjustment.warehouseId } },
      });
      const previousQty = level ? level.quantity : 0;
      const newQty = previousQty + adjustment.quantityDelta;

      if (newQty < 0) {
        const err = new Error(`Cannot approve adjustment: resulting stock (${newQty}) would go below zero (current: ${previousQty}).`);
        err.statusCode = 400;
        throw err;
      }

      await tx.stockLevel.upsert({
        where: { productId_warehouseId: { productId: adjustment.productId, warehouseId: adjustment.warehouseId } },
        update: { quantity: newQty },
        create: { productId: adjustment.productId, warehouseId: adjustment.warehouseId, quantity: newQty },
      });

      await tx.stockMovement.create({
        data: {
          productId: adjustment.productId,
          warehouseId: adjustment.warehouseId,
          type: 'ADJUSTMENT',
          quantity: Math.abs(adjustment.quantityDelta),
          previousQty,
          newQty,
          reference: `ADJ-${adjustment.id.slice(0, 8).toUpperCase()}`,
          notes: `Approved adjustment (${adjustment.quantityDelta > 0 ? '+' : ''}${adjustment.quantityDelta}): ${adjustment.reason}`,
          performedBy: req.user.id,
          performedByEmail: req.user.email,
        },
      });

      return tx.adjustment.update({
        where: { id: adjustment.id },
        data: {
          status: 'APPROVED',
          reviewedBy: req.user.id,
          reviewedByEmail: req.user.email,
          reviewNotes: parsed.data.reviewNotes || null,
          reviewedAt: new Date(),
        },
        include: {
          product: { select: { id: true, sku: true, name: true, unit: true } },
          warehouse: { select: { id: true, code: true, name: true } },
        },
      });
    });

    await emitAudit({
      action: 'ADJUSTMENT_APPROVED',
      severity: 'INFO',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      targetType: 'adjustment',
      targetId: adjustment.id,
      ipAddress: getClientIp(req),
      details: {
        sku: adjustment.product.sku,
        warehouseCode: adjustment.warehouse.code,
        quantityDelta: adjustment.quantityDelta,
        requestedByEmail: adjustment.requestedByEmail,
      },
    });

    return res.json({ adjustment: updated });
  } catch (err) {
    if (err && err.statusCode === 400) {
      return res.status(400).json({ error: err.message });
    }
    return next(err);
  }
});

app.post('/api/inventory/adjustments/:id/reject', requireAuth, requireRole('MANAGER', 'ADMIN'), async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.id);
    if (!idCheck.success) return res.status(400).json({ error: 'Invalid adjustment ID' });

    const parsed = adjustmentReviewSchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: 'Invalid review notes' });

    const adjustment = await prisma.adjustment.findUnique({
      where: { id: idCheck.data },
      include: { product: true, warehouse: true },
    });

    if (!adjustment) return res.status(404).json({ error: 'Adjustment request not found' });
    if (adjustment.status !== 'PENDING') {
      return res.status(400).json({ error: `Adjustment has already been ${adjustment.status.toLowerCase()}` });
    }

    if (adjustment.requestedBy === req.user.id) {
      await emitAudit({
        action: 'SELF_APPROVAL_BLOCKED',
        severity: 'WARN',
        actorId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        targetType: 'adjustment',
        targetId: adjustment.id,
        ipAddress: getClientIp(req),
        details: { reason: 'User attempted to review their own stock adjustment request' },
      });
      return res.status(403).json({
        error: 'Separation of duties violation: you cannot review your own stock adjustment request.',
      });
    }

    const updated = await prisma.adjustment.update({
      where: { id: adjustment.id },
      data: {
        status: 'REJECTED',
        reviewedBy: req.user.id,
        reviewedByEmail: req.user.email,
        reviewNotes: parsed.data.reviewNotes || null,
        reviewedAt: new Date(),
      },
      include: {
        product: { select: { id: true, sku: true, name: true, unit: true } },
        warehouse: { select: { id: true, code: true, name: true } },
      },
    });

    await emitAudit({
      action: 'ADJUSTMENT_REJECTED',
      severity: 'INFO',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      targetType: 'adjustment',
      targetId: adjustment.id,
      ipAddress: getClientIp(req),
      details: { sku: adjustment.product.sku, warehouseCode: adjustment.warehouse.code },
    });

    return res.json({ adjustment: updated });
  } catch (err) {
    return next(err);
  }
});

// ---------- Dashboard Summary ----------

app.get('/api/inventory/summary', requireAuth, async (req, res, next) => {
  try {
    let allowedWarehouseIds = null;
    if (req.user.role === 'STAFF') {
      allowedWarehouseIds = await getStaffAssignedWarehouses(req.user.id);
    }

    const whFilter = allowedWarehouseIds !== null ? { warehouseId: { in: allowedWarehouseIds } } : {};

    const [totalProducts, activeWarehouses, stockLevels, pendingAdjustmentsCount, recentMovements] = await Promise.all([
      prisma.product.count({ where: { isArchived: false } }),
      prisma.warehouse.count({
        where: {
          isActive: true,
          ...(allowedWarehouseIds !== null ? { id: { in: allowedWarehouseIds } } : {}),
        },
      }),
      prisma.stockLevel.findMany({
        where: {
          ...whFilter,
          product: { isArchived: false },
        },
        include: {
          product: { select: { id: true, sku: true, name: true, unit: true, minStockLevel: true, category: true } },
          warehouse: { select: { id: true, code: true, name: true } },
        },
      }),
      prisma.adjustment.count({ where: { status: 'PENDING', ...whFilter } }),
      prisma.stockMovement.findMany({
        where: whFilter,
        include: {
          product: { select: { sku: true, name: true, unit: true } },
          warehouse: { select: { code: true, name: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 8,
      }),
    ]);

    const totalStockUnits = stockLevels.reduce((sum, s) => sum + s.quantity, 0);
    const lowStockItems = stockLevels
      .filter((s) => s.quantity <= s.product.minStockLevel)
      .sort((a, b) => a.quantity - b.quantity);

    return res.json({
      summary: {
        totalProducts,
        activeWarehouses,
        totalStockUnits,
        lowStockCount: lowStockItems.length,
        pendingAdjustmentsCount,
      },
      lowStockItems: lowStockItems.slice(0, 10),
      recentMovements,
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
  console.error('[inventory-service] Unhandled error:', err && err.message ? err.message : 'unknown');
  return res.status(500).json({ error: 'Internal server error' });
});

// ---------- DB Integrity Check & Demo Seeding ----------

async function ensureNonNegativeConstraint() {
  try {
    await prisma.$executeRawUnsafe(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'chk_stock_levels_non_negative'
        ) THEN
          ALTER TABLE inventory.stock_levels
          ADD CONSTRAINT chk_stock_levels_non_negative CHECK (quantity >= 0);
        END IF;
      END $$;
    `);
  } catch (err) {
    console.error('[inventory-service] Warning adding non-negative constraint:', err.message);
  }
}

async function seedDemoInventory() {
  if (process.env.SEED_DEMO_DATA !== 'true') return;
  const whCount = await prisma.warehouse.count();
  if (whCount > 0) return;

  const [whKl, whPg, whJb] = await Promise.all([
    prisma.warehouse.create({ data: { code: 'WH-KL', name: 'Kuala Lumpur Central', location: 'Cheras, Kuala Lumpur' } }),
    prisma.warehouse.create({ data: { code: 'WH-PG', name: 'Penang Logistics Hub', location: 'Bayan Lepas, Penang' } }),
    prisma.warehouse.create({ data: { code: 'WH-JB', name: 'Johor Bahru Depot', location: 'Pasir Gudang, Johor' } }),
  ]);

  const [sup1, sup2, sup3] = await Promise.all([
    prisma.supplier.create({
      data: {
        name: 'Asean Tech Components Sdn Bhd',
        contactName: 'Farid Zainal',
        email: 'orders@aseantech.example',
        phone: '+60 3-2145 8890',
        address: 'Subang Jaya, Selangor',
      },
    }),
    prisma.supplier.create({
      data: {
        name: 'Borneo Industrial Packaging',
        contactName: 'Mei Ling Tan',
        email: 'supply@borneopack.example',
        phone: '+60 4-6421 3300',
        address: 'George Town, Penang',
      },
    }),
    prisma.supplier.create({
      data: {
        name: 'MY Safety & Sensor Systems',
        contactName: 'Rajesh Nair',
        email: 'sales@mysensors.example',
        phone: '+60 7-2510 7721',
        address: 'Skudai, Johor',
      },
    }),
  ]);

  const productsData = [
    { sku: 'NET-SW24-G', name: '24-Port Gigabit Managed Switch', category: 'Networking', unit: 'units', unitPrice: 890.0, minStockLevel: 10, supplierId: sup1.id, description: 'Enterprise Layer-2 PoE+ network switch' },
    { sku: 'IOT-RFID-01', name: 'UHF RFID Warehouse Scanner', category: 'Hardware', unit: 'units', unitPrice: 1450.0, minStockLevel: 8, supplierId: sup3.id, description: 'Handheld long-range barcode & RFID reader' },
    { sku: 'PKG-BOX-L', name: 'Heavy-Duty Shipping Carton (Large)', category: 'Packaging', unit: 'bundles', unitPrice: 65.5, minStockLevel: 30, supplierId: sup2.id, description: 'Double-wall corrugated cartons (25/bundle)' },
    { sku: 'SEC-SEAL-500', name: 'Tamper-Evident Security Seals', category: 'Security', unit: 'boxes', unitPrice: 120.0, minStockLevel: 20, supplierId: sup3.id, description: 'Numbered serial security seals (500/box)' },
    { sku: 'PWR-UPS-1500', name: 'Rackmount UPS 1500VA', category: 'Power', unit: 'units', unitPrice: 1290.0, minStockLevel: 6, supplierId: sup1.id, description: 'Pure sine-wave backup power supply' },
    { sku: 'LBL-THM-4X6', name: 'Thermal Shipping Labels 4x6', category: 'Consumables', unit: 'rolls', unitPrice: 28.0, minStockLevel: 25, supplierId: sup2.id, description: 'Direct thermal adhesive rolls (500 labels/roll)' },
  ];

  const products = [];
  for (const p of productsData) {
    products.push(await prisma.product.create({ data: p }));
  }

  // Stock levels across warehouses (intentionally includes low-stock items for demo)
  const initialStock = [
    { productId: products[0].id, warehouseId: whKl.id, quantity: 24 },
    { productId: products[0].id, warehouseId: whPg.id, quantity: 6 },  // Low stock
    { productId: products[1].id, warehouseId: whKl.id, quantity: 5 },  // Low stock
    { productId: products[1].id, warehouseId: whJb.id, quantity: 14 },
    { productId: products[2].id, warehouseId: whKl.id, quantity: 85 },
    { productId: products[2].id, warehouseId: whPg.id, quantity: 18 }, // Low stock
    { productId: products[3].id, warehouseId: whKl.id, quantity: 42 },
    { productId: products[4].id, warehouseId: whKl.id, quantity: 4 },  // Low stock
    { productId: products[4].id, warehouseId: whJb.id, quantity: 11 },
    { productId: products[5].id, warehouseId: whKl.id, quantity: 60 },
    { productId: products[5].id, warehouseId: whPg.id, quantity: 12 }, // Low stock
  ];

  await prisma.stockLevel.createMany({ data: initialStock });

  await prisma.stockMovement.createMany({
    data: [
      {
        productId: products[0].id,
        warehouseId: whKl.id,
        type: 'IN',
        quantity: 24,
        previousQty: 0,
        newQty: 24,
        reference: 'DO-2026-0101',
        notes: 'Initial opening stock delivery',
        performedBy: '00000000-0000-0000-0000-000000000000',
        performedByEmail: 'admin@secureinv.local',
      },
      {
        productId: products[1].id,
        warehouseId: whKl.id,
        type: 'IN',
        quantity: 5,
        previousQty: 0,
        newQty: 5,
        reference: 'DO-2026-0102',
        notes: 'Initial RFID scanner consignment',
        performedBy: '00000000-0000-0000-0000-000000000000',
        performedByEmail: 'admin@secureinv.local',
      },
    ],
  });

  console.log('[inventory-service] Seeded demo warehouses, suppliers, products, and stock levels.');
}

async function start() {
  await ensureNonNegativeConstraint();
  await seedDemoInventory();
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[inventory-service] Listening on port ${PORT}`);
  });
}

start().catch((err) => {
  console.error('[inventory-service] Fatal startup error:', err.message);
  process.exit(1);
});
