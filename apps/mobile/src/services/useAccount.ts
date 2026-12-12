/** @file Isolates local libraries at sign-in and coordinates starter boards, backups, scoped speech restoration and throttled refresh. */

import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import * as Crypto from 'expo-crypto';
import { mergeBoards, type Library, type AuthConfig, type SyncSnapshot } from '@little-say/core';
import { type useLibrary } from '../data/useLibrary';
import { ApiError, backendUrl } from './api';
import { accountContext, authenticateAccount, resetAccountPassword, signOutAccount, accountDeletionProof, verifyAccountEmail, linkAccountProvider, accountError, socialAuthAvailable, type Provider } from './firebaseAccount';
import { accountRequest, ownedByOtherAccount, pruneLocalMedia, syncAccount } from './accountSync';
import { loadAccountSession, saveAccountSession, type AccountSession } from './accountSession';
import { accountBackupState, backupConnectionFailure } from './accountBackup';

const remoteRefreshInterval = 15 * 60 * 1000;

function clearAccountLibrary(local: Library): Library {
  return {
    ...local,
    boards: [],
    setup: undefined,
    creationDraft: undefined,
    boardCreationDraft: undefined,
    boardLastPlayedAt: {},
    favoriteBoardIds: [],
    sync: undefined, pendingOwner: undefined, mediaResetPending: true,
    settings: { ...local.settings, activeBoardId: null, boardLanguages: {} },
  };
}

/**
 * Bind local edits to their owner, require reauthentication after a session/library mismatch,
 * and install starters before entering Home. Restore sign-in and empty libraries,
 * promptly back up edits, and check unchanged libraries at most
 * every 15 minutes after success. Manual refresh bypasses that interval; failures retry while active.
 * Pass restored speech keys to the playback refresh after durable sync. Account switches reset all clips.
 * Defer transfers during editing/play and keep backup status separate from authentication feedback.
 */
export function useAccount(store: ReturnType<typeof useLibrary>, canSync: boolean, onRestored: (switched?: boolean, keys?: ReadonlySet<string>) => Promise<void>) {
  const [session, setSession] = useState<AccountSession | null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [expiredSession, setNeedsLogin] = useState(false);
  const needsLogin = expiredSession || Boolean(session && store.library && (store.library.mediaResetPending || ownedByOtherAccount(store.library, session.account.id, session.server)));
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncFailure, setSyncFailure] = useState<{ message: string; offline: boolean } | null>(null);
  const [online, setOnline] = useState(() => Platform.OS !== 'web' || navigator.onLine !== false);
  const current = useRef({ store, session, canSync, onRestored, online, needsLogin, syncFailure }); current.current = { store, session, canSync, onRestored, online, needsLogin, syncFailure };
  const lastSync = useRef<{ session: AccountSession; at: number } | null>(null);
  const restoredSpeech = useRef<{ accountId: string; server: string; keys: Set<string> } | null>(null);
  const operation = useRef<AbortController | null>(null);
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    void loadAccountSession().then(value => {
      if (!mounted.current) return;
      setSession(value);
      if (value && value.server !== backendUrl(current.current.store.current.current?.settings.backendUrl ?? '')) {
        setNeedsLogin(true); setMessage('Little Say’s server changed. Sign in again to resume automatic backup. Your local boards are safe.');
      }
    }).catch(() => { if (mounted.current) setError('Saved sign-in could not be opened. Please sign in again.'); }).finally(() => { if (mounted.current) setReady(true); });
    return () => { mounted.current = false; operation.current?.abort(); };
  }, []);
  const sync = useCallback(async (automatic = false) => {
    const { store: libraryStore, session: account, canSync: allowed } = current.current;
    const local = libraryStore.current.current;
    // Empty devices show restoration on Home, including direct editor links, until cloud content is known.
    const initialRestore = Boolean(account && local && !local.boards.length && (local.sync?.accountId !== account.account.id || local.sync.server !== account.server));
    if (!account || current.current.needsLogin || account.account.deletionPending || !account.account.emailVerified || running.current || (!allowed && !initialRestore) || !local || !current.current.online) return;
    if (Platform.OS === 'web' ? document.hidden : AppState.currentState !== 'active') return;
    if (backendUrl(local.settings.backendUrl) !== account.server) { setNeedsLogin(true); setMessage('This account belongs to a different server. Sign in again. Your local boards are safe.'); return; }
    const pending = local.sync?.accountId !== account.account.id || local.sync.server !== account.server || JSON.stringify(local.boards) !== JSON.stringify(local.sync.snapshot.boards);
    // Only acknowledged, unchanged content is throttled. New sessions, edits and failures still
    // sync promptly; returning from an editor or foregrounding alone does not force a fresh pull.
    if (automatic && lastSync.current?.session === account && !pending && !current.current.syncFailure && Date.now() - lastSync.current.at < remoteRefreshInterval) return;
    running.current = true; setBusy(true); setSyncing(true); setSyncFailure(null);
    const controller = new AbortController(); operation.current = controller;
    try {
      await libraryStore.flush();
      const start = libraryStore.current.current!;
      if (restoredSpeech.current?.accountId !== account.account.id || restoredSpeech.current.server !== account.server) {
        restoredSpeech.current = { accountId: account.account.id, server: account.server, keys: new Set() };
      }
      const keys = restoredSpeech.current.keys;
      let snapshot;
      for (let attempt = 0; ; attempt++) {
        try { snapshot = await syncAccount(start, account, controller.signal, keys); break; }
        catch (e) { if (!(e instanceof ApiError) || e.status !== 409 || attempt === 2) throw e; }
      }
      if (controller.signal.aborted || !mounted.current) return;
      // A parent may enter play or an editor while files are downloading. Apply the completed
      // snapshot when they return, preserving any edits made since the request began.
      while (!current.current.canSync && !initialRestore && !controller.signal.aborted) await new Promise(resolve => setTimeout(resolve, 250));
      if (controller.signal.aborted) return;
      await libraryStore.mergeSync((local: Library) => {
        const nextSync = { accountId: account.account.id, server: account.server, snapshot, savedAt: new Date().toISOString() };
        if (ownedByOtherAccount(local, account.account.id, account.server)) {
          throw new Error('The account changed during backup. Sign in again.');
        }
        const boards = mergeBoards(start.boards, local.boards, snapshot.boards, () => Crypto.randomUUID());
        return { ...local, boards, ...(boards.length ? { setup: undefined } : {}),
          sync: nextSync, pendingOwner: undefined,
          settings: { ...local.settings, activeBoardId: boards.some(board => board.id === local.settings.activeBoardId) ? local.settings.activeBoardId : null } };
      });
      await current.current.onRestored(false, keys);
      restoredSpeech.current = null;
      lastSync.current = { session: account, at: Date.now() };
      setNeedsLogin(false);
    } catch (e) {
      if (!controller.signal.aborted && mounted.current) {
        const expired = e instanceof ApiError && e.status === 401;
        if (expired) { setNeedsLogin(true); setMessage('Your session has expired. Sign in again to resume sync.'); }
        else setSyncFailure({ message: e instanceof Error ? e.message : 'Backup could not complete.', offline: backupConnectionFailure(e) });
      }
    } finally { running.current = false; operation.current = null; if (mounted.current) { setBusy(false); setSyncing(false); } }
  }, []);
  const signature = JSON.stringify(store.library?.boards);
  const savedAt = store.library?.sync?.accountId === session?.account.id && store.library?.sync?.server === session?.server ? store.library?.sync?.savedAt : undefined;
  const restoring = Boolean(session?.account.emailVerified && !session.account.deletionPending && !needsLogin && store.library && !store.library.boards.length && !savedAt);
  const pending = !savedAt || signature !== JSON.stringify(store.library?.sync?.snapshot.boards);
  const backup = {
    state: accountBackupState({ needsLogin: !session || needsLogin, deletionPending: Boolean(session?.account.deletionPending), verified: Boolean(session?.account.emailVerified),
      offline: !online || Boolean(syncFailure?.offline), error: Boolean(syncFailure), restoring, syncing, pending }),
    savedAt, pending, error: syncFailure?.message ?? '',
    conflicts: Boolean(savedAt && store.library?.boards.some(board => board.title.endsWith('(conflict copy)'))),
  };
  useEffect(() => {
    if (!ready || !session || needsLogin || syncing || syncFailure || (!canSync && !restoring)) return;
    const timer = setTimeout(() => void sync(true), 1500);
    return () => clearTimeout(timer);
  }, [ready, session, needsLogin, canSync, restoring, signature, syncing, syncFailure, sync]);
  useEffect(() => {
    if (!session || needsLogin) return;
    const retry = () => { void sync(true); };
    const timer = setInterval(retry, 30000);
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') retry(); });
    return () => { clearInterval(timer); subscription.remove(); };
  }, [session, needsLogin, sync]);
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const connected = () => { current.current.online = true; setOnline(true); void sync(true); };
    const disconnected = () => { current.current.online = false; setOnline(false); };
    window.addEventListener('online', connected); window.addEventListener('offline', disconnected);
    return () => { window.removeEventListener('online', connected); window.removeEventListener('offline', disconnected); };
  }, [sync]);
  const run = async (action: () => Promise<void>) => {
    if (running.current) {
      const message = 'Another account operation is finishing. Please try again in a moment.';
      setError(message); throw new Error(message);
    }
    running.current = true; setBusy(true); setError(''); setMessage('');
    try { await action(); } catch (e) { setError(accountError(e)); throw e; }
    finally { running.current = false; setBusy(false); }
  };
  const remember = async ({ starterSnapshot, ...value }: AccountSession & { starterSnapshot?: SyncSnapshot }) => {
    const pendingOwner = { accountId: value.account.id, server: value.server };
    await store.commit(local => {
      if (ownedByOtherAccount(local, value.account.id, value.server)) local = clearAccountLibrary(local);
      if (!starterSnapshot) return local.sync ? local : { ...local, pendingOwner };
      // This acknowledgement also remembers local deletions before email verification. A repeated
      // login must not reinstall starters or replace newer edits with the initial server snapshot.
      if (local.sync?.accountId === value.account.id && local.sync.server === value.server) return local;
      return { ...local, setup: undefined, pendingOwner: undefined,
        boards: mergeBoards([], local.boards, starterSnapshot.boards, () => Crypto.randomUUID()),
        sync: { accountId: value.account.id, server: value.server, snapshot: starterSnapshot, savedAt: new Date().toISOString() } };
    });
    if (store.current.current?.mediaResetPending) {
      await pruneLocalMedia([]);
      restoredSpeech.current = null;
      await current.current.onRestored(true);
      await store.commit(local => ({ ...local, mediaResetPending: undefined }));
    }
    await saveAccountSession(value); current.current.session = value; setSession(value); setNeedsLogin(false); setSyncFailure(null);
  };
  const prepare = async () => {
    // Provider choices can be retried after a connection failure without losing the login form.
    const server = backendUrl(store.current.current!.settings.backendUrl);
    setError(''); setConfig(null);
    try {
      const context = await accountContext(server);
      if (mounted.current && backendUrl(store.current.current!.settings.backendUrl) === server) setConfig(context.config);
    } catch (e) {
      if (mounted.current && backendUrl(store.current.current!.settings.backendUrl) === server) setError(accountError(e));
      throw e;
    }
  };
  const authenticate = async (mode: 'register' | 'login', email: string, password: string, provider: Provider = 'password') => run(async () => {
    const server = backendUrl(store.current.current!.settings.backendUrl);
    await remember(await authenticateAccount(server, mode, email, password, provider));
  });
  const resetPassword = async (email: string) => run(async () => {
    await resetAccountPassword(backendUrl(store.current.current!.settings.backendUrl), email);
    setMessage('If this email has a password account, a reset email has been sent.');
  });
  const verifyEmail = async (password: string, resend: boolean, provider: Provider = 'password') => run(async () => {
    if (!session) return;
    await remember(await verifyAccountEmail(session, password, resend, provider));
    setMessage(resend ? 'Verification email sent. Open the link, then check verification here.' : 'Email verification checked.');
  });
  const link = async (target: Provider, email: string, newPassword: string, provider: Provider, password: string) => run(async () => {
    if (!session) return;
    await remember(await linkAccountProvider(session, target, email, newPassword, provider, password));
    setMessage('Sign-in method linked to this account.');
  });
  const disconnect = async (deleting = false, password = '', provider: Provider = 'password') => run(async () => {
    if (!session) return;
    if (deleting) await accountRequest(session, '/delete', await accountDeletionProof(session, provider, password));
    else await accountRequest(session, '/logout', {}).catch(() => {});
    await signOutAccount(session);
    await saveAccountSession(null); current.current.session = null; setSession(null); setNeedsLogin(false); setSyncFailure(null);
    setMessage(deleting ? 'Account deletion requested. This server will finish removing the shared login and its backup. Local boards remain here.' : 'Signed out. Local boards remain on this device.');
  });
  /** Clear page-specific authentication feedback without changing backup status or an in-flight operation. */
  const clearFeedback = useCallback(() => { setError(''); setMessage(''); }, []);
  /** Refresh immediately on request, honoring account, connectivity, foreground and in-flight guards. */
  const retrySync = useCallback(() => sync(), [sync]);
  return { session, ready, busy, syncing, backup, message, error, clearFeedback, needsLogin, savedAt, restoring, retrySync, config: config ?? session?.authConfig, prepare, authenticate, resetPassword, verifyEmail, link, disconnect, socialAvailable: socialAuthAvailable() };
}
export type AccountController = ReturnType<typeof useAccount>;
