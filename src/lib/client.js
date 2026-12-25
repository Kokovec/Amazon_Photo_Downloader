'use strict';
// Talks to the same private endpoints the Amazon Photos website uses.
// Amazon publishes no API for this, so everything Amazon-specific stays in this file.
const { setTimeout: sleep } = require('node:timers/promises');

const SITES = {
  'com': 'United States', 'ca': 'Canada', 'co.uk': 'United Kingdom', 'de': 'Germany',
  'fr': 'France', 'it': 'Italy', 'es': 'Spain', 'co.jp': 'Japan', 'com.au': 'Australia',
};
const MAX_ATTEMPTS = 6;
const REQUEST_TIMEOUT_MS = 60_000;

class AuthError extends Error {
  constructor() {
    super('Amazon sign-in has expired. Sign in again, then restart the download to resume.');
    this.name = 'AuthError';
  }
}

const isRetryable = (status) => status === 408 || status === 429 || status >= 500;
const isAuthCookie = (name) => /^at[-_](main|acb[a-z]+)$/.test(name);

class AmazonClient {
  /**
   * @param {{site: string, fetch: Function, getCookies: () => Promise<{name:string,value:string}[]>, retryBaseMs?: number}} o
   * `fetch` must attach the signed-in Amazon cookies itself.
   */
  constructor({ site, fetch, getCookies, retryBaseMs = 1000 }) {
    if (!SITES[site]) throw new Error(`Unsupported Amazon site: ${site}`);
    this.site = site;
    this.fetch = fetch;
    this.getCookies = getCookies;
    this.retryBaseMs = retryBaseMs;
    this.baseUrl = `https://www.amazon.${site}`;
    this.downloadUrl = `https://download-photos.amazon.${site}`;
    this.headers = null;
    this.ownerId = null;
  }

  /** Returns false when not signed in; throws on any other problem. */
  async connect(signal) {
    const cookies = await this.getCookies();
    if (!cookies.some((c) => isAuthCookie(c.name))) return false;

    this.headers = { 'x-requested-with': 'XMLHttpRequest' };
    const sessionId = cookies.find((c) => c.name === 'session-id');
    if (sessionId) this.headers['x-amzn-sessionid'] = sessionId.value;
    await this.readPageConfig(signal);

    try {
      const root = await this.nodes({ filters: 'isRoot:true' }, signal);
      this.ownerId = root.data[0]?.ownerId;
    } catch (err) {
      if (err instanceof AuthError) return false;
      throw err;
    }
    if (!this.ownerId) throw new Error('Amazon did not return a photo library for this account.');
    return true;
  }

  /** The web page advertises its app id and download host. Defaults are used if they can't be read. */
  async readPageConfig(signal) {
    try {
      const res = await this.request(`${this.baseUrl}/photos/all`, {}, signal);
      const html = await res.text();
      const appId = /"applicationId"\s*:\s*"([A-Za-z0-9+/=_-]+)"/.exec(html)?.[1];
      if (appId) this.headers['x-amz-clouddrive-appid'] = appId;
      const endpoint = /"downloadServiceEndpoint"\s*:\s*"([^"]+)"/.exec(html)?.[1];
      if (endpoint) {
        const url = new URL(endpoint);
        // Only accept hosts on this Amazon site: requests carry the user's session.
        if (url.protocol === 'https:' && url.hostname.endsWith(`.amazon.${this.site}`)) this.downloadUrl = url.origin;
      }
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }

  /** One page of library nodes: { count, data }. */
  async nodes(params, signal) {
    const query = new URLSearchParams({
      asset: 'ALL', tempLink: 'false', resourceVersion: 'V2', ContentType: 'JSON', ...params,
    });
    const res = await this.request(`${this.baseUrl}/drive/v1/nodes?${query}`, {}, signal);
    const text = await res.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error('Amazon returned a web page instead of library data. Try signing in again.');
    }
    if (!Array.isArray(body.data)) throw new Error('Amazon returned an unexpected library response.');
    return body;
  }

  /** Opens the original file. Makes one attempt: the downloader retries the whole transfer. */
  async openDownload(nodeId, signal) {
    const url = `${this.downloadUrl}/v2/download/signed/${encodeURIComponent(nodeId)}?ownerId=${encodeURIComponent(this.ownerId)}`;
    const res = await this.fetch(url, { headers: this.headers, credentials: 'include', signal });
    if (res.status === 401) throw new AuthError();
    if (!res.ok) {
      const err = new Error(`Amazon answered HTTP ${res.status}`);
      err.permanent = !isRetryable(res.status);
      throw err;
    }
    return res;
  }

  async request(url, options, signal) {
    for (let attempt = 1; ; attempt++) {
      signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      let failure;
      try {
        const res = await this.fetch(url, {
          ...options,
          headers: this.headers,
          credentials: 'include',
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        if (res.ok) return res;
        if (res.status === 401) throw new AuthError();
        failure = new Error(`Amazon answered HTTP ${res.status}`);
        failure.permanent = !isRetryable(res.status);
      } catch (err) {
        failure = err;
      }
      signal?.throwIfAborted();
      if (failure instanceof AuthError || failure.permanent || attempt >= MAX_ATTEMPTS) throw failure;
      await sleep(this.retryBaseMs * 2 ** (attempt - 1), undefined, { signal });
    }
  }
}

module.exports = { AmazonClient, AuthError, SITES, isAuthCookie };
