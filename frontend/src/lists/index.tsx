import { useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Home, Library, ListDetail } from './lists';
import { Composer, Clarifications } from './composer';
import { Barcode, Discovery, ProductDetails } from './discovery';
import { Notice } from '../ui';
import { ListSyncNotice } from './list-sync-notice';
import './lists.css';

export default function ListsFeature() {
  const { pathname, search, state } = useLocation();
  const params = new URLSearchParams(search);
  const target = params.get('target') || undefined;
  const need = params.get('need') || undefined;
  const [message, setMessage] = useState('');
  let screen;
  if (pathname === '/') screen = <Home announce={setMessage} />;
  else if (pathname === '/lists') screen = <Library announce={setMessage} />;
  else if (pathname === '/list') screen = <ListDetail key={target ?? 'active'} target={target} announce={setMessage} />;
  else if (pathname.startsWith('/lists/')) {
    const id = pathname.slice('/lists/'.length);
    screen = <ListDetail key={id} target={id} template announce={setMessage} />;
  } else if (pathname === '/add') screen = <Composer key={target ?? 'active'} target={target} initial={typeof state?.text === 'string' ? state.text : ''} announce={setMessage} />;
  else if (pathname === '/clarify') screen = <Clarifications target={target} />;
  else if (pathname === '/search') screen = <Discovery key={search} target={target} needId={need} initial={params.get('q') || ''} announce={setMessage} />;
  else if (pathname === '/scan') screen = <Barcode target={target} needId={need} announce={setMessage} />;
  else if (pathname.startsWith('/product/')) screen = <ProductDetails key={pathname + search} id={pathname.slice('/product/'.length)} target={target} needId={need} announce={setMessage} />;
  else screen = <Notice tone="warning">המסך המבוקש לא נמצא.</Notice>;
  return <>
    {/^\/(?:$|lists?(?:\/|$)|add$|clarify$)/.test(pathname) && <ListSyncNotice />}
    {screen}
    <span className="sr-only" role="status">{message}</span>
  </>;
}
