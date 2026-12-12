/** @file Verifies shared-device isolation, durable starter installation, repeat-login preservation, throttled backups, speech refresh across retries, and account gates. */
import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { starterLibrary } from '../../../../tests/fixtures/library';
import { createStarterBoards, newLibrary, type Library } from '@little-say/core';
import type { AccountSession } from './accountSession';
import { useAccount, type AccountController } from './useAccount';
import { ApiError } from './api';

const state = vi.hoisted(() => ({ server: 'https://example.test', foreground: 'active', OS: 'android', listeners: new Set<(state: string) => void>() }));
const mocks = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn(), authenticate: vi.fn(), verify: vi.fn(), sync: vi.fn(), request: vi.fn(), restored: vi.fn(), prune: vi.fn() }));
vi.mock('react-native', () => ({ Platform: state, AppState: {
  /** Expose foreground state to the scheduler under test. */
  get currentState() { return state.foreground; },
  /** Register lifecycle callbacks so tests can simulate foreground recovery. */
  addEventListener: (_event: string, callback: (state: string) => void) => {
    state.listeners.add(callback);
    return { /** Release the subscription on dependency changes or unmount. */ remove: () => { state.listeners.delete(callback); } };
  },
} }));
vi.mock('expo-crypto', () => ({ randomUUID: () => crypto.randomUUID() }));
vi.mock('./api', () => ({ backendUrl: () => state.server, ApiError: class extends Error {
  /** Preserve HTTP status for automatic retry versus reauthentication. */
  constructor(message: string, readonly status: number) { super(message); }
} }));
vi.mock('./accountSession', () => ({ loadAccountSession: mocks.load, saveAccountSession: mocks.save }));
vi.mock('./accountSync', () => ({
  syncAccount: mocks.sync,
  accountRequest: mocks.request,
  pruneLocalMedia: mocks.prune,
  ownedByOtherAccount: (value: Library, accountId: string, server: string) => [value.sync ?? value.pendingOwner].some(owner => owner && (owner.accountId !== accountId || owner.server !== server)),
}));
vi.mock('./firebaseAccount', () => ({ authenticateAccount: mocks.authenticate, verifyAccountEmail: mocks.verify, socialAuthAvailable: () => false,
  accountError: (error: Error) => error.message, signOutAccount: vi.fn(), accountContext: vi.fn(), resetAccountPassword: vi.fn(), accountDeletionProof: vi.fn(), linkAccountProvider: vi.fn(),
}));
const session: AccountSession = {
  account: { id: '00000000-0000-4000-8000-000000000001', email: 'parent@example.test', displayName: 'Parent', emailVerified: true, providers: ['password'] },
  server: 'https://example.test', firebaseUid: 'parent',
  authConfig: { projectId: 'test-project', apiKey: 'public-key', appId: 'public-app', authDomain: 'example.test', providers: ['password'] },
};
let screen: ReactTestRenderer | undefined, controller: AccountController, allowed = true;
let library: Library;
const store = { library: undefined as Library | undefined, current: { current: undefined as Library | undefined }, flush: vi.fn(),
  commit: vi.fn(async (update: (library: Library) => Library) => { library = update(library); store.library = store.current.current = library; }),
  mergeSync: vi.fn(async (merge: (library: Library) => Library) => { library = merge(library); store.library = store.current.current = library; }),
};
function Harness() { controller = useAccount(store as unknown as Parameters<typeof useAccount>[0], allowed, mocks.restored); return null; }
async function mount(saved: AccountSession | null = session) {
  mocks.load.mockResolvedValue(saved);
  await act(async () => { screen = create(React.createElement(Harness)); });
}
async function advance(ms = 1500) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }
beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  state.server = session.server; state.foreground = 'active'; state.OS = 'android'; state.listeners.clear(); allowed = true;
  library = starterLibrary(); store.library = store.current.current = library;
  mocks.sync.mockResolvedValue({ revision: 0, boards: library.boards, assets: [] });
  mocks.authenticate.mockResolvedValue(session); mocks.verify.mockResolvedValue(session); mocks.request.mockResolvedValue({}); mocks.prune.mockResolvedValue(undefined); mocks.restored.mockResolvedValue(undefined);
});
afterEach(async () => { if (screen) await act(async () => screen!.unmount()); screen = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

it('automatically backs up a restored account even if old metadata had backup paused', async () => {
  await mount({ ...session, backupEnabled: false } as AccountSession); await advance();
  expect(mocks.sync).toHaveBeenCalledOnce(); expect(mocks.restored).toHaveBeenCalledOnce();
  expect(library.sync?.accountId).toBe(session.account.id);
});

it('refreshes keys written before a revision conflict when the retry succeeds', async () => {
  mocks.sync.mockImplementationOnce(async (_library, _account, _signal, keys: Set<string>) => {
    keys.add('restored-key');
    throw new ApiError('Conflict', 409);
  });
  await mount();
  await advance();
  expect(mocks.sync).toHaveBeenCalledTimes(2);
  expect(mocks.restored).toHaveBeenCalledExactlyOnceWith(false, new Set(['restored-key']));
});

it('starts backup after sign-in without a separate action and stops after sign-out', async () => {
  await mount(null); await advance(); expect(mocks.sync).not.toHaveBeenCalled();
  await act(async () => controller.authenticate('login', 'parent@example.test', 'password'));
  expect(mocks.save).toHaveBeenCalledWith(session);
  expect(controller.syncing).toBe(false);
  await advance(); expect(mocks.sync).toHaveBeenCalledOnce();
  await act(async () => controller.disconnect());
  await advance(30000); expect(mocks.sync).toHaveBeenCalledOnce(); expect(mocks.save).toHaveBeenLastCalledWith(null);
});

it.each(['android', 'web'])('installs starters before entering Home on %s without waiting for verification', async platform => {
  state.OS = platform;
  if (platform === 'web') {
    vi.stubGlobal('navigator', { onLine: true }); vi.stubGlobal('document', { hidden: false });
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  }
  library = newLibrary('fr-FR'); store.library = store.current.current = library;
  const signedIn = { ...session, account: { ...session.account, emailVerified: false } };
  const starterSnapshot = { revision: 0, boards: createStarterBoards(() => crypto.randomUUID()), assets: [] };
  mocks.authenticate.mockResolvedValue({ ...signedIn, starterSnapshot });
  await mount(null);
  await act(async () => controller.authenticate('register', 'parent@example.test', 'password'));
  expect(library.boards).toEqual(starterSnapshot.boards); expect(library.setup).toBeUndefined();
  expect(library.settings.languageProfile?.defaultLanguage).toBe('fr-FR');
  expect(library.sync?.snapshot).toEqual(starterSnapshot);
  expect(mocks.save).toHaveBeenCalledWith(signedIn);
  await advance(30000); expect(mocks.sync).not.toHaveBeenCalled();
  // Editing and deleting before verification must survive reauthentication, including deletion of all boards.
  library = { ...library, boards: [{ ...library.boards[0], title: 'My animals', revision: 1 }] };
  store.library = store.current.current = library;
  await act(async () => controller.authenticate('login', 'parent@example.test', 'password'));
  expect(library.boards.map(board => board.title)).toEqual(['My animals']);
  library = { ...library, boards: [] }; store.library = store.current.current = library;
  await act(async () => controller.authenticate('login', 'parent@example.test', 'password'));
  expect(library.boards).toEqual([]); expect(library.setup).toBeUndefined();
});

it('preserves owned boards and retries a failed starter save before remembering sign-in', async () => {
  const original = library.boards;
  const starterSnapshot = { revision: 0, boards: createStarterBoards(() => crypto.randomUUID()), assets: [] };
  mocks.authenticate.mockResolvedValue({ ...session, starterSnapshot });
  store.commit.mockRejectedValueOnce(new Error('Storage full'));
  await mount(null);
  await act(async () => { await expect(controller.authenticate('register', '', '')).rejects.toThrow('Storage full'); });
  expect(controller.session).toBeNull(); expect(mocks.save).not.toHaveBeenCalled();
  expect(library.boards).toEqual(original);
  await act(async () => controller.authenticate('login', '', ''));
  expect(library.boards).toEqual([...original, ...starterSnapshot.boards]);
  expect(store.commit.mock.invocationCallOrder.at(-1)).toBeLessThan(mocks.save.mock.invocationCallOrder[0]);
});

it('reports active sync until restored content is applied, independently of initial restoration', async () => {
  let finish!: (snapshot: { revision: number; boards: Library['boards']; assets: [] }) => void;
  mocks.sync.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await mount(); expect(controller.syncing).toBe(false);
  await advance(); expect(controller.syncing).toBe(true); expect(controller.restoring).toBe(false);
  await act(async () => { finish({ revision: 0, boards: library.boards, assets: [] }); });
  expect(controller.syncing).toBe(false); expect(library.sync?.accountId).toBe(session.account.id);
});

it('waits for verification then backs up automatically', async () => {
  await mount({ ...session, account: { ...session.account, emailVerified: false } });
  await advance(30000); expect(mocks.sync).not.toHaveBeenCalled();
  await act(async () => controller.verifyEmail('password', false));
  await advance(); expect(mocks.sync).toHaveBeenCalledOnce();
});

it('defers sync during play or editing and resumes when it is safe', async () => {
  allowed = false; await mount(); await advance(30000); expect(mocks.sync).not.toHaveBeenCalled();
  allowed = true; await act(async () => screen!.update(React.createElement(Harness)));
  await advance(); expect(mocks.sync).toHaveBeenCalledOnce();
});

it('keeps local edits after a network failure and retries automatically', async () => {
  mocks.sync.mockRejectedValueOnce(new Error('Offline'));
  await mount(); await advance(); expect(controller.backup.error).toBe('Offline'); expect(controller.backup.state).toBe('error'); expect(library.sync).toBeUndefined();
  await advance(30000); expect(mocks.sync).toHaveBeenCalledTimes(2); expect(library.sync?.accountId).toBe(session.account.id);
});

it('reports transport loss separately and clears it only after another sync starts', async () => {
  mocks.sync.mockRejectedValueOnce(new Error('Cannot reach service', { cause: new TypeError('Network request failed') }));
  await mount(); await advance(); expect(controller.backup.state).toBe('offline');
  await act(async () => controller.clearFeedback()); expect(controller.backup.state).toBe('offline');
  await advance(30000); expect(controller.backup.state).toBe('synced');
});

it('keeps newer edits pending when they arrive during an in-flight backup', async () => {
  let finish!: (snapshot: { revision: number; boards: Library['boards']; assets: [] }) => void;
  const original = library.boards;
  mocks.sync.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await mount(); expect(controller.backup.state).toBe('pending');
  await advance(); expect(controller.syncing).toBe(true); expect(controller.backup.state).toBe('syncing');
  library = { ...library, boards: library.boards.map(board => ({ ...board, title: 'Newer edit', revision: board.revision + 1 })) };
  store.library = store.current.current = library;
  await act(async () => { screen!.update(React.createElement(Harness)); });
  await advance(5000); // The edit's debounce must not be lost while the older transfer is running.
  await act(async () => { finish({ revision: 1, boards: original, assets: [] }); });
  expect(controller.backup.state).toBe('pending'); expect(controller.savedAt).toBeDefined();
  expect(library.boards[0].title).toBe('Newer edit');
  mocks.sync.mockResolvedValue({ revision: 2, boards: library.boards, assets: [] });
  await advance();
  expect(mocks.sync).toHaveBeenCalledTimes(2); expect(controller.backup.state).toBe('synced');
});

it('preserves an authentication error when automatic backup succeeds', async () => {
  await mount(); await advance();
  mocks.verify.mockRejectedValueOnce(new Error('Wrong password'));
  await act(async () => { await controller.verifyEmail('wrong', false).catch(() => {}); });
  expect(controller.error).toBe('Wrong password');
  await advance(16 * 60 * 1000); expect(mocks.sync).toHaveBeenCalledTimes(2);
  expect(controller.backup.state).toBe('synced'); expect(controller.error).toBe('Wrong password');
});

it('keeps an empty device in restoration after failure until a successful cloud retry', async () => {
  allowed = false; // An unauthenticated direct editor link must not prevent first-device restoration.
  library = { ...library, boards: [] }; store.library = store.current.current = library;
  mocks.sync.mockRejectedValueOnce(new Error('Offline'));
  await mount(); expect(controller.restoring).toBe(true);
  await advance(); expect(controller.restoring).toBe(true);
  expect(controller.syncing).toBe(false); expect(controller.backup.error).toBe('Offline');
  await act(async () => controller.retrySync());
  expect(controller.restoring).toBe(false); expect(library.boards.length).toBeGreaterThan(0);
});

it('does not sync an account belonging to another server or pending deletion', async () => {
  await mount({ ...session, server: 'https://old.example.test' }); await advance(30000);
  expect(controller.needsLogin).toBe(true); expect(mocks.sync).not.toHaveBeenCalled();
  await act(async () => screen!.unmount());
  await mount({ ...session, account: { ...session.account, deletionPending: true } }); await advance(30000);
  expect(mocks.sync).not.toHaveBeenCalled();
});

it('refreshes once at startup and limits healthy remote checks to every 15 minutes', async () => {
  library.sync = { accountId: session.account.id, server: session.server, savedAt: new Date().toISOString(), snapshot: { revision: 1, boards: library.boards, assets: [] } };
  await mount(); await advance(); expect(mocks.sync).toHaveBeenCalledOnce();
  await advance(14 * 60 * 1000); expect(mocks.sync).toHaveBeenCalledOnce();
  await advance(90 * 1000); expect(mocks.sync).toHaveBeenCalledTimes(2);
});

it('does not pull again on foreground or returning from an unchanged editor, but backs up edits promptly', async () => {
  await mount(); await advance();
  await act(async () => { state.listeners.forEach(listener => listener('active')); });
  allowed = false; await act(async () => screen!.update(React.createElement(Harness)));
  allowed = true; await act(async () => screen!.update(React.createElement(Harness)));
  await advance(); expect(mocks.sync).toHaveBeenCalledOnce();
  allowed = false;
  library = { ...library, boards: library.boards.map(board => ({ ...board, title: 'Edited', revision: board.revision + 1 })) };
  store.library = store.current.current = library;
  mocks.sync.mockResolvedValue({ revision: 2, boards: library.boards, assets: [] });
  await act(async () => screen!.update(React.createElement(Harness)));
  await advance(); expect(mocks.sync).toHaveBeenCalledOnce();
  allowed = true; await act(async () => screen!.update(React.createElement(Harness)));
  await advance(); expect(mocks.sync).toHaveBeenCalledTimes(2); expect(controller.backup.state).toBe('synced');
});

it('does not echo a downloaded board change back as another automatic sync', async () => {
  library.sync = { accountId: session.account.id, server: session.server, savedAt: new Date().toISOString(), snapshot: { revision: 0, boards: library.boards, assets: [] } };
  mocks.sync.mockResolvedValue({ revision: 1, boards: library.boards.map(board => ({ ...board, title: 'From another device', revision: board.revision + 1 })), assets: [] });
  await mount(); await advance();
  expect(library.boards[0].title).toBe('From another device');
  await advance(60000); expect(mocks.sync).toHaveBeenCalledOnce();
});

it('defers stale remote refresh in the background and resumes on foreground', async () => {
  await mount(); await advance();
  state.foreground = 'background';
  await advance(16 * 60 * 1000); expect(mocks.sync).toHaveBeenCalledOnce();
  state.foreground = 'active';
  await act(async () => { state.listeners.forEach(listener => listener('active')); });
  expect(mocks.sync).toHaveBeenCalledTimes(2);
});

it('allows immediate manual refresh while coalescing overlapping attempts', async () => {
  await mount(); await advance();
  let finish!: () => void;
  mocks.sync.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ revision: 1, boards: library.boards, assets: [] }); }));
  let manual!: Promise<void>;
  await act(async () => { manual = controller.retrySync(); });
  expect(controller.syncing).toBe(true);
  await act(async () => controller.retrySync());
  expect(mocks.sync).toHaveBeenCalledTimes(2);
  await act(async () => { finish(); await manual; });
  expect(controller.syncing).toBe(false);
  await advance(60000); expect(mocks.sync).toHaveBeenCalledTimes(2);
});

it('retries a failed manual refresh promptly even after a recent successful sync', async () => {
  await mount(); await advance();
  mocks.sync.mockRejectedValueOnce(new Error('Server unavailable'));
  await act(async () => controller.retrySync());
  expect(controller.backup.state).toBe('error');
  await advance(10000); expect(mocks.sync).toHaveBeenCalledTimes(2);
  await advance(30000); expect(mocks.sync).toHaveBeenCalledTimes(3); expect(controller.backup.state).toBe('synced');
});

it('resumes pending web backups on reconnection without refreshing recently synced content', async () => {
  state.OS = 'web';
  const browser = new EventTarget();
  vi.stubGlobal('window', browser); vi.stubGlobal('navigator', { onLine: true }); vi.stubGlobal('document', { hidden: false });
  await mount(); await advance();
  await act(async () => { browser.dispatchEvent(new Event('offline')); });
  expect(controller.backup.state).toBe('offline');
  await act(async () => { browser.dispatchEvent(new Event('online')); });
  expect(mocks.sync).toHaveBeenCalledOnce();
  await act(async () => { browser.dispatchEvent(new Event('offline')); });
  library = { ...library, boards: [] }; store.library = store.current.current = library;
  mocks.sync.mockResolvedValue({ revision: 2, boards: [], assets: [] });
  await act(async () => screen!.update(React.createElement(Harness)));
  await advance(); expect(mocks.sync).toHaveBeenCalledOnce();
  await act(async () => { browser.dispatchEvent(new Event('online')); });
  expect(mocks.sync).toHaveBeenCalledTimes(2); expect(controller.backup.state).toBe('synced');
});

it('blocks automatic and manual sync after expiry until the account signs in again', async () => {
  mocks.sync.mockRejectedValueOnce(new ApiError('Session expired', 401));
  await mount(); await advance(); expect(controller.needsLogin).toBe(true);
  await act(async () => controller.retrySync());
  await advance(16 * 60 * 1000); expect(mocks.sync).toHaveBeenCalledOnce();
  await act(async () => controller.authenticate('login', 'parent@example.test', 'password'));
  await advance(); expect(mocks.sync).toHaveBeenCalledTimes(2);
});

it('replaces another account’s local boards, drafts, and media when a new account registers on a shared device', async () => {
  const accountA = session;
  const accountB: AccountSession = { ...session, account: { ...session.account, id: '00000000-0000-4000-8000-000000000002', email: 'other@example.test', emailVerified: false }, firebaseUid: 'other' };
  const privateBoard = { ...library.boards[0], id: 'private-a', title: 'Account A private family board' };
  library = {
    ...library,
    boards: [privateBoard],
    favoriteBoardIds: ['private-a'],
    boardLastPlayedAt: { 'private-a': 12345 },
    creationDraft: { board: { ...privateBoard, id: 'draft-a' }, prompt: 'Secret prompt', suggestion: null },
    settings: { ...library.settings, activeBoardId: 'private-a', boardLanguages: { 'private-a': 'es-ES' } },
    sync: { accountId: accountA.account.id, server: accountA.server, savedAt: new Date().toISOString(), snapshot: { revision: 2, boards: [privateBoard], assets: [] } },
  };
  store.library = store.current.current = library;
  const starterSnapshot = { revision: 0, boards: createStarterBoards(() => crypto.randomUUID()), assets: [] };
  mocks.authenticate.mockResolvedValue({ ...accountB, starterSnapshot });

  await mount(null);
  await act(async () => controller.authenticate('register', 'other@example.test', 'password'));

  expect(library.boards).toEqual(starterSnapshot.boards);
  expect(library.boards.some(board => board.id === 'private-a')).toBe(false);
  expect(library.creationDraft).toBeUndefined();
  expect(library.favoriteBoardIds).toEqual([]);
  expect(library.boardLastPlayedAt).toEqual({});
  expect(library.settings.activeBoardId).toBeNull();
  expect(library.settings.boardLanguages).toEqual({});
  expect(library.sync?.accountId).toBe(accountB.account.id);
  expect(mocks.prune).toHaveBeenCalledWith([]);
  expect(mocks.restored).toHaveBeenCalledWith(true);
  expect(mocks.restored).toHaveBeenCalledOnce();
});

it('clears another account’s local library before restoring a returning account on a shared device', async () => {
  const accountA = session;
  const accountB: AccountSession = { ...session, account: { ...session.account, id: '00000000-0000-4000-8000-000000000002', email: 'other@example.test' }, firebaseUid: 'other' };
  const privateBoard = { ...library.boards[0], id: 'private-a', title: 'Account A board' };
  library = {
    ...library,
    boards: [privateBoard],
    favoriteBoardIds: ['private-a'],
    sync: { accountId: accountA.account.id, server: accountA.server, savedAt: new Date().toISOString(), snapshot: { revision: 1, boards: [privateBoard], assets: [] } },
  };
  store.library = store.current.current = library;
  const accountBBoard = { ...starterLibrary().boards[0], id: 'board-b', title: 'Account B board' };
  mocks.authenticate.mockResolvedValue(accountB);
  mocks.sync.mockResolvedValue({ revision: 4, boards: [accountBBoard], assets: [] });

  await mount(null);
  await act(async () => controller.authenticate('login', 'other@example.test', 'password'));

  expect(library.boards).toEqual([]);
  expect(library.sync).toBeUndefined();
  expect(controller.restoring).toBe(true);
  expect(mocks.prune).toHaveBeenCalledWith([]);

  await advance();
  expect(mocks.sync).toHaveBeenCalledOnce();
  expect(mocks.sync.mock.calls[0][0].boards).toEqual([]);
  expect(library.boards).toEqual([accountBBoard]);
  expect(library.sync?.accountId).toBe(accountB.account.id);
});

it('retries interrupted media cleanup before accepting the new session', async () => {
  library.pendingOwner = { accountId: 'previous', server: session.server };
  mocks.prune.mockRejectedValueOnce(new Error('Storage unavailable'));
  await mount(null);
  await act(async () => { await expect(controller.authenticate('login', '', '')).rejects.toThrow('Storage unavailable'); });
  expect(library.mediaResetPending).toBe(true);
  expect(mocks.save).not.toHaveBeenCalled();
  await act(async () => controller.authenticate('login', '', ''));
  expect(mocks.prune).toHaveBeenCalledTimes(2);
  expect(library.mediaResetPending).toBeUndefined();
  expect(controller.session).toEqual(session);
});

it('preserves local offline edits when the same account signs out and signs back in', async () => {
  const editedBoard = { ...library.boards[0], title: 'Offline edit before sign-out', revision: 2 };
  library = {
    ...library,
    boards: [editedBoard],
    sync: { accountId: session.account.id, server: session.server, savedAt: new Date().toISOString(), snapshot: { revision: 1, boards: [starterLibrary().boards[0]], assets: [] } },
  };
  store.library = store.current.current = library;
  mocks.authenticate.mockResolvedValue(session);

  await mount(null);
  await act(async () => controller.authenticate('login', 'parent@example.test', 'password'));

  expect(library.boards).toEqual([editedBoard]);
  expect(mocks.prune).not.toHaveBeenCalled();
});

it('requires sign-in before displaying or syncing a mismatched saved library', async () => {
  const foreignBoard = { ...library.boards[0], id: 'foreign-a', title: 'Foreign board' };
  const remoteBoard = { ...starterLibrary().boards[0], id: 'remote-b', title: 'Active account board' };
  library = {
    ...library,
    boards: [foreignBoard],
    sync: { accountId: '00000000-0000-4000-8000-000000000099', server: session.server, savedAt: new Date().toISOString(), snapshot: { revision: 1, boards: [foreignBoard], assets: [] } },
  };
  store.library = store.current.current = library;
  mocks.sync.mockResolvedValue({ revision: 2, boards: [remoteBoard], assets: [] });

  await mount(session);
  await advance();

  expect(controller.needsLogin).toBe(true);
  expect(mocks.sync).not.toHaveBeenCalled();
  expect(library.boards).toEqual([foreignBoard]);
  expect(mocks.prune).not.toHaveBeenCalled();
});

it('keeps ownership when a returning account signs out before the first successful backup', async () => {
  await mount(null);
  await act(async () => controller.authenticate('login', '', ''));
  expect(library.sync).toBeUndefined();
  expect(library.pendingOwner).toEqual({ accountId: session.account.id, server: session.server });
  await act(async () => controller.disconnect());
  mocks.authenticate.mockResolvedValue({ ...session, account: { ...session.account, id: 'other' } });
  await act(async () => controller.authenticate('login', '', ''));
  expect(library.boards).toEqual([]);
  expect(library.pendingOwner?.accountId).toBe('other');
  expect(mocks.sync).not.toHaveBeenCalled();
});
