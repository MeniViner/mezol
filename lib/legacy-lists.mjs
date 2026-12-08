import { createHash } from 'node:crypto';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const plain = value => value && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' ? value.trim() : '';
const requireCondition = (ok, message, status = 400) => {
  if (!ok) throw Object.assign(new Error(message), {status});
};
const lookup = (map, key) => plain(map) && Object.hasOwn(map, key) ? map[key] : undefined;
const targetId = (source, key) => 'legacy-' + hash([source, key]);

function row(id, name, quantity, unit, category, note) {
  requireCondition(name && name.length <= 180, 'missing_or_oversize_name');
  requireCondition(Number.isSafeInteger(quantity) && quantity > 0 && quantity <= 999999, 'unsupported_quantity');
  requireCondition(category.length <= 100 && note.length <= 400, 'oversize_category_or_note');
  return {id, name, quantity, unit, productId:null, category, note};
}

function savedNeed(state, key, quantity) {
  const product = lookup(state.custom, key) || lookup(state.known, key);
  requireCondition(plain(product), 'missing_product_details');
  requireCondition(product.basis == null || product.basis === 1 || product.basis === 1000, 'unsupported_unit_basis');
  const name = text(product.name), raw = text(product.raw);
  const pack = text(product.pack), sku = text(product.sku);
  const category = text(lookup(state.categories, key)) || text(product.cat);
  const notes = [raw && raw !== name ? raw : '', sku && sku !== name && sku !== raw ? sku : '', pack].filter(Boolean);
  const unit = product.basis === 1000 ? 'g' : (pack || sku || product.serving?.weighted === false ? 'package' : 'piece');
  return row('need-' + hash(key), name, quantity, unit, category, notes.join(' · '));
}

function textNeed(raw, index) {
  const original = raw.trim();
  const line = original.replace(/^(?:[-•▪]|\d+[.)])\s+/u,'');
  const measured = /^(\d{1,6})(?:[.,](\d{1,3}))?\s*(גרם|קילוגרם|קילו|ק["״]?ג|מיליליטר|מ["״]?ל|ליטר)\s+(.+)$/u.exec(line);
  if (measured) {
    const amount = BigInt(measured[1]) * 1000n + BigInt((measured[2] || '').padEnd(3, '0'));
    const large = /^(?:קילוגרם|קילו|ק["״]?ג|ליטר)$/u.test(measured[3]);
    requireCondition(large || amount % 1000n === 0n, 'fractional_base_unit');
    const grams = /^(?:גרם|קילוגרם|קילו|ק["״]?ג)$/u.test(measured[3]);
    return row('line-' + hash(index), measured[4].trim(), Number(large ? amount : amount / 1000n),
      grams ? 'g' : 'ml', '', original);
  }
  const sizeLike = /^\d+(?:[.,]\d+)?\s*(?:%|גר(?:ם|מים|׳|')?|ג['׳]|קילו(?:גרם)?|ק["״׳']?ג|מ["״׳']?ל|מיליליטר|ל['׳]|ליטר|אחוז)(?=\s|$)/u.test(line);
  const leading = /^(\d{1,3})\s*[x×]\s*(.+)$/iu.exec(line) ||
    (!sizeLike && /^(\d{1,3})\s+(.+)$/u.exec(line));
  const trailing = /^(.+?)\s+[x×*]\s*(\d{1,3})$/iu.exec(line);
  const name = leading ? leading[2].trim() : trailing ? trailing[1].trim() : line;
  const quantity = leading ? Number(leading[1]) : trailing ? Number(trailing[2]) : 1;
  return row('line-' + hash(index), name, quantity, 'piece', '', name !== original ? original : '');
}

function unwrap(input) {
  let state = input;
  if (plain(input) && input.schema === 1 && typeof input.body === 'string') state = JSON.parse(input.body);
  else if (plain(input) && Object.hasOwn(input, 'local')) state = input.local;
  requireCondition(plain(state) && state.version === 1 && plain(state.saved) && plain(state.today),
    'Expected a MeZol household v1 state, a local envelope, or the decoded Firestore head.');
  requireCondition(state.imports === undefined || Array.isArray(state.imports), 'Invalid saved text lists.');
  return state;
}

export function previewLegacyLists(input, selectors = []) {
  const state = unwrap(input);
  const choices = [
    {selector:'saved', key:'saved', name:'מצרכים קבועים', quantities:state.saved},
    {selector:'today', key:'today', name:'רשימת הקנייה', quantities:state.today},
  ];
  for (const [index, list] of (state.imports || []).entries()) {
    const name = text(list?.name) || 'רשימה שמורה';
    choices.push({selector:'import:' + index, key:'i-' + hash(['import',index]), name, input:list?.text});
  }
  requireCondition(selectors.every(sel => choices.some(c => c.selector === sel)) &&
    new Set(selectors).size === selectors.length, 'Unknown or repeated list selector.');
  const warnings = [];
  if (input.dirty === true) warnings.push('unsynced_local_copy_selected');
  if (state.prefs || state.locations && Object.keys(state.locations).length) warnings.push('household_and_store_settings_remain_in_source');
  if (state.active || state.logs?.length) warnings.push('trips_and_receipts_remain_in_source');
  if (state.repeat?.length || Object.keys(state.aliases || {}).length ||
    Object.keys(state.todaySubstitutes || {}).length || Object.keys(state.savedSubstitutes || {}).length)
    warnings.push('preferences_and_substitutions_remain_in_source');
  const selected = [], problems = [];
  const available = choices.map(choice => {
    const textLines = typeof choice.input === 'string' ? choice.input.split(/\r?\n/) : [];
    const entries = choice.quantities ? Object.entries(choice.quantities) : textLines.map((v,i) => [i,v]);
    const result = {selector:choice.selector, name:choice.name, rows:entries.length};
    if (!selectors.includes(choice.selector)) return result;
    if (!choice.quantities && typeof choice.input !== 'string') problems.push({selector:choice.selector, issue:'invalid_text_list'});
    if (choice.name.length > 150) problems.push({selector:choice.selector, issue:'oversize_list_name'});
    const items = [];
    for (const [index, [key, value]] of entries.entries()) {
      try {
        if (choice.quantities) {
          if (value === 0) continue;
          items.push(savedNeed(state,key,value));
        } else {
          if (!value.trim()) continue;
          if (/^~.*~$/u.test(value.trim())) { warnings.push('checked_text_rows_stay_in_source'); continue; }
          items.push(textNeed(value,key));
        }
      } catch (error) { problems.push({selector:choice.selector, row:index+1, issue:error.message}); }
    }
    if (items.length > 1000) problems.push({selector:choice.selector, issue:'over_1000_items'});
    selected.push({key:choice.key, name:choice.name, items});
    return result;
  });
  if (selectors.length) warnings.push('fresh_package_confirmation_required');
  return {available, selected, problems, warnings:[...new Set(warnings)]};
}

export const legacyCommands = {
  'import-legacy': ['source', 'selected'],
  'undo-legacy': ['source', 'selected'],
};

// sourceListService calls this on an isolated clone in its normal atomic write.
export function applyLegacyLists(library, action, body, normalizeItems) {
  requireCondition(typeof body.source === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(body.source),
    'Use a stable source label of 1–80 letters, digits, dots, underscores or hyphens.');
  requireCondition(Array.isArray(body.selected) && body.selected.length > 0 && body.selected.length <= 50,
    'Select 1–50 lists in one import.');
  const history = library.legacyImports ??= {};
  const seen = new Set();
  let changed = false;
  for (const entry of body.selected) {
    const undo = action === 'undo-legacy';
    const key = undo ? entry : entry?.key;
    requireCondition(typeof key === 'string' && /^(?:saved|today|i-[a-f0-9]{64})$/.test(key) && !seen.has(key), 'Invalid or duplicate source list.');
    seen.add(key);
    const listId = targetId(body.source,key), record = history[listId];
    const list = library.lists.find(l => l.id === listId);
    if (undo) {
      requireCondition(record, 'No matching import for this owner.', 404);
      if (record.undone) continue;
      requireCondition(list && list.revision === record.revision, 'The imported list has since changed.', 409);
      library.lists = library.lists.filter(l => l.id !== listId);
      record.undone = true;
    } else {
      requireCondition(plain(entry) && Object.keys(entry).every(k => ['key','name','items'].includes(k)), 'Invalid converted list.');
      const name = text(entry.name);
      requireCondition(name && name.length <= 150, 'Invalid list name.');
      const items = normalizeItems(entry.items);
      requireCondition(items.every(r => r.productId === null), 'Migrated needs require a new package confirmation.');
      const fingerprint = hash([name,items]);
      if (record) {
        requireCondition(!record.undone && list && record.fingerprint === fingerprint,
          'Source changed, list was removed, or import was rolled back.', 409);
        continue;
      }
      requireCondition(!list, 'The target ID already belongs to another list.', 409);
      const revision = library.revision + 1;
      library.lists.push({id:listId, revision, name, items, archived:false});
      history[listId] = {fingerprint, revision, undone:false};
    }
    changed = true;
  }
  return changed;
}
