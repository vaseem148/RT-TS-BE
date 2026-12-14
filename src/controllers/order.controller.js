import mongoose from 'mongoose';
import { z } from 'zod';
import { Order, ORDER_STATUSES, ORDER_TRANSITIONS } from '../models/Order.js';
import { Product } from '../models/Product.js';
import { Device } from '../models/Device.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { notify } from '../utils/notify.js';

const addressSchema = z.object({
  line1: z.string().trim().max(200).optional().default(''),
  city: z.string().trim().max(80).optional().default('Chennai'),
  state: z.string().trim().max(80).optional().default('Tamil Nadu'),
  pincode: z.string().trim().max(10).optional().default(''),
  landmark: z.string().trim().max(120).optional().default(''),
});

export const createOrderSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.string().trim().min(1),
        qty: z.coerce.number().int().min(1).max(10),
      })
    )
    .min(1, 'Your cart is empty')
    .max(20),
  address: addressSchema.optional().default({}),
  phone: z.string().trim().max(18).optional().default(''),
  installation: z.coerce.boolean().optional().default(false),
  exchange: z
    .object({
      wanted: z.coerce.boolean().optional().default(false),
      note: z.string().trim().max(300).optional().default(''),
    })
    .optional()
    .default({}),
  notes: z.string().trim().max(500).optional().default(''),
});

export const orderStatusSchema = z.object({
  status: z.enum(ORDER_STATUSES),
  note: z.string().trim().max(300).optional().default(''),
});

// Product categories that are devices a customer can later raise tickets for.
const DEVICE_TYPE_FOR = {
  laptop: 'laptop',
  desktop: 'desktop',
  cctv: 'cctv',
  networking: 'network',
};

async function findVisible(id, user) {
  if (!mongoose.isValidObjectId(id)) throw ApiError.notFound('Order not found');
  const order = await Order.findById(id).populate('customer', 'name email phone');
  if (!order) throw ApiError.notFound('Order not found');
  if (user.role !== 'admin' && !order.customer._id.equals(user._id)) {
    throw ApiError.notFound('Order not found');
  }
  return order;
}

/** Give the units back to stock when an order is cancelled. */
export async function restock(order) {
  await Promise.all(
    order.items
      .filter((item) => item.fromStock)
      .map((item) =>
        Product.updateOne({ _id: item.product }, { $inc: { stockCount: item.qty }, $set: { inStock: true } })
      )
  );
}

// POST /api/orders   (customer)
export const createOrder = asyncHandler(async (req, res) => {
  if (req.user.role !== 'customer') {
    throw ApiError.forbidden('Only customers place shop orders');
  }
  const { items, address, phone, installation, exchange, notes } = req.body;

  // Merge repeated lines and load the products — prices always come from the catalogue.
  const qtyById = new Map();
  for (const item of items) {
    if (!mongoose.isValidObjectId(item.productId)) throw ApiError.badRequest('Unknown product in your cart');
    qtyById.set(item.productId, Math.min(10, (qtyById.get(item.productId) ?? 0) + item.qty));
  }
  const products = await Product.find({ _id: { $in: [...qtyById.keys()] }, isActive: true });
  if (products.length !== qtyById.size) {
    throw ApiError.badRequest('Some items in your cart are no longer sold. Please review your cart.');
  }

  const lines = [];
  for (const product of products) {
    const qty = qtyById.get(String(product._id));
    if (product.category === 'rental' || product.price <= 0) {
      throw ApiError.badRequest(`${product.name} is for rent — call us to book it`);
    }
    // Same rule as the shop shows: no counted units means out of stock.
    if (!product.inStock || product.stockCount < 1) {
      throw ApiError.badRequest(`${product.name} is out of stock`);
    }
    if (product.stockCount < qty) {
      throw ApiError.badRequest(`Only ${product.stockCount} of ${product.name} left`);
    }
    lines.push({ product, qty });
  }

  // Take the units out of stock.
  for (const { product, qty } of lines) {
    const left = product.stockCount - qty;
    await Product.updateOne({ _id: product._id }, { $set: { stockCount: Math.max(0, left), inStock: left > 0 } });
  }

  const orderItems = lines.map(({ product, qty }) => ({
    product: product._id,
    name: product.name,
    category: product.category,
    brand: product.brand,
    price: product.price,
    qty,
    fromStock: true,
  }));
  const subtotal = orderItems.reduce((sum, item) => sum + item.price * item.qty, 0);

  // Fall back to the saved profile address.
  const deliverTo = { ...address };
  if (!deliverTo.line1 && req.user.address?.line1) {
    Object.assign(deliverTo, {
      line1: req.user.address.line1,
      city: req.user.address.city || deliverTo.city,
      state: req.user.address.state || deliverTo.state,
      pincode: req.user.address.pincode || deliverTo.pincode,
    });
  }
  if (!deliverTo.line1) throw ApiError.badRequest('Add a delivery address', { 'address.line1': 'Required' });

  const order = await Order.create({
    customer: req.user._id,
    items: orderItems,
    subtotal,
    deliveryFee: 0,
    total: subtotal,
    installation,
    exchange,
    address: deliverTo,
    phone: phone || req.user.phone,
    notes,
    history: [{ status: 'placed', by: req.user._id, at: new Date() }],
  });

  notify.orderPlaced(order, req.user);
  res.status(201).json({ success: true, order });
});

// GET /api/orders   (customer: their own · admin: all)
export const listOrders = asyncHandler(async (req, res) => {
  const { status, search, page = 1, limit = 20 } = req.query;
  const filter = req.user.role === 'admin' ? {} : { customer: req.user._id };
  if (status && ORDER_STATUSES.includes(String(status))) filter.status = String(status);
  if (status === 'active') filter.status = { $in: ['placed', 'confirmed', 'out_for_delivery'] };
  if (search) {
    const rx = new RegExp(String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ orderNumber: rx }, { 'items.name': rx }];
  }

  const pageNum = Math.max(1, Number(page) || 1);
  const perPage = Math.min(50, Math.max(1, Number(limit) || 20));
  const [orders, total] = await Promise.all([
    Order.find(filter)
      .populate('customer', 'name email phone')
      .sort('-createdAt')
      .skip((pageNum - 1) * perPage)
      .limit(perPage)
      .lean(),
    Order.countDocuments(filter),
  ]);

  res.json({
    success: true,
    orders,
    pagination: { page: pageNum, limit: perPage, total, pages: Math.ceil(total / perPage) || 1 },
  });
});

// GET /api/orders/:id
export const getOrder = asyncHandler(async (req, res) => {
  const order = await findVisible(req.params.id, req.user);
  res.json({ success: true, order });
});

// PATCH /api/orders/:id/status   (admin)
export const updateOrderStatus = asyncHandler(async (req, res) => {
  const order = await findVisible(req.params.id, req.user);
  const { status, note } = req.body;
  if (!ORDER_TRANSITIONS[order.status].includes(status)) {
    throw ApiError.badRequest(`An order that is ${order.status.replace(/_/g, ' ')} cannot become ${status.replace(/_/g, ' ')}`);
  }

  order.status = status;
  order.history.push({ status, by: req.user._id, note, at: new Date() });
  if (status === 'cancelled') {
    order.cancelledAt = new Date();
    await restock(order);
  }
  if (status === 'delivered') {
    order.deliveredAt = new Date();
    // Delivered machines join the customer's devices, ready for service tickets.
    const devices = order.items.flatMap((item) =>
      DEVICE_TYPE_FOR[item.category]
        ? Array.from({ length: item.qty }, () => ({
            customer: order.customer._id,
            type: DEVICE_TYPE_FOR[item.category],
            name: item.name,
            brand: item.brand,
            model: item.name,
            purchasedOn: order.deliveredAt,
            source: 'order',
            order: order._id,
            product: item.product,
          }))
        : []
    );
    if (devices.length) await Device.insertMany(devices);
  }
  await order.save();

  notify.orderStatus(order, order.customer);
  res.json({ success: true, order });
});

// POST /api/orders/:id/cancel   (customer, before it is confirmed)
export const cancelOrder = asyncHandler(async (req, res) => {
  const order = await findVisible(req.params.id, req.user);
  if (order.status === 'cancelled') throw ApiError.badRequest('This order is already cancelled');
  if (order.status !== 'placed') {
    throw ApiError.badRequest('This order is already being prepared — call us to cancel it');
  }
  order.status = 'cancelled';
  order.cancelledAt = new Date();
  order.history.push({ status: 'cancelled', by: req.user._id, note: 'Cancelled by customer', at: new Date() });
  await restock(order);
  await order.save();
  res.json({ success: true, order });
});
