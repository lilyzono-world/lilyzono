// Stands in for the app's own writer (desktop/src/save.rs), which has Rust tests
// for names, places and what a cancelled export leaves. Folders are Maps here.
const assert = require('node:assert/strict');

function folderSaver() {
  /** Finished exports: { name, files: Map(path → Buffer) }, name undefined for files put straight into the place. */
  const saved = [];
  const starts = [], calls = [];
  let job, id = 0;
  const saver = {
    saved, starts, calls, opened: 0, discarded: 0,
    /** No place is chosen in the dialog. */
    cancelled: false,
    /** Called before each write; may throw or return a reason to refuse. */
    onWrite: undefined,
    async fetch(address, { method, body }) {
      const url = new URL(address);
      assert.equal(url.origin, 'https://lilyzono-save.localhost');
      assert.equal(method, 'POST');
      const action = url.pathname.slice(1), query = Object.fromEntries(url.searchParams);
      calls.push(action);
      if (action === 'start') {
        starts.push(query);
        if (query.ask && saver.cancelled) return Response.json({ job: null });
        job = { name: query.name, files: new Map() };
        return Response.json({ job: ++id });
      }
      if (action === 'open') { saver.opened++; return Response.json(null); }
      assert.equal(query.job, String(id));
      if (action === 'write') {
        const refused = await saver.onWrite?.(query.path);
        if (refused) return new Response(refused, { status: 500 });
        job.files.set(query.path, Buffer.concat([job.files.get(query.path) ?? Buffer.alloc(0), Buffer.from(body)]));
        return Response.json(null);
      }
      if (action === 'discard') { saver.discarded++; job = undefined; return Response.json(null); }
      assert.equal(action, 'finish');
      saved.push(job);
      return Response.json({ folder: `D:\\Downloads${job.name ? `\\${job.name}` : ''}` });
    },
  };
  return saver;
}

module.exports = { folderSaver };
