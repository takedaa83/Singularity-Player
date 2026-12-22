import React, { useEffect, useState, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Upload, ListMusic } from 'lucide-react';
import { api } from '../../utils/api';
import { parseExternalPlaylist } from '../../utils/playlistParser';
import { useLibraryDB } from '../../hooks/useLibraryDB';
import { useToast } from '../../hooks/useToast';
import { Track, Playlist } from '../../types';

const AUDIO_EXT_RE = /\.(mp3|flac|wav|m4a|ogg|opus|aac|webm)$/i;
const PLAYLIST_EXT_RE = /\.(m3u8?|pls)$/i;

interface GlobalDropOverlayProps {
  onImported: () => void;
}

export const GlobalDropOverlay: React.FC<GlobalDropOverlayProps> = ({ onImported }) => {
  const [isDragging, setIsDragging] = useState(false);
  const dragDepthRef = useRef(0);
  const { saveTrack, savePlaylist, getAllTracks } = useLibraryDB();
  const { toast } = useToast();

  useEffect(() => {
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types || []).includes('Files');

    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setIsDragging(true);
    };
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
    };
    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setIsDragging(false);
    };
    const onDrop = async (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepthRef.current = 0;
      setIsDragging(false);

      const files = Array.from(e.dataTransfer?.files || []);
      if (files.length === 0) return;

      const audioFiles = files.filter((f) => f.type.startsWith('audio/') || AUDIO_EXT_RE.test(f.name));
      const playlistFiles = files.filter((f) => PLAYLIST_EXT_RE.test(f.name));

      if (audioFiles.length === 0 && playlistFiles.length === 0) {
        toast('Drop audio files (.mp3, .flac, .m4a, .wav, .opus) or playlists (.m3u, .m3u8, .pls).', 'info');
        return;
      }

      if (audioFiles.length > 0) {
        toast(`Uploading ${audioFiles.length} audio file${audioFiles.length > 1 ? 's' : ''}...`, 'info');
        let uploaded = 0;
        try {
          const formData = new FormData();
          audioFiles.forEach((f) => formData.append('files', f));
          const res = await api.upload(formData);
          const tracks = Array.isArray(res?.tracks) ? res.tracks : [];
          for (const t of tracks) {
            await saveTrack(t as Track);
            uploaded += 1;
          }
        } catch (err) {
          console.warn('[GlobalDrop] Failed upload:', err);
        }
        if (uploaded > 0) {
          toast(`Added ${uploaded} track${uploaded > 1 ? 's' : ''} to your library.`, 'success');
          onImported();
        } else {
          toast('Upload failed. Ensure the local server is running.', 'error');
        }
      }

      if (playlistFiles.length > 0) {
        const existingTracks = await getAllTracks();
        let importedPlaylists = 0;
        for (const plFile of playlistFiles) {
          try {
            const text = await plFile.text();
            const parsed = parseExternalPlaylist(plFile.name, text);
            if (parsed.entries.length === 0) continue;

            const trackIds: string[] = [];
            for (const entry of parsed.entries) {
              const titleLower = entry.title.toLowerCase();
              const artistLower = entry.artist.toLowerCase();
              const match = existingTracks.find(
                (t) =>
                  t.title.toLowerCase() === titleLower &&
                  (artistLower === 'unknown artist' || t.artist.toLowerCase().includes(artistLower))
              );
              if (match) {
                trackIds.push(match.id);
              } else if (/^https?:\/\//i.test(entry.urlOrPath)) {
                const newTrack: Track = {
                  id: `m3u-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                  title: entry.title,
                  artist: entry.artist,
                  album: parsed.name,
                  genre: '',
                  year: null,
                  trackNumber: null,
                  duration: entry.duration,
                  bitrate: null,
                  sampleRate: null,
                  fileSize: 0,
                  mimeType: 'audio/mpeg',
                  coverArtUrl: null,
                  source: 'local',
                  streamUrl: entry.urlOrPath,
                  filePath: null,
                  addedAt: Date.now(),
                };
                await saveTrack(newTrack);
                existingTracks.push(newTrack);
                trackIds.push(newTrack.id);
              }
            }

            const newPlaylist: Playlist = {
              id: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              name: parsed.name,
              description: `Imported from ${plFile.name} (${parsed.entries.length} entries)`,
              coverUrl: null,
              trackIds,
              createdAt: Date.now(),
            };
            await savePlaylist(newPlaylist);
            importedPlaylists += 1;
          } catch (err) {
            console.warn('[GlobalDrop] Failed playlist import:', plFile.name, err);
          }
        }
        if (importedPlaylists > 0) {
          toast(`Imported ${importedPlaylists} playlist${importedPlaylists > 1 ? 's' : ''}.`, 'success');
          onImported();
        }
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [saveTrack, savePlaylist, getAllTracks, toast, onImported]);

  return (
    <AnimatePresence>
      {isDragging && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          className="fixed inset-0 z-[120] bg-[#0a0b0f]/82 backdrop-blur-md flex items-center justify-center p-8 pointer-events-none"
        >
          <div className="w-full max-w-lg rounded-3xl border-2 border-dashed border-[var(--primary)]/70 bg-[var(--primary)]/[0.06] px-8 py-14 flex flex-col items-center text-center gap-4">
            <div className="flex items-center gap-3 text-[var(--primary)]">
              <Upload className="w-8 h-8" />
              <ListMusic className="w-8 h-8 opacity-80" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-white">Drop to Import</h2>
              <p className="text-xs text-slate-300 mt-1">
                Audio files (.mp3, .flac, .m4a, .wav, .opus) or playlists (.m3u, .m3u8, .pls)
              </p>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
