import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';

import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { AuthGuard, CurrentUser, type AuthUser } from '../identity/auth.guard';
import { Roles, RolesGuard } from '../identity/roles.guard';
import { SubscriptionsAdminService } from './subscriptions-admin.service';
import { SubscriptionsOwnerGuard } from './subscriptions-owner.guard';
import { CATEGORIES, CURRENCIES, CYCLES, STATUSES } from './subscriptions.rules';

const idSchema = z.uuid();
// A blank box means "nothing written", stored as empty.
const optional = (max: number) => z.string().trim().max(max).nullish().transform((v) => (v ? v : null));
const toolSchema = z.object({
  name: z.string().trim().min(2, 'Enter the name of the tool.').max(60),
  category: z.enum(CATEGORIES),
  purpose: optional(200),
  plan: optional(80),
  status: z.enum(STATUSES),
  billingCycle: z.enum(CYCLES),
  amountMinor: z.number().int().min(0).max(1_000_000_000).nullish().transform((v) => v ?? null),
  currency: z.enum(CURRENCIES),
  includesGst: z.boolean().default(false),
  nextDueOn: z.iso.date().nullish().transform((v) => v ?? null),
  accountEmail: optional(120),
  dashboardUrl: optional(300).refine((v) => v === null || v.startsWith('https://'), 'A link must start with https://'),
  notes: optional(600),
});

// The company's tools and what they cost. Only the owner sign-in (admin@zoove.co) may open any of it, see SubscriptionsOwnerGuard.
@ApiTags('admin-subscriptions')
@ApiBearerAuth()
@UseGuards(AuthGuard, RolesGuard, SubscriptionsOwnerGuard)
@Roles('admin')
@Controller('admin/subscriptions')
export class SubscriptionsAdminController {
  constructor(private readonly tools: SubscriptionsAdminService) {}

  @Get()
  list() { return this.tools.list(); }

  @Post()
  @HttpCode(201)
  async create(@CurrentUser() user: AuthUser, @Body(new ZodValidationPipe(toolSchema)) body: z.infer<typeof toolSchema>) {
    await this.tools.create(user.id, body);
    return this.tools.list();
  }

  @Put(':id')
  @HttpCode(200)
  async update(@CurrentUser() user: AuthUser, @Param('id', new ZodValidationPipe(idSchema)) id: string, @Body(new ZodValidationPipe(toolSchema)) body: z.infer<typeof toolSchema>) {
    await this.tools.update(user.id, id, body);
    return this.tools.list();
  }

  @Delete(':id')
  @HttpCode(200)
  async remove(@CurrentUser() user: AuthUser, @Param('id', new ZodValidationPipe(idSchema)) id: string) {
    await this.tools.remove(user.id, id);
    return this.tools.list();
  }
}
