// Browser "Now playing" notifications, shown when the dashboard tab is in the background.
const KEY = 'foxy_notify';

export function notificationsEnabled() {
  return typeof Notification !== 'undefined'
    && Notification.permission === 'granted'
    && localStorage.getItem(KEY) === '1';
}

export async function setNotificationsEnabled(enabled) {
  if (!enabled) {
    localStorage.setItem(KEY, '0');
    return false;
  }
  if (typeof Notification === 'undefined') return false;
  let permission = Notification.permission;
  if (permission === 'default') permission = await Notification.requestPermission();
  const ok = permission === 'granted';
  localStorage.setItem(KEY, ok ? '1' : '0');
  return ok;
}

let last = null;
export function notifyNowPlaying(track) {
  if (!track?.title || !notificationsEnabled() || !document.hidden) return;
  const id = track.url || track.title;
  if (id === last) return;
  last = id;
  try {
    const n = new Notification(track.title, {
      body: [track.artist, track.requestedBy ? `Ajouté par ${track.requestedBy.username}` : null].filter(Boolean).join(' · '),
      icon: track.artworkUrl || undefined,
      tag: 'foxy-now-playing',
      silent: true
    });
    n.onclick = () => { window.focus(); n.close(); };
  } catch {
    // Some mobile browsers only allow notifications from a service worker
  }
}
