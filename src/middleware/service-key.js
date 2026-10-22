import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';

/** Shorter keys are refused, so a placeholder can never open the door. */
const MIN_KEY_LENGTH = 32;

/**
 * Who a request is when it signs in with the service key: Opencall, reading
 * as an admin — but only on the read-only routes this middleware guards
 * (routes/integration.routes.js), never through `protect`.
 */
const SERVICE_PRINCIPAL = Object.freeze({ role: 'admin', name: 'Opencall (service key)', isService: true });

// Hashing first gives timingSafeEqual two buffers of the same length.
const digest = (value) => crypto.createHash('sha256').update(value).digest();

/** Lets a request through only with the right `X-Service-Key` header (SERVICE_API_KEY). */
export function requireServiceKey(req, _res, next) {
  if (env.serviceApiKey.length < MIN_KEY_LENGTH) {
    return next(
      new ApiError(503, `Service access is off: set SERVICE_API_KEY (at least ${MIN_KEY_LENGTH} characters)`)
    );
  }

  const key = req.get('x-service-key') || '';
  if (!key || !crypto.timingSafeEqual(digest(key), digest(env.serviceApiKey))) {
    return next(ApiError.unauthorized('Invalid service key'));
  }

  req.user = SERVICE_PRINCIPAL;
  next();
}
