import { blankState, copy, hydrate, mergeStates } from "./state.js";
const sdk = "https://www.gstatic.com/firebasejs/11.10.0/";
async function publicConfig() {
  const key = "mezol:firebase-public-config:v1";
  let value;
  try {
    const res = await fetch("/__/firebase/init.json", {
      cache: "no-store",
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) throw Error("Firebase config unavailable");
    value = await res.json();
  } catch (e) {
    try {
      value = JSON.parse(localStorage.getItem(key) || "null");
    } catch {}
    if (!value) throw e;
  }
  if (
    value.projectId !== "me-zol" ||
    !["me-zol.firebaseapp.com", "me-zol.web.app"].includes(value.authDomain) ||
    !value.appId ||
    !value.apiKey
  ) throw Error("Invalid Firebase config");
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
  return value;
}
let connection;
export async function firebaseServices() {
  if (!connection) {
    connection = (async () => {
      const [appApi, authApi, dbApi, config] = await Promise.all([
        import(sdk + "firebase-app.js"),
        import(sdk + "firebase-auth.js"),
        import(sdk + "firebase-firestore.js"),
        publicConfig(),
      ]);
      if (config.projectId !== "me-zol") {
        throw Error("Unexpected Firebase project");
      }
      const app = appApi.getApps().length
        ? appApi.getApp()
        : appApi.initializeApp(config);
      const auth = authApi.getAuth(app);
      auth.useDeviceLanguage();
      return { app, auth, authApi, db: dbApi.getFirestore(app), dbApi };
    })().catch((e) => {
      connection = null;
      throw e;
    });
  }
  return connection;
}
export async function googleLogin(services) {
  const p = new services.authApi.GoogleAuthProvider();
  return services.authApi.signInWithPopup(services.auth, p);
}
export function logout(services) {
  return services.authApi.signOut(services.auth);
}
export async function mailLink(services, email) {
  await services.authApi.sendSignInLinkToEmail(services.auth, email, {
    url: location.origin + "/?login=email",
    handleCodeInApp: true,
  });
  try {
    localStorage.setItem("mezol:pending-email", email);
  } catch {}
}
export function pendingLink(services) {
  return services.authApi.isSignInWithEmailLink(services.auth, location.href);
}
export async function finishLink(services, email) {
  await services.authApi.signInWithEmailLink(
    services.auth,
    email,
    location.href,
  );
  try {
    localStorage.removeItem("mezol:pending-email");
  } catch {}
  history.replaceState(null, "", "/#home");
}
export async function importOldCloud(s, user) {
  const snap = await s.dbApi.getDoc(s.dbApi.doc(s.db, "sallyLists", user.uid));
  return snap.exists() ? snap.data() : null;
}
export class HouseholdCloud {
  constructor(services, uid) {
    this.s = services;
    this.uid = uid;
    this.ref = services.dbApi.doc(services.db, "households", uid);
    this.trips = services.dbApi.collection(this.ref, "trips");
  }
  check() {
    if (this.s.auth.currentUser?.uid !== this.uid) {
      throw Error("account-changed");
    }
  }
  async fetch() {
    this.check();
    const { dbApi: a } = this.s;
    // A receipt and its index revision change atomically. Retry if another device wrote between reads.
    for (let attempt = 0; attempt < 4; attempt++) {
      const head = await a.getDocFromServer(this.ref);
      this.check();
      if (!head.exists()) return { state: null, revision: 0 };
      const docs = await a.getDocsFromServer(this.trips);
      const latest = await a.getDocFromServer(this.ref);
      this.check();
      if (latest.data()?.revision !== head.data().revision) continue;
      const state = hydrate(JSON.parse(head.data().body));
      state.logs = docs.docs.map((x) => JSON.parse(x.data().body)).sort((
        x,
        y,
      ) => x.date.localeCompare(y.date) || x.id.localeCompare(y.id));
      return { state, revision: head.data().revision };
    }
    throw Error("sync-busy");
  }
  watch(fn, onError) {
    return this.s.dbApi.onSnapshot(
      this.ref,
      { includeMetadataChanges: true },
      (r) => {
        if (!r.metadata.fromCache && !r.metadata.hasPendingWrites) {
          fn(
            r.data()?.revision || 0,
          );
        }
      },
      onError,
    );
  }
  async write(before, after, revision) {
    this.check();
    const { dbApi: a, db } = this.s;
    const withoutLogs = copy(after);
    delete withoutLogs.logs;
    const body = JSON.stringify(withoutLogs);
    if (new TextEncoder().encode(body).byteLength > 900000) {
      throw Error("household-too-large");
    }
    const saved = new Map(
      (before?.logs || []).map((x) => [x.id, JSON.stringify(x)]),
    );
    const changed = after.logs.map((x) => [x.id, JSON.stringify(x)]).filter((
      [id, row],
    ) => saved.get(id) !== row);
    if (changed.length > 450) throw Error("too-many-receipts");
    await a.runTransaction(db, async (tx) => {
      this.check();
      const snap = await tx.get(this.ref);
      if ((snap.data()?.revision || 0) !== revision) {
        throw Error("remote-changed");
      }
      tx.set(this.ref, { schema: 1, revision: revision + 1, body });
      for (const [id, row] of changed) {
        tx.set(a.doc(this.trips, id), { schema: 1, body: row });
      }
    });
    return revision + 1;
  }
}
export function syncHousehold({ cloud, box, onLocal, onSave, onStatus }) {
  let stopped = false,
    running = false,
    timer,
    conflict = null,
    latestRevision = box.revision,
    needsRead = true,
    unsubscribe;
  const persist = () => onSave(box);
  const notify = (kind, message = "") => {
    if (!stopped) onStatus(kind, message);
  };
  function schedule(ms = 180) {
    if (stopped || conflict) return;
    clearTimeout(timer);
    timer = setTimeout(run, ms);
  }
  async function run() {
    if (stopped || running || conflict) return;
    running = true;
    try {
      if (needsRead || latestRevision > box.revision) {
        needsRead = false;
        const remote = await cloud.fetch();
        if (stopped) return;
        const remoteState = remote.state;
        if (remoteState) {
          const merged = box.dirty
            ? mergeStates(box.base || blankState(), box.local, remoteState)
            : { state: copy(remoteState), conflicts: [] };
          if (merged.conflicts.length) {
            conflict = { remote, merged };
            notify("conflict");
            return;
          }
          box.local = merged.state;
          box.base = copy(remoteState);
          box.revision = remote.revision;
          box.dirty = JSON.stringify(box.local) !== JSON.stringify(box.base);
          persist();
          onLocal(box.local);
        } else {
          box.revision = 0;
          box.base = blankState();
          // A new account can remain empty until its first edit.
          persist();
          onLocal(box.local);
        }
      }
      if (box.dirty) {
        const local = copy(box.local),
          rev = await cloud.write(box.base, local, box.revision);
        if (stopped) return;
        box.revision = rev;
        latestRevision = Math.max(latestRevision, rev);
        box.base = copy(local);
        box.dirty = JSON.stringify(box.local) !== JSON.stringify(local);
        persist();
      }
      notify("ready");
    } catch (e) {
      if (stopped) return;
      needsRead = true;
      if (e.message === "remote-changed") {
        schedule(80);
        return;
      }
      notify(navigator.onLine ? "error" : "offline", e.code || e.message);
    } finally {
      running = false;
      if (
        !stopped && !conflict && (box.dirty || latestRevision > box.revision) &&
        !needsRead
      ) schedule();
    }
  }
  function retry() {
    needsRead = true;
    schedule(0);
  }
  function set(local) {
    box.local = copy(local);
    box.dirty = true;
    persist();
    if (!conflict) notify("pending");
    schedule();
  }
  function resolve(chooseLocal) {
    if (!conflict) return;
    const { remote } = conflict;
    box.local = chooseLocal
      ? mergeStates(box.base || blankState(), box.local, remote.state).state
      : copy(remote.state);
    box.base = copy(remote.state);
    box.revision = remote.revision;
    box.dirty = chooseLocal;
    conflict = null;
    persist();
    onLocal(box.local);
    retry();
  }
  unsubscribe = cloud.watch((rev) => {
    latestRevision = Math.max(latestRevision, rev);
    if (rev > box.revision) retry();
  }, () => notify("offline"));
  window.addEventListener("online", retry);
  schedule(0);
  return {
    set,
    retry,
    resolve,
    close() {
      stopped = true;
      clearTimeout(timer);
      unsubscribe?.();
      window.removeEventListener("online", retry);
    },
  };
}
