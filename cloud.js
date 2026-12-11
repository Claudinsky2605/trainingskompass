import { initializeApp, deleteApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import { getAuth, setPersistence, browserLocalPersistence, browserSessionPersistence, createUserWithEmailAndPassword, signInWithEmailAndPassword, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, signOut, onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import { getFirestore, doc, getDoc, setDoc, onSnapshot, serverTimestamp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';

// Your web app configuration is public. Do not put passwords, service accounts or keys with admin privileges here.
const $ = id => document.getElementById(id);
const CONFIG_KEY = 'trainingskompass_firebase_config_v2';
const DEFAULT_CONFIG = {
  apiKey: 'AIzaSyDgbndAxGDmYIfaVxQk9AtZW9_cKgmeMS0',
  authDomain: 'trainingskompass-f0def.firebaseapp.com',
  projectId: 'trainingskompass-f0def',
  storageBucket: 'trainingskompass-f0def.firebasestorage.app',
  messagingSenderId: '402010834653',
  appId: '1:402010834653:web:6e043f640b08d915c9bd34'
};
let app = null, auth = null, db = null, unsubscribeAuth = null, unsubscribeDoc = null;
let user = null, docRef = null, saving = false, dirty = false, ready = false, timer = null, remoteVersion = 0;
const status = (s, msg) => { $('cloudStatus').textContent = s; if (msg) $('cloudMessage').textContent = msg; };
const errorText = error => {
  const code = error?.code || '';
  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password') return 'Anmeldedaten nicht korrekt.';
  if (code === 'auth/email-already-in-use') return 'Diese E-Mail-Adresse ist bereits registriert.';
  if (code === 'auth/weak-password') return 'Das Passwort ist zu schwach (mindestens 6 Zeichen).';
  if (code === 'auth/operation-not-allowed') return 'E-Mail/Passwort-Anmeldung in Firebase Authentication aktivieren.';
  if (code === 'permission-denied') return 'Keine Berechtigung. Firestore-Sicherheitsregeln prüfen.';
  return String(error?.message || error || 'Unbekannter Fehler').slice(0, 220);
};
function validateConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw Error('Bitte gültiges JSON eingeben.');
  for (const key of ['apiKey', 'authDomain', 'projectId', 'appId']) {
    if (typeof config[key] !== 'string' || !config[key].trim()) throw Error('Firebase-Konfiguration benötigt '+key+'.');
  }
  return {apiKey:config.apiKey, authDomain:config.authDomain, projectId:config.projectId, appId:config.appId,
    ...(config.messagingSenderId ? {messagingSenderId:config.messagingSenderId}:{}),
    ...(config.storageBucket ? {storageBucket:config.storageBucket}:{})};
}
function showAuth() {
  $('cloudLogin').classList.toggle('hide', !auth || Boolean(user));
  $('cloudConnected').classList.toggle('hide', !user);
  $('cloudUser').textContent = user?.email || '';
}
function cleanupListeners() { if (unsubscribeDoc) { unsubscribeDoc(); unsubscribeDoc = null; } if (unsubscribeAuth) { unsubscribeAuth(); unsubscribeAuth = null; } }
async function initialize(config) {
  cleanupListeners(); user = null; docRef = null; ready = false; dirty = false; remoteVersion = 0;
  if (app) await deleteApp(app);
  app = initializeApp(config, 'trainingskompass'); auth = getAuth(app); db = getFirestore(app);
  showAuth(); status('Bereit', 'Firebase eingerichtet. Melde dich mit deinem Konto an.');
  unsubscribeAuth = onAuthStateChanged(auth, async next => {
    if (unsubscribeDoc) { unsubscribeDoc(); unsubscribeDoc = null; }
    user = next; ready = false; dirty = false; showAuth();
    if (!user) { status('Nicht angemeldet', 'Deine Daten bleiben lokal verfügbar.'); return; }
    try { await connectUser(user); }
    catch (e) { status('Synchronisierung fehlgeschlagen', errorText(e)); }
  }, e => status('Fehler', errorText(e)));
}
async function connectUser(u) {
  status('Lade Cloud-Daten …');
  docRef = doc(db, 'users', u.uid, 'private', 'trainingskompass');
  const snap = await getDoc(docRef);
  if (!auth.currentUser || auth.currentUser.uid !== u.uid) return;
  if (snap.exists() && snap.data()?.state) {
    const cloud = snap.data().state;
    if (!Array.isArray(cloud.entries)) throw Error('Ungültige Cloud-Daten.');
    const current = window.TrainingsApp.getState();
    const hasLocal = window.TrainingsApp.isLocalPopulated();
    const differs = JSON.stringify(current) !== JSON.stringify(cloud);
    if (hasLocal && differs) {
      // Preserve current local data instead of silently overwriting.
      const takeCloud = confirm('Für dieses Konto liegen bereits Cloud-Daten vor. Lokale Daten sind anders.\n\nOK: Cloud-Daten verwenden (lokale Daten werden zusätzlich als Sicherheitskopie gespeichert).\nAbbrechen: Lokale Daten in die Cloud übernehmen (Cloud-Daten werden überschrieben).\n\nBitte vorher möglichst eine JSON-Sicherung exportieren.');
      if (takeCloud) {
        localStorage.setItem('trainingskompass_lokale_sicherung_'+Date.now(), JSON.stringify(current));
        window.TrainingsApp.setCloudState(cloud);
      } else {
        dirty = true;
      }
    } else window.TrainingsApp.setCloudState(cloud);
    remoteVersion = Number(snap.data().version || 0);
  } else {
    dirty = true; // First sign-in uploads the local state.
  }
  ready = true;
  if (dirty) await saveToCloud();
  if (!auth.currentUser || auth.currentUser.uid !== u.uid) return;
  unsubscribeDoc = onSnapshot(docRef, latest => {
    if (!ready || !latest.exists()) return;
    const data = latest.data();
    if (data.writerId === clientId && data.version === remoteVersion) return;
    if (dirty || saving) { status('Lokale Änderungen offen', 'Eine Änderung wartet auf Synchronisierung.'); return; }
    if (data.state && Array.isArray(data.state.entries) && Number(data.version || 0) > remoteVersion) {
      window.TrainingsApp.setCloudState(data.state); remoteVersion = Number(data.version);
      status('Synchronisiert', 'Änderungen von anderen Geräten übernommen.');
    }
  }, e => status('Cloud-Fehler', errorText(e)));
  status('Synchronisiert', 'Deine Daten sind jetzt mit deinem Firebase-Konto verbunden.');
}
const clientId = (globalThis.crypto?.randomUUID?.() || ('client-'+Math.random().toString(36).slice(2)));
async function saveToCloud() {
  if (!ready || !user || !docRef || saving || !dirty) return;
  saving = true;
  let lastSaveOk = false;
  dirty = false;
  status('Speichere …');
  try {
    const state = window.TrainingsApp.getState();
    const size = new Blob([JSON.stringify(state)]).size;
    if (size > 850000) throw Error('Datensatz zu groß für ein Firestore-Dokument. Bitte JSON-Sicherung exportieren.');
    const version = Date.now();
    await setDoc(docRef, {state, version, writerId:clientId, updatedAt:serverTimestamp()});
    remoteVersion = version;
    lastSaveOk = true;
    status('Synchronisiert', 'Letzte Änderung in der Cloud gespeichert.');
  } catch (e) { dirty = true; status('Nicht synchronisiert', errorText(e)+' Bitte Verbindung prüfen und erneut synchronisieren.'); }
  finally { saving = false; if (dirty && ready && lastSaveOk) queueSave(); }
}
function queueSave() { clearTimeout(timer); timer = setTimeout(saveToCloud, 1100); }
window.addEventListener('trainingskompass:changed', () => {
  if (!user) return; dirty = true; status('Änderungen offen', 'Wird automatisch gespeichert …'); queueSave();
});
$('cloudConfigure').addEventListener('click', async () => {
  try {
    const config = validateConfig(JSON.parse($('firebaseJson').value));
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
    await initialize(config);
  } catch(e) { status('Einrichtung prüfen', errorText(e)); }
});
$('cloudClearConfig').addEventListener('click', async () => {
  if (!confirm('Firebase-Konfiguration auf diesem Gerät entfernen? In Firebase gespeicherte Trainingsdaten bleiben bestehen.')) return;
  cleanupListeners(); if (app) await deleteApp(app);
  app=null; auth=null; db=null; user=null; docRef=null; ready=false;
  localStorage.removeItem(CONFIG_KEY); $('firebaseJson').value=''; showAuth();
  status('Nicht eingerichtet', 'Du kannst den Trainingskompass weiterhin lokal nutzen.');
});
async function login(create) {
  const email = $('cloudEmail').value.trim(), password = $('cloudPassword').value;
  if (!auth) { status('Nicht eingerichtet', 'Zuerst die Firebase-Konfiguration speichern.'); return; }
  if (!email || password.length < 6) { status('Eingaben prüfen', 'Gültige E-Mail-Adresse und Passwort mit mindestens 6 Zeichen eingeben.'); return; }
  try {
    await setPersistence(auth, $('cloudRemember').checked ? browserLocalPersistence : browserSessionPersistence);
    if (create) await createUserWithEmailAndPassword(auth, email, password);
    else await signInWithEmailAndPassword(auth, email, password);
    $('cloudPassword').value='';
  } catch(e) { status('Anmeldung fehlgeschlagen', errorText(e)); }
}
$('cloudGoogle').addEventListener('click', async () => {
  if (!auth) { status('Nicht eingerichtet', 'Firebase-Konfiguration fehlt.'); return; }
  try {
    await setPersistence(auth, $('cloudRemember').checked ? browserLocalPersistence : browserSessionPersistence);
    await signInWithPopup(auth, new GoogleAuthProvider());
  } catch (e) {
    if (e?.code === 'auth/popup-blocked' || e?.code === 'auth/operation-not-supported-in-this-environment') {
      status('Anmeldung', 'Pop-up nicht möglich. Weiterleitung zur Google-Anmeldung …');
      try { await signInWithRedirect(auth, new GoogleAuthProvider()); }
      catch(err) { status('Anmeldung fehlgeschlagen', errorText(err)); }
    } else status('Anmeldung fehlgeschlagen', errorText(e));
  }
});
$('cloudSignIn').addEventListener('click', () => login(false));
$('cloudSignUp').addEventListener('click', () => login(true));
$('cloudSignOut').addEventListener('click', async () => {
  try { if (dirty) await saveToCloud(); await signOut(auth); status('Abgemeldet', 'Auf diesem Gerät abgemeldet.'); }
  catch(e) { status('Abmeldung fehlgeschlagen', errorText(e)); }
});
$('cloudSyncNow').addEventListener('click', async () => {
  dirty = true; await saveToCloud();
});
const configJson = localStorage.getItem(CONFIG_KEY);
if (configJson) {
  try { const config=validateConfig(JSON.parse(configJson)); $('firebaseJson').value=JSON.stringify(config,null,2); await initialize(config); }
  catch(e) { status('Einrichtung prüfen', errorText(e)); }
} else { $('firebaseJson').value = JSON.stringify(DEFAULT_CONFIG, null, 2); try { await initialize(DEFAULT_CONFIG); } catch (e) { status('Einrichtung prüfen', errorText(e)); } }
