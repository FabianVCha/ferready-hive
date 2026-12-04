import { notFound } from 'next/navigation';
import { CheckoutTestView } from '../../components/checkout-test/view';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Checkout de prueba', robots: { index: false, follow: false }, referrer: 'no-referrer' as const };

export default function CheckoutTestPage() {
  if (process.env.CHECKOUT_TEST_ENABLED !== '1') notFound();
  return <CheckoutTestView />;
}
