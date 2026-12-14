import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';

export const ROLES = ['customer', 'technician', 'admin'];

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: [true, 'Name is required'], trim: true, maxlength: 80 },
    // Optional: customers can sign up with just a mobile number.
    email: {
      type: String,
      lowercase: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, 'Please provide a valid email address'],
    },
    phone: {
      type: String,
      required: [true, 'Phone number is required'],
      trim: true,
      match: [/^[0-9+\-\s()]{8,18}$/, 'Please provide a valid phone number'],
    },
    password: { type: String, required: true, minlength: 6, select: false },
    role: { type: String, enum: ROLES, default: 'customer', index: true },

    avatar: { type: String, default: '' },
    company: { type: String, trim: true, default: '' },
    address: {
      line1: { type: String, trim: true, default: '' },
      city: { type: String, trim: true, default: 'Chennai' },
      state: { type: String, trim: true, default: 'Tamil Nadu' },
      pincode: { type: String, trim: true, default: '' },
    },

    // Technician-only fields
    skills: [{ type: String, trim: true }],
    isAvailable: { type: Boolean, default: true },
    activeTicketCount: { type: Number, default: 0, min: 0 },

    isActive: { type: Boolean, default: true },
    lastLoginAt: { type: Date },
    /**
     * Set when erasing the account starts. With no deletedAt yet, the erase
     * stopped part-way and is finished automatically (see account-erase.js).
     */
    erasureRequestedAt: { type: Date },
    /** Set when the account is erased: its personal details are gone and it can never sign in again. */
    deletedAt: { type: Date },

    notificationPrefs: {
      email: { type: Boolean, default: true },
      whatsapp: { type: Boolean, default: true },
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete ret.password;
        delete ret.__v;
        return ret;
      },
    },
  }
);

userSchema.index({ name: 'text', email: 'text', phone: 'text' });

// Unique only among accounts that have an email. (A plain unique index counts a
// missing email as a value, so it would allow just one phone-only account; the
// old `email_1` index is dropped on start — see migrateUserIndexes in server.js.)
userSchema.index(
  { email: 1 },
  { unique: true, partialFilterExpression: { email: { $type: 'string' } }, name: 'email_unique_if_set' }
);

/**
 * A pattern for phone numbers that end in the same 10 digits, however they
 * were typed (+91 98765 43210, 098765-43210, 9876543210 …); null when the
 * number has fewer digits.
 */
export function samePhonePattern(phone) {
  const digits = String(phone).replace(/\D/g, '').slice(-10);
  if (digits.length < 10) return null;
  return `${digits.split('').join('\\D*')}\\D*$`;
}

/** Accounts whose phone number ends in the same 10 digits. Erased accounts never match. */
userSchema.statics.findByPhone = function findByPhone(phone) {
  const pattern = samePhonePattern(phone);
  if (!pattern) return this.find({ _id: { $in: [] } });
  return this.find({ phone: { $regex: pattern }, deletedAt: null });
};

userSchema.pre('save', async function hashPassword(next) {
  if (!this.isModified('password')) return next();
  this.password = await bcrypt.hash(this.password, 12);
  next();
});

userSchema.methods.comparePassword = function comparePassword(candidate) {
  return bcrypt.compare(candidate, this.password);
};

export const User = mongoose.model('User', userSchema);
