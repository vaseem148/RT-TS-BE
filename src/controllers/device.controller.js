import mongoose from 'mongoose';
import { z } from 'zod';
import { Device, DEVICE_TYPES } from '../models/Device.js';
import { Ticket } from '../models/Ticket.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';

const OPEN = ['open', 'assigned', 'in_progress', 'awaiting_customer'];

export const deviceSchema = z.object({
  type: z.enum(DEVICE_TYPES).default('laptop'),
  name: z.string().trim().max(80).optional().default(''),
  brand: z.string().trim().max(60).optional().default(''),
  model: z.string().trim().max(80).optional().default(''),
  serialNumber: z.string().trim().max(80).optional().default(''),
  location: z.string().trim().max(120).optional().default(''),
  purchasedOn: z.coerce.date().optional(),
});

export const updateDeviceSchema = deviceSchema.partial();

const escape = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The device, if the signed-in user may see it (its customer, or an admin). */
async function findVisible(id, user) {
  if (!mongoose.isValidObjectId(id)) throw ApiError.notFound('Device not found');
  const device = await Device.findById(id);
  if (!device) throw ApiError.notFound('Device not found');
  if (user.role !== 'admin' && !device.customer.equals(user._id)) {
    throw ApiError.notFound('Device not found');
  }
  return device;
}

/** Tickets raised for this device — linked to it, or (older ones) by its serial number. */
function historyFilter(device) {
  const or = [{ deviceRef: device._id }];
  if (device.serialNumber) {
    or.push({
      customer: device.customer,
      'device.serialNumber': new RegExp(`^${escape(device.serialNumber)}$`, 'i'),
    });
  }
  return { $or: or };
}

// GET /api/devices   (customer: their own · admin: all, or ?customer=)
export const listDevices = asyncHandler(async (req, res) => {
  const filter = {};
  if (req.user.role === 'admin') {
    if (req.query.customer && mongoose.isValidObjectId(req.query.customer)) {
      filter.customer = req.query.customer;
    }
  } else {
    filter.customer = req.user._id;
  }
  if (req.query.search) {
    const rx = new RegExp(escape(String(req.query.search).trim()), 'i');
    filter.$or = [{ name: rx }, { brand: rx }, { model: rx }, { serialNumber: rx }, { location: rx }];
  }

  const devices = await Device.find(filter).sort('-createdAt').limit(200).lean();

  // How many tickets each has had, and how many are still open.
  const counts = await Ticket.aggregate([
    { $match: { deviceRef: { $in: devices.map((d) => d._id) } } },
    {
      $group: {
        _id: '$deviceRef',
        total: { $sum: 1 },
        open: { $sum: { $cond: [{ $in: ['$status', OPEN] }, 1, 0] } },
      },
    },
  ]);
  const byDevice = new Map(counts.map((c) => [String(c._id), c]));

  res.json({
    success: true,
    devices: devices.map((device) => ({
      ...device,
      ticketCount: byDevice.get(String(device._id))?.total ?? 0,
      openTickets: byDevice.get(String(device._id))?.open ?? 0,
    })),
  });
});

// GET /api/devices/:id — the device and its service history
export const getDevice = asyncHandler(async (req, res) => {
  const device = await findVisible(req.params.id, req.user);

  const tickets = await Ticket.find(historyFilter(device))
    .select('ticketNumber subject category priority status createdAt resolvedAt closedAt assignedTo')
    .populate('assignedTo', 'name')
    .sort('-createdAt')
    .limit(100)
    .lean();

  const now = Date.now();
  const days = (n) => now - n * 24 * 60 * 60 * 1000;
  const thisMonth = tickets.filter((t) => new Date(t.createdAt).getTime() >= days(30)).length;

  res.json({
    success: true,
    device,
    stats: {
      totalVisits: tickets.length,
      open: tickets.filter((t) => OPEN.includes(t.status)).length,
      thisWeek: tickets.filter((t) => new Date(t.createdAt).getTime() >= days(7)).length,
      thisMonth,
      /** Two or more tickets within 30 days. */
      repeatIssue: thisMonth >= 2,
    },
    tickets,
  });
});

// POST /api/devices   (customer adds one of their own)
export const createDevice = asyncHandler(async (req, res) => {
  if (req.user.role !== 'customer') {
    throw ApiError.forbidden('Only customers add devices');
  }
  const { serialNumber } = req.body;
  if (serialNumber && (await Device.exists({ customer: req.user._id, serialNumber }))) {
    throw ApiError.conflict('You have already added a device with this serial number');
  }
  const device = await Device.create({ ...req.body, customer: req.user._id, source: 'customer' });
  res.status(201).json({ success: true, device });
});

// PATCH /api/devices/:id
export const updateDevice = asyncHandler(async (req, res) => {
  const device = await findVisible(req.params.id, req.user);
  const { serialNumber } = req.body;
  if (
    serialNumber &&
    serialNumber !== device.serialNumber &&
    (await Device.exists({ customer: device.customer, serialNumber }))
  ) {
    throw ApiError.conflict('You have already added a device with this serial number');
  }
  Object.assign(device, req.body);
  await device.save();
  res.json({ success: true, device });
});

// DELETE /api/devices/:id — its tickets keep their own copy of the device details
export const deleteDevice = asyncHandler(async (req, res) => {
  const device = await findVisible(req.params.id, req.user);
  await device.deleteOne();
  res.json({ success: true, message: 'Device removed' });
});
