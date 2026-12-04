import { checkoutProxy } from '../../../lib/checkout-test/proxy.ts';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export function GET(request: Request) { return checkoutProxy(request, 'catalog'); }
export function POST(request: Request) { return checkoutProxy(request, 'start'); }
