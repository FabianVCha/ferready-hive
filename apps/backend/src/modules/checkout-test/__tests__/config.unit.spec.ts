import { assertSandboxDatabase, sandboxConfig } from '../config';

describe('explicit test VPS configuration', () => {
  let previous: NodeJS.ProcessEnv;
  beforeEach(() => {
    previous = { ...process.env };
    Object.assign(process.env, { CHECKOUT_TEST_ENABLED: '1', CHECKOUT_TEST_RUNTIME: 'vps-test',
      DATABASE_URL: 'postgres://test:test@db:5432/ferready', MERCADOPAGO_ACCESS_TOKEN: 'opaque',
      MERCADOPAGO_WEBHOOK_SECRET: 'secret', MERCADOPAGO_TEST_SELLER_ID: '123',
      CHECKOUT_TEST_BACKEND_PUBLIC_URL: 'https://ferready.odelza.com',
      CHECKOUT_TEST_STOREFRONT_URL: 'https://ferready.odelza.com' });
  });
  afterEach(() => { process.env = previous; });
  it('permits only the explicitly acknowledged existing test database', () => {
    expect(() => assertSandboxDatabase()).not.toThrow();
    expect(sandboxConfig().notificationURL).toBe('https://ferready.odelza.com/api/checkout-test/notifications');
    delete process.env.CHECKOUT_TEST_RUNTIME;
    expect(() => assertSandboxDatabase()).toThrow();
  });
  it.each(['postgres://test:test@remote/ferready', 'postgres://test:test@db/customer',
    'postgres://test:test@db/ferready?host=remote'])('rejects unapproved databases %s', url => {
    process.env.DATABASE_URL = url;
    expect(() => assertSandboxDatabase()).toThrow();
  });
});
