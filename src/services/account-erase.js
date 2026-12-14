import path from 'node:path';
import crypto from 'node:crypto';
import { unlink } from 'node:fs/promises';
import bcrypt from 'bcryptjs';
import { User, samePhonePattern } from '../models/User.js';
import { Ticket } from '../models/Ticket.js';
import { Order } from '../models/Order.js';
import { Device } from '../models/Device.js';
import { Contact } from '../models/Contact.js';
import { restock } from '../controllers/order.controller.js';
import { UPLOAD_DIR } from '../middleware/upload.js';
import { ApiError } from '../utils/ApiError.js';

/** Work that has to be finished (or closed by staff) before an account can be erased. */
const TICKETS_IN_PROGRESS = ['assigned', 'in_progress', 'awaiting_customer'];
const ORDERS_IN_PROGRESS = ['confirmed', 'out_for_delivery'];

/** Stands in for text a field cannot be without. */
const DELETED = '[deleted]';
const NO_ADDRESS = { line1: '', city: '', state: '', pincode: '', landmark: '' };

/**
 * Deletes a file saved by the upload middleware, given its `/uploads/...` URL.
 * Anything that would resolve outside the uploads folder is left alone, and a
 * file that is already gone is fine.
 */
async function removeUpload(url) {
  if (typeof url !== 'string' || !url.startsWith('/uploads/')) return;
  const file = path.resolve(UPLOAD_DIR, url.slice('/uploads/'.length));
  if (path.dirname(file) !== UPLOAD_DIR) return;
  try {
    await unlink(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

/** Throws the 409 when a repair or order is still in progress. */
async function assertNothingInProgress(customer, message) {
  const [ticketInProgress, orderInProgress] = await Promise.all([
    Ticket.exists({ customer, status: { $in: TICKETS_IN_PROGRESS } }),
    Order.exists({ customer, status: { $in: ORDERS_IN_PROGRESS } }),
  ]);
  if (ticketInProgress || orderInProgress) throw ApiError.conflict(message);
}

/** Cancels tickets still waiting for a technician and orders not yet confirmed. */
async function cancelOpenWork(customer, by) {
  const at = new Date();

  const technicians = await Ticket.distinct('assignedTo', { customer, status: 'open', assignedTo: { $ne: null } });
  await Ticket.updateMany(
    { customer, status: 'open' },
    {
      $set: { status: 'cancelled' },
      $push: { activity: { action: 'status_changed', by, from: 'open', to: 'cancelled', at } },
    }
  );
  // Keep the assignment picker's workload counts right.
  for (const technician of technicians) {
    const count = await Ticket.countDocuments({
      assignedTo: technician,
      status: { $in: ['open', ...TICKETS_IN_PROGRESS] },
    });
    await User.updateOne({ _id: technician }, { $set: { activeTicketCount: count } });
  }

  const orders = await Order.find({ customer, status: 'placed' });
  for (const order of orders) {
    // Only an order that is still placed changes, so its units go back to stock once.
    const { modifiedCount } = await Order.updateOne(
      { _id: order._id, status: 'placed' },
      {
        $set: { status: 'cancelled', cancelledAt: at },
        $push: { history: { status: 'cancelled', by, at } },
      }
    );
    if (modifiedCount) await restock(order);
  }
}

/** Everything after sign-in has stopped. Every step can safely run again. */
async function finishErase(user, by, inProgressMessage) {
  const customer = user._id;

  await cancelOpenWork(customer, by);
  // Staff may have picked up a ticket or order since the first check: erase
  // nothing until it is finished.
  await assertNothingInProgress(customer, inProgressMessage);
  await Device.deleteMany({ customer });

  // Tickets keep their number, category, priority, status, dates, costs and
  // stars. Every file on them goes, and so does the personal text.
  const tickets = await Ticket.find({ customer }).select('attachments comments.attachments').lean();
  const files = tickets.flatMap((ticket) => [
    ...(ticket.attachments ?? []),
    ...(ticket.comments ?? []).flatMap((comment) => comment.attachments ?? []),
  ]);
  await Promise.all(files.map((file) => removeUpload(file?.url)));
  await Ticket.updateMany(
    { customer },
    {
      $set: {
        subject: DELETED,
        description: DELETED,
        'device.serialNumber': '',
        location: NO_ADDRESS,
        attachments: [],
        resolutionSummary: '',
        'rating.feedback': '',
      },
      $unset: { preferredSlot: 1 },
    }
  );
  // An every-item update fails on a document without that list, so each one
  // only touches tickets that have it (the app always creates the lists, but a
  // ticket added another way may not have them).
  await Ticket.updateMany(
    { customer, comments: { $type: 'array' } },
    { $set: { 'comments.$[].message': DELETED, 'comments.$[].attachments': [] } }
  );
  await Ticket.updateMany({ customer, activity: { $type: 'array' } }, { $set: { 'activity.$[].note': '' } });
  // Ratings keep their stars but never show on the website again.
  await Ticket.updateMany(
    { customer, 'rating.stars': { $gte: 1 } },
    { $set: { 'rating.showOnWebsite': false } }
  );

  // Orders keep their number, items, amounts and status.
  await Order.updateMany({ customer }, { $set: { address: NO_ADDRESS, phone: '', notes: '', 'exchange.note': '' } });
  await Order.updateMany({ customer, history: { $type: 'array' } }, { $set: { 'history.$[].note': '' } });

  // Enquiries are not linked to accounts, and neither the email address nor
  // the mobile number is verified, so only enquiries sent with both of this
  // account's details go (matched before the account loses them). Staff can
  // delete any other enquiry by hand.
  if (user.email && user.phone) {
    const phonePattern = samePhonePattern(user.phone);
    await Contact.deleteMany({ email: user.email, phone: phonePattern ? { $regex: phonePattern } : user.phone });
  }

  await removeUpload(user.avatar);
  await User.updateOne(
    { _id: customer },
    {
      $set: {
        name: 'Deleted customer',
        // Phone is required: a unique placeholder that is never a real number.
        phone: `deleted-${customer}`,
        password: await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 12),
        isActive: false,
        deletedAt: new Date(),
      },
      $unset: { email: 1, company: 1, address: 1, avatar: 1 },
    }
  );

  console.log(`🗑️  Account erased: ${customer}`);
}

/** Why an erase stopped, for the log. Never the error text, which can quote personal details. */
function stopReason(error) {
  if (error?.statusCode === 409) return 'a repair or order is in progress';
  return [error?.name, error?.code].filter(Boolean).join(' ') || 'unknown error';
}

/**
 * Erases a customer's account for good: when customers delete their own
 * account (DELETE /api/auth/me), and when an admin carries out a request that
 * came by email or phone (DELETE /api/users/:id/erase).
 *
 * Tickets and orders stay for the business records (numbers, dates, amounts,
 * star ratings) with everything personal blanked; saved devices, uploaded
 * files and enquiries sent with the account's email and mobile are deleted.
 *
 * There is no transaction, so the steps are ordered to fail safe: nothing
 * starts while a repair or order is in progress, then sign-in stops and the
 * account is marked as waiting to be erased, and it is marked erased only at
 * the end. If a step in between fails, the account stays closed and
 * finishPendingErasures() completes the job later.
 *
 * `by` is who asked (recorded on what gets cancelled); `inProgressMessage` is
 * the 409 shown when a repair or order is still in progress. Resolves to
 * `{ pending: true }` when the account is closed but not yet fully erased.
 */
export async function eraseAccount(user, { by, inProgressMessage }) {
  await assertNothingInProgress(user._id, inProgressMessage);

  await User.updateOne({ _id: user._id }, { $set: { isActive: false, erasureRequestedAt: new Date() } });

  try {
    await finishErase(user, by, inProgressMessage);
    return { pending: false };
  } catch (error) {
    console.error(`🗑️  Account erase not finished: ${user._id} (${stopReason(error)}). It is retried automatically.`);
    return { pending: true };
  }
}

/**
 * Finishes erases that stopped part-way: a database error, a restart during a
 * deploy, or a repair staff picked up at that moment. The API runs this when
 * it starts and every hour after.
 */
export async function finishPendingErasures() {
  const pending = await User.find({ erasureRequestedAt: { $ne: null }, deletedAt: null, isActive: false });
  for (const user of pending) {
    try {
      await finishErase(user, user._id, 'A repair or order is in progress');
    } catch (error) {
      console.error(`🗑️  Account erase still waiting: ${user._id} (${stopReason(error)})`);
    }
  }
}
