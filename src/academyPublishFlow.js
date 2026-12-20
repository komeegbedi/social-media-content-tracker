/* Publishing a course or resource, phase by phase — pure, framework-free
   (Node-tested in academyPublishFlow.test.js). Finding 1.9.

     prepare  — wait for uploads, save pending edits → the rev to publish
     publish  — server check + publish transaction (the only phase that publishes)
     record   — the confirmed result is recorded and shown BEFORE anything else runs
     refresh  — re-read the published side for display

   A failure in prepare or publish means nothing was published. A failure in refresh
   happens AFTER a confirmed publish: it is reported separately (the page couldn't
   update), and retrying it only re-reads — it never publishes again. */
export async function runPublishPhases({ prepare, publish, onPublished, refresh }) {
  let rev;
  try { rev = await prepare(); } catch (error) { return { ok: false, phase: "prepare", error }; }
  let result;
  try { result = await publish(rev); } catch (error) { return { ok: false, phase: "publish", error }; }
  try { onPublished(result); } catch { /* display only: the publish itself is confirmed */ }
  try { await refresh(); return { ok: true, result, refreshError: null }; }
  catch (refreshError) { return { ok: true, result, refreshError }; }
}
