import React, { useState, useEffect, useRef } from 'react';
import {
  Dialog,
  DialogContent,
  IconButton,
  Typography,
} from '@mui/material';
import {
  X,
  Share2,
  Copy,
  Check,
  Globe,
  Lock,
  FileJson,
  Music,
} from 'lucide-react';
import { Playlist, Track } from '../../types';
import { useLibraryDB } from '../../hooks/useLibraryDB';
import { useToast } from '../../hooks/useToast';
import { AbstractPlaylistCover } from './AbstractPlaylistCover';
import { formatDuration } from '../../utils/formatDuration';

interface SharePlaylistModalProps {
  isOpen: boolean;
  onClose: () => void;
  playlist: Playlist;
  tracks: Track[];
  onPlaylistUpdated?: (updated: Playlist) => void;
}

export const SharePlaylistModal: React.FC<SharePlaylistModalProps> = ({
  isOpen,
  onClose,
  playlist,
  tracks,
  onPlaylistUpdated,
}) => {
  const { savePlaylist } = useLibraryDB();
  const { toast } = useToast();

  const [isPublic, setIsPublic] = useState(playlist.isPublic ?? false);
  const [copied, setCopied] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setIsPublic(playlist.isPublic ?? false);
  }, [playlist.id, playlist.isPublic]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const totalDurationSeconds = tracks.reduce((acc, t) => acc + (t.duration || 0), 0);

  // Generate share code / HashRouter-compatible URL
  const shareCode = playlist.shareCode || playlist.id.slice(0, 8).toUpperCase();
  const shareUrl = `${window.location.origin}/#/playlist/${encodeURIComponent(playlist.id)}`;

  const handleToggleVisibility = async () => {
    setIsUpdating(true);
    const newStatus = !isPublic;
    try {
      const updated: Playlist = {
        ...playlist,
        isPublic: newStatus,
        shareCode: playlist.shareCode || shareCode,
        updatedAt: Date.now(),
      };
      await savePlaylist(updated);
      setIsPublic(newStatus);
      if (onPlaylistUpdated) onPlaylistUpdated(updated);
      toast(
        newStatus ? 'Playlist visibility set to Public 🌐' : 'Playlist visibility set to Private 🔒',
        'success'
      );
    } catch (err) {
      console.error('Failed to update playlist visibility:', err);
      toast('Failed to change visibility', 'error');
    } finally {
      setIsUpdating(false);
    }
  };

  const handleCopyLink = () => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(shareUrl)
        .then(() => {
          setCopied(true);
          toast('Share link copied to clipboard!', 'success');
          if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
          copyTimerRef.current = window.setTimeout(() => setCopied(false), 2500);
        })
        .catch(() => {
          toast('Failed to copy link to clipboard', 'error');
        });
    } else {
      toast('Clipboard not available', 'error');
    }
  };

  const handleExportJSON = () => {
    try {
      const exportData = {
        version: '1.0',
        type: 'singularity_playlist',
        exportedAt: Date.now(),
        playlist: {
          ...playlist,
          isPublic,
        },
        tracks,
      };

      const blob = new Blob([JSON.stringify(exportData, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${playlist.name.replace(/[^a-z0-9_-]/gi, '_')}_playlist.json`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10000);
      toast('Playlist exported as JSON', 'success');
    } catch (err) {
      console.error('Export JSON failed:', err);
      toast('Failed to export playlist', 'error');
    }
  };

  const handleExportM3U = () => {
    try {
      let m3uContent = '#EXTM3U\n';
      for (const track of tracks) {
        m3uContent += `#EXTINF:${Math.round(track.duration || 0)},${track.artist} - ${track.title}\n`;
        m3uContent += `${track.streamUrl || track.filePath || ''}\n`;
      }

      const blob = new Blob([m3uContent], { type: 'audio/x-mpegurl' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${playlist.name.replace(/[^a-z0-9_-]/gi, '_')}.m3u`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10000);
      toast('Playlist exported as M3U file', 'success');
    } catch (err) {
      console.error('Export M3U failed:', err);
      toast('Failed to export M3U playlist', 'error');
    }
  };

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
            <Share2 className="w-4.5 h-4.5" />
          </div>
          <div>
            <Typography variant="h6" sx={{ fontWeight: 800, fontSize: 16, color: '#ffffff', lineHeight: 1.2 }}>
              Share Playlist
            </Typography>
            <Typography variant="caption" sx={{ color: 'rgba(148, 163, 184, 0.7)', fontSize: 11 }}>
              Manage visibility & export your collection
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

      <DialogContent sx={{ p: 6, display: 'flex', flexDirection: 'column', gap: 3.5 }}>
        {/* Playlist Card Preview */}
        <div
          className="p-4 rounded-2xl flex items-center gap-4 relative overflow-hidden"
          style={{
            background: 'linear-gradient(135deg, rgba(255, 255, 255, 0.05) 0%, rgba(255, 255, 255, 0.02) 100%)',
            border: '1px solid rgba(255, 255, 255, 0.08)',
            boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.06)',
          }}
        >
          <AbstractPlaylistCover name={playlist.name} id={playlist.id} size="medium" />
          <div className="flex flex-col min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-sm font-bold text-white truncate">{playlist.name}</span>
              {isPublic ? (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center gap-1 shrink-0">
                  <Globe className="w-2.5 h-2.5" /> Public
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-500/15 border border-slate-500/30 text-slate-400 flex items-center gap-1 shrink-0">
                  <Lock className="w-2.5 h-2.5" /> Private
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 truncate mt-0.5">
              {playlist.description || 'Custom playlist'}
            </p>
            <div className="flex items-center gap-3 text-[11px] text-slate-400 mt-2 font-medium">
              <span>{tracks.length} songs</span>
              <span>•</span>
              <span>{formatDuration(totalDurationSeconds)}</span>
              <span>•</span>
              <span className="font-mono text-slate-400">Code: {shareCode}</span>
            </div>
          </div>
        </div>

        {/* Visibility Setting Card */}
        <div
          className="p-4 rounded-2xl flex items-center justify-between gap-4"
          style={{
            background: 'rgba(255, 255, 255, 0.025)',
            border: '1px solid rgba(255, 255, 255, 0.06)',
          }}
        >
          <div className="flex items-center gap-3">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center border transition-all ${
                isPublic
                  ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                  : 'bg-white/5 text-slate-400 border-white/10'
              }`}
            >
              {isPublic ? <Globe className="w-5 h-5" /> : <Lock className="w-5 h-5" />}
            </div>
            <div>
              <p className="text-xs font-bold text-white">
                {isPublic ? 'Public Playlist 🌐' : 'Private Playlist 🔒'}
              </p>
              <p className="text-[11px] text-slate-400">
                {isPublic
                  ? 'Anyone with the share link or code can discover and listen.'
                  : 'Only accessible and visible on this local player device.'}
              </p>
            </div>
          </div>

          <button
            onClick={handleToggleVisibility}
            disabled={isUpdating}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 active:scale-95 border ${
              isPublic
                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/30'
                : 'bg-white/10 text-white border-white/15 hover:bg-white/20'
            }`}
          >
            {isPublic ? 'Make Private' : 'Make Public'}
          </button>
        </div>

        {/* Share Link Box */}
        <div className="flex flex-col gap-1.5">
          <label className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
            Share Link
          </label>
          <div
            className="flex items-center gap-2 p-2 rounded-xl"
            style={{
              background: 'rgba(0, 0, 0, 0.4)',
              border: '1px solid rgba(255, 255, 255, 0.08)',
            }}
          >
            <input
              type="text"
              readOnly
              value={shareUrl}
              className="bg-transparent border-none outline-none text-xs text-slate-300 px-2 flex-1 font-mono select-all"
            />
            <button
              onClick={handleCopyLink}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all shrink-0 active:scale-95 ${
                copied
                  ? 'bg-emerald-500 text-black shadow-md'
                  : 'bg-primary hover:bg-primary-light text-white shadow-md'
              }`}
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>Copied!</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy Link</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Export Options */}
        <div className="flex flex-col gap-2 pt-1 border-t border-white/[0.04]">
          <span className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
            Export Playlist
          </span>
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={handleExportJSON}
              className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-xs font-semibold text-slate-300 hover:text-white transition-all group"
              style={{
                background: 'rgba(255, 255, 255, 0.03)',
                border: '1px solid rgba(255, 255, 255, 0.06)',
              }}
            >
              <FileJson className="w-4 h-4 text-purple-400 group-hover:scale-110 transition-transform" />
              <span>Export JSON Package</span>
            </button>

            <button
              onClick={handleExportM3U}
              className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-xs font-semibold text-slate-300 hover:text-white transition-all group"
              style={{
                background: 'rgba(255, 255, 255, 0.03)',
                border: '1px solid rgba(255, 255, 255, 0.06)',
              }}
            >
              <Music className="w-4 h-4 text-cyan-400 group-hover:scale-110 transition-transform" />
              <span>Export M3U File</span>
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
