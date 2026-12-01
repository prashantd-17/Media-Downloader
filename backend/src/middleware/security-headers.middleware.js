/**
 * Conservative security headers for a JSON API. Deliberately not `helmet`'s full default set —
 * this service serves no HTML, so CSP/CORP policies aimed at documents would only add noise.
 */
export function securityHeaders() {
  return (_req, res, next) => {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('cross-origin-resource-policy', 'same-site');
    res.setHeader('permissions-policy', 'interest-cohort=()');
    res.removeHeader('x-powered-by');
    next();
  };
}
