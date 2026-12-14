import dotenv from 'dotenv';

dotenv.config();

const isProd = process.env.NODE_ENV === 'production';

const required = (key, fallback) => {
  const value = process.env[key] ?? fallback;
  if (value === undefined || value === '') {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
};

/**
 * The JWT secret signs every sign-in token. The development fallback and the
 * .env.example placeholder are public, so production refuses to start with
 * either of them, or with no secret at all.
 */
const DEV_JWT_SECRET = 'renderways_dev_secret';
const PUBLIC_JWT_SECRETS = [DEV_JWT_SECRET, 'change_this_to_a_long_random_string'];

const readJwtSecret = () => {
  const secret = process.env.JWT_SECRET;
  if (isProd && (!secret || PUBLIC_JWT_SECRETS.includes(secret))) {
    throw new Error(
      'JWT_SECRET is missing or is a public example value. Set it to a long random string.'
    );
  }
  if (secret === undefined) {
    console.warn('⚠️   JWT_SECRET is not set — using a development-only secret.');
  }
  return required('JWT_SECRET', DEV_JWT_SECRET);
};

export const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  isProd,
  port: Number(process.env.PORT || 5000),
  clientUrl: process.env.CLIENT_URL || 'http://localhost:3000',

  mongoUri: required('MONGO_URI', 'mongodb://127.0.0.1:27017/renderways'),

  jwtSecret: readJwtSecret(),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',

  smtp: {
    host: process.env.SMTP_HOST || '',
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.MAIL_FROM || 'Renderways Technology <support@renderways.in>',
  },

  whatsapp: {
    token: process.env.WHATSAPP_TOKEN || '',
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
    apiVersion: process.env.WHATSAPP_API_VERSION || 'v21.0',
  },

  // Opencall (RTPL's internal system) reads customers and tickets with this
  // key instead of a user account — see middleware/service-key.js.
  serviceApiKey: process.env.SERVICE_API_KEY || '',

  company: {
    name: process.env.COMPANY_NAME || 'Renderways Technology',
    email: process.env.COMPANY_EMAIL || 'support@renderways.in',
    phone: process.env.COMPANY_PHONE || '+917358189215',
  },
};
