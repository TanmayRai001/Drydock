// Contract (implemented by the engine-core work):
//   export async function scanTarget(target: string, opts?: ScanOptions): Promise<ScanResult>
// `target` is a public GitHub repo URL (https://github.com/owner/repo) or, only when
// process.env.SHIPCHECK_ALLOW_LOCAL === "1", an absolute local directory path.
export {};
