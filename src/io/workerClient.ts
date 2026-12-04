// Worker との要求・応答を id で対応付ける小さな仕組み

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

export function createWorkerClient<Req extends object, Res>(create: () => Worker) {
  let worker: Worker | null = null;
  let seq = 0;
  const pending = new Map<number, Pending>();

  const get = () => {
    if (!worker) {
      worker = create();
      worker.onmessage = (e: MessageEvent<{ id: number; error?: string }>) => {
        const p = pending.get(e.data.id);
        if (!p) return;
        pending.delete(e.data.id);
        if (e.data.error) p.reject(new Error(e.data.error));
        else p.resolve(e.data);
      };
      worker.onerror = (e) => {
        for (const p of pending.values()) p.reject(new Error(e.message || 'Worker でエラーが発生しました'));
        pending.clear();
        worker?.terminate();
        worker = null;
      };
    }
    return worker;
  };

  return (req: Req, transfer: Transferable[] = []): Promise<Res> => {
    const id = ++seq;
    return new Promise<Res>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      get().postMessage({ ...req, id }, transfer);
    });
  };
}
