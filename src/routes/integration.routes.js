import { Router } from 'express';
import mongoose from 'mongoose';
import { requireServiceKey } from '../middleware/service-key.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ApiError } from '../utils/ApiError.js';
import { User } from '../models/User.js';
import { listUsers, getUser } from '../controllers/user.controller.js';
import { listTickets, getTicket } from '../controllers/ticket.controller.js';

/**
 * Read-only access for Opencall, RTPL's internal system, with the service key
 * (X-Service-Key) instead of a user account: customers and the tickets they
 * raise — nothing else, and nothing that writes.
 */
const router = Router();

router.use(requireServiceKey);

// Staff accounts stay out of reach: the list is always customers...
const customersOnly = (req, _res, next) => {
  req.query.role = 'customer';
  next();
};

// ...and so is a single account.
const customerOnly = asyncHandler(async (req, _res, next) => {
  const { id } = req.params;
  const isCustomer = mongoose.isValidObjectId(id) && (await User.exists({ _id: id, role: 'customer' }));
  if (!isCustomer) throw ApiError.notFound('Customer not found');
  next();
});

router.get('/customers', customersOnly, listUsers);
router.get('/customers/:id', customerOnly, getUser);
router.get('/tickets', listTickets);
router.get('/tickets/:id', getTicket);

export default router;
