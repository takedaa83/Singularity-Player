import React, { useEffect, useState, memo } from 'react';
import { Play, Pause, Heart, Plus, ListPlus, Download, Trash2, Music, Radio, Loader2, MoreVertical } from 'lucide-react';
import { Track } from '../../types';
import { usePlayerStore } from '../../stores/playerStore';
import { useLibraryDB } from '../../hooks/useLibraryDB';
import { useToast } from '../../hooks/useToast';
import { useDownloadStore } from '../../stores/downloadStore';
import { useNavigate } from 'react-router-dom';
import { TrackContextMenu } from '../ui/TrackContextMenu';
import { AddToPlaylistModal } from '../library/AddToPlaylistModal';
import { useBatchStore } from '../../stores/batchStore';
import { api } from '../../utils/api';
import { formatDuration } from '../../utils/formatDuration';
import { PlaylistGenerator } from '../../services/playlistGenerator';

// Track already-prefetched video IDs across hover events (bounded LRU)
const hoveredPrefetchSet = new Set<string>();
function recordPrefetched(id: string) {
  if (hoveredPrefetchSet.size >= 300) {
    const oldest = hoveredPrefetchSet.values().next().value;
    if (oldest !== undefined) hoveredPrefetchSet.delete(oldest);
  }
  hoveredPrefetchSet.add(id);
}

interface TrackCardProps {
  track: Track;
  isMultiSelectMode?: boolean;
  isSelected?: boolean;
  onToggleSelect?: () => void;
  onDeleteSuccess?: () => void;
  refreshTrigger?: () => void;
}

export const TrackCard: React.FC<TrackCardProps> = memo(({
  track,
  isMultiSelectMode = false,
  isSelected = false,
  onToggleSelect,
  onDeleteSuccess,
  refreshTrigger
}) => {
  const isCurrent = usePlayerStore(state => state.currentTrack?.id === track.id);
  const isPlaying = usePlayerStore(state => state.isPlaying && state.currentTrack?.id === track.id);
  const isBuffering = usePlayerStore(state => state.isBuffering && state.currentTrack?.id === track.id);
  const liked = usePlayerStore(state => state.favorites?.includes(track.id) || false);

  const playTrack = usePlayerStore(state => state.playTrack);
  const addToQueue = usePlayerStore(state => state.addToQueue);
  const playNext = usePlayerStore(state => state.playNext);
  const setQueue = usePlayerStore(state => state.setQueue);
  const { toggleFavorite, deleteTrack } = useLibraryDB();
  const { toast } = useToast();
  const navigate = useNavigate();

  const cardRef = React.useRef<HTMLDivElement>(null);
  const [downloading] = useState(false);
  const [contextMenuPosition, setContextMenuPosition] = useState<{ top: number; left: number } | null>(null);
  const [showAddToPlaylist, setShowAddToPlaylist] = useState(false);

  const prefetchTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (prefetchTimeoutRef.current) {
        clearTimeout(prefetchTimeoutRef.current);
      }
    };
  }, []);

  const handlePlayClick = () => {
    if (isCurrent) {
      usePlayerStore.getState().setPlaying(!isPlaying);
    } else {
      playTrack(track);
    }
  };

  const handleFavoriteClick = async (e?: React.MouseEvent) => {
    if (e) {
      e.stopPropagation();
      e.preventDefault();
    }
    try {
      const nextState = await toggleFavorite(track.id);
      toast(nextState ? 'Added to favorites' : 'Removed from favorites', 'success');
    } catch (err) {
      console.error('Failed to toggle favorite:', err);
    }
    if (refreshTrigger) refreshTrigger();
  };

  const handleCreateSimilarPlaylist = async (e?: React.MouseEvent) => {
    if (e) {
      e.stopPropagation();
      e.preventDefault();
    }
    try {
      toast(`Generating song radio for "${track.title}"...`, 'info');
      const similarTracks = await PlaylistGenerator.generateSimilarTracks(track);
      
      if (similarTracks && similarTracks.length > 0) {
        setQueue(similarTracks, 0);
        toast(`Playing "${track.title}" Radio! (${similarTracks.length} tracks)`, 'success');
      } else {
        toast('Could not find similar tracks.', 'error');
      }
    } catch (err) {
      console.error('Failed to generate similar queue:', err);
      toast('Failed to generate similar queue', 'error');
    }
  };

  const handleDownloadClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    try {
      useDownloadStore.getState().enqueue(track);
      toast('Added to download queue', 'info');
    } catch (err) {
      console.error('Download enqueue failed:', err);
    }
  };

  const handleDeleteClick = async (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (confirm(`Remove "${track.title}" from your library?`)) {
      await deleteTrack(track.id);
      if (onDeleteSuccess) onDeleteSuccess();
    }
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    setContextMenuPosition({ top: e.clientY, left: e.clientX });
  };

  const handleAddToBatch = () => {
    const batchStore = useBatchStore.getState();
    batchStore.addTrack(track);
    toast('Added to Batch Packager', 'success');
  };

  const handleMouseEnter = () => {
    if (track.source === 'youtube' && track.videoId && !hoveredPrefetchSet.has(track.videoId)) {
      const vid = track.videoId;
      if (prefetchTimeoutRef.current) {
        clearTimeout(prefetchTimeoutRef.current);
      }
      prefetchTimeoutRef.current = setTimeout(() => {
        if (hoveredPrefetchSet.has(vid)) return;
        recordPrefetched(vid);
        api.ytPrefetch([vid]);
      }, 150);
    }
  };

  const handleMouseLeave = () => {
    if (prefetchTimeoutRef.current) {
      clearTimeout(prefetchTimeoutRef.current);
      prefetchTimeoutRef.current = null;
    }
  };



  // Source badge label
  const getSourceLabel = () => {
    switch (track.source) {
      case 'youtube': return 'YT';
      case 'deezer': return 'DZ';
      case 'itunes': return 'IT';
      case 'local': return 'LOCAL';
      case 'demo': return 'DEMO';
      default: return (track.source as string).toUpperCase();
    }
  };

  return (
    <>
      <div 
        ref={cardRef}
        onClick={isMultiSelectMode ? onToggleSelect : handlePlayClick}
        onContextMenu={handleContextMenu}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        className={`group flex items-center justify-between p-3 rounded-xl cursor-pointer border select-none transition-all duration-300 ${
          isCurrent 
            ? 'bg-gradient-to-r from-primary/15 via-primary/8 to-transparent border-primary/40 shadow-[0_4px_20px_rgba(0,0,0,0.3)] backdrop-blur-sm' 
            : isSelected
              ? 'bg-primary/10 border-primary/30'
              : 'bg-white/[0.02] hover:bg-white/[0.05] border-white/[0.06] hover:border-white/10 hover:shadow-lg'
        }`}
      >
        {/* 1. Track Info (Art + Title/Artist) */}
        <div className="flex items-center gap-4 truncate flex-1">
          {/* Multi-select Checkbox OR Play indicator */}
          {isMultiSelectMode ? (
            <div 
              onClick={(e) => { e.stopPropagation(); onToggleSelect?.(); }}
              className={`w-5 h-5 rounded-md border flex items-center justify-center transition-all ${
                isSelected 
                  ? 'bg-primary border-primary text-bg-primary font-bold' 
                  : 'border-text-disabled hover:border-text-primary'
              }`}
            >
              {isSelected && <span className="text-[10px]">✓</span>}
            </div>
          ) : (
            <div className="w-6 text-center text-xs text-text-tertiary group-hover:hidden flex items-center justify-center">
              {isCurrent && isBuffering ? (
                <Loader2 className="w-4 h-4 animate-spin text-primary" />
              ) : isCurrent && isPlaying ? (
                <div className="flex justify-center items-end gap-0.5 h-3.5 w-6">
                  <span className="w-0.5 h-3.5 bg-primary rounded-full animate-bounce [animation-delay:0.1s]" />
                  <span className="w-0.5 h-4.5 bg-primary rounded-full animate-bounce [animation-delay:0.3s]" />
                  <span className="w-0.5 h-2.5 bg-primary rounded-full animate-bounce [animation-delay:0.2s]" />
                </div>
              ) : (
                <span className="font-mono text-text-disabled">#</span>
              )}
            </div>
          )}

          {/* Hover play controls */}
          {!isMultiSelectMode && (
            <button
              onClick={(e) => { e.stopPropagation(); handlePlayClick(); }}
              className="w-6 justify-center items-center hidden group-hover:flex text-text-secondary hover:text-text-primary transition-transform active:scale-90"
            >
              {isCurrent && isBuffering ? (
                <Loader2 className="w-4 h-4 animate-spin text-primary" />
              ) : isCurrent && isPlaying ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current ml-0.5" />
              )}
            </button>
          )}

          {/* Artwork */}
          <div 
            className={`w-11 h-11 rounded-lg overflow-hidden bg-bg-tertiary border shrink-0 relative transition-transform duration-300 group-hover:scale-105 ${
              isCurrent ? 'border-primary/50 shadow-[0_4px_12px_rgba(0,0,0,0.5)]' : 'border-white/10'
            }`}
          >
            {api.coverUrl(track.coverArtUrl, track.videoId) ? (
              <img 
                src={api.coverUrl(track.coverArtUrl, track.videoId)!} 
                alt={track.title} 
                className="w-full h-full object-cover" 
                loading="lazy" 
                onError={(e) => {
                  const target = e.currentTarget;
                  if (track.videoId && target.src !== `https://i.ytimg.com/vi/${track.videoId}/hqdefault.jpg`) {
                    target.src = `https://i.ytimg.com/vi/${track.videoId}/hqdefault.jpg`;
                  }
                }}
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center bg-bg-tertiary">
                <Music className="w-4 h-4 text-text-disabled" />
              </div>
            )}
          </div>

          {/* Title & Artist */}
          <div className="flex flex-col truncate">
            <span className={`text-sm font-semibold truncate ${isCurrent ? 'text-primary' : 'text-text-primary group-hover:text-white'}`}>
              {track.title}
            </span>
            <div className="flex items-center gap-2 mt-0.5">
              <span 
                onClick={(e) => {
                  e.stopPropagation();
                  navigate(`/artist/${encodeURIComponent(track.artist)}`);
                }}
                className="text-xs text-text-tertiary hover:text-text-primary hover:underline cursor-pointer truncate"
              >
                {track.artist}
              </span>
              <span className="px-1.5 py-0.5 rounded bg-bg-surface text-[9px] font-mono text-text-secondary border border-border-primary">
                {getSourceLabel()}
              </span>
            </div>
          </div>
        </div>

        {/* 2. Metadata (Album + Duration + Actions) */}
        <div className="flex items-center gap-2 sm:gap-6 shrink-0 text-xs text-text-tertiary">
          <span 
            onClick={(e) => {
              e.stopPropagation();
              navigate(`/album/${encodeURIComponent(track.album)}?artist=${encodeURIComponent(track.artist)}`);
            }}
            className="hidden md:inline-block w-40 hover:text-text-primary hover:underline cursor-pointer truncate"
          >
            {track.album}
          </span>
          <span className="font-mono text-right text-[11px] sm:text-xs">{formatDuration(track.duration)}</span>

          {/* Desktop Action Buttons */}
          <div className="hidden md:flex items-center gap-1 ml-2">
            {/* Play Next */}
            <button
              onClick={(e) => { e.stopPropagation(); e.preventDefault(); playNext(track); toast('Will play next', 'info'); }}
              className="p-1.5 rounded hover:bg-text-primary/10 text-text-tertiary hover:text-text-primary transition-colors active:scale-90"
              title="Play Next"
            >
              <Plus className="w-4 h-4" />
            </button>

            {/* Add to Queue */}
            <button
              onClick={(e) => { e.stopPropagation(); e.preventDefault(); addToQueue(track); toast('Added to queue', 'info'); }}
              className="p-1.5 rounded hover:bg-text-primary/10 text-text-tertiary hover:text-text-primary transition-colors active:scale-90"
              title="Add to Play Queue"
            >
              <ListPlus className="w-4 h-4" />
            </button>

            {/* Start Song Radio */}
            <button
              onClick={handleCreateSimilarPlaylist}
              className="p-1.5 rounded hover:bg-text-primary/10 text-text-tertiary hover:text-text-primary transition-colors active:scale-90"
              title="Start Song Radio (Similar Tracks Mix)"
            >
              <Radio className="w-4 h-4" />
            </button>

            {/* Favorite toggle */}
            <button
              onClick={handleFavoriteClick}
              className={`p-1.5 rounded hover:bg-text-primary/10 transition-colors ${
                liked ? 'text-primary' : 'text-text-tertiary hover:text-text-primary'
              }`}
              title="Like / Favorite"
            >
              <Heart className={`w-4 h-4 ${liked ? 'fill-current' : ''}`} />
            </button>

            {/* Download button */}
            <button
              onClick={handleDownloadClick}
              disabled={downloading}
              className={`p-1.5 rounded hover:bg-text-primary/10 transition-colors ${
                downloading ? 'text-text-disabled cursor-wait' : 'text-text-tertiary hover:text-text-primary'
              }`}
              title={downloading ? 'Downloading...' : 'Download track'}
            >
              <Download className={`w-4 h-4 ${downloading ? 'animate-pulse' : ''}`} />
            </button>

            {/* Delete local file track button */}
            {track.source === 'local' && (
              <button
                onClick={handleDeleteClick}
                className="p-1.5 rounded hover:bg-text-primary/10 text-text-tertiary hover:text-red-400 transition-colors"
                title="Delete from Library"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>

          {/* Mobile 3-dot context menu trigger */}
          <button
            onClick={handleContextMenu}
            className="md:hidden p-2 rounded-lg text-neutral-400 active:text-white active:bg-white/10 transition-all"
            aria-label="More options"
          >
            <MoreVertical className="w-4 h-4" />
          </button>
        </div>
      </div>
      {contextMenuPosition && (
        <TrackContextMenu
          track={track}
          anchorPosition={contextMenuPosition}
          onClose={() => setContextMenuPosition(null)}
          onPlay={handlePlayClick}
          onAddToPlaylist={() => setShowAddToPlaylist(true)}
          onAddToQueue={() => { addToQueue(track); toast('Added to queue', 'info'); }}
          onPlayNext={() => { playNext(track); toast('Will play next', 'info'); }}
          onToggleFavorite={handleFavoriteClick}
          onDownload={async () => {
            try {
              useDownloadStore.getState().enqueue(track);
              toast('Added to download queue', 'info');
            } catch (err) {
              console.error('Download enqueue failed:', err);
            }
          }}
          onAddToBatch={handleAddToBatch}
          onDelete={track.source === 'local' ? handleDeleteClick : undefined}
          onGoToArtist={() => navigate(`/artist/${encodeURIComponent(track.artist)}`)}
          onGoToAlbum={() => navigate(`/album/${encodeURIComponent(track.album)}?artist=${encodeURIComponent(track.artist)}`)}
          isFavorite={liked}
          onCreateSimilarPlaylist={handleCreateSimilarPlaylist}
        />
      )}

      {showAddToPlaylist && (
        <AddToPlaylistModal
          isOpen={showAddToPlaylist}
          onClose={() => setShowAddToPlaylist(false)}
          tracks={[track]}
          onSuccess={() => {
            if (refreshTrigger) refreshTrigger();
          }}
        />
      )}
    </>
  );
});
TrackCard.displayName = 'TrackCard';
export default TrackCard;
