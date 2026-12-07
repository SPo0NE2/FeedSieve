import { validateState } from "../core/model.js";
import { APP_VERSION, PROTOCOL_VERSION, PROMOTION_CATEGORIES, PAGE_SCOPES } from "../core/catalog.js";

export { PROTOCOL_VERSION };

function connectionError() {
  const error = new Error("扩展连接失效。请在扩展管理页重新加载 FeedSieve，再刷新 B 站页面并重新打开规则管理。");
  error.code = "CONNECTION_LOST";
  return error;
}

function versionError() {
  const error = new Error("界面与后台版本不一致。请重新加载扩展，再刷新 B 站页面并重新打开规则管理；原有规则会保留。");
  error.code = "VERSION_MISMATCH";
  return error;
}

export async function verifyRuntime(runtime) {
  let response;
  try { response = await runtime.sendMessage({ type: "GET_RUNTIME_INFO", protocol: PROTOCOL_VERSION }); }
  catch { throw connectionError(); }
  if (!response) throw connectionError();
  const info = response.data;
  if (!response.ok || info?.version !== APP_VERSION || info?.protocol !== PROTOCOL_VERSION
    || !Array.isArray(info.categories) || Object.keys(PROMOTION_CATEGORIES).some(c => !info.categories.includes(c))
    || !Array.isArray(info.scopes) || Object.keys(PAGE_SCOPES).some(s => !info.scopes.includes(s))) {
    throw versionError();
  }
  return response.data;
}

const queries = new Set([
  "GET_STATE", "GET_ACTIVITY", "GET_PAGE_SAMPLES", "GET_RUNTIME_INFO",
  "OPEN_OPTIONS", "REPORT", "GET_TAG_CACHE", "PUT_TAG_CACHE"
]);

export function createClient(runtime) {
  let verification;
  const invoke = async (type, payload = {}) => {
    if (!queries.has(type)) {
      if (!verification) verification = verifyRuntime(runtime);
      try { await verification; }
      catch (error) { verification = undefined; throw error; }
    }
    let response;
    try { response = await runtime.sendMessage({ ...payload, type, protocol: PROTOCOL_VERSION, version: APP_VERSION }); }
    catch { throw connectionError(); }
    if (!response) throw connectionError();
    if (!response.ok) {
      if (response.code === "VERSION_MISMATCH") verification = undefined;
      const error = new Error(response.error || "操作失败，请重试。");
      error.code = response.code || "OPERATION_FAILED";
      error.field = response.field;
      throw error;
    }
    const data = response.data;
    if (data?.schemaVersion) return validateState(data);
    if (data?.state?.schemaVersion) return { ...data, state: validateState(data.state) };
    return data;
  };
  invoke.checkRuntime = async () => {
    verification = verifyRuntime(runtime);
    try { return await verification; }
    catch (error) { verification = undefined; throw error; }
  };
  return invoke;
}

let client;
const currentClient = () => client ||= createClient(chrome.runtime);
export const request = (...args) => currentClient()(...args);
export const checkRuntime = () => currentClient().checkRuntime();

export function subscribeState(listener, onError, storage = chrome.storage) {
  const changed = (changes, area) => {
    if (area !== "local" || !changes.state?.newValue) return;
    try { listener(validateState(changes.state.newValue)); }
    catch (error) { onError(error); }
  };
  storage.onChanged.addListener(changed);
  return () => storage.onChanged.removeListener(changed);
}
