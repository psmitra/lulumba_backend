import type { Entity } from '@database/repositories/base.repository.js';
import type { LoginSession } from '@database/schemas/login-session.schema.js';

/** What LoginSessionRepository returns: plain object, `id` as a string. */
export type LoginSessionEntity = Entity<LoginSession>;
