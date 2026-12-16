import { assessTravelOptions } from '../../../sdk/client.mjs';
import { useApp } from '../app';
import { useEffect, useState } from 'react';
import { Button, Money, Notice } from '../ui';
import { moneyInput, type Route, type Comparison } from './model';

export function RouteCosts({ plan, routes, name, select, disabled }: {
  plan: Comparison; routes: Route[]; name: (id: string) => string; select: (count: number, order?: string[]) => void; disabled: boolean;
}) {
  // Keep volunteered trip costs local to this comparison. No estimates go to
  // the account, catalog or receipt, and absent amounts are never free travel.
  const [amounts, setAmounts] = useState<Record<string,string>>({});
  const {api, dataMode} = useApp();
  const [zone, setZone] = useState('');
  const [rate, setRate] = useState('');
  const [hours, setHours] = useState('');
  type Observation = {origin_zone:string; store_ids:string[]; valid_until:string; distance_m:number; duration_s:number; kind:string; source:{provider:string; attribution:string}};
  const [quotes, setQuotes] = useState<Observation[]>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const expiry = quotes ? Math.min(...quotes.map(q => Date.parse(q.valid_until))) : 0;
  useEffect(() => {
    if (!quotes) return;
    const timer = setTimeout(() => {setQuotes(undefined); setFailed(true);}, Math.min(2147483647, Math.max(0,expiry-Date.now())));
    return () => clearTimeout(timer);
  }, [quotes, expiry]);
  const km = moneyInput(rate);
  const time = hours.trim() ? moneyInput(hours) : 0;
  const valid = (n:number|null): n is number => n !== null && Number.isSafeInteger(n) && n >= 0 && n <= 100000;
  async function lookup() {
    setBusy(true);
    setFailed(false);
    setQuotes(undefined);
    try {
      const rows = await Promise.all(routes.map(route => api.travel<Observation>({origin_zone:zone, store_ids:route.store_ids})));
      if (!rows.every((q,i) => q.origin_zone === zone && JSON.stringify(q.store_ids) === JSON.stringify(routes[i].store_ids)
        && (q.kind === 'verified_provider' || dataMode === 'fixture' && q.kind === 'synthetic_fixture')
        && Number.isFinite(Date.parse(q.valid_until)))) throw Error('scope');
      setQuotes(rows);
    } catch { setFailed(true); } finally { setBusy(false); }
  }
  const preferences = { agorotPerKm: km ?? 0, timeValuePerHour: time ?? 0 };
  const result = quotes && valid(km) && valid(time) && !disabled ?
    assessTravelOptions(plan,quotes,preferences) : null;
  const compared = result && "options" in result ? result.options as {store_ids:string[]; travelCostCents:number; timeValueCents:number; scoreCents:number}[] : undefined;
  if (routes.length < 2) return null;
  const options = routes.map(route => {
    const key = JSON.stringify(route.store_ids);
    const raw = amounts[key] ?? '';
    const cost = moneyInput(raw);
    const invalid = cost !== null && !Number.isSafeInteger(cost);
    const score = cost === null || invalid || route.effective_total_cents === null ? null : route.effective_total_cents + cost;
    return { route, key, raw, invalid, score, title: route.store_ids.map(name).join(' + ') };
  });
  const ranked = options.filter(row => row.score !== null)
    .sort((a,b) => a.score! - b.score! || a.route.stop_count - b.route.stop_count);
  const best = ranked.length === routes.length && !disabled ? ranked[0] : null;
  return <details className="shopping-route-basis">
    <summary>השוואה עם עלות נסיעה</summary>
    <div className="shopping-stack">
      <p className="subtle">הזינו אומדן נסיעה לכל אפשרות שמוצגת, ללא טרחה. אם אין עלות הזינו 0. השקלול כולל מוצרים, טרחה ונסיעה ואינו סכום לתשלום בקופה.</p>
      <details><summary>בדיקת מרחק וזמן הלוך ושוב</summary>
        <div className="shopping-stack">
          <label>קוד אזור מוצא ללא כתובת<input disabled={busy} value={zone} onChange={e=>{setZone(e.target.value);setQuotes(undefined);setFailed(false);}}/></label>
          <label>עלות לק״מ (₪)<input inputMode="decimal" value={rate} onChange={e=>setRate(e.target.value)}/></label>
          <label>שווי שעת נסיעה כהעדפה (₪, לא חובה)<input inputMode="decimal" value={hours} onChange={e=>setHours(e.target.value)}/></label>
          <p className="subtle">הבדיקה שולחת קוד אזור וסניפים בלבד. אין לכלול זמן נסיעה בטרחת העצירה. השקלול נפרד מהאומדן הידני.</p>
          <Button tone="secondary" disabled={busy || disabled || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(zone) || !valid(km) || !valid(time)} onClick={lookup}>בדיקת מסלולים</Button>
          {(failed || quotes && !compared) && <Notice>אין השוואת מסלולים תקפה. אפשר להזין אומדן ידני.</Notice>}
          {compared?.map(row => {
            const q = quotes!.find(value => JSON.stringify(value.store_ids) === JSON.stringify(row.store_ids))!;
            return <p key={JSON.stringify(row.store_ids)}>{row.store_ids.map(name).join(' + ')} · {q.distance_m/1000} ק״מ · {Math.ceil(q.duration_s/60)} דקות · {q.source.provider} {q.source.attribution}
              <br/>נסיעה <Money cents={row.travelCostCents}/> · העדפת זמן <Money cents={row.timeValueCents}/> · שקלול מסלול <Money cents={row.scoreCents}/></p>;
          })}
          {compared && <Button onClick={() => {
            if (Date.now() < expiry) select(compared[0].store_ids.length, compared[0].store_ids);
          }}>סקירת המסלול המשוקלל הזול מבין המוצגים</Button>}
        </div>
      </details>
      {options.map(({ key, raw, title, route, invalid, score }) => <div key={key}>
        <label>נסיעה ל{title} (₪)<input dir="ltr" inputMode="decimal" value={raw} aria-invalid={invalid}
          onChange={event => setAmounts({ ...amounts, [key]: event.target.value })}/></label>
        {invalid && <Notice tone="error">יש להזין סכום נסיעה תקין.</Notice>}
        <p className="subtle">מוצרים <Money cents={route.product_estimate_cents}/> · טרחה <Money cents={route.additional_stop_cost_cents}/></p>
        {score !== null && <strong>עלות משוקללת <Money cents={score}/></strong>}
      </div>)}
      {best ? <Button tone="secondary" onClick={() => select(best.route.stop_count)}>לסקירת האפשרות הזולה עם נסיעה מבין המוצגות · {best.title}</Button>
        : <Notice>אין דירוג מלא עם נסיעה. מחירי המוצרים מוצגים בנפרד.</Notice>}
    </div>
  </details>;
}
