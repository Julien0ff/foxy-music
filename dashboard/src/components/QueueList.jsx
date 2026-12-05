import { useState } from 'react';
import { ListMusic, Music, Shuffle, Trash2, X, History, RotateCcw, ListPlus, GripVertical, SkipForward } from 'lucide-react';

function Artwork({ url }) {
  return (
    <div className="queue-item-artwork">
      {url ? (
        <img src={url} alt="" className="queue-artwork-img" />
      ) : (
        <div className="queue-artwork-fallback">
          <Music size={14} color="var(--primary)" />
        </div>
      )}
    </div>
  );
}

function Requester({ user }) {
  if (!user) return null;
  return (
    <img
      className="queue-requester"
      src={user.avatar || 'https://cdn.discordapp.com/embed/avatars/0.png'}
      alt=""
      title={`Ajouté par ${user.username}`}
    />
  );
}

export default function QueueList({
  tracks, history = [], skipVotes, hasCurrentTrack, userId,
  onRemoveTrack, onClearQueue, onShuffleQueue, onMoveTrack, onReplay, onVoteSkip
}) {
  const [tab, setTab] = useState('queue');
  const [dragIndex, setDragIndex] = useState(null);
  const [overIndex, setOverIndex] = useState(null);

  const endDrag = () => { setDragIndex(null); setOverIndex(null); };
  const handleDrop = (index) => {
    if (dragIndex !== null && dragIndex !== index) onMoveTrack(dragIndex, index);
    endDrag();
  };

  const hasVoted = !!(skipVotes && userId && skipVotes.voters?.includes(userId));

  return (
    <div className="queue-container">
      <div className="queue-header">
        <div className="queue-tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'queue'} className={`queue-tab ${tab === 'queue' ? 'active' : ''}`} onClick={() => setTab('queue')}>
            <ListMusic size={16} /> File ({tracks.length})
          </button>
          <button role="tab" aria-selected={tab === 'history'} className={`queue-tab ${tab === 'history' ? 'active' : ''}`} onClick={() => setTab('history')}>
            <History size={16} /> Historique
          </button>
        </div>
        {tab === 'queue' && tracks.length > 0 && (
          <div className="queue-actions">
            <button className="queue-action-btn" onClick={onShuffleQueue} title="Mélanger la file d'attente">
              <Shuffle size={14} />
            </button>
            <button className="queue-action-btn clear-btn" onClick={onClearQueue} title="Vider la file d'attente">
              <Trash2 size={14} />
            </button>
          </div>
        )}
      </div>

      {hasCurrentTrack && (
        <button
          className={`queue-vote ${hasVoted ? 'voted' : ''}`}
          onClick={onVoteSkip}
          title="Le titre est passé quand plus de la moitié du salon a voté"
        >
          <SkipForward size={14} />
          <span>{hasVoted ? 'Vote enregistré' : 'Voter pour passer'}</span>
          {skipVotes && (
            <span className="queue-vote-count">
              {skipVotes.count}/{skipVotes.needed}
              <i style={{ '--p': Math.min(1, skipVotes.count / Math.max(1, skipVotes.needed)) }} />
            </span>
          )}
        </button>
      )}

      {tab === 'queue' ? (
        tracks.length === 0 ? (
          <div className="empty-queue">
            <p>La file d'attente est vide.</p>
            <p style={{ fontSize: '12px', marginTop: '10px' }}>Ajoute de la musique depuis Discord ou la recherche.</p>
          </div>
        ) : (
          <div className="queue-list">
            {tracks.map((track, index) => (
              <div
                key={`${track.url || track.title}-${index}`}
                className={`queue-item ${dragIndex === index ? 'is-dragging' : ''} ${overIndex === index && dragIndex !== index ? (dragIndex < index ? 'drop-after' : 'drop-before') : ''}`}
                style={{ animationDelay: `${Math.min(index, 12) * 0.04}s` }}
                draggable
                onDragStart={(e) => { setDragIndex(index); e.dataTransfer.effectAllowed = 'move'; }}
                onDragOver={(e) => { e.preventDefault(); if (overIndex !== index) setOverIndex(index); }}
                onDrop={(e) => { e.preventDefault(); handleDrop(index); }}
                onDragEnd={endDrag}
              >
                <div className="queue-grip" aria-hidden="true"><GripVertical size={14} /></div>
                <div className="queue-index">{index + 1}</div>
                <Artwork url={track.artworkUrl} />
                <div className="queue-item-info">
                  <div className="queue-item-title" title={track.title}>{track.title}</div>
                  {track.artist && <div className="queue-item-artist">{track.artist}</div>}
                </div>
                <Requester user={track.requestedBy} />
                <button className="queue-item-remove-btn" onClick={() => onRemoveTrack(index)} title="Retirer de la file d'attente">
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
        )
      ) : history.length === 0 ? (
        <div className="empty-queue">
          <p>Aucun titre joué pour l'instant.</p>
        </div>
      ) : (
        <div className="queue-list">
          {history.map((track, index) => (
            <div key={`${track.url || track.title}-${index}`} className="queue-item history-item">
              <Artwork url={track.artworkUrl} />
              <div className="queue-item-info">
                <div className="queue-item-title" title={track.title}>{track.title}</div>
                {track.artist && <div className="queue-item-artist">{track.artist}</div>}
              </div>
              <Requester user={track.requestedBy} />
              <div className="history-actions">
                <button className="queue-action-btn" onClick={() => onReplay(index, true)} title="Jouer ensuite">
                  <RotateCcw size={14} />
                </button>
                <button className="queue-action-btn" onClick={() => onReplay(index, false)} title="Ajouter à la fin de la file">
                  <ListPlus size={14} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
