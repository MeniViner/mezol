// A closure marker blocks new ownership and legacy private writes during a reviewed deletion.
const error = (status, code) => Object.assign(new Error(code), { status, code });

export function personalAccountLifecycle({
  uid,
  project,
  getIdentity,
  root,
  fetcher,
  get,
  optional,
  page,
  write,
  commit
}) {
  const marker = 'accountClosures/' + uid;
  const home = 'households/' + uid;
  const ownedHomes = (options) =>
    page('', 'sharedHouseholds', { ...options, where: { key: 'ownerUid', value: uid } });
  async function token() {
    const actor = await getIdentity();
    if (actor?.uid !== uid || !actor.idToken) throw error(401, 'identity_changed');
    return actor.idToken;
  }
  async function api(origin) {
    const { createMeZolClient } = await import('./client.mjs');
    return createMeZolClient({ origin, token, fetcher });
  }
  // Read-only end-to-end probe, with the actual bearer and Firestore rules. No raw
  // token, account identifier, list, or persistent device identifier in the result.
  async function probe({origin = globalThis.location?.origin, device, challenge} = {}) {
    if (!device || typeof challenge !== 'string' || !/^[a-f0-9]{64}$/.test(challenge)) {
      throw error(400, 'invalid_probe');
    }
    const url = new URL(origin);
    const demo = project.startsWith('demo-') && url.protocol === 'http:' && ['127.0.0.1','[::1]'].includes(url.hostname);
    if (project === 'me-zol' || url.origin !== origin || (!demo && (url.protocol !== 'https:' || project.startsWith('demo-')))) {
      throw error(400, 'invalid_probe_origin');
    }
    const client = await api(origin);
    // A private read binds the bearer to the backend scope. The owner-only marker
    // read independently checks the claimed UID against Firestore, including a missing marker.
    const [privateData, closure] = await Promise.all([client.read('account','private-data'), optional(marker)]);
    if (closure || privateData.state !== 'available' || privateData.scope !== device.scope) throw error(409,'probe_owner_mismatch');
    const digest = async value => {
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
      return Array.from(new Uint8Array(bytes), n=>n.toString(16).padStart(2,'0')).join('');
    };
    const proof = (kind,value) => digest(JSON.stringify([kind,challenge,value]));
    const account = await proof('account',await digest(uid));
    const owner = await proof('scope',privateData.scope);
    const installation = await device.installationProbe(challenge);
    return {version:1,project,origin,challenge,account,owner,installation,observedAt:new Date().toISOString()};
  }
  async function review({ origin, device } = {}) {
    const [progress, homes] = await Promise.all([optional(marker), ownedHomes({ size: 20 })]);
    const privateData = await (await api(origin)).read('account', 'private-data');
    const scope = privateData.scope;
    if (progress && progress.data.scope !== scope) throw error(409, 'private_scope_changed');
    if (device && device.scope !== scope) throw error(409, 'device_owner_changed');
    return {
      project,
      uid,
      scope,
      privateData: privateData.state,
      stage: progress?.data.stage ?? 'available',
      operationId: progress?.data.operationId ?? null,
      ownedHouseholds: homes.rows.map((h) => ({ id: h.id, name: h.name })),
      moreHouseholds: homes.nextCursor !== null,
      localPending: device ? await device.pendingCount() : null,
      remoteDomains: [
        'private_library',
        'preferences',
        'private_history',
        'legacy_private_documents',
        'firebase_identity'
      ],
      retained: ['shared_household_records', 'operator_backups_under_retention', 'closure_marker']
    };
  }
  async function close({
    origin,
    device,
    reviewed,
    operationId,
    confirm,
    authApiKey,
    authEmulatorHost,
    discardLocalPending = false
  } = {}) {
    if (
      typeof discardLocalPending !== 'boolean' ||
      confirm !== 'erase-account-and-private-data' ||
      reviewed?.uid !== uid ||
      reviewed.project !== project ||
      !/^[a-f0-9]{64}$/.test(reviewed.scope) ||
      typeof operationId !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,80}$/.test(operationId)
    )
      throw error(400, 'explicit_account_review_required');
    if (reviewed.ownedHouseholds.length || reviewed.moreHouseholds)
      throw error(409, 'last_owner_transfer_required');
    if (typeof authApiKey !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(authApiKey))
      throw error(400, 'invalid_auth_configuration');
    if (
      authEmulatorHost &&
      (!project.startsWith('demo-') || !/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(authEmulatorHost))
    )
      throw error(400, 'invalid_auth_emulator');
    if (
      device &&
      (device.scope !== reviewed.scope || ((await device.pendingCount()) > 0 && !discardLocalPending))
    )
      throw error(409, 'review_pending_device_work');
    const client = await api(origin);
    let progress = await optional(marker);
    if (!progress) {
      const profile = await client.read('account', 'private-data');
      if (profile.scope !== reviewed.scope) throw error(409, 'private_scope_changed');
      if ((await ownedHomes({ size: 1 })).rows.length) throw error(409, 'last_owner_transfer_required');
      await commit([
        write(marker, { operationId, scope: profile.scope, stage: 'review' }, { exists: false })
      ]);
      progress = await get(marker);
    }
    if (progress.data.operationId !== operationId || progress.data.scope !== reviewed.scope)
      throw error(409, 'resume_existing_closure');
    if (progress.data.stage === 'review' && (await ownedHomes({ size: 1 })).rows.length) {
      await commit([{ delete: root + '/' + marker, currentDocument: { updateTime: progress.version } }]);
      throw error(409, 'last_owner_transfer_required');
    }
    // Rules recheck recent sign-in and the marker version on every attempt, including a retry.
    await commit([write(marker, { ...progress.data, stage: 'started' }, { updateTime: progress.version })]);
    await client.erasePrivateData({ confirm: 'erase-private-shopping-data', scope: reviewed.scope });
    const remove = (path) => ({ delete: root + '/' + path });
    // A bounded batch can be resumed safely after network or process interruption.
    for (let batch = 0; batch < 4; batch++) {
      const trips = await page(home, 'trips', { size: 50 });
      if (trips.rows.length) await commit(trips.rows.map((trip) => remove(home + '/trips/' + trip.id)));
      if (!trips.nextCursor) break;
      if (batch === 3) return { state: 'pending', next: 'continue_legacy_cleanup', operationId };
    }
    await commit([remove(home), remove('sallyLists/' + uid)]);
    if (device)
      await device.eraseLocal({ confirmScope: reviewed.scope, discardPending: discardLocalPending });
    const base = authEmulatorHost
      ? 'http://' + authEmulatorHost + '/identitytoolkit.googleapis.com'
      : 'https://identitytoolkit.googleapis.com';
    const response = await fetcher(base + '/v1/accounts:delete?key=' + encodeURIComponent(authApiKey), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idToken: await token() }),
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw error(response.status, 'private_erasure_committed_identity_pending');
    return {
      state: 'confirmed',
      scope: reviewed.scope,
      operationId,
      identityDeleted: true,
      sharedData: 'retained'
    };
  }
  return { ownedHomes, review, close, probe };
}
