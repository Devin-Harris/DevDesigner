# Render bench

Compares the editor's DOM/SVG canvas with an Excalidraw-style canvas 2D prototype on the same synthetic scenes. Results and conclusions: `docs/audits/08-canvas-rendering-profile.md`.

## Files

- `scene.js`: deterministic scenes (`makeScene(n)`).
- `harness.js`: per-frame timing and the four scenarios.
- `canvas-renderer.js` and `canvas.html`: the prototype (modes `direct`, `cached`, `snapshot`).
- `serve.py`: a static server with CORS and `Document-Policy: js-profiling`. With a directory argument, it serves an SPA build with an `index.html` fallback.

## Canvas prototype

1. Run `python tools/render-bench/serve.py 4310` (or the `render-bench` launch entry).
2. Open `http://localhost:4310/canvas.html?w=820&h=814&mode=snapshot`. Set `w`/`h` to the editor canvas size you compare against.
3. In the console, run:

   ```js
   await bench.runAll([250, 1000, 3000, 6000], 'snapshot', 90)
   ```

   Keep runs short in tools that time out: one count per call, and fewer frames for big scenes.

## Editor

1. Make the store reachable from the page in a scratch build only. Add as the first line of `EditorComponent`'s constructor:

   ```ts
   (globalThis as unknown as { __ddBenchStore: unknown }).__ddBenchStore = this.store;
   ```

2. Build it, then revert the line:

   ```sh
   npx ng build --configuration production --output-path <scratch>/client-prod
   ```

3. Serve the build with `python tools/render-bench/serve.py 4311 <scratch>/client-prod/browser`.
4. Open `http://localhost:4311/guide/select` and press Full screen. A guide sandbox never reaches a server.
5. In the console, run:

   ```js
   const s = globalThis.__ddBenchStore;
   const { makeScene } = await import('http://localhost:4310/scene.js');
   const H = await import('http://localhost:4310/harness.js');
   const r = document.querySelector('.canvas').getBoundingClientRect();
   const { schema, world } = makeScene(1000);
   s.applyRemote({ kind: 'project.replaced', schema });
   await H.scenarios({
     size: () => ({ w: r.width, h: r.height }),
     setViewport: (x, y, z) => s.setViewport(x, y, z),
     moveItem: (id, x, y) => s.moveItemsLocal({ elements: new Map([[id, { x, y }]]) }),
   }, world, schema.elements.find((e) => e.type === 'rectangle').id, 90);
   ```

In a dev build, `ng.getComponent` on the editor element reaches the same store without a hook. Dev mode's extra checks inflate script time, though.
