/**
 * Hosted uploads go straight from the browser to Storage, because a Vercel function takes at most ~4.5 MB per request:
 * `<base>/sign` (the server checks the request and signs a path it picks), a PUT of the file to that signed URL, then
 * `<base>/finish`, where the server checks the stored file and moves it into place (or deletes it). The answer has the
 * shape of the finish route's, or of the step that failed.
 */
export async function directUpload(base: string, file: File, signBody: Record<string, unknown>): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const post = (url: string, body: unknown) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const read = async (res: Response) => (await res.json().catch(() => ({}))) as Record<string, unknown>;

  const signRes = await post(`${base}/sign`, signBody);
  const signed = await read(signRes);
  if (!signRes.ok || typeof signed.url !== "string" || typeof signed.id !== "string") return { ok: false, status: signRes.status, body: signed };

  const put = await fetch(signed.url, {
    method: "PUT",
    headers: { "content-type": typeof signed.content_type === "string" ? signed.content_type : "application/octet-stream", "x-upsert": "false", "cache-control": "max-age=3600" },
    body: file,
  });
  if (!put.ok) return { ok: false, status: put.status, body: { error: `The file could not be stored (error ${put.status}). Try again.` } };

  const finishRes = await post(`${base}/finish`, { id: signed.id });
  return { ok: finishRes.ok, status: finishRes.status, body: await read(finishRes) };
}
