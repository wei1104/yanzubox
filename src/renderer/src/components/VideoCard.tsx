import type { VideoItem } from '@shared/types';
import Poster from './Poster';

interface VideoCardProps {
  item: VideoItem;
  onClick: (item: VideoItem) => void;
  badge?: string;
}

export default function VideoCard({ item, onClick, badge }: VideoCardProps): React.JSX.Element {
  return (
    <button type="button" className="video-card" onClick={() => onClick(item)} title={item.vod_name}>
      <div className="video-card-poster">
        <Poster pic={item.vod_pic} name={item.vod_name} />
        {item.vod_remarks && <span className="badge badge-remarks">{item.vod_remarks}</span>}
        {badge && <span className="badge badge-source">{badge}</span>}
      </div>
      <div className="video-card-name">{item.vod_name}</div>
      <div className="video-card-meta">
        {[item.vod_year, item.type_name, item.sourceName].filter(Boolean).join(' · ') || '\u00A0'}
      </div>
    </button>
  );
}
