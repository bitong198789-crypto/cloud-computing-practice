(() => {
"use strict";
if (document.querySelector('.note')) return;

const appwriteSdkUrl = "./appwrite.js";
const appwriteSdkIntegrity = "sha384-q7RqeakriEd7DumJ9TrlwzGkr910aL53Vkk2akvAW6gmDiOivQjEmCYPsETmNdxX";
let appwriteSdkPromise;

function loadQuizAppwriteSdk() {
  if (!appwriteSdkPromise) {
    appwriteSdkPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = appwriteSdkUrl;
      script.integrity = appwriteSdkIntegrity;
      script.crossOrigin = "anonymous";
      script.async = true;
      script.onload = () => {
        if (window.Appwrite?.Client && window.Appwrite?.TablesDB) resolve(window.Appwrite);
        else reject(new Error("账号服务组件加载失败，请稍后重试。"));
      };
      script.onerror = () => {
        script.remove();
        reject(new Error("账号服务组件暂时无法连接，请稍后重试。"));
      };
      document.head.append(script);
    }).catch(error => {
      appwriteSdkPromise = undefined;
      throw error;
    });
  }
  return appwriteSdkPromise;
}

function makeAppwriteAdapter(config, loadSdk = loadQuizAppwriteSdk) {
  const { endpoint, projectId, databaseId, tableId } = config;
  const address = new URL(endpoint);
  const isId = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/.test(value);
  if (address.protocol !== "https:" || !/^\/v1\/?$/.test(address.pathname) || address.username
      || address.password || address.search || address.hash || ![projectId, databaseId, tableId].every(isId)) {
    throw new Error("账号服务连接配置无效。");
  }

  let servicesPromise;
  function services() {
    if (!servicesPromise) {
      servicesPromise = Promise.resolve().then(loadSdk).then(sdk => {
        const client = new sdk.Client().setEndpoint(address.href.replace(/\/$/, "")).setProject(projectId);
        return { account: new sdk.Account(client), tables: new sdk.TablesDB(client), sdk };
      }).catch(error => {
        servicesPromise = undefined;
        throw error;
      });
    }
    return servicesPromise;
  }

  const status = (error, value) => Number(error?.code) === value;
  const rowMissing = error => status(error, 404) && ["row_not_found", "document_not_found"].includes(error.type);
  const sessionError = () => Object.assign(new Error("登录状态已变化，请重新登录。"), { code: 401 });
  const conflictError = () => Object.assign(new Error("账号进度已更新，请重新核对。"), { code: "CONFLICT" });

  async function getUser() {
    const { account } = await services();
    try {
      const user = await account.get();
      if (!isId(user.$id) || typeof user.email !== "string" || !user.email) throw sessionError();
      return { id: user.$id, email: user.email };
    } catch (error) {
      if (status(error, 401)) return null;
      throw error;
    }
  }

  async function assertAccount(userId) {
    if (!isId(userId) || (await getUser())?.id !== userId) throw sessionError();
    return services();
  }

  const rowParams = rowId => ({ databaseId, tableId, rowId: "cc_" + rowId });
  const validSnapshot = snapshot => Boolean(snapshot && typeof snapshot === "object" && snapshot.version === 1);

  function decodeProgress(row) {
    let snapshot;
    try {
      if (typeof row.snapshot === "string") snapshot = JSON.parse(row.snapshot);
    } catch {
      throw new Error("账号中的进度格式有误。");
    }
    if (!validSnapshot(snapshot) || !Number.isSafeInteger(row.revision) || row.revision < 1) {
      throw new Error("账号中的进度格式有误。");
    }
    return { snapshot, revision: row.revision };
  }

  return {
    getUser,
    async sendCode(email) {
      if (typeof email !== "string" || !email.trim()) throw new Error("请输入邮箱地址。");
      const { account, sdk } = await services();
      const challenge = await account.createEmailToken({ userId: sdk.ID.unique(), email: email.trim() });
      const tokenId = challenge.userId ?? challenge.$id;
      if (!isId(tokenId)) throw new Error("账号服务暂时无法生成验证码，请重试。");
      return tokenId;
    },
    async verifyCode(tokenId, code) {
      if (!isId(tokenId) || typeof code !== "string" || !/^\d{6}$/.test(code)) {
        throw new Error("请输入邮箱收到的 6 位验证码。");
      }
      const { account } = await services();
      // This SDK version passes the verification token as userId.
      const session = await account.createSession({ userId: tokenId, secret: code });
      const user = await getUser();
      if (!isId(session?.userId) || user?.id !== session.userId) throw sessionError();
      return user;
    },
    async signOut(userId) {
      try {
        const { account } = await assertAccount(userId);
        await account.deleteSession({ sessionId: "current" });
      } catch (error) {
        if (!status(error, 401) && !(status(error, 404) && error.type === "user_session_not_found")) throw error;
      }
    },
    async readProgress(userId) {
      const { tables } = await assertAccount(userId);
      try {
        return decodeProgress(await tables.getRow(rowParams(userId)));
      } catch (error) {
        if (rowMissing(error)) return null;
        throw error;
      }
    },
    async writeProgress(userId, snapshot, expectedRevision) {
      if (!validSnapshot(snapshot) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0
          || expectedRevision >= 2147483647) {
        throw new Error("练习进度格式有误。");
      }
      const { tables, sdk } = await assertAccount(userId);
      const params = rowParams(userId);
      const data = { snapshot: JSON.stringify(snapshot), revision: expectedRevision + 1 };
      if (expectedRevision === 0) {
        try {
          const owner = sdk.Role.user(userId);
          await tables.createRow({ ...params, data, permissions: [sdk.Permission.read(owner), sdk.Permission.update(owner)] });
          return { revision: data.revision };
        } catch (error) {
          if (status(error, 409)) throw conflictError();
          throw error;
        }
      }

      const { $id: transactionId } = await tables.createTransaction({ ttl: 60 });
      try {
        await tables.updateRow({ ...params, data, transactionId });
        // Read the committed row after staging, so changes on either side of the read cause a conflict.
        const latest = await tables.getRow(params);
        if (latest.revision !== expectedRevision) throw conflictError();
        await tables.updateTransaction({ transactionId, commit: true });
        return { revision: data.revision };
      } catch (error) {
        try {
          await tables.updateTransaction({ transactionId, rollback: true });
        } catch {
          // An expired or already closed transaction has nothing left to roll back.
        }
        if (status(error, 409) || rowMissing(error)) throw conflictError();
        throw error;
      }
    },
  };
}



"use strict";

function createQuizSync({ adapter, readGuest, apply, setStatus, chooseTransfer, storage, delay = 650 }) {
  const hintKey = "cc.account.session.v1";
  const cachePrefix = "cc.account.pending.v1.";
  let current = null;
  let codeTokenId = null;
  let timer = null;
  let verifyingUser = null;

  function read(key) {
    try { return storage?.getItem(key) || null; } catch { return null; }
  }

  function save(key, value) {
    try {
      if (value === null) storage?.removeItem(key);
      else storage?.setItem(key, value);
    } catch {
      // A cloud save remains possible when browser storage is unavailable.
    }
  }

  function status(mode, sync) {
    setStatus({ mode, email: current?.user.email, sync, available: true });
  }

  function detach(context) {
    if (current !== context) return;
    clearTimeout(timer);
    current = null;
    codeTokenId = null;
    verifyingUser = null;
    if (read(hintKey) === context.user.id) save(hintKey, null);
    apply(readGuest(), null);
    status("guest");
  }

  function persistPending(context) {
    const value = context.pending
      ? JSON.stringify({ revision: context.revision, snapshot: context.pending })
      : null;
    save(cachePrefix + context.user.id, value);
  }

  function readPending(id) {
    try {
      const value = JSON.parse(read(cachePrefix + id));
      return Number.isSafeInteger(value?.revision) && value.revision >= 0 && value.snapshot?.version === 1
        ? value : null;
    } catch { return null; }
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => { void flush(); }, delay);
  }

  function queue(snapshot) {
    if (!current) return;
    current.pending = JSON.parse(JSON.stringify(snapshot));
    persistPending(current);
    status("account", "saving");
    schedule();
  }

  async function resolveConflict(context) {
    status("account", "conflict");
    const remote = await adapter.readProgress(context.user.id);
    if (current !== context) return;
    const keepLocal = await chooseTransfer("conflict");
    if (current !== context) return;
    context.revision = remote?.revision || 0;
    const local = context.pending;
    const cloud = remote?.snapshot || null;
    const selected = keepLocal ? local : cloud;
    const combined = selected;
    context.pending = combined === cloud ? null : combined;
    if (!keepLocal || combined !== local) apply(combined, context.user.id);
    persistPending(context);
  }

  async function flush() {
    clearTimeout(timer);
    const context = current;
    if (!context) return;
    if (context.saving) return context.saving;
    if (!context.pending) return;
    const snapshot = context.pending;
    status("account", "saving");
    const attempt = async () => {
      let retry = false;
      try {
        const result = await adapter.writeProgress(context.user.id, snapshot, context.revision);
        if (current !== context) return;
        context.revision = result.revision;
        if (context.pending === snapshot) context.pending = null;
        retry = Boolean(context.pending);
        persistPending(context);
        status("account", retry ? "saving" : "saved");
      } catch (error) {
        if (current !== context) return;
        if (Number(error?.code) === 401) {
          detach(context);
        } else if (error?.code === "CONFLICT") {
          try {
            await resolveConflict(context);
            if (current !== context) return;
            retry = Boolean(context.pending);
            status("account", retry ? "saving" : "saved");
          } catch (failure) {
            if (Number(failure?.code) === 401) detach(context);
            else if (current === context) status("account", "offline");
          }
        } else {
          status("account", "offline");
        }
      } finally {
        context.saving = null;
        if (current === context && retry) schedule();
      }
    };
    context.saving = attempt();
    return context.saving;
  }

  async function attach(user, interactive) {
    const remote = await adapter.readProgress(user.id);
    const revision = remote?.revision || 0;
    const cached = readPending(user.id);
    const guest = readGuest();
    let selected = remote?.snapshot || null;
    let pending = null;
    if (cached) {
      const identical = JSON.stringify(cached.snapshot) === JSON.stringify(selected);
      if (!identical) {
        const cloud = selected;
        if (cached.revision === revision) {
          selected = pending = cached.snapshot;
        } else {
          const keepLocal = await chooseTransfer("conflict");
          selected = keepLocal ? cached.snapshot : cloud;
          if (selected !== cloud) pending = selected;
        }
      }
    } else if (interactive && guest?.version === 1
      && (guest.round || guest.history?.length || Object.keys(guest.marks || {}).length)
      && await chooseTransfer(remote ? "existing" : "new")) {
      selected = pending = guest;
    }
    current = { user, revision, pending, saving: null };
    save(hintKey, user.id);
    persistPending(current);
    apply(selected, user.id);
    status("account", pending ? "saving" : "saved");
    if (pending) await flush();
  }

  async function restore() {
    if (current) return;
    status("loading");
    try {
      const user = await adapter.getUser();
      if (user) await attach(user, false);
      else save(hintKey, null);
    } catch {
      // The visitor can keep using the local practice while the backend is unavailable.
    } finally {
      if (!current) status("guest");
    }
  }

  async function refresh() {
    const context = current;
    if (!context) return;
    if (context.pending || context.saving) return flush();
    const revision = context.revision;
    try {
      const latest = await adapter.readProgress(context.user.id);
      if (current !== context || context.pending || context.saving || context.revision !== revision) return;
      if (latest && latest.revision > revision) {
        context.revision = latest.revision;
        apply(latest.snapshot, context.user.id);
      }
      status("account", "saved");
    } catch (error) {
      if (Number(error?.code) === 401) detach(context);
      else if (current === context && !context.pending && !context.saving) status("account", "offline");
    }
  }

  return {
    signedIn: () => Boolean(current),
    hadSession: () => Boolean(read(hintKey)),
    queue,
    flush,
    refresh,
    restore,
    handleStorageChange(key, value) {
      if (current && (key === hintKey || key === null) && current.user.id !== value) detach(current);
    },
    async sendCode(email) {
      const existing = await adapter.getUser(); if (existing) {
        if (existing.email.toLowerCase() !== email.toLowerCase()) {
          if (!confirm("浏览器已登录 " + existing.email + "。切换邮箱将退出原账号，是否继续？")) return true;
          await adapter.signOut(existing.id);
        } else {
          await attach(existing, true);
          return true;
        }
      }
      codeTokenId = await adapter.sendCode(email);
      verifyingUser = null;
    },
    async verifyCode(code) {
      if (!codeTokenId) throw new Error("请先获取邮箱验证码。");
      verifyingUser ??= await adapter.verifyCode(codeTokenId, code);
      save(hintKey, verifyingUser.id);
      await attach(verifyingUser, true);
      codeTokenId = null;
      verifyingUser = null;
    },
    async signOut() {
      const context = current;
      if (!context) return;
      await flush();
      if (current !== context) return;
      await adapter.signOut(context.user.id);
      detach(context);
    },
  };
}
const config = {"endpoint":"https://sgp.cloud.appwrite.io/v1","projectId":"6b11a8c1000cf260e0e8","databaseId":"quiz","tableId":"progress"};
const entry = document.querySelector('#account');
const badge = document.querySelector('#status');
const dialog = document.createElement('dialog');
document.body.append(dialog);
let accountStatus = {};
const labels = { saved: '已同步', saving: '同步中', conflict: '进度冲突', offline: '待同步' };
function readGuest() {
  return JSON.parse(localStorage.getItem('cc.guest') || 'null');
}
function chooseTransfer(mode) {
  const conflict = mode === 'conflict';
  const existing = mode === 'existing';
  const message = conflict ? '其他设备已经更新了进度。请选择保留哪份作答、交卷记录和复习标记。'
    : existing ? '账号已有记录。导入会替换账号里的作答、交卷记录和复习标记，游客记录仍保存在本机。'
    : '是否将本机游客的作答、交卷记录和复习标记导入账号？本机游客记录将保留。';
  const choice = document.createElement('dialog');
  choice.innerHTML = `<h2>${conflict ? '选择练习进度' : '导入游客进度'}</h2><p>${message}</p>
    <div class="row"><button class="primary">${conflict || existing ? '保留云端进度' : '暂不导入'}</button>
    <button>${conflict ? '用本机进度替换云端' : existing ? '用游客进度替换云端' : '导入游客进度'}</button></div>`;
  document.body.append(choice);
  return new Promise(resolve => {
    choice.oncancel = event => event.preventDefault();
    choice.querySelectorAll('button').forEach((b,i) => b.onclick = () => {
      choice.close(); choice.remove(); resolve(Boolean(i));
    });
    choice.showModal();
  });
}
const sync = createQuizSync({
  adapter: makeAppwriteAdapter(config), readGuest, chooseTransfer, storage: localStorage,
  setStatus(status) {
    accountStatus = status;
    entry.disabled = status.mode === 'loading';
    entry.textContent = status.mode === 'account' ? '我的账号' : '邮箱登录';
    badge.textContent = status.mode === 'account' ? labels[status.sync]
      : status.mode === 'loading' ? '正在恢复账号' : '游客 · 本机保存';
  },
  apply(snapshot, id) {
    storageKey = id ? 'cc.user.' + id : 'cc.guest';
    state = snapshot || {version:1,marks:{},round:null,history:[]};
    localStorage.setItem(storageKey, JSON.stringify(state));
    document.getElementById('modal')?.close();
    home();
  }
});
window.saveCloud = () => sync.queue(state);
window.login = () => {
  const active = sync.signedIn();
  dialog.innerHTML = `<div class="row"><h2>${active ? '我的账号' : '邮箱登录'}</h2><button aria-label="关闭">关闭</button></div>
    <p></p><form>${active ? '<div class="row"><button type="button">立即同步</button><button>退出登录</button></div>'
    : '<label>邮箱地址<input style="display:block;margin:10px 0 18px" type="email" required autocomplete="email" placeholder="请输入邮箱地址"></label><button class="primary">获取验证码</button>'}</form>
    <p role="alert" style="color:#b12534"></p>`;
  const form = dialog.querySelector('form');
  const message = dialog.querySelector('p');
  const error = dialog.querySelector('[role=alert]');
  const close = dialog.querySelector('button');
  close.onclick = () => dialog.close();
  dialog.oncancel = event => { if (close.disabled) event.preventDefault(); };
  message.textContent = active ? accountStatus.email + ' · ' + labels[accountStatus.sync]
    : '登录后可跨设备继续练习。与计算机接口技术练习站共用登录会话，各科进度独立。';
  if (active) form.querySelector('button').onclick = async () => {
    await sync.refresh();
    if (!sync.signedIn()) return dialog.close();
    message.textContent = accountStatus.email + ' · ' + labels[accountStatus.sync];
  };
  let sent = false;
  form.onsubmit = async event => {
    event.preventDefault();
    error.textContent = '';
    const submit = form.querySelector('button:not([type=button])');
    close.disabled = submit.disabled = true;
    try {
      if (active) {
        await sync.flush();
        if (accountStatus.sync === 'offline') {
          error.textContent = '有进度未同步，请联网后重试。'; return;
        }
        await sync.signOut();
      } else if (sent) {
        await sync.verifyCode(form.querySelector('input').value.trim());
      } else {
        const email = form.querySelector('input').value.trim();
        if (!await sync.sendCode(email)) {
          sent = true;
          message.textContent = '已向 ' + email + ' 发送验证码。';
          form.innerHTML = '<label>6 位验证码<input style="display:block;margin:10px 0 18px" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" required></label><div class="row"><button class="primary">登录</button><button type="button">重新获取</button></div>';
          form.querySelector('[type=button]').onclick = window.login;
          form.querySelector('input').focus();
          return;
        }
      }
      dialog.close();
    } catch (e) {
      error.textContent = e.code === 429 ? '请求过于频繁，请稍后重试。'
        : sent && (e.code === 401 || e.code === 400) ? '验证码有误或已过期，请重试。'
        : location.protocol === 'file:' ? '本地文件无法连接账号服务，请通过在线网址登录。'
        : '账号服务连接失败，请检查网络后重试。';
    } finally {
      close.disabled = submit.disabled = false;
    }
  };
  if (!dialog.open) dialog.showModal();
};
if (sync.hadSession()) void sync.restore();
window.addEventListener('storage', e => sync.handleStorageChange(e.key, e.newValue));
window.addEventListener('online', sync.refresh);
window.addEventListener('focus', sync.refresh);
window.addEventListener('pagehide', sync.flush);
document.addEventListener('visibilitychange', () => document.hidden ? sync.flush() : sync.refresh());
})();

/**
Appwrite Web SDK 29.5.0 (appwrite.js)
Copyright (c) 2026 Appwrite (https://appwrite.io) and individual contributors.
All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

    1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

    2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

    3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
Adapted adapter and sync logic from computer-interfaces-practice
MIT License

Copyright (c) 2026 bitong198789-crypto

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

*/

