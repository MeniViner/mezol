import { useState } from 'react';
import { Button, Money, Notice } from '../ui';
import { moneyInput, type Route } from './model';

export function RouteCosts({ routes, name, select, disabled }: {
  routes: Route[]; name: (id: string) => string; select: (count: number) => void; disabled: boolean;
}) {
  // Keep volunteered trip costs local to this comparison. No estimates go to
  // the account, catalog or receipt, and absent amounts are never free travel.
  const [amounts, setAmounts] = useState<Record<string,string>>({});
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
