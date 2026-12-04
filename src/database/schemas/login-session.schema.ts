import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/**
 * A GhanaWorks token from email + password sign-in on this app (POST
 * /auth/password-login or /auth/signup). Those tokens are not issued to our
 * OAuth client, so only the ones recorded here are accepted, and they are
 * re-checked with GhanaWorks `/api/v1/auth/me` now and then: GhanaWorks
 * revokes them on logout anywhere but sends this app no back-channel logout
 * for them.
 */
@Schema({
  collection: 'login_sessions',
  timestamps: { createdAt: true, updatedAt: false },
})
export class LoginSession {
  /** The token's `jti` (GhanaWorks' access token id). */
  @Prop({ type: String, required: true, immutable: true })
  tokenId: string;

  /** GhanaWorks user id (`sub`). */
  @Prop({ type: String, required: true, immutable: true })
  externalUserId: string;

  /** The token's `exp`; the record is deleted after it (TTL index). */
  @Prop({ type: Date, required: true, immutable: true })
  expiresAt: Date;

  /** Last time GhanaWorks confirmed the token (or couldn't be asked). */
  @Prop({ type: Date, required: true })
  checkedAt: Date;

  // Maintained by `timestamps`; declared for typing only.
  createdAt: Date;
}

export const LoginSessionSchema = SchemaFactory.createForClass(LoginSession);

LoginSessionSchema.index({ tokenId: 1 }, { unique: true });
// Logout ends all of a user's sessions.
LoginSessionSchema.index({ externalUserId: 1 });
LoginSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
