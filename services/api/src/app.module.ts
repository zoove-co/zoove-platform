import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';

import { AllExceptionsFilter } from './common/all-exceptions.filter';
import { ConfigModule } from './config/config.module';
import { APP_CONFIG, type Env } from './config/env';
import { AnalyticsModule } from './analytics/analytics.module';
import { AttentionModule } from './attention/attention.module';
import { AddressesModule } from './addresses/addresses.module';
import { BookingsModule } from './bookings/bookings.module';
import { AreasAdminModule } from './areas-admin/areas-admin.module';
import { SubscriptionsAdminModule } from './subscriptions-admin/subscriptions-admin.module';
import { CustomersAdminModule } from './customers-admin/customers-admin.module';
import { CatalogModule } from './catalog/catalog.module';
import { ComplaintsModule } from './complaints/complaints.module';
import { CustomerModule } from './customer/customer.module';
import { DatabaseModule } from './database/database.module';
import { DiscountsModule } from './discounts/discounts.module';
import { EmailModule } from './email/email.module';
import { HealthModule } from './health/health.module';
import { IdentityModule } from './identity/identity.module';
import { MaintenanceModule } from './maintenance/maintenance.module';
import { MonitoringModule } from './monitoring/monitoring.module';
import { NotificationsModule } from './notifications/notifications.module';
import { PackagesModule } from './packages/packages.module';
import { PartyModule } from './party/party.module';
import { ReferralModule } from './referral/referral.module';
import { StorageModule } from './storage/storage.module';
import { TeamModule } from './team/team.module';
import { TrainersModule } from './trainers/trainers.module';

// Modular monolith (decision D4): each module owns its tables and exposes services, never raw SQL on
// another module's tables. A module can be pulled out into its own service later.
@Module({
  imports: [
    ConfigModule,
    MonitoringModule,
    DatabaseModule,
    ThrottlerModule.forRootAsync({
      inject: [APP_CONFIG],
      useFactory: (config: Env) => ({
        throttlers: [{ ttl: 60_000, limit: 120 }],
        // Tests fire many requests from one address; production and development stay limited.
        skipIf: () => config.NODE_ENV === 'test',
      }),
    }),
    HealthModule,
    StorageModule,
    EmailModule,
    IdentityModule,
    CatalogModule,
    AddressesModule,
    DiscountsModule,
    PackagesModule,
    PartyModule,
    ComplaintsModule,
    ReferralModule,
    BookingsModule,
    CustomersAdminModule,
    AreasAdminModule,
    SubscriptionsAdminModule,
    CustomerModule,
    TrainersModule,
    TeamModule,
    NotificationsModule,
    MaintenanceModule,
    AnalyticsModule,
    AttentionModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule {}
