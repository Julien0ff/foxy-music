import { API_URL } from './config';

// Attaches the Discord OAuth token to every request sent to the Foxy API, so the bot knows
// who adds a track or votes to skip. Requests to other hosts are left untouched.
export function installApiAuth() {
  const originalFetch = window.fetch.bind(window);
  window.fetch = (input, init = {}) => {
    const url = typeof input === 'string' ? input : input?.url || '';
    const token = localStorage.getItem('discord_token');
    if (token && url.startsWith(API_URL)) {
      const headers = new Headers(init.headers || (typeof input !== 'string' ? input.headers : undefined));
      if (!headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
      return originalFetch(input, { ...init, headers });
    }
    return originalFetch(input, init);
  };
}
