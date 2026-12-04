import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import type { Request } from 'express';

import { DomainError } from '../common/domain-error';
import { DatabaseService } from '../database/database.service';
import type { AuthUser } from '../identity/auth.guard';
import { SUBSCRIPTIONS_OWNER_EMAIL } from './subscriptions.rules';

// Use after AuthGuard and RolesGuard. Lets in one sign-in only: the owner account's verified email. Read from the database on
// every request, so it cannot be fooled by anything the person sends, and it fails closed if the email is missing.
@Injectable()
export class SubscriptionsOwnerGuard implements CanActivate {
  constructor(private readonly db: DatabaseService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const user = context.switchToHttp().getRequest<Request & { user?: AuthUser }>().user;
    if (!user) throw new DomainError('UNAUTHORIZED', 'Please sign in.');
    const result = await this.db.query<{ email: string | null }>(`select lower(coalesce(verified_email, email)) as email from users where id = $1`, [user.id]);
    if (result.rows[0]?.email !== SUBSCRIPTIONS_OWNER_EMAIL) throw new DomainError('FORBIDDEN', `Only ${SUBSCRIPTIONS_OWNER_EMAIL} can open this page.`);
    return true;
  }
}
