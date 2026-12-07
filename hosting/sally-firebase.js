export async function connectSally() {
  const sdk = 'https://www.gstatic.com/firebasejs/11.10.0/';
  const [appSdk, authSdk, dbSdk, response] = await Promise.all([
    import(sdk + 'firebase-app.js'), import(sdk + 'firebase-auth.js'),
    import(sdk + 'firebase-firestore-lite.js'), fetch('/__/firebase/init.json'),
  ]);
  if (!response.ok) throw new Error('config');
  const config = await response.json();
  if (config.projectId !== 'me-zol') throw new Error('project');
  const app = appSdk.initializeApp(config);
  const auth = authSdk.getAuth(app), db = dbSdk.getFirestore(app);
  return { authSdk, dbSdk, auth, db };
}
