import React, { useState, useEffect, useMemo } from 'react';
import {
  Dialog,
  DialogContent,
  IconButton,
  Typography,
  Tooltip,
} from '@mui/material';
import {
  X,
  Plus,
  Search,
  Check,
  Music,
  Lock,
  Globe,
  FolderPlus,
  Sparkles,
} from 'lucide-react';
import { Track, Playlist } from '../../types';
import { useLibraryDB } from '../../hooks/useLibraryDB';
import { useToast } from '../../hooks/useToast';
import { AbstractPlaylistCover } from './AbstractPlaylistCover';
import { api } from '../../utils/api';

interface AddToPlaylistModalProps {
  isOpen: boolean;
  onClose: () => void;
  tracks: Track[];
  onSuccess?: (playlistName: string, count: number) => void;
}

export const AddToPlaylistModal: React.FC<AddToPlaylistModalProps> = ({
  isOpen,
  onClose,
  tracks,
  onSuccess,
}) => {
  const { getAllPlaylists, savePlaylist, saveTracksBulk } = useLibraryDB();
  const { toast } = useToast();

  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [newPlaylistDesc, setNewPlaylistDesc] = useState('');
  const [newPlaylistIsPublic, setNewPlaylistIsPublic] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Load playlists on open
  useEffect(() => {
    if (!isOpen) {
      setSearchQuery('');
      setShowCreateForm(false);
      setNewPlaylistName('');
      setNewPlaylistDesc('');
      setNewPlaylistIsPublic(false);
      return;
    }

    let cancelled = false;
    const loadData = async () => {
      setLoading(true);
      try {
        const data = await getAllPlaylists();
        if (!cancelled) setPlaylists(data);
      } catch (err) {
        console.error('Failed to load playlists:', err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    loadData();
    return () => {
      cancelled = true;
    };
  }, [isOpen, getAllPlaylists]);

  const playlistTrackSets = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const pl of playlists) {
      map.set(pl.id, new Set(pl.trackIds || []));
    }
    return map;
  }, [playlists]);

  // Filter playlists
  const filteredPlaylists = useMemo(() => {
    if (!searchQuery.trim()) return playlists;
    const q = searchQuery.toLowerCase().trim();
    return playlists.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.description && p.description.toLowerCase().includes(q))
    );
  }, [playlists, searchQuery]);

  // Add selected track(s) to a playlist
  const handleAddToPlaylist = async (playlist: Playlist) => {
    if (tracks.length === 0) return;
    setIsSubmitting(true);

    try {
      // 1. Ensure all tracks exist in the local tracks DB
      await saveTracksBulk(tracks);

      // 2. Add track IDs to playlist (deduplicated)
      const existingTrackIds = new Set(playlist.trackIds || []);
      const newTrackIdsToAdd = tracks.filter((t) => !existingTrackIds.has(t.id)).map((t) => t.id);

      if (newTrackIdsToAdd.length === 0) {
        toast(`All selected song(s) are already in "${playlist.name}"`, 'info');
        setIsSubmitting(false);
        onClose();
        return;
      }

      const updatedPlaylist: Playlist = {
        ...playlist,
        trackIds: [...(playlist.trackIds || []), ...newTrackIdsToAdd],
        updatedAt: Date.now(),
      };

      await savePlaylist(updatedPlaylist);

      const addedCount = newTrackIdsToAdd.length;
      toast(
        `Added ${addedCount} song${addedCount > 1 ? 's' : ''} to "${playlist.name}"`,
        'success'
      );

      if (onSuccess) {
        onSuccess(playlist.name, addedCount);
      }

      onClose();
    } catch (err) {
      console.error('Failed to add tracks to playlist:', err);
      toast('Failed to add songs to playlist', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Create new playlist and add tracks immediately
  const handleCreateAndAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPlaylistName.trim()) {
      toast('Please enter a playlist name', 'info');
      return;
    }

    setIsSubmitting(true);
    try {
      // 1. Save tracks into DB
      if (tracks.length > 0) {
        await saveTracksBulk(tracks);
      }

      const trackIds = tracks.map((t) => t.id);
      const newId = crypto.randomUUID
        ? crypto.randomUUID()
        : Math.random().toString(36).substring(2, 10);

      const newPlaylist: Playlist = {
        id: newId,
        name: newPlaylistName.trim(),
        description: newPlaylistDesc.trim() || 'Custom user playlist',
        coverUrl: tracks[0]?.coverArtUrl || null,
        trackIds,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        isPublic: newPlaylistIsPublic,
        shareCode: Math.random().toString(36).substring(2, 8).toUpperCase(),
      };

      await savePlaylist(newPlaylist);

      toast(
        `Created "${newPlaylist.name}" with ${tracks.length} song${tracks.length !== 1 ? 's' : ''}!`,
        'success'
      );

      if (onSuccess) {
        onSuccess(newPlaylist.name, tracks.length);
      }

      onClose();
    } catch (err) {
      console.error('Failed to create playlist:', err);
      toast('Failed to create playlist', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const previewTrack = tracks.length === 1 ? tracks[0] : null;

  return (
    <Dialog
      open={isOpen}
      onClose={onClose}
      maxWidth="sm"
      fullWidth
      slotProps={{
        paper: {
          sx: {
            background: 'linear-gradient(180deg, #13161f 0%, #0c0e14 100%)',
            borderRadius: '20px',
            border: '1px solid rgba(255, 255, 255, 0.1)',
            boxShadow: '0 24px 60px rgba(0, 0, 0, 0.8), 0 0 1px 1px rgba(255, 255, 255, 0.08)',
            color: '#ffffff',
            overflow: 'hidden',
            m: 2,
          },
        },
      }}
    >
      {/* Header */}
      <div
        className="flex items-center justify-between px-6 py-4.5 border-b border-white/[0.06]"
        style={{
          background: 'linear-gradient(90deg, rgba(255,255,255,0.03) 0%, transparent 100%)',
        }}
      >
        <div className="flex items-center gap-3">
          <div
            className="w-9 h-9 rounded-xl flex items-center justify-center bg-primary/15 text-primary border border-primary/25"
            style={{ boxShadow: '0 0 16px rgba(var(--primary-rgb), 0.2)' }}
          >
            <FolderPlus className="w-4.5 h-4.5" />
          </div>
          <div>
            <Typography variant="h6" sx={{ fontWeight: 800, fontSize: 16, color: '#ffffff', lineHeight: 1.2 }}>
              Add to Playlist
            </Typography>
            <Typography variant="caption" sx={{ color: 'rgba(148, 163, 184, 0.7)', fontSize: 11 }}>
              {tracks.length === 1
                ? `1 song selected`
                : `${tracks.length} songs selected`}
            </Typography>
          </div>
        </div>

        <IconButton
          onClick={onClose}
          size="small"
          aria-label="Close"
          sx={{
            color: 'rgba(148, 163, 184, 0.6)',
            '&:hover': { color: '#ffffff', bgcolor: 'rgba(255, 255, 255, 0.08)' },
          }}
        >
          <X className="w-4.5 h-4.5" />
        </IconButton>
      </div>

      <DialogContent sx={{ p: 0 }}>
        {/* Track Preview Banner */}
        {previewTrack && (
          <div className="px-6 py-3 bg-white/[0.02] border-b border-white/[0.04] flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg overflow-hidden shrink-0 bg-neutral-900 border border-white/10 relative">
              {api.coverUrl(previewTrack.coverArtUrl, previewTrack.videoId) ? (
                <img
                  src={api.coverUrl(previewTrack.coverArtUrl, previewTrack.videoId)!}
                  alt={previewTrack.title}
                  decoding="async"
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-slate-500">
                  <Music className="w-4 h-4" />
                </div>
              )}
            </div>
            <div className="truncate flex-1">
              <p className="text-xs font-bold text-white truncate">{previewTrack.title}</p>
              <p className="text-[11px] text-slate-400 truncate">{previewTrack.artist}</p>
            </div>
          </div>
        )}

        {/* Multi-track summary banner */}
        {!previewTrack && tracks.length > 1 && (
          <div className="px-6 py-3 bg-primary/5 border-b border-primary/15 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-primary" />
              <span className="text-xs font-semibold text-white">
                Adding {tracks.length} tracks in bulk
              </span>
            </div>
            <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-primary/20 text-primary border border-primary/30">
              Batch Mode
            </span>
          </div>
        )}

        {/* Search Bar & Create Toggle */}
        <div className="p-4 flex items-center gap-2.5">
          <div
            className="flex-1 flex items-center gap-2 px-3 py-2 rounded-xl text-xs transition-all"
            style={{
              background: 'rgba(255, 255, 255, 0.04)',
              border: '1px solid rgba(255, 255, 255, 0.08)',
            }}
          >
            <Search className="w-3.5 h-3.5 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search your playlists..."
              className="bg-transparent border-none outline-none text-white text-xs w-full placeholder-slate-500"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          <button
            onClick={() => setShowCreateForm(!showCreateForm)}
            className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all shrink-0 active:scale-95 ${
              showCreateForm
                ? 'bg-white text-black font-bold shadow-md'
                : 'bg-primary/20 text-primary hover:bg-primary/30 border border-primary/30'
            }`}
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{showCreateForm ? 'Cancel' : 'New'}</span>
          </button>
        </div>

        {/* Create Playlist Inline Form */}
        {showCreateForm && (
          <form
            onSubmit={handleCreateAndAdd}
            className="mx-4 mb-4 p-4 rounded-2xl flex flex-col gap-3 transition-all"
            style={{
              background: 'linear-gradient(135deg, rgba(255, 255, 255, 0.06) 0%, rgba(255, 255, 255, 0.02) 100%)',
              border: '1px solid rgba(255, 255, 255, 0.1)',
              boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.08)',
            }}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-white tracking-wide">
                Create New Playlist
              </span>
              {/* Public/Private visibility pill */}
              <button
                type="button"
                onClick={() => setNewPlaylistIsPublic(!newPlaylistIsPublic)}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold transition-all border ${
                  newPlaylistIsPublic
                    ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
                    : 'bg-white/5 border-white/10 text-slate-400 hover:text-white'
                }`}
              >
                {newPlaylistIsPublic ? (
                  <>
                    <Globe className="w-3 h-3 text-emerald-400" />
                    <span>Public 🌐</span>
                  </>
                ) : (
                  <>
                    <Lock className="w-3 h-3 text-slate-400" />
                    <span>Private 🔒</span>
                  </>
                )}
              </button>
            </div>

            <input
              type="text"
              autoFocus
              value={newPlaylistName}
              onChange={(e) => setNewPlaylistName(e.target.value)}
              placeholder="Playlist name (e.g. Late Night Drives)..."
              required
              className="w-full px-3 py-2 rounded-xl text-xs text-white placeholder-slate-500 outline-none transition-all"
              style={{
                background: 'rgba(0, 0, 0, 0.4)',
                border: '1px solid rgba(255, 255, 255, 0.12)',
              }}
            />

            <input
              type="text"
              value={newPlaylistDesc}
              onChange={(e) => setNewPlaylistDesc(e.target.value)}
              placeholder="Description (optional)..."
              className="w-full px-3 py-1.5 rounded-xl text-xs text-white placeholder-slate-500 outline-none transition-all"
              style={{
                background: 'rgba(0, 0, 0, 0.3)',
                border: '1px solid rgba(255, 255, 255, 0.08)',
              }}
            />

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowCreateForm(false)}
                className="px-3 py-1.5 rounded-lg text-xs text-slate-400 hover:text-white transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmitting || !newPlaylistName.trim()}
                className="flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-primary hover:bg-primary-light text-white font-bold text-xs shadow-lg transition-all active:scale-95 disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Create & Add</span>
              </button>
            </div>
          </form>
        )}

        {/* Playlist List */}
        <div className="px-4 pb-4 max-h-[320px] overflow-y-auto flex flex-col gap-1.5">
          {loading ? (
            <div className="flex flex-col gap-2 py-4">
              {[...Array(4)].map((_, idx) => (
                <div key={idx} className="h-12 w-full rounded-xl shimmer" />
              ))}
            </div>
          ) : filteredPlaylists.length === 0 ? (
            <div className="py-12 flex flex-col items-center justify-center text-center">
              <div className="w-12 h-12 rounded-2xl bg-white/[0.03] border border-white/[0.06] flex items-center justify-center text-slate-500 mb-3">
                <FolderPlus className="w-6 h-6" />
              </div>
              <p className="text-xs font-semibold text-slate-300">
                {searchQuery ? 'No matching playlists found' : 'No playlists yet'}
              </p>
              <p className="text-[11px] text-slate-500 mt-1 max-w-xs">
                {searchQuery
                  ? 'Try a different search term or create a new playlist above.'
                  : 'Click "+ New" above to create your first playlist.'}
              </p>
            </div>
          ) : (
            filteredPlaylists.map((pl) => {
              const idSet = playlistTrackSets.get(pl.id);
              const allSelectedAlreadyAdded =
                tracks.length > 0 &&
                tracks.every((t) => idSet?.has(t.id));

              return (
                <button
                  key={pl.id}
                  onClick={() => handleAddToPlaylist(pl)}
                  disabled={isSubmitting}
                  className={`w-full group flex items-center justify-between p-2.5 rounded-xl transition-all text-left active:scale-[0.99] ${
                    allSelectedAlreadyAdded
                      ? 'bg-white/[0.02] border border-white/[0.04] opacity-80'
                      : 'bg-white/[0.03] hover:bg-white/[0.07] border border-white/[0.06] hover:border-white/[0.12] hover:shadow-lg'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <AbstractPlaylistCover name={pl.name} id={pl.id} size="small" />
                    <div className="truncate">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-white group-hover:text-primary transition-colors truncate">
                          {pl.name}
                        </span>
                        {pl.isPublic ? (
                          <Tooltip title="Public Playlist" arrow>
                            <Globe className="w-3 h-3 text-emerald-400 shrink-0" />
                          </Tooltip>
                        ) : (
                          <Tooltip title="Private Playlist" arrow>
                            <Lock className="w-3 h-3 text-slate-500 shrink-0" />
                          </Tooltip>
                        )}
                      </div>
                      <span className="text-[10px] text-slate-400">
                        {pl.trackIds?.length || 0} song{(pl.trackIds?.length || 0) !== 1 ? 's' : ''}
                      </span>
                    </div>
                  </div>

                  <div className="shrink-0 ml-2">
                    {allSelectedAlreadyAdded ? (
                      <span className="flex items-center gap-1 text-[11px] font-semibold text-emerald-400 px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/20">
                        <Check className="w-3 h-3" /> Added
                      </span>
                    ) : (
                      <span className="text-[11px] font-semibold text-slate-400 group-hover:text-white px-2.5 py-1 rounded-lg bg-white/5 group-hover:bg-primary group-hover:text-white transition-all">
                        + Add
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};
