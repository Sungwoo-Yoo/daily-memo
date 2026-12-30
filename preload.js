const { contextBridge, ipcRenderer } = require('electron');

const inv = (ch) => (...args) => ipcRenderer.invoke(ch, ...args);
const on = (ch) => (cb) => ipcRenderer.on(ch, (_e, ...a) => cb(...a));

const early = [];
let showToast = null;
ipcRenderer.on('app:toast', (_e, m) => (showToast ? showToast(m) : early.push(m)));

contextBridge.exposeInMainWorld('api', {
  platform: process.platform,
  win: { menu: inv('window:menu'), theme: inv('window:theme') },
  settings: { get: inv('settings:get'), set: inv('settings:set') },
  daily: {
    list: inv('daily:list'),
    read: inv('daily:read'),
    write: inv('daily:write'),
    append: inv('daily:append'),
    search: inv('daily:search'),
    previews: inv('daily:previews'),
  },
  pinned: {
    list: inv('pinned:list'),
    read: inv('pinned:read'),
    write: inv('pinned:write'),
    remove: inv('pinned:delete'),
  },
  todos: { get: inv('todos:get'), set: inv('todos:set'), ensure: inv('todos:ensure') },
  recurring: { get: inv('recurring:get'), set: inv('recurring:set') },
  index: { tags: inv('index:tags'), tag: inv('index:tag'), year: inv('index:year'), backlinks: inv('index:backlinks') },
  backup: { now: inv('backup:now'), open: inv('backup:open'), onDone: on('backup:done') },
  lock: { set: inv('lock:set'), clear: inv('lock:clear'), verify: inv('lock:verify') },
  update: {
    check: inv('update:check'),
    state: inv('update:state'),
    install: inv('update:install'),
    open: inv('update:open'),
    onStatus: on('update:status'),
  },
  history: { list: inv('history:list'), read: inv('history:read') },
  trash: { list: inv('trash:list'), restore: inv('trash:restore'), purge: inv('trash:purge') },
  saveAsset: inv('asset:save'),
  images: { scan: inv('images:scan'), clean: inv('images:clean') },
  exportNote: inv('export:note'),
  exportAll: inv('export:all'),
  pickFolder: inv('dialog:pickFolder'),
  openDataDir: inv('shell:openDataDir'),
  sync: {
    now: inv('sync:now'),
    test: inv('sync:test'),
    detect: inv('sync:detect'),
    onStatus: on('sync:status'),
  },
  quick: {
    submit: inv('quick:submit'),
    cancel: inv('quick:cancel'),
    openMain: inv('quick:open-main'),
    onShown: on('quick:shown'),
    onAdd: on('quick:add'),
  },
  cloud: {
    status: inv('cloud:status'),
    register: inv('cloud:register'),
    providers: inv('cloud:providers'),
    emailCode: inv('cloud:emailCode'),
    oauthStart: inv('cloud:oauthStart'),
    oauthPoll: inv('cloud:oauthPoll'),
    oauthFinish: inv('cloud:oauthFinish'),
    oauthCancel: inv('cloud:oauthCancel'),
    login: inv('cloud:login'),
    recover: inv('cloud:recover'),
    logout: inv('cloud:logout'),
    me: inv('cloud:me'),
    password: inv('cloud:password'),
    sessions: inv('cloud:sessions'),
    billing: inv('cloud:billing'),
    subscribe: inv('cloud:subscribe'),
    admin: inv('cloud:admin'),
    shares: inv('cloud:shares'),
    share: inv('cloud:share'),
    shareUpdate: inv('cloud:shareUpdate'),
    shareExpiry: inv('cloud:shareExpiry'),
    unshare: inv('cloud:unshare'),
    revoke: inv('cloud:revoke'),
    remove: inv('cloud:delete'),
    reconnect: inv('cloud:reconnect'),
    codeLeft: inv('cloud:codeLeft'),
    codeSeen: inv('cloud:codeSeen'),
    saveCode: inv('cloud:saveCode'),
    onStatus: on('cloud:status'),
  },
  onSettingsChanged: on('settings:changed'),
  onDataChanged: on('data:changed'),
  onFlushRequest: (cb) =>
    ipcRenderer.on('app:flush', async (_e, id) => {
      try {
        await cb();
      } finally {
        ipcRenderer.send('app:flushed', id);
      }
    }),
  onOpenToday: on('app:open-today'),
  // 화면이 준비되기 전에 온 알림은 모아 두었다가 보여 준다
  onToast: (cb) => {
    showToast = cb;
    early.splice(0).forEach((m) => cb(m));
  },
});
