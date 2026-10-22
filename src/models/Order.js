import mongoose from 'mongoose';
import { nextSequence } from './Counter.js';

export const ORDER_STATUSES = ['placed', 'confirmed', 'out_for_delivery', 'delivered', 'cancelled'];

/** Where each status may go next; delivered and cancelled are final. */
export const ORDER_TRANSITIONS = {
  placed: ['confirmed', 'cancelled'],
  confirmed: ['out_for_delivery', 'cancelled'],
  out_for_delivery: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: [],
};

const orderItemSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    name: { type: String, required: true },
    category: { type: String, default: '' },
    brand: { type: String, default: '' },
    /** Price per unit when the order was placed. */
    price: { type: Number, required: true, min: 0 },
    qty: { type: Number, required: true, min: 1 },
    /** Units were taken from a counted stock, so a cancellation puts them back. */
    fromStock: { type: Boolean, default: false },
  },
  { _id: false }
);

const historySchema = new mongoose.Schema(
  {
    status: { type: String, enum: ORDER_STATUSES, required: true },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    note: { type: String, trim: true, default: '' },
    at: { type: Date, default: Date.now },
  },
  { _id: false }
);

/** A shop order: paid on delivery, delivered (and set up if asked) by our team. */
const orderSchema = new mongoose.Schema(
  {
    orderNumber: { type: String, unique: true, index: true },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    items: {
      type: [orderItemSchema],
      validate: [(items) => items.length > 0, 'An order needs at least one item'],
    },
    subtotal: { type: Number, required: true, min: 0 },
    deliveryFee: { type: Number, default: 0, min: 0 },
    total: { type: Number, required: true, min: 0 },
    /** The customer asked our engineer to install and test it on delivery. */
    installation: { type: Boolean, default: false },
    /** An old laptop or desktop to exchange; valued at delivery. */
    exchange: {
      wanted: { type: Boolean, default: false },
      note: { type: String, trim: true, default: '', maxlength: 300 },
    },
    address: {
      line1: { type: String, trim: true, default: '' },
      city: { type: String, trim: true, default: 'Chennai' },
      state: { type: String, trim: true, default: 'Tamil Nadu' },
      pincode: { type: String, trim: true, default: '' },
      landmark: { type: String, trim: true, default: '' },
    },
    phone: { type: String, trim: true, default: '' },
    notes: { type: String, trim: true, default: '', maxlength: 500 },
    paymentMethod: { type: String, enum: ['pay_on_delivery'], default: 'pay_on_delivery' },
    status: { type: String, enum: ORDER_STATUSES, default: 'placed', index: true },
    history: [historySchema],
    deliveredAt: { type: Date },
    cancelledAt: { type: Date },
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

orderSchema.pre('validate', async function assignNumber(next) {
  if (this.isNew && !this.orderNumber) {
    const year = new Date().getFullYear();
    const seq = await nextSequence(`order-${year}`);
    this.orderNumber = `RWO-${year}-${String(seq).padStart(4, '0')}`;
  }
  next();
});

export const Order = mongoose.model('Order', orderSchema);
