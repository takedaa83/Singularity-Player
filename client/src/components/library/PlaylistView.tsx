import React, { useEffect, useState, useMemo } from 'react';
import { useParams } from 'react-router-dom';
import {
  ListMusic,
  Play,
  X,
  Share2,
  Globe,
  Lock,
  CheckSquare,
  Square,
  FolderPlus,
  Trash2,
  Download,
  Sparkles,
  Shuffle,
} from 'lucide-react';
import { useLibraryDB } from '../../hooks/useLibraryDB';
import { Track, Playlist } from '../../types';
import { TrackCard } from '../search/TrackCard';
import { usePlayerStore } from '../../stores/playerStore';
import { useGsapFadeIn } from '../../hooks/useGsap';
import { useToast } from '../../hooks/useToast';
import { useBatchStore } from '../../stores/batchStore';
import { AbstractPlaylistCover } from './AbstractPlaylistCover';
import { SharePlaylistModal } from './SharePlaylistModal';
import { AddToPlaylistModal } from './AddToPlaylistModal';
import { formatDuration } from '../../utils/formatDuration';

interface PlaylistViewProps {
  playlistId?: string;
  refreshTrigger: number;
  triggerRefresh: () => void;
}

export const PlaylistView: React.FC<PlaylistViewProps> = ({
  playlistId: propPlaylistId,
  refreshTrigger,
  triggerRefresh,
}) => {
  const { id: urlPlaylistId } = useParams<{ id: string }>();
  const playlistId = propPlaylistId || urlPlaylistId || '';
  const [playlist, setPlaylist] = useState<Playlist | null>(null);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [loading, setLoading] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [showBatchPlaylistModal, setShowBatchPlaylistModal] = useState(false);

  // Multi-select state
  const [isMultiSelectMode, setIsMultiSelectMode] = useState(false);
  const [selectedTrackIds, setSelectedTrackIds] = useState<Set<string>>(new Set());

  const {
    getAllPlaylists,
    getAllTracks,
    removeTrackFromPlaylist,
    savePlaylist,
  } = useLibraryDB();
  const setQueue = usePlayerStore((state) => state.setQueue);
  const { toast } = useToast();

  useEffect(() => {
    const loadPlaylistData = async () => {
      setLoading(true);
      try {
        const playlists = await getAllPlaylists();
        const pl = playlists.find((p) => p.id === playlistId) || null;
        setPlaylist(pl);

        if (pl) {
          const allTracks = await getAllTracks();
          const trackMap = new Map<string, Track>();
          for (const t of allTracks) trackMap.set(t.id, t);
          const plTracks: Track[] = [];
          for (const id of pl.trackIds) {
            const track = trackMap.get(id);
            if (track) plTracks.push(track);
          }
          setTracks(plTracks);
        } else {
          setTracks([]);
        }
      } catch (e) {
        console.error('Failed to load playlist:', e);
      } finally {
        setLoading(false);
      }
    };

    loadPlaylistData();
  }, [playlistId, refreshTrigger]);

  useGsapFadeIn('.playlist-track-item', tracks);

  const totalDuration = useMemo(
    () => tracks.reduce((sum, t) => sum + (t.duration || 0), 0),
    [tracks]
  );

  const handlePlayPlaylist = () => {
    if (tracks.length > 0) {
      setQueue(tracks, 0);
    }
  };

  const handleShufflePlayPlaylist = () => {
    if (tracks.length === 0) return;
    const shuffled = [...tracks];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    usePlayerStore.setState({ shuffle: true });
    setQueue(shuffled, 0);
    toast(`Shuffling "${playlist?.name || 'Playlist'}" (${shuffled.length} tracks)`, 'success');
  };

  const handleRemoveTrack = async (trackId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (confirm('Remove this track from the playlist?')) {
      await removeTrackFromPlaylist(playlistId, trackId);
      triggerRefresh();
    }
  };

  const handleToggleVisibility = async () => {
    if (!playlist) return;
    const newStatus = !playlist.isPublic;
    try {
      const updated: Playlist = {
        ...playlist,
        isPublic: newStatus,
        updatedAt: Date.now(),
      };
      await savePlaylist(updated);
      setPlaylist(updated);
      toast(
        newStatus ? 'Playlist is now Public' : 'Playlist is now Private',
        'success'
      );
    } catch (err) {
      console.error(err);
      toast('Failed to change visibility', 'error');
    }
  };

  const handleToggleSelect = (trackId: string) => {
    const updated = new Set(selectedTrackIds);
    if (updated.has(trackId)) {
      updated.delete(trackId);
    } else {
      updated.add(trackId);
    }
    setSelectedTrackIds(updated);
  };

  const handleToggleSelectAll = () => {
    if (selectedTrackIds.size === tracks.length) {
      setSelectedTrackIds(new Set());
    } else {
      setSelectedTrackIds(new Set(tracks.map((t) => t.id)));
    }
  };

  const handleDeleteSelected = async () => {
    if (!playlist) return;
    if (confirm(`Remove the ${selectedTrackIds.size} selected songs from "${playlist.name}"?`)) {
      for (const id of Array.from(selectedTrackIds)) {
        await removeTrackFromPlaylist(playlistId, id);
      }
      setSelectedTrackIds(new Set());
      setIsMultiSelectMode(false);
      triggerRefresh();
      toast('Removed selected songs from playlist', 'success');
    }
  };

  const handleBatchAddToPackager = () => {
    if (selectedTrackIds.size === 0) return;
    const batchStore = useBatchStore.getState();
    const sel = tracks.filter((t) => selectedTrackIds.has(t.id));
    batchStore.addTracks(sel);
    toast(`Added ${sel.length} tracks to Batch Packager`, 'success');
    setSelectedTrackIds(new Set());
    setIsMultiSelectMode(false);
  };

  const selectedTracks = useMemo(() => {
    return tracks.filter((t) => selectedTrackIds.has(t.id));
  }, [tracks, selectedTrackIds]);

  if (!playlist) {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-center text-slate-400">
        <ListMusic className="w-12 h-12 mb-3 text-slate-600" />
        <h3 className="text-base font-bold text-white">Playlist not found</h3>
        <p className="text-xs text-slate-500 mt-1">
          This playlist may have been deleted or moved.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6 text-white h-full overflow-y-auto pb-12">
      {/* ── Playlist Hero Header ── */}
      <div
        className="p-6 rounded-3xl flex flex-col sm:flex-row items-start sm:items-center gap-6 relative overflow-hidden transition-all"
        style={{
          background: 'linear-gradient(135deg, rgba(25, 29, 39, 0.95) 0%, rgba(14, 16, 22, 0.98) 100%)',
          border: '1px solid rgba(255, 255, 255, 0.08)',
          boxShadow: '0 20px 50px rgba(0, 0, 0, 0.6), inset 0 1px 0 rgba(255, 255, 255, 0.1)',
        }}
      >
        <div className="relative shrink-0 shadow-2xl rounded-2xl overflow-hidden">
          <AbstractPlaylistCover name={playlist.name} id={playlist.id} size="large" />
          <div
            className="absolute inset-0 rounded-2xl pointer-events-none"
            style={{ background: 'linear-gradient(180deg, rgba(255,255,255,0.12) 0%, transparent 60%)' }}
          />
        </div>

        <div className="flex flex-col gap-2 min-w-0 flex-1">
          <div className="flex items-center gap-2.5 flex-wrap">
            <span className="text-[10px] font-extrabold uppercase tracking-[0.16em] px-2.5 py-0.5 rounded-full bg-white/10 text-white border border-white/10">
              Playlist
            </span>

            {/* Public/Private Status Badge with click toggle */}
            <button
              onClick={handleToggleVisibility}
              className={`flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold transition-all border ${
                playlist.isPublic
                  ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400 hover:bg-emerald-500/25'
                  : 'bg-slate-500/15 border-slate-500/30 text-slate-300 hover:bg-slate-500/25'
              }`}
              title="Click to change playlist visibility"
            >
              {playlist.isPublic ? (
                <>
                  <Globe className="w-3 h-3 text-emerald-400" />
                  <span>Public</span>
                </>
              ) : (
                <>
                  <Lock className="w-3 h-3 text-slate-400" />
                  <span>Private</span>
                </>
              )}
            </button>
          </div>

          <h1 className="text-2xl sm:text-3xl font-black text-white tracking-tight truncate mt-1">
            {playlist.name}
          </h1>

          {playlist.description && (
            <p className="text-xs text-slate-400 line-clamp-2 max-w-xl">
              {playlist.description}
            </p>
          )}

          {/* Stats & Actions */}
          <div className="flex items-center gap-3 mt-3 flex-wrap">
            <span className="text-xs font-medium text-slate-400">
              {tracks.length} track{tracks.length !== 1 ? 's' : ''} • {formatDuration(totalDuration)}
            </span>

            <div className="flex items-center gap-2 ml-auto">
              {tracks.length > 0 && (
                <>
                  <button
                    onClick={handlePlayPlaylist}
                    className="flex items-center gap-2 px-4 sm:px-5 py-2.5 rounded-xl bg-primary hover:bg-primary-light text-white font-bold text-xs shadow-lg transition-all active:scale-95"
                    style={{ boxShadow: '0 4px 20px rgba(var(--primary-rgb), 0.4)' }}
                  >
                    <Play className="w-3.5 h-3.5 fill-white" />
                    <span>Play All</span>
                  </button>

                  <button
                    onClick={handleShufflePlayPlaylist}
                    className="flex items-center gap-2 px-3.5 sm:px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white font-bold text-xs border border-white/15 shadow-md transition-all active:scale-95"
                    title="Shuffle every song in this playlist and play"
                  >
                    <Shuffle className="w-3.5 h-3.5 text-amber-400" />
                    <span>Shuffle</span>
                  </button>
                </>
              )}

              {/* Share Playlist Button */}
              <button
                onClick={() => setShowShareModal(true)}
                className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-white font-semibold text-xs border border-white/10 transition-all active:scale-95"
              >
                <Share2 className="w-3.5 h-3.5 text-purple-400" />
                <span>Share</span>
              </button>

              {/* Multi-Select Toggle */}
              {tracks.length > 0 && (
                <button
                  onClick={() => {
                    setIsMultiSelectMode(!isMultiSelectMode);
                    setSelectedTrackIds(new Set());
                  }}
                  className={`flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-semibold border transition-all active:scale-95 ${
                    isMultiSelectMode
                      ? 'bg-white text-black border-white font-bold'
                      : 'bg-white/5 border-white/10 text-slate-400 hover:text-white hover:bg-white/10'
                  }`}
                >
                  {isMultiSelectMode ? <CheckSquare className="w-3.5 h-3.5" /> : <Square className="w-3.5 h-3.5" />}
                  <span>{isMultiSelectMode ? 'Cancel' : 'Select'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ── Multi-Select Batch Actions Bar ── */}
      {isMultiSelectMode && tracks.length > 0 && (
        <div
          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-2xl"
          style={{
            background: 'linear-gradient(135deg, rgba(255, 255, 255, 0.06) 0%, rgba(255, 255, 255, 0.02) 100%)',
            border: '1px solid rgba(255, 255, 255, 0.08)',
          }}
        >
          <div className="flex items-center gap-3">
            <input
              type="checkbox"
              checked={selectedTrackIds.size === tracks.length}
              onChange={handleToggleSelectAll}
              className="w-4 h-4 rounded border-slate-700 bg-neutral-800 text-primary cursor-pointer"
            />
            <span className="text-xs font-bold text-white">
              Selected ({selectedTrackIds.size} of {tracks.length})
            </span>
          </div>

          {selectedTrackIds.size > 0 && (
            <div className="flex items-center gap-2">
              <button
                onClick={() => setShowBatchPlaylistModal(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary hover:bg-primary-light text-white text-xs font-bold shadow-md transition-all active:scale-95"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                <span>Add to Playlist ({selectedTrackIds.size})</span>
              </button>

              <button
                onClick={handleBatchAddToPackager}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white text-black hover:bg-slate-200 text-xs font-bold shadow-md transition-all active:scale-95"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Packager ({selectedTrackIds.size})</span>
              </button>

              <button
                onClick={handleDeleteSelected}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-500/15 border border-red-500/30 text-red-400 hover:bg-red-500/25 text-xs font-bold transition-all active:scale-95"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Remove ({selectedTrackIds.size})</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* ── Playlist Tracks List ── */}
      {loading ? (
        <div className="flex flex-col gap-3">
          {[...Array(4)].map((_, idx) => (
            <div key={idx} className="h-16 w-full rounded-2xl shimmer" />
          ))}
        </div>
      ) : tracks.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <div className="w-16 h-16 rounded-2xl bg-white/[0.03] border border-white/[0.06] flex items-center justify-center text-slate-500 mb-4">
            <ListMusic className="w-8 h-8" />
          </div>
          <h3 className="text-base font-bold text-white mb-1">Playlist is Empty</h3>
          <p className="text-xs text-slate-400 max-w-sm">
            Right-click any song across search or library and choose "Add to Playlist" to populate this collection.
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {tracks.map((track) => (
            <div key={track.id} className="playlist-track-item relative group/pl-card">
              <TrackCard
                track={track}
                isMultiSelectMode={isMultiSelectMode}
                isSelected={selectedTrackIds.has(track.id)}
                onToggleSelect={() => handleToggleSelect(track.id)}
                refreshTrigger={triggerRefresh}
                onDeleteSuccess={triggerRefresh}
              />
              {!isMultiSelectMode && (
                <button
                  onClick={(e) => handleRemoveTrack(track.id, e)}
                  className="absolute right-20 top-4.5 p-1.5 rounded-lg bg-neutral-900/90 border border-white/10 hover:bg-red-500/20 text-slate-400 hover:text-red-400 opacity-0 group-hover/pl-card:opacity-100 transition-all z-10 shadow-md"
                  title="Remove from Playlist"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Share Playlist Modal */}
      {showShareModal && (
        <SharePlaylistModal
          isOpen={showShareModal}
          onClose={() => setShowShareModal(false)}
          playlist={playlist}
          tracks={tracks}
          onPlaylistUpdated={(updated) => {
            setPlaylist(updated);
            triggerRefresh();
          }}
        />
      )}

      {/* Batch Add to Another Playlist Modal */}
      {showBatchPlaylistModal && (
        <AddToPlaylistModal
          isOpen={showBatchPlaylistModal}
          onClose={() => setShowBatchPlaylistModal(false)}
          tracks={selectedTracks}
          onSuccess={() => {
            setSelectedTrackIds(new Set());
            setIsMultiSelectMode(false);
            triggerRefresh();
          }}
        />
      )}
    </div>
  );
};
export default PlaylistView;

