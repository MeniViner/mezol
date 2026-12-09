import { useEffect, useRef, useState } from 'react';
import { useApp } from '../app';
import { Button, Notice, Sheet } from '../ui';
import { nearbyRegion, regionLabel, type ShoppingRegion } from './nearby-region';

type Store = { id: string | null; name?: string; address?: string };
type StorePage = { stores: Store[]; next_cursor: string | null };
type LocationState = { status: 'locating' } | { status: 'message'; text: string } |
  { status: 'suggestion'; region: ShoppingRegion };

export function GettingStarted({ onClose }: { onClose: () => void }) {
  const { api, regions, setRegions, preferredStores, setPreferredStores, dataMode, online } = useApp();
  const region = regions[0] ?? '';
  const [options, setOptions] = useState<ShoppingRegion[]>([]);
  const [page, setPage] = useState<{ region: string; rows: Store[]; cursor: string | null }>();
  const [loadingRegions, setLoadingRegions] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [regionError, setRegionError] = useState('');
  const [storeError, setStoreError] = useState('');
  const [regionRetry, setRegionRetry] = useState(0);
  const [storeRetry, setStoreRetry] = useState(0);
  const [locationState, setLocationState] = useState<LocationState>();
  const positionRequest = useRef(0);
  const moreRequest = useRef<AbortController | null>(null);
  const available = options.find(row => row.id === region);
  const currentPage = page?.region === region ? page : undefined;
  const chosen = preferredStores.region === region ? preferredStores.ids : [];

  useEffect(() => () => { positionRequest.current += 1; }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoadingRegions(true);
    setRegionError('');
    api.catalog<{ regions: ShoppingRegion[] }>({ operation: 'regions', limit: 100 },
      { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) })
      .then(reply => { if (!controller.signal.aborted) setOptions(reply.regions ?? []); })
      .catch(() => { if (!controller.signal.aborted) setRegionError('טעינת האזורים נכשלה.'); })
      .finally(() => { if (!controller.signal.aborted) setLoadingRegions(false); });
    return () => controller.abort();
  }, [api, regionRetry, online]);

  useEffect(() => {
    if (!available) return;
    const controller = new AbortController();
    setPage(undefined);
    setLoadingMore(false);
    setStoreError('');
    api.catalog<StorePage>({ operation: 'stores', regions: [region], limit: 64 },
      { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) })
      .then(reply => {
        if (!controller.signal.aborted) setPage({ region, rows: reply.stores.filter(row => row.id), cursor: reply.next_cursor });
      })
      .catch(() => { if (!controller.signal.aborted) setStoreError('טעינת הסניפים נכשלה.'); });
    return () => {
      controller.abort();
      moreRequest.current?.abort();
    };
  }, [api, region, available, storeRetry, online]);

  function chooseRegion(value: string) {
    positionRequest.current += 1;
    setLocationState(undefined);
    if (value === region) return;
    setPage(undefined);
    setStoreError('');
    setLoadingMore(false);
    setRegions(value ? [value] : []);
    setPreferredStores({ region: value, ids: [] });
  }

  function locate() {
    if (!navigator.geolocation) {
      setLocationState({ status: 'message', text: 'המכשיר לא מאפשר גישה למיקום. אפשר לבחור עיר ידנית.' });
      return;
    }
    const request = ++positionRequest.current;
    setLocationState({ status: 'locating' });
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (request !== positionRequest.current) return;
      const suggestion = nearbyRegion(options, coords);
      if (suggestion) setLocationState({ status: 'suggestion', region: suggestion });
      else setLocationState({ status: 'message', text: coords.accuracy > 3000
        ? 'המיקום לא מדויק מספיק. אפשר לבחור עיר ידנית.'
        : 'לא מצאנו אזור קנייה עם מחירונים זמינים בקרבת המיקום. אפשר לבחור עיר אחרת או להמשיך לרשימה.' });
    }, error => {
      if (request !== positionRequest.current) return;
      setLocationState({ status: 'message', text: error.code === 1
        ? 'לא התקבלה הרשאת מיקום. אפשר לבחור עיר ידנית.'
        : 'לא הצלחנו לקבל את המיקום. אפשר לנסות שוב או לבחור עיר ידנית.' });
    }, { timeout: 9000, maximumAge: 0 });
  }

  async function moreStores() {
    if (!currentPage?.cursor || loadingMore) return;
    const controller = new AbortController();
    moreRequest.current = controller;
    setLoadingMore(true);
    setStoreError('');
    try {
      const reply = await api.catalog<StorePage>({ operation: 'stores', regions: [region], limit: 64, cursor: currentPage.cursor },
        { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) });
      if (controller.signal.aborted) return;
      const rows = [...new Map([...currentPage.rows, ...reply.stores.filter(row => row.id)].map(row => [row.id, row])).values()];
      setPage({ region, rows, cursor: reply.next_cursor });
    } catch { if (!controller.signal.aborted) setStoreError('טעינת סניפים נוספים נכשלה.'); }
    finally {
      if (moreRequest.current === controller) moreRequest.current = null;
      if (!controller.signal.aborted) setLoadingMore(false);
    }
  }

  return <Sheet title="אזור קנייה וסניפים" onClose={onClose}>
    <div className="mz-area-settings">
      {dataMode === 'online' && <div className="mz-list-stack-8">
        <Button tone="secondary" onClick={locate} disabled={loadingRegions || !!regionError || !options.length || locationState?.status === 'locating'}>
          {locationState?.status === 'locating' ? 'מזהים מיקום…' : 'זיהוי לפי המיקום שלי'}
        </Button>
        <small className="subtle">המיקום משמש לחיפוש באזור ונשאר במכשיר.</small>
        {locationState?.status === 'message' && <p className="subtle" role="status">{locationState.text}</p>}
        {locationState?.status === 'suggestion' && <div className="mz-area-suggestion">
          <p role="status">אזור קנייה קרוב עם מחירונים זמינים</p>
          <Button tone="secondary" onClick={() => chooseRegion(locationState.region.id)}>
            בחירה ב{regionLabel(locationState.region)}
          </Button>
        </div>}
      </div>}
      <label className="mz-list-stack-4">אזור קנייה
        <select className="mz-input" value={region} disabled={loadingRegions} onChange={event => chooseRegion(event.target.value)}>
          <option value="">בחירת עיר ידנית</option>
          {region && !available && <option value={region}>{regionLabel({ id: region })}</option>}
          {options.map(row => <option key={row.id} value={row.id}>{regionLabel(row)}</option>)}
        </select>
      </label>
      {loadingRegions && <p className="subtle" role="status">טוענים אזורי קנייה…</p>}
      {regionError && <Notice tone="error">{regionError} <Button tone="quiet" onClick={() => setRegionRetry(value => value + 1)}>ניסיון חוזר</Button></Notice>}
      {!loadingRegions && !regionError && !options.length && <p className="subtle">אין אזורים עם מחירונים זמינים כרגע.</p>}
      {available && !currentPage && !storeError && <p className="subtle" role="status">טוענים סניפים…</p>}
      {storeError && <Notice tone="error">{storeError} <Button tone="quiet" onClick={() => {
        if (currentPage) void moreStores();
        else setStoreRetry(value => value + 1);
      }}>ניסיון חוזר</Button></Notice>}
      {currentPage && (currentPage.rows.length ? <fieldset className="mz-area-branches">
        <legend>סניפים להשוואה</legend>
        {currentPage.rows.map(store => <label className="mz-choice-check" key={store.id}>
          <input type="checkbox" checked={chosen.includes(store.id!)} disabled={chosen.length >= 12 && !chosen.includes(store.id!)}
            onChange={event => setPreferredStores({ region, ids: event.target.checked ? [...chosen, store.id!] : chosen.filter(id => id !== store.id) })} />
          <span><strong>{store.name?.trim() || store.address?.trim() || 'סניף ללא שם'}</strong>
            {store.address && <small className="subtle">{store.address}</small>}</span>
        </label>)}
        {currentPage.cursor && <Button tone="quiet" disabled={loadingMore} onClick={() => void moreStores()}>עוד סניפים</Button>}
        <p className="subtle" role="status">{chosen.length === 1 ? 'סניף אחד נבחר' : chosen.length > 1 ?
          `${chosen.length} סניפים נבחרו` : 'אפשר להשאיר פתוח ולהשוות בין הסניפים הזמינים בעיר.'}</p>
      </fieldset> : <p className="subtle">אין סניפים עם מחירונים זמינים בעיר הזאת כרגע.</p>)}
      <Button onClick={onClose}>חזרה לרשימה</Button>
    </div>
  </Sheet>;
}
