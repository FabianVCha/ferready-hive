import { checkoutId, parseCatalog, parseInput, parseSession, parseStarted } from './contract.ts';
import type { Catalog, Item, CheckoutInput, Session } from './contract.ts';

export function selectCatalogSku(catalog: Catalog, search: string, recoveredId: string | null): string {
  if (recoveredId) return '';
  const hint = new URLSearchParams(search).get('sku');
  return catalog.items.find(item => item.sku === hint)?.sku ?? catalog.items[0]?.sku ?? '';
}
export function catalogQuantityLimit(item: Item | undefined): number {
  return item ? Math.min(10, item.available_quantity) : 0;
}

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>;
const storageKey = 'checkout-test-id';
const pendingKey = 'checkout-test-operation';
export function formatCOP(minor: number) {
  return new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 2 }).format(minor / 100);
}
export function recoverCheckoutId(search: string, storage: Storage): string | null {
  try {
    const query = new URLSearchParams(search);
    const value = query.has('checkout_id') ? query.get('checkout_id') : storage.getItem(storageKey);
    return value ? checkoutId(value) : null;
  } catch { return null; }
}
export class CheckoutError extends Error {
  retryable: boolean;
  status: number;
  code: string;
  constructor(status: number, retryable: boolean, code = '') {
    super(status === 400 ? 'Datos de prueba no válidos. Revise los campos y la opción de envío.' : status === 409 ? 'La operación está en proceso o la clave ya fue utilizada. Reintente sin cambiar los datos.' : status === 404 || status === 401 ? 'No se encontró la prueba en este navegador. Verifique que utiliza el mismo navegador y que el entorno está habilitado.' : 'No se pudo confirmar la operación. Reintente con los mismos datos; no inicie otro pago.');
    this.status = status;
    this.retryable = retryable;
    this.code = code;
  }
}
function waitForPoll(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, 3000);
    signal.addEventListener('abort', abort, { once: true });
  });
}
export function createCheckoutClient({ storage, fetcher = fetch, randomUUID = () => crypto.randomUUID(), wait = waitForPoll }: {
  storage: Storage; fetcher?: typeof fetch; randomUUID?: () => string; wait?: (signal: AbortSignal) => Promise<void>;
}) {
  let operation = '';
  let key = '';
  let uncertain = false;
  try {
    const restored = storage.getItem(pendingKey);
    if (restored && /^[a-zA-Z0-9_-]{8,128}$/.test(restored)) { key = restored; uncertain = true; }
  } catch { /* In-memory idempotency remains available if storage is blocked. */ }
  async function call(path: string, options: RequestInit = {}) {
    try {
      const signal = AbortSignal.any([AbortSignal.timeout(12000), ...(options.signal ? [options.signal] : [])]);
      const response = await fetcher(`/api/checkout-test${path}`, { ...options, signal, credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
      const data: unknown = await response.json();
      const failure = (data as { error?: { retryable?: unknown; code?: unknown } })?.error;
      if (!response.ok) throw new CheckoutError(response.status, failure?.retryable === true,
        typeof failure?.code === 'string' ? failure.code : '');
      return data;
    } catch (error) {
      if (options.signal?.aborted) throw options.signal.reason;
      if (error instanceof CheckoutError) throw error;
      throw new CheckoutError(503, true);
    }
  }
  return {
    async catalog(signal?: AbortSignal) { return parseCatalog(await call('', { signal })); },
    async start(input: CheckoutInput, signal?: AbortSignal) {
      let payload: string;
      try { payload = JSON.stringify(parseInput(input)); } catch { throw new CheckoutError(400, false); }
      if (uncertain && operation && operation !== payload) throw new CheckoutError(409, false);
      if (operation !== payload) {
        operation = payload;
        if (!uncertain) key = randomUUID();
      }
      uncertain = true;
      try { storage.setItem(pendingKey, key); } catch { /* Never persist delivery details. */ }
      let result;
      try {
        result = parseStarted(await call('', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: payload, signal }));
      } catch (error) {
        // Only this backend code proves rejection before checkout creation.
        // Generic 400s, timeouts, aborts and malformed responses remain uncertain.
        if (error instanceof CheckoutError && error.status === 400 && error.code === 'invalid_input') {
          uncertain = false; operation = ''; key = '';
          try { storage.removeItem(pendingKey); } catch { /* In-memory recovery still works. */ }
        }
        throw error;
      }
      uncertain = false;
      try { storage.setItem(storageKey, result.checkout_id); storage.removeItem(pendingKey); } catch { /* Recovery remains available in the provider return URL. */ }
      return result;
    },
    async poll(id: string, signal: AbortSignal, onState: (state: Session) => void) {
      const safeId = checkoutId(id);
      for (let attempt = 0; attempt < 20; attempt++) {
        signal.throwIfAborted();
        const state = parseSession(await call(`/sessions/${safeId}`, { signal }));
        if (state.checkout_id !== safeId) throw new CheckoutError(503, false);
        onState(state);
        if (!['pending', 'processing'].includes(state.status)) return;
        if (attempt < 19) await wait(signal);
      }
    },
  };
}
