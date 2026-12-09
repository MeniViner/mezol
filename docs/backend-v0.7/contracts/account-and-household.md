# Private accounts, guests and shared visits

The account routes use the same verified principal and atomic library revision as the list service. The integrated private route table mounts `accountRoutes(store, readJson, executeServing)`. A local cookie identifies one account incarnation. A Firebase bearer token identifies one project, UID and account creation. Read the private profile to obtain its opaque `scope`. Each account mutation carries that scope, the displayed revision and a stable operation ID. A duplicate returns its original applied revision. A conflicting payload or stale base returns 409. [Account OpenAPI](account-v1.openapi.json)

## Guest transfer and deletion

Open the SDK as ES modules from a secure origin or loopback. Persist one guest source ID per guest space on the device.

```js
const storage = await openOfflineShopping();
const guest = await guestLibrary(storage, deviceGuestId);
const before = await guest.read();
await guest.save('list', {id: 'week', name: 'שבועי', items}, {
  localRevision: before.localRevision, operationId: crypto.randomUUID()
});
const preview = await guest.review(await api.read('account', 'profile'), {listIds: ['week']});
// Present the selected records, destination account and retained counts before this action.
const ack = await guest.confirm(preview, body => api.mutate('account', 'import-guest', body));
```

The reviewed request is stored in IndexedDB. After a lost receipt, recover `(await guest.pending()).preview` and confirm the same request. The server commits the transfer atomically and returns the source-to-target mapping. Lists and drafts remain separate, including records with equal names. Imported products require current package selection. Imported guest purchases preserve each reported payment, including unknown amounts. They can be restored as new drafts. Imported preferences await individual adoption and explicit replacement of an existing choice. A cloud export includes both the owner's operating ledger and the separately attributed guest history. Recorded plans and quotes require their original release evidence.

`offlineAccount(device, request)` exposes `refresh`, `read`, `enqueue`, `synchronize` and consent-gated `suggestions`. Bind the device to the scope obtained from the verified account. The request adapter accepts the relative account route and an optional body and returns the unwrapped response. A withdrawal of learning consent takes local effect during an outage. Sync transmits the original mutation. Sign-out invalidates old handles across tabs. For explicit device erasure call `device.eraseLocal({confirmScope})`. Pending work requires an explicit `discardPending` selection. Private-data erasure can be requested on its own. The reviewed account closure coordinates private and legacy erasure with an explicit Firebase identity deletion. [Lifecycle integration](../INTEGRATION_GUIDE.md)

## Household assignments

`householdClient({project, getIdentity, emulatorHost})` returns an actor binder. `getIdentity()` supplies the active Firebase UID and its current ID token. A production binding uses the Google Firestore endpoint. Loopback emulators accept demo projects. A signed-in owner creates a home and calls `invite(uid, role, expiresAt)`. The targeted user reads the invitation and calls `accept(invitation.data.issuedAt)`. A membership reissued after revocation has a different generation.

Use `createList`, `grantList`, `putItem`, `createSession` and `visit(...).create(storeId)` in that explicit household. Full members can read household-visible lists. Restricted lists require a current per-list grant. Limited members and invited guests require explicit scopes. Owners maintain private-to-household settings using `setPreference`. The account service stores personal membership and shopping history. Discover accessible list IDs via `ownedLists`, `householdLists` or `scopedLists`. Items, sessions, visits and picks support cursor pagination.

A visit owner or assigned shopper may write an absolute count against the observed visit and need revisions. Additional shoppers are assigned by the home owner. Firestore validates the immutable operation, pick snapshot and new visit head in one commit. Use `offlineVisit(device, household, {actorUid,homeId,listId,sessionId,visitId})`. Refresh before leaving coverage, enqueue picks or checkout durably, and call `synchronize()` on reconnection. A stale count returns a conflict. Obtain the authoritative snapshot with `review()`, present both counts, then call `resolve()` with the displayed remote revision and a freshly confirmed command. Dependent queued commands require review. A closed visit retains the recorded quantity, name, unit, requested count and reported amount. An acknowledged revocation purges cached shared details for that visit. Reauthorization starts from a fresh authorized read.

## Consent and pricing

Private recurring suggestions use matching commercial identity and unit from at least two distinct recorded purchases after learning consent. The user can accept, reject, defer or add selected quantities at an observed list revision. Department suggestions require repeated explicitly reported pick order from matching closed visits and categories, followed by confirmation. Optional measurement stores coarse owner-scoped counters. Device performance and usability targets require separate observations.

The in-app `check-offers` request accepts one selected list item, store, region and release. The serving engine receives commercial IDs and quantity. The private service checks the current list, opt-in and threshold, current shelf cell, supported promotion window or comparable history, and retailer-scoped declared membership. Candidates have stable IDs and can be dismissed. Recurring suggestions can carry owner-scoped notification IDs. The browser can fetch changes in an explicitly selected household visit using a revision cursor and active household-notification consent. External delivery, device permissions, production rules deployment and physical phone validation require separate evidence.
