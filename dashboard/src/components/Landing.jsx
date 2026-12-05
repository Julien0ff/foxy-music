import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import './Landing.css';

// The hero "sings" what Foxy does, one karaoke line at a time (the product's signature moment)
const VERSES = [
  'Lance une musique dans ton salon vocal.',
  'Tes amis l\'entendent en même temps que toi.',
  'Les paroles défilent, mot par mot.',
  'Colle un lien Spotify, Apple Music ou Deezer.',
  'Et pilote tout depuis ton navigateur.'
];
const VERSE_MS = 3600;

const FEATURES = [
  ['Paroles synchronisées', 'Chaque mot s\'allume au moment où il est chanté, en plein écran si tu veux.'],
  ['Tous tes liens', 'Titres, albums et playlists Spotify, Apple Music, Deezer, YouTube ou SoundCloud. Tu colles, Foxy joue.'],
  ['Dashboard en direct', 'Lecture, volume, salons vocaux : ce que tu changes ici s\'applique tout de suite sur Discord.'],
  ['File d\'attente partagée', 'On voit qui a ajouté quoi, on réordonne en glissant, et le salon vote pour passer un titre.'],
  ['Mode TV', 'Pochette animée, fond qui respire et paroles en grand pour un écran de salon.'],
  ['Toujours là', 'Mode 24/7, lecture automatique quand la file se vide, reprise après redémarrage.']
];

const COMMANDS = [
  ['/play', 'un titre ou un lien'],
  ['/lyrics', 'les paroles du titre en cours'],
  ['/filter', 'bassboost, nightcore, 8D…'],
  ['/playlist', 'tes playlists enregistrées'],
  ['/247', 'le bot reste en vocal']
];

const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function useVerse(enabled) {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => setIndex(i => (i + 1) % VERSES.length), VERSE_MS);
    return () => clearInterval(id);
  }, [enabled]);
  return index;
}

function SungLine({ text, active }) {
  const words = text.split(' ');
  const span = VERSE_MS * 0.72;
  return (
    <span className="ld-line-text">
      {words.map((w, i) => (
        <span
          key={i}
          className="ld-word"
          style={active ? { '--wd': `${(i / words.length) * span}ms`, '--wl': `${span / words.length}ms` } : undefined}
        >
          {w}{i < words.length - 1 ? ' ' : ''}
        </span>
      ))}
    </span>
  );
}

export default function Landing({ botInfo, oauthUrl, inviteUrl }) {
  const [isStatic] = useState(reducedMotion);
  const index = useVerse(!isStatic);
  const lyricsRef = useRef(null);

  // Lines flow normally; the stack is shifted so the sung line sits at ~34% of the stage
  useLayoutEffect(() => {
    const box = lyricsRef.current;
    if (!box || isStatic) return;
    const place = () => {
      const active = box.children[index];
      if (active) box.style.setProperty('--shift', `${box.clientHeight * 0.34 - active.offsetTop}px`);
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(box);
    return () => ro.disconnect();
  }, [index, isStatic]);

  const avatar = botInfo?.avatar || 'https://cdn.discordapp.com/embed/avatars/0.png';

  return (
    <div className="ld">
      <div className="ld-sky" aria-hidden="true">
        <i className="b1" /><i className="b2" /><i className="b3" />
      </div>

      <section className="ld-stage">
        <p className="ld-sr">
          Foxy Music est un bot musical pour Discord : musique dans les salons vocaux, paroles synchronisées
          mot par mot, liens Spotify, Apple Music et Deezer, et un dashboard pour tout contrôler.
        </p>

        <div className={`ld-lyrics ${isStatic ? 'is-static' : ''}`} aria-hidden="true" ref={lyricsRef}>
          {VERSES.map((v, i) => {
            const offset = i - index;
            return (
              <p
                key={i}
                className={`ld-line ${offset === 0 ? 'is-active' : ''} ${offset < 0 ? 'is-past' : ''} ${offset >= 3 || offset < -1 ? 'is-far' : ''}`}
                style={{ '--o': Math.max(offset, 0) }}
              >
                <SungLine key={offset === 0 ? `a${index}` : 'i'} text={v} active={offset === 0 && !isStatic} />
              </p>
            );
          })}
        </div>

        <div className="ld-bar">
          <img className="ld-bar-cover" src={avatar} alt="" />
          <div className="ld-bar-title">
            <h1>Foxy Music</h1>
            <span>Bot musical pour Discord</span>
          </div>
          <div className="ld-bar-actions">
            <a className="ld-btn ld-btn-main" href={oauthUrl} target="_blank" rel="noopener noreferrer">Se connecter avec Discord</a>
            <a className="ld-btn" href={inviteUrl} target="_blank" rel="noopener noreferrer">Ajouter à un serveur</a>
          </div>
          {!isStatic && <i className="ld-bar-progress" key={index} style={{ '--d': `${VERSE_MS}ms` }} />}
        </div>
      </section>

      <section className="ld-section">
        <h2>Ce que fait Foxy</h2>
        <dl className="ld-list">
          {FEATURES.map(([term, desc]) => (
            <div key={term}>
              <dt>{term}</dt>
              <dd>{desc}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="ld-section">
        <h2>Sur Discord, tout passe par une commande</h2>
        <ul className="ld-commands">
          {COMMANDS.map(([cmd, desc]) => (
            <li key={cmd}><code>{cmd}</code><span>{desc}</span></li>
          ))}
        </ul>
      </section>

      <footer className="ld-footer">
        <div className="ld-footer-cta">
          <p>Connecte-toi pour choisir un serveur et lancer la musique.</p>
          <div className="ld-bar-actions">
            <a className="ld-btn ld-btn-main" href={oauthUrl} target="_blank" rel="noopener noreferrer">Se connecter avec Discord</a>
            <a className="ld-btn" href="foxymusic://open">Ouvrir l'application</a>
          </div>
        </div>
        <nav className="ld-legal" aria-label="Informations légales">
          <a href="#/terms-of-service">Conditions d'utilisation</a>
          <a href="#/privacy-policy">Politique de confidentialité</a>
        </nav>
      </footer>
    </div>
  );
}
