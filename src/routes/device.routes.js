import { Router } from 'express';
import { protect } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  listDevices,
  getDevice,
  createDevice,
  updateDevice,
  deleteDevice,
  deviceSchema,
  updateDeviceSchema,
} from '../controllers/device.controller.js';

const router = Router();

router.use(protect);

router.route('/').get(listDevices).post(validate(deviceSchema), createDevice);
router
  .route('/:id')
  .get(getDevice)
  .patch(validate(updateDeviceSchema), updateDevice)
  .delete(deleteDevice);

export default router;
