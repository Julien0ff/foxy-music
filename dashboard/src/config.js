// En production, le dashboard appelle l'API du bot via le Cloudflare Tunnel "Veyon" (HTTPS sur le port 443).
// En développement, il utilise la même origine (proxy Vite).
export const API_URL = import.meta.env.PROD
  ? 'https://api-music.thefoxy.me'
  : window.location.origin;
