import crypto from 'crypto';
import QRCode from 'qrcode';
import type { CryptoNetworkOption, CryptoTransactionStatus } from '../types';

export type CryptoProviderName = 'nowpayments' | 'heleket' | 'cryptomus';

export interface CryptoProviderCredentials {
  provider: CryptoProviderName;
  apiKey: string;
  merchantId: string;
  webhookSecret: string;
  configured: boolean;
  apiKeyConfigured: boolean;
  merchantIdConfigured: boolean;
  webhookSecretConfigured: boolean;
}

export interface CreateCryptoInvoiceInput {
  orderId: string;
  usdAmount: number;
  network: string; // 'TRC20' | 'BEP20' | 'ERC20' | 'POLYGON' | 'SOL' | 'TON'
  webhookUrl: string;
  returnUrl?: string;
  description?: string;
}

export interface CryptoInvoiceResult {
  provider: CryptoProviderName;
  providerPaymentId: string;
  payAddress: string | null;
  paymentUrl: string | null;
  qrCodeData: string | null;
  cryptoAmount: number | null;
  cryptoCurrency: string;
  network: string;
  status: CryptoTransactionStatus;
  expiresAt: Date | null;
}

export interface ProviderPaymentStatusResult {
  provider: CryptoProviderName;
  providerPaymentId: string | null;
  orderId: string | null;
  status: CryptoTransactionStatus;
  rawStatus: string;
  cryptoAmountPaid: number | null;
  usdAmountPaid: number | null;
  cryptoCurrency: string | null;
  network: string | null;
  txHash: string | null;
  rawPayload: string;
}

export const SUPPORTED_CRYPTO_NETWORKS: CryptoNetworkOption[] = [
  { id: 'TRC20', label: 'USDT (TRC20 — TRON)', currency: 'USDT', network: 'TRC20' },
  { id: 'BEP20', label: 'USDT (BEP20 — BSC Smart Chain)', currency: 'USDT', network: 'BEP20' },
  { id: 'ERC20', label: 'USDT (ERC20 — Ethereum)', currency: 'USDT', network: 'ERC20' },
  { id: 'POLYGON', label: 'USDT (Polygon POS)', currency: 'USDT', network: 'POLYGON' },
  { id: 'SOL', label: 'USDT (Solana)', currency: 'USDT', network: 'SOL' },
  { id: 'TON', label: 'USDT (TON Network)', currency: 'USDT', network: 'TON' },
];

export interface LiveUsdtInrRateResult {
  rate: number;
  source: string;
  fetchedAt: string;
  isLive: boolean;
}

let cachedLiveUsdtInr: { data: LiveUsdtInrRateResult; expiresAt: number } | null = null;

function isValidInrRate(val: any): val is number {
  const num = Number(val);
  return Number.isFinite(num) && num >= 40 && num <= 200;
}

async function fetchWithTimeout(url: string, headers: Record<string, string> = {}, timeoutMs = 4500): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { headers, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchLiveUsdtToInrRate(fallbackRate = 85, forceRefresh = false): Promise<LiveUsdtInrRateResult> {
  const now = Date.now();
  if (!forceRefresh && cachedLiveUsdtInr && cachedLiveUsdtInr.expiresAt > now) {
    return cachedLiveUsdtInr.data;
  }

  const uaHeaders = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Accept-Language': 'en-US,en;q=0.9',
  };

  // 1. Primary: Google Finance Live USDT-INR quote
  try {
    const resp = await fetchWithTimeout('https://www.google.com/finance/quote/USDT-INR', uaHeaders, 4500);
    if (resp.ok) {
      const html = await resp.text();
      const match = html.match(/data-last-price="([0-9]+(?:\.[0-9]+)?)"/i);
      const parsed = match ? Number(match[1]) : NaN;
      if (isValidInrRate(parsed)) {
        const result: LiveUsdtInrRateResult = {
          rate: Number(parsed.toFixed(2)),
          source: 'Google Finance (USDT-INR)',
          fetchedAt: new Date().toISOString(),
          isLive: true,
        };
        cachedLiveUsdtInr = { data: result, expiresAt: now + 3 * 60 * 1000 };
        return result;
      }
    }
  } catch {
    // Fallback to next live source
  }

  // 2. Secondary: Google Finance Live USD-INR quote (USDT tracks 1 USD)
  try {
    const resp = await fetchWithTimeout('https://www.google.com/finance/quote/USD-INR', uaHeaders, 4000);
    if (resp.ok) {
      const html = await resp.text();
      const match = html.match(/data-last-price="([0-9]+(?:\.[0-9]+)?)"/i);
      const parsed = match ? Number(match[1]) : NaN;
      if (isValidInrRate(parsed)) {
        const result: LiveUsdtInrRateResult = {
          rate: Number(parsed.toFixed(2)),
          source: 'Google Finance (USD-INR)',
          fetchedAt: new Date().toISOString(),
          isLive: true,
        };
        cachedLiveUsdtInr = { data: result, expiresAt: now + 3 * 60 * 1000 };
        return result;
      }
    }
  } catch {
    // Fallback to next live source
  }

  // 3. Tertiary: CoinGecko Live Tether/INR market price
  try {
    const resp = await fetchWithTimeout('https://api.coingecko.com/api/v3/simple/price?ids=tether&vs_currencies=inr', { Accept: 'application/json' }, 4000);
    if (resp.ok) {
      const json: any = await resp.json().catch(() => ({}));
      const parsed = Number(json?.tether?.inr);
      if (isValidInrRate(parsed)) {
        const result: LiveUsdtInrRateResult = {
          rate: Number(parsed.toFixed(2)),
          source: 'Live Market Rate (CoinGecko)',
          fetchedAt: new Date().toISOString(),
          isLive: true,
        };
        cachedLiveUsdtInr = { data: result, expiresAt: now + 3 * 60 * 1000 };
        return result;
      }
    }
  } catch {
    // Fallback to FX API
  }

  // 4. Quaternary: Open FX API USD -> INR
  try {
    const resp = await fetchWithTimeout('https://open.er-api.com/v6/latest/USD', { Accept: 'application/json' }, 4000);
    if (resp.ok) {
      const json: any = await resp.json().catch(() => ({}));
      const parsed = Number(json?.rates?.INR);
      if (isValidInrRate(parsed)) {
        const result: LiveUsdtInrRateResult = {
          rate: Number(parsed.toFixed(2)),
          source: 'Live FX Rate (USD/INR)',
          fetchedAt: new Date().toISOString(),
          isLive: true,
        };
        cachedLiveUsdtInr = { data: result, expiresAt: now + 3 * 60 * 1000 };
        return result;
      }
    }
  } catch {
    // Use fallback below
  }

  const safeFallback = isValidInrRate(fallbackRate) ? Number(Number(fallbackRate).toFixed(2)) : 85;
  return {
    rate: safeFallback,
    source: 'Configured Fallback Rate',
    fetchedAt: new Date().toISOString(),
    isLive: false,
  };
}

export function resolveCryptoProviderCredentials(): CryptoProviderCredentials {
  const explicitProvider = (process.env.CRYPTO_PROVIDER || '').toLowerCase().trim();

  const nowKey = (process.env.NOWPAYMENTS_API_KEY || (explicitProvider === 'nowpayments' || !explicitProvider ? process.env.CRYPTO_API_KEY : '') || '').trim();
  const nowIpn = (process.env.NOWPAYMENTS_IPN_SECRET || (explicitProvider === 'nowpayments' || !explicitProvider ? process.env.CRYPTO_WEBHOOK_SECRET : '') || '').trim();

  const heleketKey = (process.env.HELEKET_API_KEY || (explicitProvider === 'heleket' ? process.env.CRYPTO_API_KEY : '') || '').trim();
  const heleketMerchant = (process.env.HELEKET_MERCHANT_ID || (explicitProvider === 'heleket' ? process.env.CRYPTO_MERCHANT_ID : '') || '').trim();

  const cryptomusKey = (process.env.CRYPTOMUS_API_KEY || (explicitProvider === 'cryptomus' ? process.env.CRYPTO_API_KEY : '') || '').trim();
  const cryptomusMerchant = (process.env.CRYPTOMUS_MERCHANT_ID || (explicitProvider === 'cryptomus' ? process.env.CRYPTO_MERCHANT_ID : '') || '').trim();

  let provider: CryptoProviderName = 'nowpayments';
  if (explicitProvider === 'heleket') {
    provider = 'heleket';
  } else if (explicitProvider === 'cryptomus') {
    provider = 'cryptomus';
  } else if (explicitProvider === 'nowpayments') {
    provider = 'nowpayments';
  } else if (heleketKey && heleketMerchant) {
    provider = 'heleket';
  } else if (cryptomusKey && cryptomusMerchant) {
    provider = 'cryptomus';
  } else if (process.env.CRYPTO_MERCHANT_ID && process.env.CRYPTO_API_KEY) {
    provider = 'heleket';
  }

  if (provider === 'heleket') {
    const apiKey = heleketKey || (process.env.CRYPTO_API_KEY || '').trim();
    const merchantId = heleketMerchant || (process.env.CRYPTO_MERCHANT_ID || '').trim();
    const webhookSecret = (process.env.CRYPTO_WEBHOOK_SECRET || apiKey).trim();
    const apiKeyConfigured = Boolean(apiKey);
    const merchantIdConfigured = Boolean(merchantId);
    const webhookSecretConfigured = Boolean(webhookSecret);
    return {
      provider: 'heleket',
      apiKey,
      merchantId,
      webhookSecret,
      configured: apiKeyConfigured && merchantIdConfigured,
      apiKeyConfigured,
      merchantIdConfigured,
      webhookSecretConfigured,
    };
  }

  if (provider === 'cryptomus') {
    const apiKey = cryptomusKey || (process.env.CRYPTO_API_KEY || '').trim();
    const merchantId = cryptomusMerchant || (process.env.CRYPTO_MERCHANT_ID || '').trim();
    const webhookSecret = (process.env.CRYPTO_WEBHOOK_SECRET || apiKey).trim();
    const apiKeyConfigured = Boolean(apiKey);
    const merchantIdConfigured = Boolean(merchantId);
    const webhookSecretConfigured = Boolean(webhookSecret);
    return {
      provider: 'cryptomus',
      apiKey,
      merchantId,
      webhookSecret,
      configured: apiKeyConfigured && merchantIdConfigured,
      apiKeyConfigured,
      merchantIdConfigured,
      webhookSecretConfigured,
    };
  }

  const apiKey = nowKey;
  const webhookSecret = nowIpn;
  const apiKeyConfigured = Boolean(apiKey);
  const webhookSecretConfigured = Boolean(webhookSecret);
  return {
    provider: 'nowpayments',
    apiKey,
    merchantId: '',
    webhookSecret,
    configured: apiKeyConfigured,
    apiKeyConfigured,
    merchantIdConfigured: true, // Not required by NOWPayments
    webhookSecretConfigured,
  };
}

export function normalizeCryptoStatus(rawStatus?: string | null): CryptoTransactionStatus {
  const s = String(rawStatus || '').toLowerCase().trim();
  if (['finished', 'paid', 'paid_over', 'completed', 'success', 'confirmed'].includes(s)) {
    return 'completed';
  }
  if (['confirming', 'confirm_check', 'sending', 'partially_paid', 'partial_paid', 'locked'].includes(s)) {
    return 'confirming';
  }
  if (['expired', 'cancel', 'cancelled'].includes(s)) {
    return 'expired';
  }
  if (['failed', 'fail', 'wrong_amount', 'wrong_amount_waiting', 'system_fail', 'refunded'].includes(s)) {
    return 'failed';
  }
  return 'pending';
}

function mapNetworkToNowPaymentsCurrency(network: string): string {
  const n = network.toUpperCase().trim();
  switch (n) {
    case 'TRC20':
      return 'usdttrc20';
    case 'BEP20':
      return 'usdtbsc';
    case 'ERC20':
      return 'usdterc20';
    case 'POLYGON':
      return 'usdtmatic';
    case 'SOL':
      return 'usdtsol';
    case 'TON':
      return 'usdtton';
    default:
      return 'usdttrc20';
  }
}

function mapNetworkToHeleketCode(network: string): string {
  const n = network.toUpperCase().trim();
  switch (n) {
    case 'TRC20':
      return 'TRON';
    case 'BEP20':
      return 'BSC';
    case 'ERC20':
      return 'ETH';
    case 'POLYGON':
      return 'POLYGON';
    case 'SOL':
      return 'SOL';
    case 'TON':
      return 'TON';
    default:
      return 'TRON';
  }
}

export function normalizeNetworkName(raw?: string | null): string {
  const n = String(raw || '').toUpperCase().trim();
  if (n === 'TRON' || n === 'TRC20' || n === 'USDTTRC20') return 'TRC20';
  if (n === 'BSC' || n === 'BEP20' || n === 'USDTBSC') return 'BEP20';
  if (n === 'ETH' || n === 'ERC20' || n === 'USDTERC20') return 'ERC20';
  if (n === 'MATIC' || n === 'POLYGON' || n === 'USDTMATIC') return 'POLYGON';
  if (n === 'SOL' || n === 'USDTSOL') return 'SOL';
  if (n === 'TON' || n === 'USDTTON') return 'TON';
  return n || 'TRC20';
}

function sortKeysRecursively(obj: any): any {
  if (Array.isArray(obj)) {
    return obj.map(sortKeysRecursively);
  }
  if (obj && typeof obj === 'object' && !(obj instanceof Date)) {
    return Object.keys(obj)
      .sort()
      .reduce((acc: Record<string, any>, key) => {
        acc[key] = sortKeysRecursively(obj[key]);
        return acc;
      }, {});
  }
  return obj;
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const cleanA = String(a || '').trim().toLowerCase();
  const cleanB = String(b || '').trim().toLowerCase();
  if (!cleanA || !cleanB || cleanA.length !== cleanB.length) return false;
  const bufA = Buffer.from(cleanA, 'utf8');
  const bufB = Buffer.from(cleanB, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function signHeleketOrCryptomusPayload(payload: Record<string, any>, apiKey: string): { bodyStr: string; sign: string } {
  const bodyStr = JSON.stringify(payload);
  const b64 = Buffer.from(bodyStr, 'utf8').toString('base64');
  const sign = crypto.createHash('md5').update(b64 + apiKey).digest('hex');
  return { bodyStr, sign };
}

async function generateQrFromRealAddress(payAddress: string | null): Promise<string | null> {
  if (!payAddress || !payAddress.trim()) return null;
  try {
    return await QRCode.toDataURL(payAddress.trim(), {
      width: 320,
      margin: 2,
      errorCorrectionLevel: 'M',
    });
  } catch {
    return null;
  }
}

export async function createCryptoInvoice(input: CreateCryptoInvoiceInput): Promise<CryptoInvoiceResult> {
  const creds = resolveCryptoProviderCredentials();
  if (!creds.configured) {
    throw new Error(
      `Crypto Payment Gateway (${creds.provider.toUpperCase()}) server environment credentials are not configured.`
    );
  }

  const normalizedNet = normalizeNetworkName(input.network);
  const usdRounded = Number(input.usdAmount.toFixed(2));
  if (!Number.isFinite(usdRounded) || usdRounded <= 0) {
    throw new Error('Invalid USD invoice amount.');
  }

  if (creds.provider === 'nowpayments') {
    const baseUrl = (process.env.NOWPAYMENTS_API_URL || 'https://api.nowpayments.io/v1').replace(/\/+$/, '');
    const payCurrency = mapNetworkToNowPaymentsCurrency(normalizedNet);
    const body = {
      price_amount: usdRounded,
      price_currency: 'usd',
      pay_currency: payCurrency,
      order_id: input.orderId,
      order_description: input.description || `SecureSMM Wallet Top-Up (${input.orderId})`,
      ipn_callback_url: input.webhookUrl || undefined,
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let resp: Response;
    let data: any;
    try {
      resp = await fetch(`${baseUrl}/payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': creds.apiKey,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      data = await resp.json().catch(() => ({}));
    } finally {
      clearTimeout(timer);
    }

    if (!resp.ok || !data?.payment_id || !data?.pay_address) {
      const msg = data?.message || data?.error || `NOWPayments API error (${resp.status})`;
      throw new Error(msg);
    }

    const payAddress = String(data.pay_address);
    const qrCodeData = await generateQrFromRealAddress(payAddress);
    const expiresAt = data.expiration_estimate_date
      ? new Date(data.expiration_estimate_date)
      : new Date(Date.now() + 30 * 60 * 1000);

    return {
      provider: 'nowpayments',
      providerPaymentId: String(data.payment_id),
      payAddress,
      paymentUrl: data.invoice_url ? String(data.invoice_url) : null,
      qrCodeData,
      cryptoAmount: data.pay_amount ? Number(data.pay_amount) : null,
      cryptoCurrency: 'USDT',
      network: normalizedNet,
      status: normalizeCryptoStatus(data.payment_status),
      expiresAt: Number.isNaN(expiresAt.getTime()) ? new Date(Date.now() + 30 * 60 * 1000) : expiresAt,
    };
  }

  // Heleket / Cryptomus API (identical REST signature protocol)
  const baseUrl =
    creds.provider === 'heleket'
      ? (process.env.HELEKET_API_URL || 'https://api.heleket.com/v1').replace(/\/+$/, '')
      : (process.env.CRYPTOMUS_API_URL || 'https://api.cryptomus.com/v1').replace(/\/+$/, '');

  const providerNet = mapNetworkToHeleketCode(normalizedNet);
  const payload: Record<string, any> = {
    amount: usdRounded.toFixed(2),
    currency: 'USD',
    to_currency: 'USDT',
    network: providerNet,
    order_id: input.orderId,
    lifetime: 1800,
    is_payment_multiple: false,
  };
  if (input.webhookUrl) payload.url_callback = input.webhookUrl;
  if (input.returnUrl) payload.url_return = input.returnUrl;

  const { bodyStr, sign } = signHeleketOrCryptomusPayload(payload, creds.apiKey);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let resp: Response;
  let data: any;
  try {
    resp = await fetch(`${baseUrl}/payment`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        merchant: creds.merchantId,
        sign,
      },
      body: bodyStr,
      signal: controller.signal,
    });
    data = await resp.json().catch(() => ({}));
  } finally {
    clearTimeout(timer);
  }

  const result = data?.result;
  if (!resp.ok || data?.state !== 0 || !result?.uuid) {
    const msg = data?.message || data?.errors?.network?.[0] || `${creds.provider.toUpperCase()} API error (${resp.status})`;
    throw new Error(msg);
  }

  const payAddress = result.address ? String(result.address) : null;
  const providerQr = result.address_qr_code ? String(result.address_qr_code) : null;
  const qrCodeData = providerQr || (await generateQrFromRealAddress(payAddress));
  const expiresAt = result.expired_at
    ? new Date(typeof result.expired_at === 'number' ? result.expired_at * 1000 : result.expired_at)
    : new Date(Date.now() + 30 * 60 * 1000);

  return {
    provider: creds.provider,
    providerPaymentId: String(result.uuid),
    payAddress,
    paymentUrl: result.url ? String(result.url) : null,
    qrCodeData,
    cryptoAmount: result.payer_amount ? Number(result.payer_amount) : null,
    cryptoCurrency: 'USDT',
    network: normalizedNet,
    status: normalizeCryptoStatus(result.payment_status || result.status),
    expiresAt: Number.isNaN(expiresAt.getTime()) ? new Date(Date.now() + 30 * 60 * 1000) : expiresAt,
  };
}

export async function fetchCryptoPaymentStatus(params: {
  provider?: CryptoProviderName;
  providerPaymentId?: string | null;
  orderId: string;
}): Promise<ProviderPaymentStatusResult> {
  const creds = resolveCryptoProviderCredentials();
  const activeProvider = params.provider || creds.provider;
  if (!creds.configured) {
    throw new Error('Crypto Payment Gateway credentials are not configured on the server.');
  }

  if (activeProvider === 'nowpayments') {
    if (!params.providerPaymentId) {
      throw new Error('Missing provider payment ID for status lookup.');
    }
    const baseUrl = (process.env.NOWPAYMENTS_API_URL || 'https://api.nowpayments.io/v1').replace(/\/+$/, '');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    let resp: Response;
    let data: any;
    try {
      resp = await fetch(`${baseUrl}/payment/${encodeURIComponent(params.providerPaymentId)}`, {
        method: 'GET',
        headers: {
          'x-api-key': creds.apiKey,
        },
        signal: controller.signal,
      });
      data = await resp.json().catch(() => ({}));
    } finally {
      clearTimeout(timer);
    }

    if (!resp.ok || !data?.payment_id) {
      throw new Error(data?.message || `Unable to check payment status (${resp.status})`);
    }

    const rawStatus = String(data.payment_status || 'waiting');
    return {
      provider: 'nowpayments',
      providerPaymentId: String(data.payment_id),
      orderId: data.order_id ? String(data.order_id) : params.orderId,
      status: normalizeCryptoStatus(rawStatus),
      rawStatus,
      cryptoAmountPaid: data.actually_paid !== undefined && data.actually_paid !== null ? Number(data.actually_paid) : null,
      usdAmountPaid: data.price_amount ? Number(data.price_amount) : null,
      cryptoCurrency: data.pay_currency ? String(data.pay_currency).toUpperCase() : null,
      network: normalizeNetworkName(data.pay_currency || data.network),
      txHash: data.payin_hash ? String(data.payin_hash) : null,
      rawPayload: JSON.stringify(data),
    };
  }

  // Heleket / Cryptomus POST /v1/payment/info
  const baseUrl =
    activeProvider === 'heleket'
      ? (process.env.HELEKET_API_URL || 'https://api.heleket.com/v1').replace(/\/+$/, '')
      : (process.env.CRYPTOMUS_API_URL || 'https://api.cryptomus.com/v1').replace(/\/+$/, '');

  const payload: Record<string, any> = {};
  if (params.providerPaymentId) payload.uuid = params.providerPaymentId;
  if (params.orderId) payload.order_id = params.orderId;
  const { bodyStr, sign } = signHeleketOrCryptomusPayload(payload, creds.apiKey);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  let resp: Response;
  let data: any;
  try {
    resp = await fetch(`${baseUrl}/payment/info`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        merchant: creds.merchantId,
        sign,
      },
      body: bodyStr,
      signal: controller.signal,
    });
    data = await resp.json().catch(() => ({}));
  } finally {
    clearTimeout(timer);
  }

  const result = data?.result;
  if (!resp.ok || data?.state !== 0 || !result) {
    throw new Error(data?.message || `Unable to check payment status (${resp.status})`);
  }

  const rawStatus = String(result.payment_status || result.status || 'check');
  return {
    provider: activeProvider,
    providerPaymentId: result.uuid ? String(result.uuid) : params.providerPaymentId || null,
    orderId: result.order_id ? String(result.order_id) : params.orderId,
    status: normalizeCryptoStatus(rawStatus),
    rawStatus,
    cryptoAmountPaid: result.payment_amount ? Number(result.payment_amount) : result.payer_amount ? Number(result.payer_amount) : null,
    usdAmountPaid: result.payment_amount_usd ? Number(result.payment_amount_usd) : result.amount ? Number(result.amount) : null,
    cryptoCurrency: result.payer_currency ? String(result.payer_currency).toUpperCase() : null,
    network: normalizeNetworkName(result.network),
    txHash: result.txid ? String(result.txid) : null,
    rawPayload: JSON.stringify(result),
  };
}

export function verifyCryptoWebhook(params: {
  headers: Record<string, string | string[] | undefined>;
  body: Record<string, any>;
  rawBody?: Buffer;
}): {
  valid: boolean;
  reason?: string;
  event?: ProviderPaymentStatusResult;
} {
  const creds = resolveCryptoProviderCredentials();
  const body = params.body || {};

  // 1. Check NOWPayments IPN Signature (x-nowpayments-sig header)
  const nowSigHeader = params.headers['x-nowpayments-sig'];
  const nowSig = Array.isArray(nowSigHeader) ? nowSigHeader[0] : nowSigHeader;

  if (nowSig || creds.provider === 'nowpayments') {
    const secret = (process.env.NOWPAYMENTS_IPN_SECRET || creds.webhookSecret || '').trim();
    if (!secret) {
      return { valid: false, reason: 'NOWPayments IPN secret is not configured on server.' };
    }
    if (!nowSig) {
      return { valid: false, reason: 'Missing x-nowpayments-sig header.' };
    }
    const sorted = sortKeysRecursively(body);
    const hmac = crypto.createHmac('sha512', secret).update(JSON.stringify(sorted)).digest('hex');
    if (!timingSafeHexEqual(hmac, nowSig)) {
      return { valid: false, reason: 'Invalid NOWPayments webhook HMAC signature.' };
    }
    const rawStatus = String(body.payment_status || '');
    return {
      valid: true,
      event: {
        provider: 'nowpayments',
        providerPaymentId: body.payment_id ? String(body.payment_id) : null,
        orderId: body.order_id ? String(body.order_id) : null,
        status: normalizeCryptoStatus(rawStatus),
        rawStatus,
        cryptoAmountPaid: body.actually_paid !== undefined && body.actually_paid !== null ? Number(body.actually_paid) : null,
        usdAmountPaid: body.outcome_amount ? Number(body.outcome_amount) : body.price_amount ? Number(body.price_amount) : null,
        cryptoCurrency: body.pay_currency ? String(body.pay_currency).toUpperCase() : null,
        network: normalizeNetworkName(body.pay_currency || body.network),
        txHash: body.payin_hash ? String(body.payin_hash) : null,
        rawPayload: JSON.stringify(body),
      },
    };
  }

  // 2. Check Heleket / Cryptomus Webhook Signature (sign field inside JSON body)
  const incomingSign = typeof body.sign === 'string' ? body.sign : '';
  if (!incomingSign) {
    return { valid: false, reason: 'Missing webhook cryptographic signature.' };
  }

  const secret = (creds.webhookSecret || creds.apiKey || '').trim();
  if (!secret) {
    return { valid: false, reason: 'Crypto webhook secret is not configured on server.' };
  }

  const { sign: _removed, ...rest } = body;
  const standardJson = JSON.stringify(rest);
  const phpEscapedJson = standardJson.replace(/\//g, '\\/');

  const expectedStandard = crypto
    .createHash('md5')
    .update(Buffer.from(standardJson, 'utf8').toString('base64') + secret)
    .digest('hex');

  const expectedPhp = crypto
    .createHash('md5')
    .update(Buffer.from(phpEscapedJson, 'utf8').toString('base64') + secret)
    .digest('hex');

  if (!timingSafeHexEqual(expectedStandard, incomingSign) && !timingSafeHexEqual(expectedPhp, incomingSign)) {
    return { valid: false, reason: 'Invalid Heleket/Cryptomus webhook signature.' };
  }

  const rawStatus = String(body.status || body.payment_status || '');
  return {
    valid: true,
    event: {
      provider: creds.provider,
      providerPaymentId: body.uuid ? String(body.uuid) : null,
      orderId: body.order_id ? String(body.order_id) : null,
      status: normalizeCryptoStatus(rawStatus),
      rawStatus,
      cryptoAmountPaid: body.payment_amount ? Number(body.payment_amount) : body.payer_amount ? Number(body.payer_amount) : null,
      usdAmountPaid: body.payment_amount_usd ? Number(body.payment_amount_usd) : body.amount ? Number(body.amount) : null,
      cryptoCurrency: body.payer_currency ? String(body.payer_currency).toUpperCase() : null,
      network: normalizeNetworkName(body.network),
      txHash: body.txid ? String(body.txid) : null,
      rawPayload: JSON.stringify(rest),
    },
  };
}
