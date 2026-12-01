// The `devin acp` child: the shared JSON-RPC stdio process (../jsonrpc.ts), JSON-RPC 2.0 as ACP wants it.
// `devin acp` ignores EOF on stdin, so the adapter stops it with a short grace: the shared stop() then
// sends SIGTERM.
import { JsonRpcProcess, RpcError } from "../jsonrpc.ts";

export { RpcError as DevinRpcError };
export type { ExitInfo, RequestId } from "../jsonrpc.ts";

export class DevinProcess extends JsonRpcProcess {
  constructor(opts: { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv }) {
    super({ ...opts, label: "Devin", jsonrpc: true });
  }
}
