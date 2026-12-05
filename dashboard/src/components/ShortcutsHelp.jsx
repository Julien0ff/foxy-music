import { useState } from 'react';
import { X, Bell, BellOff } from 'lucide-react';
import { notificationsEnabled, setNotificationsEnabled } from '../nowPlayingNotify';

const SHORTCUTS = [
  ['Espace / K', 'Lecture / pause'],
  ['← / →', 'Reculer / avancer de 5 s'],
  ['Maj + ← / →', 'Reculer / avancer de 15 s'],
  ['↑ / ↓', 'Volume + / −'],
  ['M', 'Couper / rétablir le son'],
  ['N', 'Titre suivant'],
  ['R', 'Boucle'],
  ['L', 'Paroles'],
  ['F', 'Mode TV plein écran'],
  ['S', 'Partager le titre (image)'],
  ['?', 'Afficher cette aide']
];

export default function ShortcutsHelp({ onClose }) {
  const [notify, setNotify] = useState(notificationsEnabled());

  const toggleNotify = async () => {
    const next = await setNotificationsEnabled(!notify);
    setNotify(next);
  };

  return (
    <div className="shortcuts-overlay" onClick={onClose}>
      <div className="shortcuts-card" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Raccourcis clavier">
        <div className="shortcuts-head">
          <h3>Raccourcis clavier</h3>
          <button className="shortcuts-close" onClick={onClose} aria-label="Fermer"><X size={18} /></button>
        </div>
        <dl className="shortcuts-list">
          {SHORTCUTS.map(([keys, label]) => (
            <div key={keys}>
              <dt>{keys.split(' / ').map((k, i) => <span key={i}>{i > 0 && ' / '}<kbd>{k}</kbd></span>)}</dt>
              <dd>{label}</dd>
            </div>
          ))}
        </dl>
        <button className={`shortcuts-notify ${notify ? 'on' : ''}`} onClick={toggleNotify}>
          {notify ? <Bell size={16} /> : <BellOff size={16} />}
          {notify ? 'Notifications « En lecture » activées' : 'Activer les notifications « En lecture »'}
        </button>
        <p className="shortcuts-hint">Les notifications s'affichent quand l'onglet n'est pas au premier plan.</p>
      </div>
    </div>
  );
}
