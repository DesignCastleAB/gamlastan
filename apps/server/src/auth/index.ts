export { createAuth, type Auth, type AuthOptions } from "./routes.js";
export { AuthStore, MAGIC_TTL_MS, SESSION_TTL_MS, type User } from "./store.js";
export { logTransport, resendTransport, mailFromEnv, maskEmail, type Mail, type MailTransport } from "./mail.js";
export { RateLimit } from "./ratelimit.js";
