import type { LoginSessionEntity } from '@app-types/login-session.types.js';
import { LoginSession } from '@database/schemas/login-session.schema.js';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import {
  BaseCrudRepository,
  toPlainEntity,
  type LeanDocument,
} from './base.repository.js';

@Injectable()
export class LoginSessionRepository extends BaseCrudRepository<
  LoginSession,
  LoginSessionEntity
> {
  constructor(@InjectModel(LoginSession.name) model: Model<LoginSession>) {
    super(model);
  }

  findByTokenId(tokenId: string): Promise<LoginSessionEntity | null> {
    return this.findOne({ tokenId });
  }

  async markChecked(tokenId: string, checkedAt: Date): Promise<void> {
    await this.updateOneWhere({ tokenId }, { $set: { checkedAt } });
  }

  deleteByTokenId(tokenId: string): Promise<boolean> {
    return this.deleteOne({ tokenId });
  }

  async deleteByExternalUserId(externalUserId: string): Promise<void> {
    await this.model.deleteMany({ externalUserId });
  }

  protected toEntity(document: LeanDocument<LoginSession>): LoginSessionEntity {
    return toPlainEntity(document);
  }
}
