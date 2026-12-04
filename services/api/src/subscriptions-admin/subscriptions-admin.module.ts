import { Module } from '@nestjs/common';

import { IdentityModule } from '../identity/identity.module';
import { SubscriptionsAdminController } from './subscriptions-admin.controller';
import { SubscriptionsAdminService } from './subscriptions-admin.service';

@Module({ imports: [IdentityModule], controllers: [SubscriptionsAdminController], providers: [SubscriptionsAdminService] })
export class SubscriptionsAdminModule {}
