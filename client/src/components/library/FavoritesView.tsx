import React, { useEffect, useState } from 'react';
import { Heart, Play, Shuffle } from 'lucide-react';
import { useLibraryDB } from '../../hooks/useLibraryDB';
import { Track } from '../../types';
import { TrackCard } from '../search/TrackCard';
import { useGsapFadeIn } from '../../hooks/useGsap';
import { usePlayerStore } from '../../stores/playerStore';
import { useToast } from '../../hooks/useToast';

interface FavoritesViewProps {
  refreshTrigger: number;
  triggerRefresh: () => void;
}

export const FavoritesView: React.FC<FavoritesViewProps> = ({ refreshTrigger, triggerRefresh }) => {
  const [favoriteTracks, setFavoriteTracks] = useState<Track[]>([]);
  const [loading, setLoading] = useState(false);
  const { getAllFavorites, getAllTracks } = useLibraryDB();
  const setQueue = usePlayerStore(state => state.setQueue);
  const { toast } = useToast();

  useEffect(() => {
    const loadFavorites = async () => {
      setLoading(true);
      try {
        const [favIds, allTracks] = await Promise.all([getAllFavorites(), getAllTracks()]);
        const trackMap = new Map<string, Track>();
        for (const t of allTracks) trackMap.set(t.id, t);

        // Maintain insertion order from favIds in O(T + F)
        const sortedFavTracks: Track[] = [];
        for (const id of favIds) {
          const track = trackMap.get(id);
          if (track) sortedFavTracks.push(track);
        }

        setFavoriteTracks(sortedFavTracks);
      } catch (e) {
        console.error('Failed to load favorites:', e);
      } finally {
        setLoading(false);
      }
    };
    loadFavorites();
  }, [refreshTrigger]);

  useGsapFadeIn('.favorite-track-item', favoriteTracks);

  const handlePlayAll = () => {
    if (favoriteTracks.length > 0) {
      setQueue(favoriteTracks, 0);
      toast(`Playing ${favoriteTracks.length} favorite tracks`, 'success');
    }
  };

  const handleShuffleAll = () => {
    if (favoriteTracks.length > 0) {
      const shuffled = [...favoriteTracks];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      usePlayerStore.setState({ shuffle: true });
      setQueue(shuffled, 0);
      toast(`Shuffling ${shuffled.length} favorite tracks`, 'success');
    }
  };

  return (
    <div className="flex flex-col gap-6 text-white h-full overflow-y-auto pb-10">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2.5">
            <Heart className="w-5.5 h-5.5 text-pink-500 fill-pink-500" />
            <h2 className="text-xl font-bold tracking-wide">Favorites</h2>
          </div>
          <p className="text-xs text-neutral-400">
            Your collection of loved tracks ({favoriteTracks.length} track{favoriteTracks.length !== 1 ? 's' : ''})
          </p>
        </div>

        {favoriteTracks.length > 0 && (
          <div className="flex items-center gap-2">
            <button
              onClick={handlePlayAll}
              className="flex items-center gap-2 px-4 py-2 rounded-xl bg-primary hover:bg-primary-light text-white font-bold text-xs shadow-lg transition-all active:scale-95"
            >
              <Play className="w-3.5 h-3.5 fill-white" />
              <span>Play All</span>
            </button>
            <button
              onClick={handleShuffleAll}
              className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white font-bold text-xs border border-white/15 shadow-md transition-all active:scale-95"
              title="Shuffle all favorites"
            >
              <Shuffle className="w-3.5 h-3.5 text-amber-400" />
              <span>Shuffle</span>
            </button>
          </div>
        )}
      </div>

      {/* Tracks List */}
      {loading ? (
        <div className="flex flex-col gap-3">
          {[...Array(3)].map((_, idx) => (
            <div key={idx} className="h-16 w-full rounded-2xl shimmer" />
          ))}
        </div>
      ) : favoriteTracks.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <div className="w-16 h-16 rounded-full bg-pink-500/10 border border-pink-500/20 flex items-center justify-center mb-4">
            <Heart className="w-8 h-8 text-pink-500" />
          </div>
          <h3 className="text-md font-bold mb-1">No Favorites Yet</h3>
          <p className="text-xs text-neutral-400 max-w-sm">
            Click the heart icon on any search result or uploaded file to store them in your favorites list.
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {favoriteTracks.map(track => (
            <div key={track.id} className="favorite-track-item">
              <TrackCard 
                track={track} 
                refreshTrigger={triggerRefresh}
                onDeleteSuccess={triggerRefresh}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
export default FavoritesView;
