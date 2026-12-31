import { useState } from 'react';
import { Film } from 'lucide-react';

interface PosterProps {
  pic?: string;
  name?: string;
  className?: string;
}

/** 海报图：懒加载 + 加载失败时给出占位，不依赖 referer。 */
export default function Poster({ pic, name, className }: PosterProps): React.JSX.Element {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const showImage = Boolean(pic) && !failed;
  return (
    <div className={`poster ${className ?? ''}`}>
      {showImage ? (
        <>
          {!loaded && <div className="poster-skeleton" />}
          <img
            src={pic}
            alt={name ?? ''}
            loading="lazy"
            referrerPolicy="no-referrer"
            onLoad={() => setLoaded(true)}
            onError={() => setFailed(true)}
            style={{ opacity: loaded ? 1 : 0 }}
          />
        </>
      ) : (
        <div className="poster-fallback">
          <Film size={28} />
          <span>{name ? name.slice(0, 6) : '暂无封面'}</span>
        </div>
      )}
    </div>
  );
}
