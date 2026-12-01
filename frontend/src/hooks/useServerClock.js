import { useEffect, useState } from 'react';
import { getServerNowMs } from '../api/client.js';

export function useServerClock() {
  const [nowMs, setNowMs] = useState(() => getServerNowMs());

  useEffect(() => {
    const id = setInterval(() => {
      setNowMs(getServerNowMs());
    }, 1000);
    return () => clearInterval(id);
  }, []);

  return nowMs;
}
