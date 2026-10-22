import mongoose from 'mongoose';

export const DEVICE_TYPES = ['laptop', 'desktop', 'printer', 'cctv', 'network', 'server', 'other'];

/**
 * A customer's own device — added by them in the app or on the website, or
 * created when a shop order is delivered. Tickets raised for it point back here
 * (Ticket.deviceRef), which is what builds its service history.
 */
const deviceSchema = new mongoose.Schema(
  {
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    type: { type: String, enum: DEVICE_TYPES, default: 'laptop' },
    /** What the customer calls it, e.g. "Reception PC". */
    name: { type: String, trim: true, default: '', maxlength: 80 },
    brand: { type: String, trim: true, default: '', maxlength: 60 },
    model: { type: String, trim: true, default: '', maxlength: 80 },
    serialNumber: { type: String, trim: true, default: '', maxlength: 80 },
    /** Where it sits, e.g. "2nd floor office". */
    location: { type: String, trim: true, default: '', maxlength: 120 },
    purchasedOn: { type: Date },
    source: { type: String, enum: ['customer', 'order'], default: 'customer' },
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order' },
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete ret.__v;
        return ret;
      },
    },
  }
);

// A serial number appears once per customer (devices without one are not limited).
deviceSchema.index(
  { customer: 1, serialNumber: 1 },
  { unique: true, partialFilterExpression: { serialNumber: { $gt: '' } } }
);

export const Device = mongoose.model('Device', deviceSchema);
