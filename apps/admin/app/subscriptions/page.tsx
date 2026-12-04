'use client';

import { Gate } from '@/components/Gate';
import { Subscriptions } from '@/components/Subscriptions';

export default function Page() {
  return <Gate>{(ctx) => <Subscriptions {...ctx} />}</Gate>;
}
