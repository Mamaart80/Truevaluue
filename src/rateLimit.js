// Limitation de débit (rate-limiting) en mémoire par adresse IP.

/**
 * Clé de bucket pour une requête.
 *
 * On n'utilise JAMAIS la première entrée de X-Forwarded-For : elle est
 * fournie par le client et librement forgeable (un attaquant tournant sur
 * des IP inventées annulerait toute limitation).
 *
 * - Derrière Cloudflare, l'en-tête CF-Connecting-IP est écrasé par le bord
 *   lui-même : c'est l'IP client réelle, non forgeable via ce chemin.
 * - Sinon, la DERNIÈRE entrée de X-Forwarded-For est celle ajoutée par le
 *   proxy le plus proche (bord Render, seul saut de confiance déclaré via
 *   `trust proxy`) : elle correspond à l'adresse vue par ce proxy.
 * - Repli : req.ip (Express, conscient de `trust proxy`).
 */
export function clientKey(req) {
  const cfIp = req.headers?.['cf-connecting-ip'];
  if (typeof cfIp === 'string' && cfIp.trim()) {
    return cfIp.split(',')[0].trim();
  }
  const forwarded = req.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    const entries = forwarded.split(',').map((e) => e.trim()).filter(Boolean);
    if (entries.length) return entries[entries.length - 1];
  }
  return String(req.ip || req.socket?.remoteAddress || 'unknown');
}

export function createRateLimiter({ windowMs = 60_000, maxRequests = 90, maxBuckets = 5000 } = {}) {
  const buckets = new Map();

  function prune(now) {
    if (buckets.size <= maxBuckets) return;
    for (const [k, entry] of buckets.entries()) {
      if (now >= entry.resetAt) buckets.delete(k);
    }
    if (buckets.size > maxBuckets) {
      const overflow = buckets.size - maxBuckets;
      let removed = 0;
      for (const k of buckets.keys()) {
        buckets.delete(k);
        removed += 1;
        if (removed >= overflow) break;
      }
    }
  }

  return function rateLimitMiddleware(req, res, next) {
    const key = clientKey(req);
    const now = Date.now();

    let entry = buckets.get(key);
    if (!entry || now >= entry.resetAt) {
      prune(now);
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, maxRequests - entry.count);
    res.setHeader('X-RateLimit-Limit', String(maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));

    if (entry.count > maxRequests) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        ok: false,
        error: 'Trop de requêtes. Veuillez patienter quelques secondes.',
      });
    }

    return next();
  };
}
