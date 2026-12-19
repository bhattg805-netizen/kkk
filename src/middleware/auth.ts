import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { db } from '../db/index';
import { users } from '../db/schema';
import { eq, or } from 'drizzle-orm';
import { verifyToken } from '@clerk/backend';

export interface AuthRequest extends Request {
  user?: {
    id: number;
    uid: string;
    email: string;
    name: string | null;
    role: string;
    balance: number;
    status: string;
    customProviderUrl: string | null;
    customProviderKey: string | null;
    apiKey: string | null;
  };
}

// Ephemeral fallback secret per process when JWT_SECRET is not set (never a hardcoded string)
const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function getSessionSecret(): string {
  const configured = (process.env.JWT_SECRET || '').trim();
  return configured.length >= 16 ? configured : EPHEMERAL_SESSION_SECRET;
}

export interface SessionTokenPayload {
  uid: string;
  email: string;
  name?: string;
  role?: string;
  exp?: number;
}

export function signSessionToken(payload: Omit<SessionTokenPayload, 'exp'>, ttlMs: number = SESSION_TTL_MS): string {
  const fullPayload: SessionTokenPayload = {
    uid: payload.uid,
    email: payload.email.toLowerCase().trim(),
    name: payload.name || '',
    role: payload.role || 'user',
    exp: Date.now() + ttlMs,
  };
  const headerB64 = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const signingInput = `${headerB64}.${payloadB64}`;
  const sigB64 = crypto
    .createHmac('sha256', getSessionSecret())
    .update(signingInput)
    .digest('base64url');
  return `${signingInput}.${sigB64}`;
}

export function verifySessionToken(token: string): SessionTokenPayload | null {
  try {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;
    if (!headerB64 || !payloadB64 || !sigB64) return null;

    const signingInput = `${headerB64}.${payloadB64}`;
    const expectedSig = crypto
      .createHmac('sha256', getSessionSecret())
      .update(signingInput)
      .digest();
    const providedSig = Buffer.from(sigB64, 'base64url');

    if (expectedSig.length !== providedSig.length) return null;
    if (!crypto.timingSafeEqual(expectedSig, providedSig)) return null;

    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as SessionTokenPayload;
    if (!payload || !payload.uid || !payload.email) return null;
    if (typeof payload.exp !== 'number' || Date.now() > payload.exp) return null;

    return {
      uid: String(payload.uid),
      email: String(payload.email).toLowerCase().trim(),
      name: payload.name ? String(payload.name) : '',
      role: payload.role ? String(payload.role) : 'user',
      exp: payload.exp,
    };
  } catch {
    return null;
  }
}

export function isAllowedOrigin(origin?: string | null): boolean {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    if (host === 'securesmm.in' || host === 'www.securesmm.in' || host.endsWith('.securesmm.in')) return true;
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return true;
    if (host.endsWith('.run.app')) return true;

    const configuredUrls = [
      process.env.APP_URL,
      process.env.VITE_APP_URL,
      process.env.SITE_URL,
      process.env.DOMAIN ? `https://${process.env.DOMAIN.replace(/^https?:\/\//i, '')}` : '',
    ];
    for (const raw of configuredUrls) {
      if (!raw) continue;
      try {
        if (new URL(raw).origin === parsed.origin) return true;
      } catch {
        // ignore invalid configured URL
      }
    }
    return false;
  } catch {
    return false;
  }
}

export function isPrivateOrLocalHostname(hostname: string): boolean {
  const host = (hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === 'metadata.google.internal' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const octets = ipv4Match.slice(1).map((n) => Number(n));
    if (octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  if (host.includes(':')) {
    if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80') || host.startsWith('::ffff:127.')) {
      return true;
    }
  }
  return false;
}

export function assertSafeExternalUrl(rawUrl: string): string {
  let candidate = (rawUrl || '').trim().replace(/^['"]+|['"]+$/g, '');
  if (!candidate) {
    throw new Error('External URL is empty or invalid.');
  }
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('External URL is malformed.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only HTTP and HTTPS external URLs are allowed.');
  }
  if (isPrivateOrLocalHostname(parsed.hostname)) {
    throw new Error('Requests to internal, loopback, or private network addresses are blocked.');
  }
  return parsed.toString();
}

const EXACT_ADMIN_EMAILS = new Set([
  'bhattg805@gmail.com',
  'bhattg805@gmai.com',
  'echoesclub8@gmail.com',
]);

function isStrictAdminEmail(e: string): boolean {
  const norm = (e || '').toLowerCase().trim();
  return EXACT_ADMIN_EMAILS.has(norm);
}

// Short-lived in-memory GET auth cache + in-flight deduplication to avoid redundant DB roundtrips
// when dashboard tabs fire concurrent GET calls (/user/catalog, /user/orders, /user/announcements, etc.).
// Never caches mutations or /user/profile or /auth/* so balances and suspensions are always real-time.
const AUTH_GET_CACHE_TTL_MS = 5_000;
const authGetUserCache = new Map<string, { user: any; expiresAt: number }>();
const inFlightUserLookups = new Map<string, Promise<any>>();

async function resolveOrProvisionDbUser(
  uid: string,
  email: string,
  name: string,
  isAdminEmailFn: (e: string) => boolean,
  canUseCache: boolean
) {
  const lookupKey = `${uid}::${email}`;
  const now = Date.now();

  if (canUseCache) {
    const cached = authGetUserCache.get(lookupKey);
    if (cached && cached.expiresAt > now) {
      return cached.user;
    }
    const existingFlight = inFlightUserLookups.get(lookupKey);
    if (existingFlight) {
      return existingFlight;
    }
  }

  const queryPromise = (async () => {
    const existing = await db
      .select()
      .from(users)
      .where(or(eq(users.email, email), eq(users.uid, uid)))
      .limit(1);

    let dbUser;
    if (existing.length > 0) {
      dbUser = existing[0];

      const updates: any = {};
      if (dbUser.uid !== uid && uid.startsWith('user_')) {
        updates.uid = uid;
      }

      if (isAdminEmailFn(email) || isAdminEmailFn(dbUser.email)) {
        if (dbUser.role !== 'admin' || dbUser.status !== 'active') {
          updates.role = 'admin';
          updates.status = 'active';
        }
      }

      if (Object.keys(updates).length > 0) {
        const [updatedUser] = await db
          .update(users)
          .set(updates)
          .where(eq(users.id, dbUser.id))
          .returning();
        dbUser = updatedUser;
      }
    } else {
      const roleToSet = isAdminEmailFn(email) ? 'admin' : 'user';
      const result = await db
        .insert(users)
        .values({
          uid,
          email,
          name: name || email.split('@')[0],
          role: roleToSet,
          balance: 0.0,
          status: 'active',
        })
        .returning();
      dbUser = result[0];
    }

    if (authGetUserCache.size > 500) {
      authGetUserCache.clear();
    }
    authGetUserCache.set(lookupKey, {
      user: dbUser,
      expiresAt: Date.now() + AUTH_GET_CACHE_TTL_MS,
    });
    return dbUser;
  })();

  if (canUseCache) {
    inFlightUserLookups.set(lookupKey, queryPromise);
  }

  try {
    return await queryPromise;
  } finally {
    if (canUseCache) {
      inFlightUserLookups.delete(lookupKey);
    }
  }
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  const authHeader = req.headers.authorization;
  let token = '';

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.split('Bearer ')[1].trim();
  } else if (req.headers.cookie) {
    // Extract token from cookie (e.g. __session, auth_token, session_token, securesmm_token)
    const cookieHeader = req.headers.cookie;
    const match = cookieHeader.match(/(?:^|;\s*)(?:__session|auth_token|session_token|securesmm_token)=([^;]+)/);
    if (match && match[1]) {
      token = decodeURIComponent(match[1]).trim();
    }
  }

  if (!token) {
    return res.status(401).json({ error: 'Unauthorized: Missing token or session cookie' });
  }

  try {
    let uid = '';
    let email = '';
    let name = '';

    // 1. Verify HMAC-signed application session token first
    const verifiedSession = verifySessionToken(token);
    if (verifiedSession) {
      uid = verifiedSession.uid;
      email = verifiedSession.email;
      name = verifiedSession.name || email.split('@')[0];
    } else {
      // 2. Otherwise verify Clerk JWT strictly when CLERK_SECRET_KEY is configured
      const clerkSecretKey = process.env.CLERK_SECRET_KEY;
      if (!clerkSecretKey) {
        return res.status(401).json({ error: 'Unauthorized: Invalid or expired session token' });
      }
      try {
        const verifiedClerk = await verifyToken(token, { secretKey: clerkSecretKey });
        if (!verifiedClerk || !verifiedClerk.sub) {
          return res.status(401).json({ error: 'Unauthorized: Invalid or expired session token' });
        }
        uid = verifiedClerk.sub;
        email =
          (verifiedClerk as any).email ||
          (verifiedClerk as any).primary_email_address ||
          `${uid}@clerk.user`;
        name = (verifiedClerk as any).name || email.split('@')[0];
      } catch {
        return res.status(401).json({ error: 'Unauthorized: Invalid or expired session token' });
      }
    }

    email = email.toLowerCase().trim();
    if (!uid || !email) {
      return res.status(401).json({ error: 'Unauthorized: Incomplete session claims' });
    }

    const reqPath = (req.baseUrl || '') + (req.path || '');
    const isReadCacheable =
      req.method === 'GET' &&
      !reqPath.includes('/user/profile') &&
      !reqPath.includes('/auth/') &&
      !reqPath.includes('/admin/');

    const dbUser = await resolveOrProvisionDbUser(uid, email, name, isStrictAdminEmail, isReadCacheable);

    req.user = dbUser;

    const isUserAdmin = isStrictAdminEmail(dbUser.email) || dbUser.role === 'admin';
    if (dbUser.status === 'suspended' && !isUserAdmin) {
      // Allow read profile and logout so the client knows it is suspended and displays the suspended screen
      const currentPath = (req.baseUrl || '') + (req.path || '');
      const isAllowed = currentPath.includes('/user/profile') || currentPath.includes('/auth/me') || currentPath.includes('/auth/logout');
      if (!isAllowed) {
        return res.status(403).json({
          error: 'Your account has been suspended by the administrator. Please contact support.',
          isSuspended: true,
        });
      }
    }

    next();
  } catch (error) {
    console.error('Error in auth verification / sync user:', error);
    return res.status(500).json({ error: 'Session verification temporary error. Please retry.' });
  }
};

export const requireAdmin = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  await requireAuth(req, res, async () => {
    const isAdmin = isStrictAdminEmail(req.user?.email || '') || req.user?.role === 'admin';

    if (!isAdmin) {
      return res.status(403).json({ error: 'Forbidden: Admin access required' });
    }
    next();
  });
};
