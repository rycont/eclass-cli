import { connect } from "cloudflare:sockets";
import "./wasm_exec.js";
import wasm from "./eclass.wasm";
import { writeShim } from "./write-shim";

type KV = {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
};

export type Env = {
  SESSION: KV;
  ECLASS_ID: string;
  ECLASS_PASSWORD: string;
  MCP_TOKEN: string;
  MCP_TOKEN_DANIEL?: string;
  MCP_TOKEN_RAKAZO?: string;
};

const toBytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

function toB64(u8: Uint8Array): string {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) {
    s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

// Workers의 fetch()는 서강대의 불완전한 인증서 체인을 거부한다(526). raw 소켓은
// 그 검증 경로를 안 타므로 여기로 우회한다. 자세한 사정은 eclass/transport_js.go 참고.
async function socketFetch(hostname: string, port: string, b64req: string): Promise<string> {
  const sock = connect({ hostname, port: Number(port) }, { secureTransport: "on", allowHalfOpen: false });
  try {
    const w = sock.writable.getWriter();
    await w.write(toBytes(b64req));
    w.releaseLock();

    const reader = sock.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
    }
    reader.releaseLock();

    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    return toB64(out);
  } finally {
    // 이걸 빠뜨리면 다음 요청이 "Stream was cancelled"로 깨진다.
    try {
      await sock.close();
    } catch {
      /* 이미 닫힘 */
    }
  }
}

let running = false;

/**
 * CLI 한 번 실행. 출력은 커맨드가 찍은 JSON 한 줄이다.
 *
 * 여기서 모듈 스코프에 Promise를 남겨 요청 간에 이어 붙이면 안 된다. Workers가
 * 이전 요청 컨텍스트의 I/O로 간주해 "Stream was cancelled"로 끊는다(직렬화 큐를
 * 넣었다가 실제로 깨졌다). 상태는 전부 이 함수 호출 안에서 시작하고 끝난다.
 *
 * ponytail: 콘솔 가로채기와 호스트 훅은 전역이라 한 아이솔레이트에서 동시 실행이
 * 겹치면 출력이 섞인다. 에이전트 호출은 순차라 실측상 문제 없었다. 겹치기 시작하면
 * 그때 Durable Object로 요청을 격리할 것.
 */
export async function runEclass(
  env: Env,
  args: string[],
): Promise<{ text: string; ok: boolean }> {
  if(running) return {text:JSON.stringify({error:"worker busy; retry later"}),ok:false};
  running=true;
  try {
    const g = globalThis as Record<string, unknown>;

    // Go 쪽 transport_js.go / store_js.go 가 이 이름들로 호스트를 부른다.
    g.eclassSocketFetch = socketFetch;
    g.eclassStoreGet = async (name: string) =>
      name === "credentials"
        ? JSON.stringify({ id: env.ECLASS_ID, password: env.ECLASS_PASSWORD })
        : await env.SESSION.get(name);
    g.eclassStoreSet = async (name: string, value: string | null) =>
      value === null ? env.SESSION.delete(name) : env.SESSION.put(name, value);

    // wasm_exec.js의 fs 셔틀은 fd를 구분하지 않고 전부 console로 보낸다.
    // 성공이든 실패든 JSON 한 줄이라 합쳐 받고 종료 코드로 성패를 가른다.
    const lines: string[] = [];
    const orig = { log: console.log, warn: console.warn, error: console.error };
    const sink = (...a: unknown[]) => void lines.push(a.join(" "));
    console.log = console.warn = console.error = sink;

    let code = 0;
    const exporting = args[0] === "course" && ["download", "syllabus"].includes(args[2]);
    const output: string[] = [], errors: string[] = [];
    const shim = writeShim(t => output.push(t), t => errors.push(t));
    const previous = {fs:g.fs,process:g.process,path:g.path};
    if(exporting) Object.assign(g, {fs:shim.fs,process:shim.process,path:shim.path});
    try {
      const run = async (argv:string[]) => {
        const go = new (g.Go as new () => any)();
        go.argv = ["eclass", ...argv];
        go.exit = (c:number) => { code=c; };
        await go.run(await WebAssembly.instantiate(wasm, go.importObject));
      };
      await run(args);
      if(exporting) {
        const raw = output.join("").trim();
        // Any warning is an incomplete capture, never a successful export.
        if(code!==0 || errors.length || shim.failed()) return {text:JSON.stringify({ok:false,stdout:raw,stderr:errors.join("")}),ok:false};
        let result: any;
        try {result=JSON.parse(raw);} catch {return {text:JSON.stringify({ok:false,error:"CLI returned invalid JSON",stdout:raw}),ok:false};}
        if((Array.isArray(result) && result.some(x => x.ok === false)) || result?.ok === false) return {text:JSON.stringify({ok:false,result}),ok:false};
        const files=[];
        for(const [path,data] of shim.files) {
          const digest=await crypto.subtle.digest("SHA-256",data);
          files.push({path:path.slice("/work/".length),byte_size:data.length,sha256:Array.from(new Uint8Array(digest)).map(b=>b.toString(16).padStart(2,"0")).join(""),base64:toB64(data)});
        }
        if(!files.length)return {text:JSON.stringify({ok:false,error:"CLI returned no files",result}),ok:false};
        return {text:JSON.stringify({ok:true,result,files}),ok:true};
      }
      return {text:lines.join("\n").trim(),ok:code===0};
    } finally {
      Object.assign(console, orig);
      if(exporting)Object.assign(g,previous);
    }
  } finally { running=false; }
}
