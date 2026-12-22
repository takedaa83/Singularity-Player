import React from 'react';
import { Menu, MenuItem, ListItemIcon, ListItemText, Divider } from '@mui/material';
import { Play, ListPlus, Plus, Heart, Download, Trash2, User, Disc, Package, Radio, FolderPlus } from 'lucide-react';
import { Track } from '../../types';
import { tokens } from '../../theme/muiTheme';

interface TrackContextMenuProps {
  track: Track | null;
  anchorPosition: { top: number; left: number } | null;
  onClose: () => void;
  onPlay?: () => void;
  onAddToQueue?: () => void;
  onPlayNext?: () => void;
  onAddToPlaylist?: () => void;
  onToggleFavorite?: () => void;
  onDownload?: () => void;
  onAddToBatch?: () => void;
  onDelete?: () => void;
  onGoToArtist?: () => void;
  onGoToAlbum?: () => void;
  isFavorite?: boolean;
  onCreateSimilarPlaylist?: () => void;
}

export const TrackContextMenu: React.FC<TrackContextMenuProps> = ({
  track,
  anchorPosition,
  onClose,
  onPlay,
  onAddToQueue,
  onPlayNext,
  onAddToPlaylist,
  onToggleFavorite,
  onDownload,
  onAddToBatch,
  onDelete,
  onGoToArtist,
  onGoToAlbum,
  isFavorite,
  onCreateSimilarPlaylist,
}) => {
  if (!track || !anchorPosition) return null;

  return (
    <Menu
      open={Boolean(anchorPosition)}
      onClose={onClose}
      anchorReference="anchorPosition"
      anchorPosition={anchorPosition || undefined}
      slotProps={{
        paper: {
          sx: {
            minWidth: 220,
            py: 1,
            px: 0.5,
            background: 'linear-gradient(180deg, rgba(20, 23, 31, 0.98) 0%, rgba(12, 14, 20, 0.99) 100%)',
            backdropFilter: 'blur(30px)',
            border: '1px solid rgba(255, 255, 255, 0.1)',
            borderRadius: '16px',
            boxShadow: '0 20px 50px rgba(0, 0, 0, 0.8), inset 0 1px 0 rgba(255, 255, 255, 0.1)',
            '& .MuiMenuItem-root': {
              borderRadius: '10px',
              mx: 0.5,
              my: 0.25,
              py: 1,
              px: 1.5,
              fontSize: '12.5px',
              fontWeight: 500,
              color: 'rgba(241, 245, 249, 0.9)',
              transition: 'all 0.18s cubic-bezier(0.16, 1, 0.3, 1)',
              '&:hover': {
                backgroundColor: 'rgba(255, 255, 255, 0.08)',
                color: '#ffffff',
                transform: 'translateX(2px)',
              },
            },
          },
        },
      }}
    >
      {onPlay && (
        <MenuItem onClick={(e) => { e.stopPropagation(); onPlay(); onClose(); }}>
          <ListItemIcon sx={{ minWidth: 28 }}>
            <Play size={15} color="var(--primary)" />
          </ListItemIcon>
          <ListItemText slotProps={{ primary: { sx: { fontSize: 12.5, fontWeight: 600 } } }}>
            Play Now
          </ListItemText>
        </MenuItem>
      )}

      {onAddToPlaylist && (
        <MenuItem onClick={(e) => { e.stopPropagation(); onAddToPlaylist(); onClose(); }}>
          <ListItemIcon sx={{ minWidth: 28 }}>
            <FolderPlus size={15} color="#38bdf8" />
          </ListItemIcon>
          <ListItemText slotProps={{ primary: { sx: { fontSize: 12.5, fontWeight: 600 } } }}>
            Add to Playlist...
          </ListItemText>
        </MenuItem>
      )}

      {onAddToQueue && (
        <MenuItem onClick={(e) => { e.stopPropagation(); onAddToQueue(); onClose(); }}>
          <ListItemIcon sx={{ minWidth: 28 }}>
            <ListPlus size={15} color="rgba(148, 163, 184, 0.8)" />
          </ListItemIcon>
          <ListItemText slotProps={{ primary: { sx: { fontSize: 12.5 } } }}>
            Add to Queue
          </ListItemText>
        </MenuItem>
      )}

      {onPlayNext && (
        <MenuItem onClick={(e) => { e.stopPropagation(); onPlayNext(); onClose(); }}>
          <ListItemIcon sx={{ minWidth: 28 }}>
            <Plus size={15} color="rgba(148, 163, 184, 0.8)" />
          </ListItemIcon>
          <ListItemText slotProps={{ primary: { sx: { fontSize: 12.5 } } }}>
            Play Next
          </ListItemText>
        </MenuItem>
      )}

      {onCreateSimilarPlaylist && (
        <MenuItem onClick={(e) => { e.stopPropagation(); onCreateSimilarPlaylist(); onClose(); }}>
          <ListItemIcon sx={{ minWidth: 28 }}>
            <Radio size={15} color="#a855f7" />
          </ListItemIcon>
          <ListItemText slotProps={{ primary: { sx: { fontSize: 12.5 } } }}>
            Start Song Radio
          </ListItemText>
        </MenuItem>
      )}

      <Divider sx={{ my: 0.5, borderColor: 'rgba(255, 255, 255, 0.06)' }} />

      {onToggleFavorite && (
        <MenuItem onClick={(e) => { e.stopPropagation(); onToggleFavorite(); onClose(); }}>
          <ListItemIcon sx={{ minWidth: 28 }}>
            <Heart
              size={15}
              color={isFavorite ? '#fa2d55' : 'rgba(148, 163, 184, 0.8)'}
              fill={isFavorite ? '#fa2d55' : 'none'}
            />
          </ListItemIcon>
          <ListItemText slotProps={{ primary: { sx: { fontSize: 12.5 } } }}>
            {isFavorite ? 'Remove from Favorites' : 'Add to Favorites'}
          </ListItemText>
        </MenuItem>
      )}

      {onDownload && (
        <MenuItem onClick={(e) => { e.stopPropagation(); onDownload(); onClose(); }}>
          <ListItemIcon sx={{ minWidth: 28 }}>
            <Download size={15} color="rgba(148, 163, 184, 0.8)" />
          </ListItemIcon>
          <ListItemText slotProps={{ primary: { sx: { fontSize: 12.5 } } }}>
            Download Track
          </ListItemText>
        </MenuItem>
      )}

      {onAddToBatch && (
        <MenuItem onClick={(e) => { e.stopPropagation(); onAddToBatch(); onClose(); }}>
          <ListItemIcon sx={{ minWidth: 28 }}>
            <Package size={15} color="rgba(148, 163, 184, 0.8)" />
          </ListItemIcon>
          <ListItemText slotProps={{ primary: { sx: { fontSize: 12.5 } } }}>
            Add to Batch Packager
          </ListItemText>
        </MenuItem>
      )}

      <Divider sx={{ my: 0.5, borderColor: 'rgba(255, 255, 255, 0.06)' }} />

      {onGoToArtist && (
        <MenuItem onClick={(e) => { e.stopPropagation(); onGoToArtist(); onClose(); }}>
          <ListItemIcon sx={{ minWidth: 28 }}>
            <User size={15} color="rgba(148, 163, 184, 0.8)" />
          </ListItemIcon>
          <ListItemText slotProps={{ primary: { sx: { fontSize: 12.5 } } }}>
            Go to Artist
          </ListItemText>
        </MenuItem>
      )}

      {onGoToAlbum && (
        <MenuItem onClick={(e) => { e.stopPropagation(); onGoToAlbum(); onClose(); }}>
          <ListItemIcon sx={{ minWidth: 28 }}>
            <Disc size={15} color="rgba(148, 163, 184, 0.8)" />
          </ListItemIcon>
          <ListItemText slotProps={{ primary: { sx: { fontSize: 12.5 } } }}>
            Go to Album
          </ListItemText>
        </MenuItem>
      )}

      {onDelete && (
        <>
          <Divider sx={{ my: 0.5, borderColor: 'rgba(255, 255, 255, 0.06)' }} />
          <MenuItem onClick={(e) => { e.stopPropagation(); onDelete(); onClose(); }}>
            <ListItemIcon sx={{ minWidth: 28 }}>
              <Trash2 size={15} color="#ef4444" />
            </ListItemIcon>
            <ListItemText
              slotProps={{ primary: { sx: { fontSize: 12.5, color: '#ef4444' } } }}
            >
              Delete from Library
            </ListItemText>
          </MenuItem>
        </>
      )}
    </Menu>
  );
};
