# bluemap

This directory builds the BlueMap browser library with Vite 6, Vue 3 and Sass.

## Recommended IDE Setup

[VSCode](https://code.visualstudio.com/) + [Volar](https://marketplace.visualstudio.com/items?itemName=Vue.volar) (and disable Vetur) + [TypeScript Vue Plugin (Volar)](https://marketplace.visualstudio.com/items?itemName=Vue.vscode-typescript-vue-plugin).

## Customize configuration

See [Vite Configuration Reference](https://vitejs.dev/config/).

## Build

Run these commands from `common/webapp`. The Gradle webapp task also uses `npm ci`.

```sh
npm ci --ignore-scripts
npm run build
```

With Bun, use `bun install --frozen-lockfile --ignore-scripts` and `bun run build`. Keep both lockfiles in sync when changing dependencies. Build before packing the library so the archive contains `dist/`.

## Browser imports

The host page needs a `#map-container` element for the map and a separate mount point for the controls, such as `#map-ui`. Provide the BlueMap settings, languages and map data at runtime. The host theme supplies colors through CSS variables such as `--theme-bg` and `--theme-fg`.

With a bundler, import the stylesheet and the default ES module export.

```js
import 'bluemap/dist/bluemap.css'
import bluemap from 'bluemap/dist/bluemap.mjs'

await bluemap.load('#map-ui')
```

The package root points to `dist/bluemap.umd.js`. For plain HTML, load `dist/bluemap.css` and that script, then call `window.Bluemap.load('#map-ui')`. Both formats expose the same API as `window.BlueMapModule`. Importing the library alone leaves the map unmounted.

### Mounting and cleanup

The library manages one map at a time. A new `load()` replaces the previous map, even during startup. Removing either host also stops the map. For immediate cleanup, call `bluemap.dispose()` or use the function returned by a successful load.

```js
const unmount = await bluemap.load('#map-ui')
// When this view closes, release only its own map.
unmount?.()
```

Both cleanup methods are safe to repeat. The returned function leaves a newer map alone. To stop an in-progress load, pass `{ signal: controller.signal }` as the second argument to `load()` and call `controller.abort()` when the view closes. A canceled load resolves without a cleanup function and emits no `bluemap:ready` event.

### Loading failures

If the language configuration or main settings cannot load, the map host displays the error and `load()` resolves without a cleanup function. Call `load()` again after fixing the configuration.

At startup, BlueMap tries the linked world first, then the remaining configured worlds in display order. If none can load, the controls stay mounted with a retry button. The button and `window.BlueMapBridge.updateMap()` retry the original selection and camera. The window receives `bluemap:ready` once a world opens. The map container receives `bluemapMapReady` after each successful switch, once the camera and initial live marker requests have settled.

### Browser regression tests

Build the library, then open [tests/index.html](tests/index.html) directly in a WebGL 2 browser. The suite opens one test at a time and links to each standalone page for reruns. Keep the tab visible so animation frames can run. The tests use the production UMD bundle and synthetic worlds. No server, live map or extra test dependency is needed.

- `lifecycle.html` checks geometry loading, marker updates, keyboard handling, host removal, replacement, repeated disposal and cancellation.
- `input.html` checks host form editing, incomplete coordinates, switching views with controls held, touch cancellation and pointer lock fallbacks.
- `loading.html` checks startup diagnostics, unavailable worlds, retry, failed refreshes and late responses. Its simulated errors produce expected console messages.
- `markers.html` checks live HTML and POI refresh, label sorting, overlay cleanup and WebGL geometry counts.
- `menu.html` checks lighting and tooltip cleanup across worlds, plus fullscreen and screenshot handling with simulated permissions and downloads.
- `navigation.html` checks camera links, zoom limits, reset, compass and overlapping world changes with delayed live data.
- `players.html` checks cross-world following, custom player image paths, canceled lookups and animation cleanup.
- `storage.html` checks restricted browser storage, quota exhaustion, corrupt preferences and disabled history updates.
- `terrain.html` checks height sampling across tile detail levels, negative heights, distant coordinates, free flight and picking.
- `tiles.html` checks complete tile coverage, concurrent loading, indexed geometry, failed and canceled requests, cache refresh and zoom.
- `viewport.html` checks a hidden mount, container resizing, display resolution, picking after scrolling, mouse dragging and touch controls.

### Compile and Hot-Reload for Development

```sh
npm run dev
```

### Lint with [ESLint](https://eslint.org/)

```sh
npm run lint
```
