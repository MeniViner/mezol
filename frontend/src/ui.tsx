import {
  useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode,
} from 'react';
import { Link, useLocation, type LinkProps } from 'react-router-dom';
import { useApp } from './app';

export function Icon({ name, filled = false }: { name: string; filled?: boolean }) {
  return <span aria-hidden="true" dir="ltr" className={'material-symbols-outlined icon' + (filled ? ' icon-filled' : '')}>{name}</span>;
}

type Tone = 'primary' | 'secondary' | 'quiet' | 'danger';

export function Button({ tone = 'primary', className = '', type = 'button', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone }) {
  return <button type={type} className={`button button-${tone} ${className}`} {...props} />;
}

export function ButtonLink({ tone = 'primary', className = '', ...props }: LinkProps & { tone?: Tone }) {
  return <Link className={`button button-${tone} ${className}`} {...props} />;
}

export function Page({ className = '', ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={`page ${className}`} {...props} />;
}

export function Card({ className = '', ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={`card ${className}`} {...props} />;
}

export function TopBar({ title, back, children, brand = false, titleAs: Title = 'strong' }: {
  title?: string; back?: string; children?: ReactNode; brand?: boolean; titleAs?: 'strong' | 'h1';
}) {
  const { dataMode, identity } = useApp();
  return (
    <header className="top-bar">
      <div className="top-bar-inner row">
        {back && <Link className="icon-button" to={back} aria-label="חזרה"><Icon name="arrow_forward" /></Link>}
        {brand && <Link className="wordmark" to="/" dir="ltr">MeZol</Link>}
        {title && <Title className="top-title"><bdi>{title}</bdi></Title>}
        {brand && dataMode !== 'fixture' && !identity && <span className="pill pill-guest">אורח מקומי</span>}
        {brand && dataMode === 'fixture' && <span className="pill">נתוני דוגמה</span>}
        <div className="grow" />
        {!brand && dataMode === 'fixture' && <span className="subtle fixture-label">נתוני דוגמה</span>}
        {children}
      </div>
    </header>
  );
}

const tabs = [
  { path: '/', label: 'בית', icon: 'home', active: /^\/$/ },
  { path: '/lists', label: 'רשימות', icon: 'list_alt', active: /^\/(lists?|add|clarify|scan|product)(\/|$)/ },
  { path: '/compare', label: 'השוואה', icon: 'compare_arrows', active: /^\/(compare|plan|review|shop|checkout|transition|summary|search)(\/|$)/ },
  { path: '/account', label: 'אישי', icon: 'person', active: /^\/(account|history|welcome)(\/|$)/ },
];

export function Navigation() {
  const { pathname } = useLocation();
  if (/^\/(welcome|add|clarify|scan|shop|checkout|transition|plan|review|summary|product)(\/|$)|^\/(account|lists)\//.test(pathname)) return null;
  return (
    <nav className="bottom-nav" aria-label="ניווט ראשי">
      <div className="nav-inner">
        {tabs.map(tab => {
          const selected = tab.active.test(pathname);
          return <Link key={tab.path} to={tab.path}
            className={selected ? 'nav-tab selected' : 'nav-tab'}
            aria-current={selected ? 'page' : undefined}>
            <Icon name={tab.icon} filled={selected} />
            <span>{tab.label}</span>
          </Link>;
        })}
      </div>
    </nav>
  );
}

const noticeIcon = { info: 'info', warning: 'warning', error: 'error', success: 'check_circle' };

export function Notice({ tone = 'info', children, className = '', ...props }: HTMLAttributes<HTMLDivElement> & { tone?: keyof typeof noticeIcon }) {
  return <div className={`notice notice-${tone} ${className}`} role={tone === 'error' ? 'alert' : undefined} {...props}>
    <Icon name={noticeIcon[tone]} /><div>{children}</div>
  </div>;
}

const money = new Intl.NumberFormat('he-IL', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

export function countLabel(count: number, singular: string, plural: string) {
  return count === 1 ? singular : `${count} ${plural}`;
}

export function Money({ cents, className }: { cents?: number | null; className?: string }) {
  return typeof cents === 'number' && Number.isSafeInteger(cents) && cents >= 0
    ? <bdi className={className} dir="ltr">₪{money.format(cents / 100)}</bdi>
    : <span className={className}>אין מחיר</span>;
}

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const trigger = document.activeElement;
    if (!element.open) element.showModal();
    return () => {
      const focus = document.activeElement;
      if (element.open) element.close();
      if ((focus === document.body || element.contains(focus)) && trigger instanceof HTMLElement && trigger.isConnected) {
        trigger.focus({ preventScroll: true });
      }
    };
  }, []);
  return <dialog className="sheet" ref={dialog} aria-labelledby={heading} onCancel={event => {
    event.preventDefault();
    onClose();
  }}>
    <div className="row sheet-heading">
      <h2 className="grow" id={heading}>{title}</h2>
      <button className="icon-button" type="button" aria-label="סגירה" onClick={onClose}><Icon name="close" /></button>
    </div>
    {children}
  </dialog>;
}

function categoryIcon(text: string) {
  if (/חלב|גבינ|יוגורט|dairy/u.test(text)) return 'grocery';
  if (/ביצ|egg/u.test(text)) return 'egg';
  if (/ירק|עגבני|מלפפון|פרי|produce/u.test(text)) return 'nutrition';
  if (/לחם|מאפ|bread/u.test(text)) return 'bakery_dining';
  if (/עוף|בשר|chicken|meat/u.test(text)) return 'restaurant';
  if (/משק|מים|קולה|drink/u.test(text)) return 'local_drink';
  if (/ניקוי|נייר|היגיינה|clean/u.test(text)) return 'home';
  return 'grocery';
}

export function ProductThumb({ name, category, image, className = '' }: {
  name: string; category?: string; image?: string | null; className?: string;
}) {
  const [failed, setFailed] = useState('');
  // Only the catalog's same-origin approved image files are eligible for display.
  let src: string | undefined;
  if (image) {
    try {
      const url = new URL(image, location.origin);
      if (url.origin === location.origin && url.pathname.startsWith('/api/catalog/v1/images/')) src = url.href;
    } catch { /* An invalid image has the same fallback as a missing image. */ }
  }
  return <span className={`product-thumb ${className}`}>
    {src && src !== failed
      ? <img src={src} alt={name} loading="lazy" onError={() => setFailed(src)} />
      : <Icon name={categoryIcon((category ?? '') + ' ' + name)} />}
  </span>;
}

export function errorMessage(error: unknown) {
  const { code, status } = (error ?? {}) as { code?: string; status?: number };
  if (code === 'identity_changed') return 'החשבון השתנה. יש לפתוח את המסך מחדש.';
  if (status === 401) return 'יש להתחבר שוב כדי להמשיך.';
  if (status === 403) return 'אין גישה לפעולה הזו.';
  if (status === 409 || code === 'local_conflict') return 'המידע השתנה בזמן העריכה. יש לעיין בגרסה החדשה ולנסות שוב.';
  if (status === 429) return 'יש עומס זמני. כדאי לנסות שוב בעוד רגע.';
  if (status === 0) return 'אין חיבור כרגע. כדאי לבדוק את הרשת ולנסות שוב.';
  if (code === 'data_mode_mismatch') return 'מקור המחירים אינו מתאים למצב החיבור.';
  if (code === 'move_unavailable') return 'העברה ישירה בין רשימות בחשבון אינה זמינה.';
  if (status === 507 || code === 'storage_unavailable' || error instanceof DOMException) return 'לא ניתן לשמור את השינוי. אפשר לפנות מקום ולנסות שוב.';
  return 'לא הצלחנו לבצע את הפעולה. אפשר לנסות שוב.';
}
