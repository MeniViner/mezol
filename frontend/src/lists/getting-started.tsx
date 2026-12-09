import { useEffect, useState } from 'react';
import { useApp } from '../app';
import { Button, ButtonLink, Icon, Notice } from '../ui';

type Region = { id: string; label?: string; name?: string; display_name?: string };
type Store = { id: string | null; name?: string; address?: string; city?: string };
const regionLabel = (row: Region) => row.label ?? row.name ?? row.display_name ??
  (row.id === 'ashkelon' ? 'אשקלון' : row.id === 'demo-region' ? 'אזור לדוגמה' : row.id);

export function GettingStarted({ onClose }: { onClose: () => void }) {
  const { api, regions, setRegions, preferredStores, setPreferredStores, dataMode } = useApp();
  const region = regions[0] ?? '';
  const [options, setOptions] = useState<Region[]>([]);
  const [stores, setStores] = useState<Store[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingRegions, setLoadingRegions] = useState(true);
  const [loadingStores, setLoadingStores] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoadingRegions(true);
    setError('');
    api.catalog<{ regions: Region[] }>({ operation: 'regions', limit: 100 }, { signal: controller.signal })
      .then(reply => { if (!controller.signal.aborted) setOptions(reply.regions ?? []); })
      .catch(() => { if (!controller.signal.aborted) setError('לא הצלחנו לטעון את אזורי הקנייה. אפשר לנסות שוב.'); })
      .finally(() => { if (!controller.signal.aborted) setLoadingRegions(false); });
    return () => controller.abort();
  }, [api, retry]);

  useEffect(() => {
    const controller = new AbortController();
    setStores([]);
    setCursor(null);
    if (!region || !options.some(row => row.id === region)) return () => controller.abort();
    setLoadingStores(true);
    setError('');
    api.catalog<{ stores: Store[]; next_cursor: string | null }>({ operation: 'stores', regions: [region], limit: 64 }, { signal: controller.signal })
      .then(reply => {
        if (controller.signal.aborted) return;
        setStores((reply.stores ?? []).filter(row => Boolean(row.id)));
        setCursor(reply.next_cursor ?? null);
      })
      .catch(() => { if (!controller.signal.aborted) setError('לא הצלחנו לטעון את הסניפים באזור. אפשר לנסות שוב.'); })
      .finally(() => { if (!controller.signal.aborted) setLoadingStores(false); });
    return () => controller.abort();
  }, [api, region, options, retry]);

  const chosen = preferredStores.region === region ? preferredStores.ids : [];
  function chooseRegion(value: string) {
    setRegions(value ? [value] : []);
    setPreferredStores({ region: value, ids: [] });
  }
  function chooseStore(id: string, checked: boolean) {
    setPreferredStores({ region, ids: checked ? [...chosen, id] : chosen.filter(value => value !== id) });
  }
  async function moreStores() {
    if (!cursor || loadingStores) return;
    setLoadingStores(true);
    setError('');
    try {
      const reply = await api.catalog<{ stores: Store[]; next_cursor: string | null }>({ operation: 'stores', regions: [region], limit: 64, cursor });
      setStores(current => [...new Map([...current, ...reply.stores.filter(row => Boolean(row.id))].map(row => [row.id, row])).values()]);
      setCursor(reply.next_cursor ?? null);
    } catch { setError('לא הצלחנו לטעון סניפים נוספים. אפשר לנסות שוב.'); }
    finally { setLoadingStores(false); }
  }

  return <section className="mz-start" aria-labelledby="mz-start-title">
    <header className="mz-start-head">
      <div><span className="mz-tag mz-tag-green">מתחילים כאן</span><h2 id="mz-start-title">בואו נכין את הקנייה הראשונה</h2>
        <p className="subtle">בוחרים אזור וסניפים, מוסיפים מוצרים, ואז רואים השוואת מחירים.</p>
        <Button className="mz-start-primary" onClick={() => { onClose(); requestAnimationFrame(() => document.getElementById('mz-first-product')?.focus()); }}>
          <Icon name="add" /> להוסיף מוצר ראשון
        </Button></div>
      <Button tone="quiet" onClick={onClose} aria-label="סגירת מדריך ההתחלה">סגירה</Button>
    </header>
    <div className="mz-start-step">
      <span className="mz-start-number">1</span>
      <div className="mz-start-content"><h3>איפה קונים?</h3>
        <p>בחרו אזור קנייה. אין צורך לתת גישה למיקום המכשיר.</p>
        <label className="mz-list-stack-4">אזור קנייה
          <select className="mz-input" value={region} disabled={loadingRegions} onChange={event => chooseRegion(event.target.value)}>
            <option value="">בחירת עיר או אזור</option>
            {region && !options.some(row => row.id === region) && <option value={region}>{regionLabel({ id: region })}</option>}
            {options.map(row => <option key={row.id} value={row.id}>{regionLabel(row)}</option>)}
          </select>
        </label>
        {loadingRegions && <small role="status" className="subtle">טוענים אזורים…</small>}
      </div>
    </div>
    <div className="mz-start-step">
      <span className="mz-start-number">2</span>
      <div className="mz-start-content"><h3>באילו סופרים תרצו להשוות?</h3>
        <p>בחרו את הסניפים שמתאימים לכם. הבחירה תופיע בחיפוש ובהשוואת הקנייה במכשיר הזה.</p>
        {!region ? <p className="subtle">הסניפים יוצגו אחרי בחירת אזור.</p> : loadingStores && !stores.length ?
          <p role="status" className="subtle">טוענים סניפים…</p> : !stores.length ?
          <p className="subtle">אין סניפים מזוהים באזור הזה כרגע. אפשר עדיין להכין רשימה.</p> : <>
            <div className="mz-start-stores" role="group" aria-label="בחירת סניפים להשוואה">
              {stores.map(store => <label className="mz-choice-check" key={store.id}>
                <input type="checkbox" checked={chosen.includes(store.id!)} disabled={chosen.length >= 12 && !chosen.includes(store.id!)}
                  onChange={event => chooseStore(store.id!, event.target.checked)} />
                <span><strong>{store.name?.trim() || store.address?.trim() || 'סניף ללא שם'}</strong>
                  {store.address && <small className="subtle">{store.address}</small>}</span>
              </label>)}
            </div>
            {cursor && <Button tone="quiet" disabled={loadingStores} onClick={() => void moreStores()}>עוד סניפים</Button>}
            <small className="subtle">{chosen.length ? chosen.length === 1 ? 'סניף אחד נבחר' : `${chosen.length} סניפים נבחרו` : 'ללא בחירה נשווה את הסניפים הזמינים באזור.'}</small>
          </>}
      </div>
    </div>
    <div className="mz-start-step">
      <span className="mz-start-number">3</span>
      <div className="mz-start-content"><h3>מוסיפים את המוצר הראשון</h3>
        <p>אפשר לכתוב בשדה שמתחת למדריך, למשל „2 חלב”. לחיפוש אריזה מדויקת בקטלוג בחרו חיפוש מוצר, או סרקו ברקוד.</p>
        <div className="mz-start-actions">
          <Button onClick={() => { onClose(); requestAnimationFrame(() => document.getElementById('mz-first-product')?.focus()); }}><Icon name="edit" /> להקליד מוצר</Button>
          <ButtonLink to="/search" tone="secondary"><Icon name="search" /> חיפוש מוצר</ButtonLink>
          <ButtonLink to="/scan" tone="quiet"><Icon name="barcode_scanner" /> סריקת ברקוד</ButtonLink>
        </div>
        {dataMode === 'online' && <small className="subtle">המחירים הם אומדן לפי מחירונים זמינים, ואינם מאשרים מלאי בסניף.</small>}
      </div>
    </div>
    {error && <Notice tone="error">{error} <Button tone="quiet" onClick={() => setRetry(value => value + 1)}>ניסיון חוזר</Button></Notice>}
  </section>;
}
