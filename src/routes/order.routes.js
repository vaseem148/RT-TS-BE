import { Router } from 'express';
import { protect, isAdmin } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  createOrder,
  listOrders,
  getOrder,
  updateOrderStatus,
  cancelOrder,
  createOrderSchema,
  orderStatusSchema,
} from '../controllers/order.controller.js';

const router = Router();

router.use(protect);

router.route('/').get(listOrders).post(validate(createOrderSchema), createOrder);
router.get('/:id', getOrder);
router.patch('/:id/status', isAdmin, validate(orderStatusSchema), updateOrderStatus);
router.post('/:id/cancel', cancelOrder);

export default router;
