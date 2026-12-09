export function discoveryChoices(discovery, { usePersonalHistory = false, familiarProductIds = [] } = {}) {
  const familiar = new Set(usePersonalHistory ? familiarProductIds : []);
  const open = [{ kind: 'need', label: discovery.open_need.name, productId: null }];
  const families = discovery.families.map((f) => ({
    kind: 'family',
    label: f.family,
    familyId: f.family_id,
    productId: null
  }));
  const products = discovery.candidates
    .filter((row) => row.eligible_for_selection)
    .map(({ product }) => ({
      kind: familiar.has(product.id) ? 'familiar' : 'sku',
      label: product.name,
      productId: product.id,
      releaseId: discovery.release_id
    }));
  return [
    ...open,
    ...families,
    ...products.filter((p) => p.kind === 'familiar'),
    ...products.filter((p) => p.kind === 'sku')
  ];
}

// An excluded store cannot silently inherit a locked item. An override is
// scoped to this comparison and is never written back to the private profile.
export function comparisonScope(request, { excludedStoreIds = [], allowForThisTrip = [] } = {}) {
  const excluded = new Set(excludedStoreIds),
    allowed = new Set(allowForThisTrip);
  if (allowForThisTrip.some((id) => !excluded.has(id) || !request.store_ids.includes(id)))
    throw new TypeError('Unknown store override');
  const stores = request.store_ids.filter((id) => !excluded.has(id) || allowed.has(id));
  const blocked = request.lines.flatMap((line, i) =>
    line.locked_store_id && !stores.includes(line.locked_store_id) ? [i] : []
  );
  if (!stores.length || blocked.length)
    return {
      state: 'needs_review',
      reason: stores.length ? 'excluded_locked_store' : 'no_selected_stores',
      blocked_lines: blocked,
      request: null
    };
  return { state: 'ready', request: { ...request, store_ids: stores }, blocked_lines: [] };
}

// Ask questions only when an unresolved ambiguity changes what can be done with the need.
export function clarificationQueue(rows, { goal = 'list' } = {}) {
  if (!['list', 'price'].includes(goal)) throw new TypeError('Unknown clarification goal');
  return rows.flatMap((row, index) => {
    const intent = row.intent;
    if (!intent || intent.status === 'deferred' || intent.status === 'confirmed') return [];
    let reason;
    if (intent.action === 'remove') reason = 'confirm_removal';
    else if (intent.action === 'suggest') reason = 'choose_need';
    else if (intent.reference) reason = 'resolve_saved_reference';
    else if (intent.condition) reason = 'review_condition';
    else if (intent.status === 'requires_review') reason = 'review_input';
    else if (goal === 'price' && !row.productId) reason = 'choose_commercial_product';
    return reason ? [{ index, raw: intent.raw, reason }] : [];
  });
}

export function chooseNeed(row, decision, resolution) {
  if (!['defer', 'flexible', 'select'].includes(decision) || !row.intent)
    throw new TypeError('Unknown need decision');
  const intent = { ...row.intent };
  delete intent.approvedReleaseId;
  delete intent.approvalLookup;
  if (decision === 'defer') return { ...row, productId: null, intent: { ...intent, status: 'deferred' } };
  if (row.intent.action !== 'add' || row.intent.condition)
    throw new TypeError('Review the proposed action or condition first');
  if (decision === 'flexible') return { ...row, productId: null, intent: { ...intent, status: 'flexible' } };
  const selected = resolution?.candidates?.find((c) => c.product.id === resolution.selected_product_id);
  if (
    resolution?.state !== 'confirmed' ||
    !selected?.eligible_for_selection ||
    !/^[a-f0-9]{64}$/.test(resolution.release_id)
  ) {
    throw new TypeError('Expected an explicitly approved catalog candidate');
  }
  return {
    ...row,
    productId: selected.product.id,
    intent: {
      ...intent,
      status: 'confirmed',
      approvedReleaseId: resolution.release_id,
      ...(resolution.approval_basis && {
        approvalLookup: resolution.approval_basis.lookup,
        requirements: resolution.approval_basis.requirements
      })
    }
  };
}
