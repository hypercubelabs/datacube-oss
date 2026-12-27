/**
 * * Life of the browser session (BFF). id_token of Dex is the Bearer that the API validates and the Dex 2.46.1 fixed does not renovate:
 * the refresh token with the local password connector locks (deadlock in storage) and the renewed id_token loses the `auth_time`
 * (the API refuses token without it). So the identity life is that of the id_token itself, longer than the old 10 min.
 */
export const identityTokenLifetime = '12h'; // Dex expiry.idTokens; absolute session limit
export const sessionIdleMs = 8 * 3_600_000; // without use for 8 h closes (each use pushes the end, up to the limit)
export const persistEveryMs = 300_000;
