import { defaultState, validateState } from "../core/model.js";
import { applyCommand, commandResponse } from "../core/commands.js";

export function createStateStore(storage) {
  let pending = Promise.resolve();
  const serialize = operation => {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  };
  async function read() {
    const stored = await storage.get("state");
    let state;
    try { state = stored.state ? validateState(stored.state) : defaultState(); }
    catch (cause) {
      const error = new Error(`已保存的配置存在错误，未修改原数据：${cause.message}`);
      error.code = "INVALID_STATE";
      error.field = cause.field;
      throw error;
    }
    if (JSON.stringify(state) !== JSON.stringify(stored.state)) await storage.set({ state });
    return state;
  }
  return {
    read: () => serialize(read),
    execute: command => serialize(async () => {
      const current = ["IMPORT_STATE", "RESET_STATE"].includes(command.type) ? undefined : await read();
      let result;
      try { result = applyCommand(current, command); }
      catch (error) {
        error.code ||= "INVALID_COMMAND";
        throw error;
      }
      if (JSON.stringify(result.state) !== JSON.stringify(current)) await storage.set({ state: result.state });
      return commandResponse(command, result);
    })
  };
}
