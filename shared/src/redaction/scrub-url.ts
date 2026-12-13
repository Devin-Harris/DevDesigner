/**
 * One URL scrubber for server logs, server Sentry and client Sentry (security
 * round 2, AU-14 / AZ-10): share tokens in `/shared/<token>` paths and one-time
 * codes in query strings never leave the process.
 */
const SECRET_QUERY_PARAMS = ['code', 'state', 'token', 'oauth_code', 'oauth_link', 'nonce', 'setup', 'share'];
const SHARE_PATH = /(\/shared\/)[^/?#]+/g;
const SECRET_PARAM = new RegExp(`([?&](?:${SECRET_QUERY_PARAMS.join('|')})=)[^&#]*`, 'gi');

/** The URL (absolute or a path) with share tokens and secret query values replaced by `[redacted]`. */
export function scrubUrl(url: string): string;
export function scrubUrl(url: string | undefined): string | undefined;
export function scrubUrl(url: string | undefined): string | undefined {
  if (!url) return url;
  return url.replace(SHARE_PATH, '$1[redacted]').replace(SECRET_PARAM, '$1[redacted]');
}

/** A query string (with or without the leading `?`) with secret values redacted. */
export function scrubQueryString(query: string): string {
  const lead = query.startsWith('?') ? '' : '?';
  return scrubUrl(lead + query).slice(lead.length);
}
