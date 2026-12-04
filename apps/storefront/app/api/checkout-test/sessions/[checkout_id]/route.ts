import { checkoutProxy } from '../../../../../lib/checkout-test/proxy.ts';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export async function GET(request: Request, context: { params: Promise<{ checkout_id: string }> }) {
  const { checkout_id } = await context.params;
  return checkoutProxy(request, 'session', checkout_id);
}
