/*
 * This file is part of BlueMap, licensed under the MIT License (MIT).
 *
 * Copyright (c) Blue (Lukas Rieger) <https://bluecolored.de>
 * Copyright (c) contributors
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */

import { createApp } from 'vue';
import App from './App.vue';
import * as BlueMap from "./js/BlueMap";
import { BlueMapApp } from "./js/BlueMapApp";
import { i18nModule, loadLanguageSettings } from "./i18n";

// A page has one map and one global bridge. Each load owns its own cleanup
// callback so a late unmount cannot dispose a newer map.
let activeDispose;

function dispose() {
  activeDispose?.();
}

async function load(el, { signal } = {}) {
  if (signal?.aborted) return;
  dispose();

  const container = document.getElementById("map-container");
  const previousLanguage = document.documentElement.getAttribute("lang");
  const lifetime = new AbortController();
  const restoreGlobals = [];
  let bluemap, vue, observer, ui, uiRoot, hadVueAttribute;

  function expose(key, value) {
    const previous = Object.getOwnPropertyDescriptor(window, key);
    window[key] = value;
    restoreGlobals.push(() => {
      if (window[key] !== value) return;
      if (previous) Object.defineProperty(window, key, previous);
      else delete window[key];
    });
  }

  function unmount() {
    if (lifetime.signal.aborted) return;
    observer?.disconnect();
    signal?.removeEventListener("abort", unmount);
    if (activeDispose === unmount) activeDispose = undefined;
    lifetime.abort();
    for (const restore of restoreGlobals) restore();
    if (document.documentElement.lang === i18nModule.global.locale.value) {
      if (previousLanguage === null) document.documentElement.removeAttribute("lang");
      else document.documentElement.lang = previousLanguage;
    }
    try {
      if (uiRoot) {
        vue.unmount();
        if (!hadVueAttribute) ui.removeAttribute("data-v-app");
      }
    } finally {
      bluemap?.dispose();
    }
  }

  activeDispose = unmount;
  signal?.addEventListener("abort", unmount, { once: true });
  try {
    ui = typeof el === "string" ? document.querySelector(el) : el;
    if (!container || !ui?.isConnected) throw new Error("Missing BlueMap host elements");
    bluemap = new BlueMapApp(container, lifetime.signal);
    // Also handle hosts removed by a router without calling dispose().
    observer = new MutationObserver(() => {
      if (!bluemap.mapViewer.container.isConnected || !ui.isConnected || (uiRoot && !uiRoot.isConnected)) unmount();
    });
    observer.observe(document, { childList: true, subtree: true });
    expose("bluemap", bluemap);
    expose("BlueMap", BlueMap);
    expose("BlueMapBridge", {
      setPerspectiveView: (transition = 250, minDistance = 5) => bluemap.setPerspectiveView?.(transition, minDistance),
      setFlatView: (transition = 250, minDistance = 5) => bluemap.setFlatView?.(transition, minDistance),
      setFreeFlight: (transition = 250, targetY) => bluemap.setFreeFlight?.(transition, targetY),
      getMode: () => bluemap.appState?.controls?.state,
      getPosition: () => ({ ...(bluemap.mapViewer?.controlsManager?.position || {}) }),
      updateMap: () => bluemap.updateMap?.(),
      setSuperSampling: (v) => { bluemap.mapViewer.superSampling = v; bluemap.saveUserSettings(); },
      setHiresDistance: (v) => { bluemap.mapViewer.data.loadedHiresViewDistance = v; bluemap.mapViewer.updateLoadedMapArea(); bluemap.saveUserSettings(); },
      setLowresDistance: (v) => { bluemap.mapViewer.data.loadedLowresViewDistance = v; bluemap.mapViewer.updateLoadedMapArea(); bluemap.saveUserSettings(); },
      setMouseSensitivity: (v) => { bluemap.appState.controls.mouseSensitivity = v; bluemap.updateControlsSettings(); bluemap.saveUserSettings(); },
      setInvertMouse: (flag) => { bluemap.appState.controls.invertMouse = flag; bluemap.updateControlsSettings(); bluemap.saveUserSettings(); },
      setPauseTileLoading: (flag) => { bluemap.appState.controls.pauseTileLoading = flag; bluemap.saveUserSettings(); },
      setChunkBorders: (flag) => { bluemap.setChunkBorders(flag); bluemap.saveUserSettings(); },
      setDebug: (flag) => { bluemap.setDebug(flag); bluemap.saveUserSettings(); },
      setSunlightStrength: (v) => { bluemap.mapViewer.data.uniforms.sunlightStrength.value = v; bluemap.mapViewer.redraw(); },
      cycleSunlightStrength: () => { const cur = bluemap.mapViewer.data.uniforms.sunlightStrength.value; const next = cur >= 1 ? 0 : Math.min(1, +(cur + 0.1).toFixed(2)); bluemap.mapViewer.data.uniforms.sunlightStrength.value = next; bluemap.mapViewer.redraw(); },
      getSettings: () => ({
        superSampling: bluemap.mapViewer.data.superSampling,
        hiresDistance: bluemap.mapViewer.data.loadedHiresViewDistance,
        lowresDistance: bluemap.mapViewer.data.loadedLowresViewDistance,
        mouseSensitivity: bluemap.appState.controls.mouseSensitivity,
        invertMouse: bluemap.appState.controls.invertMouse,
        pauseTileLoading: bluemap.appState.controls.pauseTileLoading,
        showChunkBorders: bluemap.mapViewer.data.uniforms.chunkBorders.value,
        showDebug: bluemap.appState.debug,
        sunlightStrength: bluemap.mapViewer.data.uniforms.sunlightStrength.value,
      }),
    });

    await loadLanguageSettings(lifetime.signal);
    if (lifetime.signal.aborted) return;
    // init vue
    vue = createApp(App, {
      i18nModule,
      render: h => h(App)
    });
    vue.config.globalProperties.$bluemap = bluemap;

    // load languages
    vue.use(i18nModule);

    // load bluemap next tick (to let the assets load first)
    hadVueAttribute = ui.hasAttribute("data-v-app");
    const app = vue.mount(ui);
    uiRoot = app.$el;
    await app.$nextTick();
    if (lifetime.signal.aborted) return;
    await bluemap.load();
    if (lifetime.signal.aborted) return;
    const ready = () => window.dispatchEvent(new CustomEvent('bluemap:ready'));
    if (bluemap.mapViewer.data.mapState === "errored") {
      // Keep the controls mounted for retry without announcing an unusable map.
      container.addEventListener("bluemapMapReady", ready, { once: true, signal: lifetime.signal });
    } else {
      ready();
    }
    return unmount;
  } catch (e) {
    if (lifetime.signal.aborted) return;
    unmount();
    console.error("Failed to load BlueMap webapp!", e);
    if (!container) return;
    container.innerHTML = `
      <div id="bm-app-err" class="w-full h-full flex items-center justify-center" role="alert">
        <div>
          <div class="bm-app-err-main">BlueMap could not start.</div>
          <div class="bm-app-err-hint"></div>
        </div>
      </div>
    `;
    container.querySelector(".bm-app-err-hint").textContent = e?.message ?? String(e);
  }
}

// Export for different module systems
const exports = { load, dispose };

// For CommonJS/Node.js (only if module is defined in the runtime)
/* global module */
try {
  if (typeof module !== 'undefined' && module?.exports) {
    module.exports = exports;
  }
} catch (_) { /* ignore */ }

// For ES modules
export default exports;

// For UMD/global
if (typeof window !== 'undefined') {
  window.BlueMapModule = exports;
}

// Remove the automatic load() call - only call when explicitly requested
// load().catch(error => console.error(error));
